import { logger } from '../../utils/logger';
import React, { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAccounting } from '../../context/AccountingContext';
import { supabase } from '../../supabaseClient';
import { Printer, FileText, Loader2, Search, Download, MessageCircle, AlertTriangle, ShieldAlert, RefreshCw, ChevronLeft, ChevronRight, Eye, X } from 'lucide-react';
import * as XLSX from 'xlsx';
import { useToast } from '../../context/ToastContext';
import { SubledgerRegistry } from '../../services/subledgerRegistry';
import { getActiveOrgIdSync, resolveActiveOrgId } from '../../services/tenantContext';
import { SalesInvoicePrint } from './SalesInvoicePrint';
import { SalesReturnPrint } from './SalesReturnPrint';
import { ReceiptVoucherPrint } from '../finance/reports/ReceiptVoucherPrint';
import { buildArabicSearchVariants, getLocalDateString } from '../../utils/formatters';
import { fetchCompleteDataset } from '../../services/balanceService';

// 🚀 دالة مساعدة لتجزئة استعلامات المعرفات في Supabase وتنفيذها بتوازي محكوم لتجنب HTTP 414 وتسريع كشف الحساب
async function fetchInChunks<T>(
  items: string[],
  chunkSize: number,
  fetcher: (chunk: string[]) => Promise<T[]>
): Promise<T[]> {
  if (!items || items.length === 0) return [];
  const chunks: string[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  const results: T[] = [];
  const CONCURRENCY = 5;
  for (let i = 0; i < chunks.length; i += CONCURRENCY) {
    const batch = chunks.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.all(batch.map((chunk) => fetcher(chunk)));
    for (const res of batchResults) {
      if (res && res.length > 0) {
        results.push(...res);
      }
    }
  }
  return results;
}

type Transaction = {
  id: string;
  date: string;
  type: 'invoice' | 'receipt' | 'return' | 'credit_note' | 'pos_order';
  reference: string;
  description: string;
  debit: number;  // مدين (فاتورة)
  credit: number; // دائن (سداد/مرتجع)
  balance: number;
  isPosted: boolean; // هل تم ترحيلها للقيد؟
  docId?: string;
};

interface CustomerStatementProps {
  initialCustomerId?: string;
}

const CustomerStatement: React.FC<CustomerStatementProps> = ({ initialCustomerId }) => {
  const { customers, settings, currentUser, currentSelectedOrgId, approveInvoice, addEntry, accounts, selectedFiscalYear, fiscalYearRange, getSystemAccount } = useAccounting();

  const resolveStatementOrgId = async (): Promise<string | null> => {
    const explicitOrgId = currentSelectedOrgId || (currentUser as any)?.organization_id;
    const syncOrg = getActiveOrgIdSync(explicitOrgId);
    if (syncOrg) return syncOrg;
    const { data: { session } } = await supabase.auth.getSession();
    const metaOrg = session?.user?.user_metadata?.org_id;
    if (metaOrg) return metaOrg;
    return await resolveActiveOrgId(explicitOrgId);
  };
  const [searchParams] = useSearchParams();
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>(initialCustomerId || '');
  const [startDate, setStartDate] = useState(fiscalYearRange.startDate);
  const [endDate, setEndDate] = useState(`${selectedFiscalYear}-12-31`);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [openingBalance, setOpeningBalance] = useState(0);
  const [closingBalance, setClosingBalance] = useState(0);
  const [loading, setLoading] = useState(false);
  const [showUnpostedOnly, setShowUnpostedOnly] = useState(false);
  const [unpostedCount, setUnpostedCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<number | 'all'>(50);
  const [printingDocId, setPrintingDocId] = useState<string | null>(null);
  const [printDoc, setPrintDoc] = useState<{
    type: 'invoice' | 'receipt' | 'return' | 'credit_note';
    data: Record<string, unknown>;
  } | null>(null);
  const { showToast } = useToast();

  // إعادة التعيين للصفحة الأولى عند تغيير الفلاتر
  useEffect(() => {
    setCurrentPage(1);
  }, [selectedCustomerId, startDate, endDate, showUnpostedOnly]);

  // مزامنة التواريخ تلقائياً عند تغيير السنة المالية المختارة من شريط النظام
  useEffect(() => {
    if (selectedFiscalYear) {
      setStartDate(`${selectedFiscalYear}-01-01`);
      setEndDate(`${selectedFiscalYear}-12-31`);
    }
  }, [selectedFiscalYear]);
  
  const selectedCustomer = customers.find(c => c.id.toString() === selectedCustomerId.toString());

  // قراءة معرف العميل من الرابط عند التحميل
  useEffect(() => {
    if (initialCustomerId) {
        setSelectedCustomerId(initialCustomerId);
    } else {
        const cid = searchParams.get('customerId');
        if (cid) setSelectedCustomerId(cid);
    }
  }, [searchParams, initialCustomerId]);

  const handleFixAll = async () => {
    const unpostedOrders = transactions.filter(t => t.type === 'pos_order' && !t.isPosted);
    const unpostedReceipts = transactions.filter(t => t.type === 'receipt' && !t.isPosted);
    const unpostedInvoices = transactions.filter(t => t.type === 'invoice' && !t.isPosted);
    const unpostedReturns = transactions.filter(t => t.type === 'return' && !t.isPosted);
    const unpostedCreditNotes = transactions.filter(t => t.type === 'credit_note' && !t.isPosted);
    
    if (
      unpostedOrders.length === 0 && 
      unpostedReceipts.length === 0 && 
      unpostedInvoices.length === 0 &&
      unpostedReturns.length === 0 &&
      unpostedCreditNotes.length === 0
    ) {
      showToast('لا توجد حركات غير مرحلة للعميل.', 'info');
      return;
    }

    setLoading(true);
    let successCount = 0;
    try {
      const userOrgId = await resolveStatementOrgId();

      // 1. ترحيل طلبات نقاط البيع / المطاعم
      for (const ord of unpostedOrders) {
        try {
          const { error } = await supabase.rpc('post_order_journal_entry', {
            p_order_id: ord.id
          });
          if (error) {
            logger.error(`Failed to post order ${ord.reference}:`, error.message);
          } else {
            successCount++;
          }
        } catch (ordErr) {
          logger.error(`Exception posting order ${ord.reference}:`, ordErr);
        }
      }

      // 2. ترحيل فواتير المبيعات غير المعتمدة
      for (const inv of unpostedInvoices) {
        if (inv.docId) {
          try {
            await approveInvoice(inv.docId, userOrgId || undefined);
            successCount++;
          } catch (invErr) {
            logger.error(`Failed to approve invoice ${inv.reference}:`, invErr);
          }
        }
      }

      // 3. ترحيل مرتجعات المبيعات
      for (const ret of unpostedReturns) {
        if (ret.docId) {
          try {
            const { error } = await supabase.rpc('approve_sales_return', { p_return_id: ret.docId });
            if (!error) successCount++;
            else logger.error(`Failed to approve return ${ret.reference}:`, error.message);
          } catch (retErr) {
            logger.error(`Exception approving return ${ret.reference}:`, retErr);
          }
        }
      }

      // 4. ترحيل الإشعارات الدائنة
      for (const cn of unpostedCreditNotes) {
        if (cn.docId) {
          try {
            const { error } = await supabase.rpc('approve_credit_note', { p_note_id: cn.docId });
            if (!error) successCount++;
            else logger.error(`Failed to approve credit note ${cn.reference}:`, error.message);
          } catch (cnErr) {
            logger.error(`Exception approving credit note ${cn.reference}:`, cnErr);
          }
        }
      }

      // 5. ترحيل سندات القبض مع صمام الأمان الفولاذي المزدوج
      const custAcc = getSystemAccount?.('CUSTOMERS') || accounts.find(a => a.code === '1221' || a.name?.includes('عملاء'));
      for (const rec of unpostedReceipts) {
        const voucherId = rec.docId || rec.id;
        if (!voucherId) continue;

        let isHandled = false;

        // أ) التحقق أولاً إذا كان القيد مسجل بالفعل في journal_entries برقم السند
        try {
          let jeQuery = supabase
            .from('journal_entries')
            .select('id')
            .or(`reference.eq.${rec.reference},related_document_id.eq.${voucherId}`);

          if (userOrgId) {
            jeQuery = jeQuery.eq('organization_id', userOrgId);
          }

          const { data: existingJe } = await jeQuery.order('created_at', { ascending: false }).limit(1).maybeSingle();

          if (existingJe?.id) {
            let rvUpdateQ = supabase
              .from('receipt_vouchers')
              .update({ related_journal_entry_id: existingJe.id })
              .eq('id', voucherId);
            if (userOrgId) rvUpdateQ = rvUpdateQ.eq('organization_id', userOrgId);
            await rvUpdateQ;

            isHandled = true;
            successCount++;
            continue;
          }
        } catch (checkJeErr) {
          logger.warn('Failed to check existing journal entry for voucher:', checkJeErr);
        }

        // ب) محاولة استدعاء الدالة في قاعدة البيانات approve_receipt_voucher
        if (custAcc) {
          try {
            const { error: rpcErr } = await supabase.rpc('approve_receipt_voucher', {
              p_voucher_id: voucherId,
              p_credit_account_id: custAcc.id
            });
            if (!rpcErr) {
              isHandled = true;
              successCount++;
              continue;
            } else {
              logger.warn(`approve_receipt_voucher RPC failed for ${rec.reference}, using addEntry fallback:`, rpcErr.message);
            }
          } catch (rpcEx) {
            logger.warn(`approve_receipt_voucher RPC exception for ${rec.reference}, using addEntry fallback:`, rpcEx);
          }
        }

        // ج) البديل الفولاذي المضمون: إنشاء القيد المحاسبي مباشرة عبر addEntry وربطه بالسند
        if (!isHandled && custAcc) {
          try {
            // جلب تفاصيل السند للحصول على الخزينة المحددة بدقة
            const { data: rvData } = await supabase
              .from('receipt_vouchers')
              .select('id, voucher_number, receipt_date, amount, notes, payment_method, treasury_account_id')
              .eq('id', voucherId)
              .maybeSingle();

            const treasuryAccId = 
              rvData?.treasury_account_id ||
              settings.account_mappings?.['CASH'] ||
              getSystemAccount?.('CASH')?.id ||
              accounts.find(a => a.code === '1211' || a.name?.includes('خزينة') || a.name?.includes('صندوق') || a.name?.includes('نقدية'))?.id ||
              accounts.find(a => a.type === 'asset' && (a.code?.startsWith('121') || a.code?.startsWith('1101')))?.id;

            if (!treasuryAccId) {
              logger.error(`No treasury account resolved for receipt voucher ${rec.reference}`);
              continue;
            }

            const voucherAmount = Number(rvData?.amount || rec.credit || 0);
            const voucherRef = rvData?.voucher_number || rec.reference;
            const voucherDate = rvData?.receipt_date || rec.date || getLocalDateString();
            const customerName = selectedCustomer?.name ? `${selectedCustomer.name} - ` : '';
            const fullDesc = `${customerName}${rvData?.notes || rec.description || `سند قبض رقم ${voucherRef}`}`;

            await addEntry({
              date: voucherDate,
              reference: voucherRef,
              description: fullDesc,
              status: 'posted',
              p_org_id: userOrgId,
              lines: [
                {
                  account_id: treasuryAccId,
                  accountId: treasuryAccId,
                  debit: voucherAmount,
                  credit: 0,
                  description: `سند قبض رقم ${voucherRef}`
                },
                {
                  account_id: custAcc.id,
                  accountId: custAcc.id,
                  debit: 0,
                  credit: voucherAmount,
                  description: fullDesc,
                  costCenterId: null
                }
              ]
            });

            // ربط السند بمعرف القيد المنشأ فوراً
            let createdJeQuery = supabase
              .from('journal_entries')
              .select('id')
              .eq('reference', voucherRef);
            if (userOrgId) createdJeQuery = createdJeQuery.eq('organization_id', userOrgId);
            const { data: createdJe } = await createdJeQuery
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            if (createdJe?.id) {
              let rvUpd = supabase
                .from('receipt_vouchers')
                .update({ related_journal_entry_id: createdJe.id })
                .eq('id', voucherId);
              if (userOrgId) rvUpd = rvUpd.eq('organization_id', userOrgId);
              await rvUpd;

              let jeUpd = supabase
                .from('journal_entries')
                .update({
                  related_document_id: voucherId,
                  related_document_type: 'receipt_voucher'
                })
                .eq('id', createdJe.id);
              if (userOrgId) jeUpd = jeUpd.eq('organization_id', userOrgId);
              await jeUpd;
            }

            isHandled = true;
            successCount++;
          } catch (manualErr) {
            logger.error(`Manual addEntry fallback failed for receipt ${rec.reference}:`, manualErr);
          }
        }
      }

      if (successCount > 0) {
        showToast(`تم ترحيل ومطابقة عدد (${successCount}) حركة بنجاح مع الأستاذ العام ✅`, 'success');
        await fetchStatement();
      } else {
        showToast('لم يتم ترحيل أي حركات. يرجى التحقق من تفاصيل الحسابات.', 'error');
      }
    } catch (err) {
      const errorObj = err as Error;
      logger.error('handleFixAll error:', err);
      showToast('حدث خطأ غير متوقع: ' + (errorObj?.message || ''), 'error');
    } finally {
      setLoading(false);
    }
  };

  const fetchStatement = async () => { // 🛡️ إعادة كتابة شاملة لضمان التطابق مع الأستاذ العام

    if (!selectedCustomerId) return;
    setLoading(true);

    if (currentUser?.role === 'demo') {
        setTransactions([
            { id: 'd1', date: new Date(Date.now() - 86400000 * 5).toISOString().split('T')[0], type: 'invoice', reference: 'INV-DEMO-101', description: 'فاتورة مبيعات آجلة', debit: 5000, credit: 0, balance: 5000, isPosted: true }, // Example data
            { id: 'd2', date: new Date(Date.now() - 86400000 * 2).toISOString().split('T')[0], type: 'receipt', reference: 'RV-DEMO-55', description: 'دفعة نقدية من الحساب', debit: 0, credit: 2000, balance: 3000, isPosted: true }, // Example data
            { id: 'd3', date: getLocalDateString(), type: 'invoice', reference: 'INV-DEMO-102', description: 'فاتورة مبيعات جديدة', debit: 1500, credit: 0, balance: 4500, isPosted: true } // Example data
        ]);
        setOpeningBalance(0);
        setClosingBalance(4500);
        setLoading(false);
        return;
    }

    try {
        const userOrgId = await resolveStatementOrgId();

        if (!userOrgId) {
            showToast('تعذر تحديد المنظمة. يرجى تسجيل الدخول مرة أخرى.', 'error');
            setLoading(false);
            return;
        }

        // حسابات العملاء: كود الدليل المصري 1221 أو أي حسابات فرعية للعملاء
        const { data: customerAccounts } = await supabase
          .from('accounts')
          .select('id, code, name')
          .eq('organization_id', userOrgId)
          .or('code.eq.1221,code.ilike.122%,code.ilike.1103%,name.ilike.%العملاء%,name.ilike.%عملاء%');

        const targetAccountIds = new Set<string>();
        customerAccounts?.forEach(a => targetAccountIds.add(a.id));

        const mappedCustAcc = settings.account_mappings?.['CUSTOMERS'];
        if (mappedCustAcc) targetAccountIds.add(mappedCustAcc);

        const sysCustAcc = getSystemAccount?.('CUSTOMERS');
        if (sysCustAcc?.id) targetAccountIds.add(sysCustAcc.id);

        const custAccId = (selectedCustomer as any)?.account_id;
        if (custAccId) targetAccountIds.add(custAccId);

        if (selectedCustomer?.customer_type === 'insurance_provider') {
          const { data: insAcc } = await supabase
            .from('accounts')
            .select('id')
            .eq('organization_id', userOrgId)
            .eq('code', '122101')
            .limit(1);
          if (insAcc && insAcc.length > 0) {
            targetAccountIds.add(insAcc[0].id);
          }
        }

        // جلب المديولات المسموحة للمنظمة من جدول organizations
        const { data: orgData } = await supabase
          .from('organizations')
          .select('allowed_modules')
          .eq('id', userOrgId)
          .maybeSingle();
        const allowedModules: string[] | undefined = orgData?.allowed_modules || undefined;

        // 1) جلب معرفات القيود المرتبطة بمستندات المديول الأساسي والقيود اليدوية والمستندات المباشرة للعميل
        const custName = selectedCustomer?.name?.trim();
        const custPhone = selectedCustomer?.phone?.replace(/[^0-9]/g, '');

        const [
          invData, recData, retData, cnData, chqData, ordData, manualEntriesData,
          modularEntryIds,
          rawReceiptsData,
          rawInvoicesData,
          rawReturnsData,
          rawCreditNotesData,
          rawChequesData
        ] = await Promise.all([
             fetchCompleteDataset<any>((from, to) => supabase.from('invoices').select('id, related_journal_entry_id').eq('customer_id', selectedCustomerId).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null).range(from, to)),
             fetchCompleteDataset<any>((from, to) => supabase.from('receipt_vouchers').select('id, related_journal_entry_id').eq('customer_id', selectedCustomerId).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null).range(from, to)),
             fetchCompleteDataset<any>((from, to) => supabase.from('sales_returns').select('id, related_journal_entry_id').eq('customer_id', selectedCustomerId).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null).range(from, to)),
             fetchCompleteDataset<any>((from, to) => supabase.from('credit_notes').select('id, related_journal_entry_id').eq('customer_id', selectedCustomerId).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null).range(from, to)),
             custName
               ? fetchCompleteDataset<any>((from, to) => supabase.from('cheques').select('id, related_journal_entry_id').eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null).or(`party_id.eq.${selectedCustomerId},party_name.ilike.%${custName}%`).range(from, to))
               : fetchCompleteDataset<any>((from, to) => supabase.from('cheques').select('id, related_journal_entry_id').eq('party_id', selectedCustomerId).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null).range(from, to)),
             fetchCompleteDataset<any>((from, to) => supabase.from('orders').select('id, related_journal_entry_id').eq('customer_id', selectedCustomerId).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null).range(from, to)),
             custName
               ? (() => {
                   const custOrFilter = buildArabicSearchVariants(custName)
                     .map((v) => v.replace(/[,()]/g, ' ').trim())
                     .filter(Boolean)
                     .map((v) => `description.ilike.%${v}%`)
                     .join(',');
                   return custOrFilter
                     ? fetchCompleteDataset<any>((from, to) => supabase.from('journal_entries').select('id').eq('organization_id', userOrgId).eq('status', 'posted').or(custOrFilter).range(from, to))
                     : Promise.resolve([]);
                 })()
               : Promise.resolve([]),
             SubledgerRegistry.fetchStatementCustomerEntryIds(userOrgId, selectedCustomerId, custName, allowedModules),
             // جلب مستندات وسندات العميل المباشرة لضمان عدم سقوط أي حركة في كشف الحساب (> 1000 صف)
             fetchCompleteDataset<any>((from, to) => supabase.from('receipt_vouchers').select('id, voucher_number, receipt_date, amount, notes, payment_method, treasury_account_id, related_journal_entry_id, status, deleted_at').eq('customer_id', selectedCustomerId).eq('organization_id', userOrgId).is('deleted_at', null).range(from, to)),
             fetchCompleteDataset<any>((from, to) => supabase.from('invoices').select('id, invoice_number, invoice_date, total_amount, paid_amount, notes, related_journal_entry_id, status').eq('customer_id', selectedCustomerId).eq('organization_id', userOrgId).neq('status', 'cancelled').neq('status', 'draft').range(from, to)),
             fetchCompleteDataset<any>((from, to) => supabase.from('sales_returns').select('id, return_number, return_date, total_amount, notes, related_journal_entry_id, status').eq('customer_id', selectedCustomerId).eq('organization_id', userOrgId).neq('status', 'cancelled').range(from, to)),
             fetchCompleteDataset<any>((from, to) => supabase.from('credit_notes').select('id, credit_note_number, note_date, total_amount, notes, related_journal_entry_id, status').eq('customer_id', selectedCustomerId).eq('organization_id', userOrgId).neq('status', 'cancelled').range(from, to)),
             fetchCompleteDataset<any>((from, to) => supabase.from('cheques').select('id, cheque_number, due_date, created_at, amount, notes, related_journal_entry_id, status').eq('party_id', selectedCustomerId).eq('organization_id', userOrgId).eq('type', 'incoming').neq('status', 'rejected').range(from, to))
        ]);
        const invRes = { data: invData };
        const recRes = { data: recData };
        const retRes = { data: retData };
        const cnRes = { data: cnData };
        const chqRes = { data: chqData };
        const ordRes = { data: ordData };
        const manualEntriesRes = { data: manualEntriesData };
        const rawReceiptsRes = { data: rawReceiptsData };
        const rawInvoicesRes = { data: rawInvoicesData };
        const rawReturnsRes = { data: rawReturnsData };
        const rawCreditNotesRes = { data: rawCreditNotesData };
        const rawChequesRes = { data: rawChequesData };

        const customerEntryIds = new Set<string>();
        const entryToDocMap = new Map<string, { id: string; type: string }>();

        invRes.data?.forEach(i => {
          if (i.related_journal_entry_id) {
            customerEntryIds.add(i.related_journal_entry_id);
            entryToDocMap.set(i.related_journal_entry_id, { id: i.id, type: 'invoice' });
          }
        });
        recRes.data?.forEach(r => {
          if (r.related_journal_entry_id) {
            customerEntryIds.add(r.related_journal_entry_id);
            entryToDocMap.set(r.related_journal_entry_id, { id: r.id, type: 'receipt' });
          }
        });
        rawReceiptsRes.data?.forEach(r => {
          if (r.related_journal_entry_id) {
            customerEntryIds.add(r.related_journal_entry_id);
            entryToDocMap.set(r.related_journal_entry_id, { id: r.id, type: 'receipt' });
          }
        });
        retRes.data?.forEach(r => {
          if (r.related_journal_entry_id) {
            customerEntryIds.add(r.related_journal_entry_id);
            entryToDocMap.set(r.related_journal_entry_id, { id: r.id, type: 'return' });
          }
        });
        cnRes.data?.forEach(c => {
          if (c.related_journal_entry_id) {
            customerEntryIds.add(c.related_journal_entry_id);
            entryToDocMap.set(c.related_journal_entry_id, { id: c.id, type: 'credit_note' });
          }
        });
        chqRes.data?.forEach(c => {
          if (c.related_journal_entry_id) {
            customerEntryIds.add(c.related_journal_entry_id);
            entryToDocMap.set(c.related_journal_entry_id, { id: c.id, type: 'receipt' });
          }
        });
        ordRes.data?.forEach(o => {
          if (o.related_journal_entry_id) {
            customerEntryIds.add(o.related_journal_entry_id);
            entryToDocMap.set(o.related_journal_entry_id, { id: o.id, type: 'pos_order' });
          }
        });
        manualEntriesRes.data?.forEach(je => { customerEntryIds.add(je.id); });
        modularEntryIds.forEach(id => { if (id) customerEntryIds.add(id); });

        // فحص تلقائي لأي سندات قبض غير مربوطة لمعرفة إذا كان لها قيد مسجل مسبقاً برقم السند (مع استبعاد المرفوض والمعلق)
        const unlinkedVouchers = (rawReceiptsRes.data || []).filter((r: Record<string, any>) => {
          if (r.deleted_at || r.related_journal_entry_id || !r.voucher_number) return false;
          const st = (r.status || '').toLowerCase();
          if (st === 'rejected' || st === 'cancelled' || st === 'draft' || st === 'pending_approval') return false;
          const notes = (r.notes || '').trim();
          if (notes.startsWith('[مرفوض') || notes.startsWith('[معلق للاعتماد')) return false;
          return true;
        });
        if (unlinkedVouchers.length > 0) {
          const voucherNums = unlinkedVouchers.map(v => v.voucher_number?.trim()).filter(Boolean);
          if (voucherNums.length > 0) {
            const { data: matchedJes } = await supabase
              .from('journal_entries')
              .select('id, reference')
              .eq('organization_id', userOrgId)
              .in('reference', voucherNums);

            if (matchedJes && matchedJes.length > 0) {
              const jeByRef = new Map(matchedJes.map(j => [j.reference?.trim().toUpperCase(), j.id]));
              for (const v of unlinkedVouchers) {
                const cleanVRef = v.voucher_number?.trim().toUpperCase();
                const jeId = jeByRef.get(cleanVRef);
                if (jeId) {
                  v.related_journal_entry_id = jeId;
                  customerEntryIds.add(jeId);
                  entryToDocMap.set(jeId, { id: v.id, type: 'receipt' });
                  supabase.from('receipt_vouchers').update({ related_journal_entry_id: jeId }).eq('id', v.id).then();
                }
              }
            }
          }
        }

        let ledgerLines: any[] = [];
        let journalEntries: any[] = [];

        if (customerEntryIds.size > 0) {
            const entryIdList = Array.from(customerEntryIds);
            const targetAccArray = Array.from(targetAccountIds);
            ledgerLines = await fetchInChunks(entryIdList, 70, async (chunk) => {
                let linesQuery = supabase
                    .from('journal_lines')
                    .select('id, journal_entry_id, debit, credit, account_id, organization_id')
                    .eq('organization_id', userOrgId)
                    .in('journal_entry_id', chunk);

                if (targetAccArray.length > 0) {
                    linesQuery = linesQuery.in('account_id', targetAccArray);
                }

                const { data: lines, error: ledgerError } = await linesQuery;
                if (ledgerError) throw ledgerError;
                return lines || [];
            });

            const journalEntryIds = Array.from(new Set(ledgerLines.map((l) => l.journal_entry_id).filter(Boolean)));
            if (journalEntryIds.length > 0) {
                journalEntries = await fetchInChunks(journalEntryIds, 70, async (chunk) => {
                    const { data: entries, error: journalEntriesError } = await supabase
                        .from('journal_entries')
                        .select('id, reference, transaction_date, description, status, related_document_id, related_document_type')
                        .in('id', chunk)
                        .eq('organization_id', userOrgId);

                    if (journalEntriesError) throw journalEntriesError;
                    return entries || [];
                });
            }
        }

        const journalEntryById = new Map((journalEntries || []).map((je) => [je.id, je]));

        let allTrans: Transaction[] = [];

        // 2. معالجة كل سطر قيد من الأستاذ العام للعميل المختار
        ledgerLines.forEach(line => {
            const je = journalEntryById.get(line.journal_entry_id);
            if (!je) return;

            // تحديد نوع المستند من الوصف أو المرجع
            let type: Transaction['type'] = 'invoice';
            const jeAny: Record<string, any> = je;
            let ref = jeAny.reference || jeAny.id;
            let desc = jeAny.description || 'قيد يومية';
            let isPosted = jeAny.status === 'posted';

            if (ref.startsWith('INV-') || ref.startsWith('HIMS-') || jeAny.related_document_type === 'invoice') type = 'invoice';
            else if (ref.startsWith('RV-') || ref.startsWith('CLAIM-') || jeAny.related_document_type === 'receipt_voucher' || jeAny.related_document_type === 'receipt') type = 'receipt';
            else if (ref.startsWith('SR-') || jeAny.related_document_type === 'sales_return') type = 'return';
            else if (ref.startsWith('CN-') || jeAny.related_document_type === 'credit_note') type = 'credit_note';
            else if (ref.startsWith('CHQ-') || jeAny.related_document_type === 'cheque') type = 'receipt'; // For incoming cheques
            else if (ref.startsWith('REJ-')) type = 'receipt'; // For rejected cheques reversal
            else if (ref.startsWith('OB-') || jeAny.related_document_type === 'opening_balance') type = 'invoice'; // Opening Balance
            else if (jeAny.related_document_type === 'order') type = 'pos_order';
            else if (Number(line.credit) > 0 && Number(line.debit) === 0 && !ref.startsWith('INV-')) type = 'receipt'; // أي حركة دائنة بدون مدين هي سداد/دفعة

            // إذا كان القيد يمثل دفعة مقدمة مع فاتورة، يتم التعامل معه كـ receipt
            if (desc.includes('دفعة مقدمة مع الفاتورة') && type === 'invoice') {
                type = 'receipt';
            }

            const mappedDoc = entryToDocMap.get(line.journal_entry_id);
            const docId = jeAny.related_document_id || mappedDoc?.id || undefined;

            allTrans.push({
                id: line.id, // استخدام معرف سطر القيد لضمان التفرد
                date: je.transaction_date,
                type: type,
                reference: ref,
                description: desc,
                debit: Number(line.debit),
                credit: Number(line.credit),
                balance: 0, // سيتم حسابها لاحقاً
                isPosted: isPosted,
                docId: docId
            });
        });

        // 🛡️ صمام الأمان الفولاذي المزدوج: تتبع الحركات المسجلة لمنع الازدواجية وسد أي ثغرة
        const capturedDocIds = new Set<string>();
        const capturedRefs = new Set<string>();
        const capturedJeIds = new Set<string>();

        allTrans.forEach(t => {
            if (t.docId) capturedDocIds.add(t.docId);
            if (t.reference) {
                const clean = t.reference.trim().toUpperCase();
                capturedRefs.add(clean);
                const rawNum = clean.replace(/^(INV-|RV-|SR-|CN-|CHQ-|REJ-CHQ-|REJ-|OB-|OP-)/i, '');
                if (rawNum) capturedRefs.add(rawNum);
            }
        });
        ledgerLines.forEach(l => {
            if (l.journal_entry_id) capturedJeIds.add(l.journal_entry_id);
        });

        // 3. إضافة أي سندات قبض تخص العميل مباشرة لم تلتقطها قيود اليومية (لضمان ظهور RV-417184 و RV-358090 ومثيلاتها)
        rawReceiptsRes.data?.forEach(rv => {
            const cleanRef = (rv.voucher_number || '').trim().toUpperCase();
            const rawNum = cleanRef.replace(/^(RV-)/i, '');
            const isAlreadyCaptured = 
                capturedDocIds.has(rv.id) ||
                capturedRefs.has(cleanRef) ||
                (rawNum && capturedRefs.has(rawNum)) ||
                (rv.related_journal_entry_id && capturedJeIds.has(rv.related_journal_entry_id));

            if (!isAlreadyCaptured) {
                const amountVal = Number(rv.amount || 0);
                if (amountVal > 0) {
                    allTrans.push({
                        id: rv.id,
                        date: rv.receipt_date,
                        type: 'receipt',
                        reference: rv.voucher_number || `RV-${rv.id.slice(-6)}`,
                        description: rv.notes ? rv.notes : `سند قبض رقم ${rv.voucher_number || ''}`,
                        debit: 0,
                        credit: amountVal,
                        balance: 0,
                        isPosted: Boolean(rv.related_journal_entry_id),
                        docId: rv.id
                    });
                }
            }
        });

        // 4. إضافة مبيعات المطاعم غير المرحّلة (التي لم تُنشأ لها قيود يومية بعد)
        const { data: openOrders } = await supabase.from('orders')
            .select('id, order_number, created_at, grand_total, order_type, status')
            .eq('customer_id', selectedCustomerId)
            .eq('organization_id', userOrgId)
            .is('related_journal_entry_id', null)
            .neq('status', 'CANCELLED');

        openOrders?.forEach(ord => {
            const total = Number(ord.grand_total) || 0;
            if (total > 0) {
                let typeLabel = 'طلب مطعم';
                if (ord.order_type === 'DELIVERY') typeLabel = 'طلب توصيل 🛵';
                else if (ord.order_type === 'TAKEAWAY') typeLabel = 'طلب سفري 🛍️';
                else if (ord.order_type === 'DINE_IN') typeLabel = 'طلب محلي 🍽️';

                allTrans.push({
                    id: ord.id,
                    date: ord.created_at ? ord.created_at.split('T')[0] : '',
                    type: 'pos_order',
                    reference: ord.order_number,
                    description: typeLabel,
                    debit: total,
                    credit: 0,
                    balance: 0,
                    isPosted: false, // غير مرحّل
                    docId: ord.id
                });
            }
        });

        // 5. إضافة أي فواتير مبيعات أخرى تخص العميل لم تسجل لها قيود بعد
        rawInvoicesRes.data?.forEach(inv => {
            const cleanRef = (inv.invoice_number || '').trim().toUpperCase();
            const rawNum = cleanRef.replace(/^(INV-)/i, '');
            const isAlreadyCaptured = 
                capturedDocIds.has(inv.id) ||
                capturedRefs.has(cleanRef) ||
                (rawNum && capturedRefs.has(rawNum)) ||
                (inv.related_journal_entry_id && capturedJeIds.has(inv.related_journal_entry_id));

            if (!isAlreadyCaptured && inv.status !== 'draft') {
                const totalVal = Number(inv.total_amount || 0);
                if (totalVal > 0) {
                    allTrans.push({
                        id: inv.id,
                        date: inv.invoice_date,
                        type: 'invoice',
                        reference: inv.invoice_number || `INV-${inv.id.slice(-6)}`,
                        description: inv.notes ? `فاتورة مبيعات: ${inv.notes}` : `فاتورة مبيعات رقم ${inv.invoice_number || ''}`,
                        debit: totalVal,
                        credit: 0,
                        balance: 0,
                        isPosted: Boolean(inv.related_journal_entry_id),
                        docId: inv.id
                    });
                }
            }
        });

        // 6. إضافة أي مرتجعات مبيعات تخص العميل لم تسجل لها قيود بعد
        rawReturnsRes.data?.forEach(ret => {
            const cleanRef = (ret.return_number || '').trim().toUpperCase();
            const rawNum = cleanRef.replace(/^(SR-)/i, '');
            const isAlreadyCaptured = 
                capturedDocIds.has(ret.id) ||
                capturedRefs.has(cleanRef) ||
                (rawNum && capturedRefs.has(rawNum)) ||
                (ret.related_journal_entry_id && capturedJeIds.has(ret.related_journal_entry_id));

            if (!isAlreadyCaptured && ret.status !== 'draft') {
                const totalVal = Number(ret.total_amount || 0);
                if (totalVal > 0) {
                    allTrans.push({
                        id: ret.id,
                        date: ret.return_date,
                        type: 'return',
                        reference: ret.return_number || `SR-${ret.id.slice(-6)}`,
                        description: ret.notes ? `مرتجع مبيعات: ${ret.notes}` : `مرتجع مبيعات رقم ${ret.return_number || ''}`,
                        debit: 0,
                        credit: totalVal,
                        balance: 0,
                        isPosted: Boolean(ret.related_journal_entry_id),
                        docId: ret.id
                    });
                }
            }
        });

        // 7. إضافة أي إشعارات دائنة لم تسجل لها قيود
        rawCreditNotesRes.data?.forEach(cn => {
            const cleanRef = (cn.credit_note_number || '').trim().toUpperCase();
            const rawNum = cleanRef.replace(/^(CN-)/i, '');
            const isAlreadyCaptured = 
                capturedDocIds.has(cn.id) ||
                capturedRefs.has(cleanRef) ||
                (rawNum && capturedRefs.has(rawNum)) ||
                (cn.related_journal_entry_id && capturedJeIds.has(cn.related_journal_entry_id));

            if (!isAlreadyCaptured && cn.status !== 'draft') {
                const totalVal = Number(cn.total_amount || 0);
                if (totalVal > 0) {
                    allTrans.push({
                        id: cn.id,
                        date: cn.note_date,
                        type: 'credit_note',
                        reference: cn.credit_note_number || `CN-${cn.id.slice(-6)}`,
                        description: cn.notes ? `إشعار دائن: ${cn.notes}` : `إشعار دائن رقم ${cn.credit_note_number || ''}`,
                        debit: 0,
                        credit: totalVal,
                        balance: 0,
                        isPosted: Boolean(cn.related_journal_entry_id),
                        docId: cn.id
                    });
                }
            }
        });

        // 8. إضافة أي شيكات واردة لم تسجل لها قيود
        rawChequesRes.data?.forEach(chq => {
            const cleanRef = (chq.cheque_number || '').trim().toUpperCase();
            const rawNum = cleanRef.replace(/^(CHQ-)/i, '');
            const isAlreadyCaptured = 
                capturedDocIds.has(chq.id) ||
                capturedRefs.has(cleanRef) ||
                (rawNum && capturedRefs.has(rawNum)) ||
                (chq.related_journal_entry_id && capturedJeIds.has(chq.related_journal_entry_id));

            if (!isAlreadyCaptured) {
                const amountVal = Number(chq.amount || 0);
                if (amountVal > 0) {
                    allTrans.push({
                        id: chq.id,
                        date: chq.created_at ? chq.created_at.split('T')[0] : chq.due_date,
                        type: 'receipt',
                        reference: chq.cheque_number || `CHQ-${chq.id.slice(-6)}`,
                        description: `شيك وارد رقم ${chq.cheque_number || ''} (استحقاق ${chq.due_date || ''})`,
                        debit: 0,
                        credit: amountVal,
                        balance: 0,
                        isPosted: Boolean(chq.related_journal_entry_id),
                        docId: chq.id
                    });
                }
            }
        });

        // 9. فرز الحركات زمنياً بترتيب محاسبي منضبط
        allTrans.sort((a, b) => {
            const timeDiff = new Date(a.date).getTime() - new Date(b.date).getTime();
            if (timeDiff !== 0) return timeDiff;
            const isAOpening = a.description?.includes('افتتاحي') || a.reference?.startsWith('OB-') || a.reference?.startsWith('OP-');
            const isBOpening = b.description?.includes('افتتاحي') || b.reference?.startsWith('OB-') || b.reference?.startsWith('OP-');
            if (isAOpening && !isBOpening) return -1;
            if (!isAOpening && isBOpening) return 1;
            if (a.debit > 0 && b.debit === 0) return -1;
            if (a.debit === 0 && b.debit > 0) return 1;
            return 0;
        });

        // 5. حساب الرصيد الافتتاحي والرصيد الجاري بدون تكرار
        // إذا كان القيد الافتتاحي موجوداً بالفعل ضمن الحركات المجلوبة، نبدأ من 0 حتى لا يُحتسب مرتين
        const hasOpeningEntryInTrans = allTrans.some(t => 
            t.reference?.startsWith('OP-CUST-') || 
            t.reference?.startsWith('OB-') || 
            t.description?.includes('رصيد افتتاحي')
        );
        let openBal = hasOpeningEntryInTrans ? 0 : Number(selectedCustomer?.opening_balance || 0);
        const periodTrans: Transaction[] = [];

        allTrans.forEach(t => {
            if (t.date < startDate) {
                openBal += (t.debit - t.credit);
            } else if (t.date >= startDate && t.date <= endDate) {
                periodTrans.push(t);
            }
        });

        let runningBal = openBal;
        const finalTrans = periodTrans.map(t => {
            runningBal += (t.debit - t.credit);
            return { ...t, balance: runningBal };
        });

        // 6. تحديث الحالات
        const unpostedTotal = finalTrans.filter(t => !t.isPosted).length;
        setUnpostedCount(unpostedTotal);
        setOpeningBalance(openBal);
        setTransactions(finalTrans);
        setClosingBalance(runningBal);

    } catch (error) {
        logger.error(error);
        showToast('حدث خطأ أثناء جلب البيانات', 'error');
    } finally {
        setLoading(false);
    }
  };

  // Fetch data when filters change (including selectedCustomer for opening_balance)
  useEffect(() => {
      if (selectedCustomerId && selectedCustomer) {
          fetchStatement();
      } else {
          setTransactions([]);
          setOpeningBalance(0);
          setClosingBalance(0);
      }
  }, [selectedCustomerId, startDate, endDate, selectedCustomer]);

  const handleExportExcel = () => {
    const data = [
        ['كشف حساب عميل'],
        ['العميل:', selectedCustomer?.name],
        ['من تاريخ:', startDate, 'إلى تاريخ:', endDate],
        [],
        ['التاريخ', 'المستند', 'البيان', 'مدين (فاتورة)', 'دائن (سداد)', 'الرصيد'],
        ['-', '-', 'رصيد افتتاحي', '-', '-', openingBalance],
        ...filteredTransactions.map(t => [t.date, t.reference.replace(/^(CHQ-|RV-|INV-|SR-|OB-)/, ''), t.description, t.debit, t.credit, t.balance]),
        [],
        ['الإجمالي', '', 'إجمالي الحركات', totalDebit, totalCredit, closingBalance]
    ];
    const ws = XLSX.utils.aoa_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Statement");
    XLSX.writeFile(wb, `Customer_Statement_${selectedCustomer?.name}.xlsx`);
  };

  const handleWhatsApp = () => {
      if (!selectedCustomer) return;
      const phone = selectedCustomer.phone;
      if (!phone) {
          showToast('لا يوجد رقم هاتف لهذا العميل', 'warning');
          return;
      }
      
      const message = `كشف حساب من ${settings.companyName}
العميل: ${selectedCustomer.name}
الفترة: ${startDate} إلى ${endDate}
رصيد افتتاحي: ${openingBalance.toLocaleString()}
إجمالي المدين (فاتورة): ${totalDebit.toLocaleString()}
إجمالي الدائن (سداد): ${totalCredit.toLocaleString()}
رصيد ختامي: ${closingBalance.toLocaleString()}
شكراً لتعاملكم معنا.`;

      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank');
  };

  // 📄 تصفية وتقطيع الحركات وفق ترقيم الصفحات
  const filteredTransactions = useMemo(() => {
    return transactions.filter(t => !showUnpostedOnly || !t.isPosted);
  }, [transactions, showUnpostedOnly]);

  // 🌟 حساب إجماليات المدين والدائن في نهاية الكشف
  const totalDebit = useMemo(() => {
    return filteredTransactions.reduce((sum, t) => sum + (Number(t.debit) || 0), 0);
  }, [filteredTransactions]);

  const totalCredit = useMemo(() => {
    return filteredTransactions.reduce((sum, t) => sum + (Number(t.credit) || 0), 0);
  }, [filteredTransactions]);

  const totalPages = useMemo(() => {
    if (pageSize === 'all') return 1;
    return Math.max(1, Math.ceil(filteredTransactions.length / pageSize));
  }, [filteredTransactions.length, pageSize]);

  const displayedTransactions = useMemo(() => {
    if (pageSize === 'all') return filteredTransactions;
    const start = (currentPage - 1) * pageSize;
    return filteredTransactions.slice(start, start + pageSize);
  }, [filteredTransactions, currentPage, pageSize]);

  // دالة طباعة مستند مفرد (فاتورة أو سند قبض أو طلب كاشير أو مرتجع) من داخل كشف الحساب
  const handlePrintDoc = async (t: Transaction) => {
    setPrintingDocId(t.id);
    try {
      if (t.type === 'invoice') {
        showToast('جاري تجهيز الفاتورة للطباعة...', 'info');
        const cleanRef = t.reference?.replace(/^(INV-)/i, '') || '';
        
        let invData: Record<string, unknown> | null = null;
        if (t.docId) {
          const { data, error } = await supabase
            .from('invoices')
            .select(`
              *,
              customers(id, name, phone, address, tax_number),
              warehouses(id, name),
              invoice_items(id, product_id, quantity, unit_price, total, cost, uoms(name), products(name, sku, unit, uom:uoms!base_uom_id(name)))
            `)
            .eq('id', t.docId)
            .maybeSingle();
          if (!error && data) invData = data;
        }

        if (!invData && t.reference) {
          const { data, error } = await supabase
            .from('invoices')
            .select(`
              *,
              customers(id, name, phone, address, tax_number),
              warehouses(id, name),
              invoice_items(id, product_id, quantity, unit_price, total, cost, uoms(name), products(name, sku, unit, uom:uoms!base_uom_id(name)))
            `)
            .or(`invoice_number.eq.${t.reference},invoice_number.ilike.%${cleanRef}%`)
            .limit(1)
            .maybeSingle();
          if (!error && data) invData = data;
        }

        if (invData) {
          const invObj = invData as Record<string, any>;
          const itemsList = (invObj.invoice_items || invObj.items || []) as Array<Record<string, any>>;
          if (!itemsList || itemsList.length === 0) {
            const { data: directItems } = await supabase
              .from('invoice_items')
              .select('id, product_id, quantity, unit_price, total, cost, uoms(name), products(name, sku, unit, uom:uoms!base_uom_id(name))')
              .eq('invoice_id', invObj.id)
              .limit(5000);
            if (directItems && directItems.length > 0) {
              invObj.invoice_items = directItems;
              invObj.items = directItems;
            }
          }
        }

        if (!invData) {
          invData = {
            invoice_number: t.reference,
            invoice_date: t.date,
            total_amount: t.debit,
            subtotal: t.debit,
            paid_amount: 0,
            customers: selectedCustomer,
            invoice_items: [
              {
                productName: t.description || 'مبيعات بضاعة / خدمات',
                quantity: 1,
                unit_price: t.debit,
                total: t.debit
              }
            ]
          };
        }

        setPrintDoc({ type: 'invoice', data: invData });
        setPrintingDocId(null);
        showToast('تم فتح معاينة الفاتورة بنجاح', 'success');
        return;
      }

      if (t.type === 'receipt') {
        showToast('جاري تجهيز سند القبض للطباعة...', 'info');
        let voucherData: Record<string, unknown> | null = null;
        if (t.docId) {
          const { data, error } = await supabase
            .from('receipt_vouchers')
            .select('*, customers(id, name, phone, address)')
            .eq('id', t.docId)
            .maybeSingle();
          if (!error && data) voucherData = data;
        }

        if (!voucherData && t.reference) {
          const cleanRef = t.reference.replace(/^(RV-|CHQ-)/i, '');
          const { data, error } = await supabase
            .from('receipt_vouchers')
            .select('*, customers(id, name, phone, address)')
            .or(`voucher_number.eq.${t.reference},voucher_number.ilike.%${cleanRef}%`)
            .limit(1)
            .maybeSingle();
          if (!error && data) voucherData = data;
        }

        if (!voucherData) {
          voucherData = {
            voucher_number: t.reference,
            receipt_date: t.date,
            amount: t.credit,
            notes: t.description,
            customers: selectedCustomer,
            party_id: selectedCustomerId,
            subType: 'customer',
            payment_method: t.reference?.startsWith('CHQ') ? 'cheque' : 'cash'
          };
        }

        setPrintDoc({ type: 'receipt', data: voucherData });
        setPrintingDocId(null);
        showToast('تم فتح معاينة سند القبض بنجاح', 'success');
        return;
      }

      if (t.type === 'pos_order') {
        showToast('جاري تجهيز طلب الكاشير للطباعة...', 'info');
        let orderData: Record<string, unknown> | null = null;
        if (t.docId) {
          const { data, error } = await supabase
            .from('orders')
            .select('*, order_items(*, products(name, sku, unit))')
            .eq('id', t.docId)
            .maybeSingle();
          if (!error && data) orderData = data;
        }
        if (!orderData && t.reference) {
          const { data, error } = await supabase
            .from('orders')
            .select('*, order_items(*, products(name, sku, unit))')
            .eq('order_number', t.reference)
            .limit(1)
            .maybeSingle();
          if (!error && data) orderData = data;
        }

        const rawOrder = (orderData || {}) as Record<string, unknown>;
        const rawOrderItems = (rawOrder.order_items as Array<Record<string, unknown>>) || [];
        const orderItems = rawOrderItems.map((oi, idx: number) => {
          const prod = oi.products as Record<string, unknown> | undefined;
          return {
            productName: (prod?.name as string) || (oi.product_name as string) || `وجبة / صنف #${idx + 1}`,
            quantity: Number(oi.quantity || 1),
            unit_price: Number(oi.unit_price || 0),
            total: Number(oi.total_price || (Number(oi.quantity || 1) * Number(oi.unit_price || 0)))
          };
        });

        const posInvData = {
          invoice_number: String(rawOrder.order_number || t.reference),
          invoice_date: typeof rawOrder.created_at === 'string' ? rawOrder.created_at.split('T')[0] : t.date,
          total_amount: Number(rawOrder.grand_total || t.debit),
          subtotal: Number(rawOrder.subtotal || t.debit),
          paid_amount: Number(rawOrder.paid_amount || 0),
          customers: selectedCustomer,
          invoice_items: orderItems.length > 0 ? orderItems : [
            {
              productName: t.description || 'طلب نقاط البيع / كاشير',
              quantity: 1,
              unit_price: t.debit,
              total: t.debit
            }
          ]
        };

        setPrintDoc({ type: 'invoice', data: posInvData });
        setPrintingDocId(null);
        showToast('تم فتح معاينة طلب الكاشير بنجاح', 'success');
        return;
      }

      if (t.type === 'return') {
        showToast('جاري تجهيز مرتجع المبيعات للطباعة...', 'info');
        let retData: Record<string, unknown> | null = null;
        if (t.docId) {
          const { data, error } = await supabase
            .from('sales_returns')
            .select('*, customers(id, name, phone, address), sales_return_items(*, products(name))')
            .eq('id', t.docId)
            .maybeSingle();
          if (!error && data) retData = data;
        }
        if (!retData && t.reference) {
          const cleanRef = t.reference.replace(/^SR-/i, '');
          const { data, error } = await supabase
            .from('sales_returns')
            .select('*, customers(id, name, phone, address), sales_return_items(*, products(name))')
            .or(`return_number.eq.${t.reference},return_number.ilike.%${cleanRef}%`)
            .limit(1)
            .maybeSingle();
          if (!error && data) retData = data;
        }
        if (!retData) {
          retData = {
            return_number: t.reference,
            return_date: t.date,
            total_amount: t.credit,
            customers: selectedCustomer,
            notes: t.description,
            sales_return_items: [
              {
                productName: t.description || 'مرتجع مبيعات',
                quantity: 1,
                unit_price: t.credit,
                total: t.credit
              }
            ]
          };
        }
        setPrintDoc({ type: 'return', data: retData });
        setPrintingDocId(null);
        showToast('تم فتح معاينة مرتجع المبيعات بنجاح', 'success');
        return;
      }

      // Default fallback print (credit note or manual journal entry)
      showToast('جاري تجهيز المستند للطباعة...', 'info');
      const fallbackDoc = {
        invoice_number: t.reference,
        invoice_date: t.date,
        total_amount: t.debit || t.credit,
        subtotal: t.debit || t.credit,
        paid_amount: 0,
        customers: selectedCustomer,
        notes: t.description,
        invoice_items: [
          {
            productName: t.description || 'حركة حساب عميل',
            quantity: 1,
            unit_price: t.debit || t.credit,
            total: t.debit || t.credit
          }
        ]
      };
      setPrintDoc({ type: 'invoice', data: fallbackDoc });
      setPrintingDocId(null);
      showToast('تم فتح معاينة المستند بنجاح', 'success');

    } catch (err: unknown) {
      logger.error('Error printing doc in CustomerStatement:', err);
      const errMsg = err instanceof Error ? err.message : String(err);
      showToast('تعذر طباعة المستند: ' + (errMsg || ''), 'error');
      setPrintingDocId(null);
    }
  };

  const handleShareDocWhatsApp = () => {
    if (!printDoc) return;
    const phone = selectedCustomer?.phone || '';
    let msg = '';
    if (printDoc.type === 'invoice') {
      const inv = printDoc.data as any;
      msg = `مرحباً ${selectedCustomer?.name || ''}،
مرفق تفاصيل فاتورة المبيعات من ${settings.companyName}:
رقم الفاتورة: ${inv.invoice_number || '-'}
التاريخ: ${inv.invoice_date || '-'}
المبلغ الإجمالي: ${Number(inv.total_amount || inv.total || 0).toLocaleString()} ${settings.currency}
المدفوع: ${Number(inv.paid_amount || 0).toLocaleString()} ${settings.currency}
المتبقي: ${Math.max(0, Number(inv.total_amount || 0) - Number(inv.paid_amount || 0)).toLocaleString()} ${settings.currency}
شكراً لتعاملكم معنا.`;
    } else if (printDoc.type === 'receipt') {
      const rv = printDoc.data as any;
      msg = `مرحباً ${selectedCustomer?.name || ''}،
مرفق تفاصيل سند القبض من ${settings.companyName}:
رقم السند: ${rv.voucher_number || '-'}
التاريخ: ${rv.receipt_date || rv.date || '-'}
المبلغ المستلم: ${Number(rv.amount || 0).toLocaleString()} ${settings.currency}
طريقة الدفع: ${rv.payment_method === 'cash' ? 'نقداً' : rv.payment_method === 'cheque' ? 'شيك' : 'تحويل بنكي'}
البيان: ${rv.notes || rv.description || 'تحصيل من عميل'}
شكراً لتعاملكم معنا.`;
    } else if (printDoc.type === 'return') {
      const ret = printDoc.data as any;
      msg = `مرحباً ${selectedCustomer?.name || ''}،
مرفق تفاصيل إشعار مرتجع المبيعات من ${settings.companyName}:
رقم الإشعار: ${ret.return_number || '-'}
التاريخ: ${ret.return_date || '-'}
المبلغ: ${Number(ret.total_amount || 0).toLocaleString()} ${settings.currency}
شكراً لتعاملكم معنا.`;
    } else {
      msg = `مرحباً ${selectedCustomer?.name || ''}،
مرفق تفاصيل حركة الحساب من ${settings.companyName}.
شكراً لتعاملكم معنا.`;
    }
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    const url = cleanPhone 
      ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank');
  };

  return (
    <div className="space-y-6 animate-in fade-in">
      {/* فرد طباعة المستندات المستقلة */}
      {printDoc?.type === 'invoice' && (
        <SalesInvoicePrint invoice={printDoc.data} companySettings={settings} />
      )}
      {printDoc?.type === 'receipt' && (
        <ReceiptVoucherPrint voucher={printDoc.data} companySettings={settings} />
      )}
      {printDoc?.type === 'return' && (
        <SalesReturnPrint returnData={printDoc.data} companySettings={settings} />
      )}

      {/* 📱 نافذة معاينة وطباعة المستند للموبايل وسطح المكتب */}
      {printDoc && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 print:hidden animate-in fade-in">
          <div className="bg-white rounded-3xl w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden" dir="rtl">
            {/* Modal Header */}
            <div className="p-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-blue-500/20 text-blue-400 flex items-center justify-center">
                  <FileText size={18} />
                </div>
                <div>
                  <h3 className="font-black text-sm sm:text-base">
                    {printDoc.type === 'invoice' ? 'معاينة فاتورة المبيعات' : printDoc.type === 'receipt' ? 'معاينة سند القبض' : printDoc.type === 'return' ? 'معاينة مرتجع المبيعات' : 'معاينة المستند'}
                  </h3>
                  <p className="text-[10px] text-slate-400 font-mono">
                    {printDoc.type === 'invoice' 
                      ? (printDoc.data as any).invoice_number || '-'
                      : printDoc.type === 'receipt'
                      ? (printDoc.data as any).voucher_number || '-'
                      : printDoc.type === 'return'
                      ? (printDoc.data as any).return_number || '-'
                      : '-'}
                  </p>
                </div>
              </div>
              <button 
                type="button"
                onClick={() => setPrintDoc(null)}
                className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition-colors"
                title="إغلاق"
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-4 sm:p-6 overflow-y-auto flex-1 bg-slate-50 space-y-4">
              {printDoc.type === 'invoice' ? (() => {
                const inv = printDoc.data as any;
                const items = inv.items || inv.invoice_items || [];
                const total = Number(inv.total_amount || inv.total || 0);
                const paid = Number(inv.paid_amount || 0);
                const remaining = Math.max(0, total - paid);

                return (
                  <div className="space-y-4">
                    {/* معلومات أساسية */}
                    <div className="grid grid-cols-2 gap-3 bg-white p-3.5 rounded-2xl border border-slate-200 text-xs">
                      <div>
                        <span className="text-slate-400 font-bold block text-[10px]">العميل:</span>
                        <span className="font-black text-slate-800 text-sm">{selectedCustomer?.name || '-'}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 font-bold block text-[10px]">تاريخ الفاتورة:</span>
                        <span className="font-mono font-bold text-slate-700">{inv.invoice_date || '-'}</span>
                      </div>
                    </div>

                    {/* جدول الأصناف المصغر */}
                    <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                      <div className="p-3 bg-slate-100 border-b border-slate-200 font-black text-xs text-slate-700">
                        بنود الفاتورة ({items.length})
                      </div>
                      <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                        {items.map((rawItem: unknown, i: number) => {
                          const item = rawItem as Record<string, unknown>;
                          const productName = (item.products as Record<string, unknown> | undefined)?.name || item.productName || item.description || `بند #${i + 1}`;
                          const qty = Number(item.quantity || 1);
                          const unitPrice = Number(item.unit_price || item.unitPrice || 0);
                          const itemTotal = Number(item.total || (qty * unitPrice));

                          return (
                            <div key={i} className="p-3 flex justify-between items-center text-xs">
                              <div>
                                <div className="font-bold text-slate-800">{String(productName)}</div>
                                <div className="text-[10px] text-slate-400">
                                  {qty} × {unitPrice.toLocaleString()} {settings.currency}
                                </div>
                              </div>
                              <div className="font-mono font-black text-slate-900" dir="ltr">
                                {itemTotal.toLocaleString()}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* الملخص المالي */}
                    <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 space-y-2">
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-slate-600 font-bold">إجمالي الفاتورة:</span>
                        <span className="font-mono font-black text-blue-700 text-base" dir="ltr">{total.toLocaleString()} {settings.currency}</span>
                      </div>
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-slate-600 font-bold">المسدد فورياً:</span>
                        <span className="font-mono font-black text-emerald-600" dir="ltr">{paid.toLocaleString()} {settings.currency}</span>
                      </div>
                      <div className="flex justify-between items-center text-xs pt-2 border-t border-blue-200/60 font-black">
                        <span className="text-slate-800">المتبقي على الحساب:</span>
                        <span className="font-mono font-black text-red-600" dir="ltr">{remaining.toLocaleString()} {settings.currency}</span>
                      </div>
                    </div>
                  </div>
                );
              })() : printDoc.type === 'receipt' ? (() => {
                const rv = printDoc.data as any;
                const amt = Number(rv.amount || 0);

                return (
                  <div className="space-y-4">
                    <div className="bg-white p-4 rounded-2xl border border-slate-200 text-center space-y-1">
                      <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">المبلغ المقبوض</span>
                      <div className="text-3xl font-black font-mono text-emerald-600" dir="ltr">
                        {amt.toLocaleString()} <span className="text-sm font-normal text-slate-600">{settings.currency}</span>
                      </div>
                    </div>

                    <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-2.5 text-xs">
                      <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                        <span className="text-slate-400 font-bold">رقم السند:</span>
                        <span className="font-mono font-black text-slate-800">{rv.voucher_number || '-'}</span>
                      </div>
                      <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                        <span className="text-slate-400 font-bold">التاريخ:</span>
                        <span className="font-mono font-bold text-slate-700">{rv.receipt_date || rv.date || '-'}</span>
                      </div>
                      <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                        <span className="text-slate-400 font-bold">طريقة القبض:</span>
                        <span className="font-bold text-slate-800">
                          {rv.payment_method === 'cash' ? '💵 نقداً (خزينة)' : rv.payment_method === 'cheque' ? '🏦 شيك بنكي' : '💳 تحويل بنكي'}
                        </span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-slate-400 font-bold">البيان:</span>
                        <span className="font-medium text-slate-800">{rv.notes || rv.description || 'تحصيل من عميل'}</span>
                      </div>
                    </div>
                  </div>
                );
              })() : (() => {
                const doc = printDoc.data as any;
                const amt = Number(doc.total_amount || doc.amount || 0);

                return (
                  <div className="space-y-4">
                    <div className="bg-white p-4 rounded-2xl border border-slate-200 text-center space-y-1">
                      <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">قيمة المستند</span>
                      <div className="text-3xl font-black font-mono text-amber-600" dir="ltr">
                        {amt.toLocaleString()} <span className="text-sm font-normal text-slate-600">{settings.currency}</span>
                      </div>
                    </div>

                    <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-2.5 text-xs">
                      <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                        <span className="text-slate-400 font-bold">رقم المستند:</span>
                        <span className="font-mono font-black text-slate-800">{doc.return_number || doc.invoice_number || '-'}</span>
                      </div>
                      <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                        <span className="text-slate-400 font-bold">التاريخ:</span>
                        <span className="font-mono font-bold text-slate-700">{doc.return_date || doc.invoice_date || '-'}</span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-slate-400 font-bold">البيان:</span>
                        <span className="font-medium text-slate-800">{doc.notes || doc.description || '-'}</span>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Modal Footer */}
            <div className="p-4 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setPrintDoc(null)}
                className="px-4 py-2 border border-slate-300 rounded-xl text-slate-700 hover:bg-slate-100 text-xs font-bold transition-all cursor-pointer"
              >
                إغلاق
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleShareDocWhatsApp}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all active:scale-95 cursor-pointer"
                >
                  <MessageCircle size={15} />
                  <span>مشاركة واتساب</span>
                </button>

                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all active:scale-95 cursor-pointer"
                >
                  <Printer size={15} />
                  <span>طباعة / PDF</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <div className="flex justify-between items-center print:hidden">
          <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
          <FileText className="text-blue-600" /> كشف حساب عميل
          </h2>
          <div className="flex gap-2">
            <button onClick={handleWhatsApp} disabled={!selectedCustomerId} className="bg-emerald-500 text-white px-4 py-2 rounded-lg flex items-center gap-2 shadow-sm hover:bg-emerald-600 disabled:opacity-50">
                <MessageCircle size={18}/> واتساب
            </button>
            <button onClick={handleExportExcel} disabled={!selectedCustomerId} className="bg-emerald-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 shadow-sm hover:bg-emerald-700 disabled:opacity-50">
                <Download size={18}/> تصدير Excel
            </button>
            <button onClick={() => window.print()} className="bg-slate-800 text-white px-4 py-2 rounded-lg flex items-center gap-2 shadow-sm hover:bg-slate-700">
                <Printer size={18}/> طباعة
            </button>
          </div>
      </div>

      <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200 print:hidden grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-bold text-slate-400 mb-1 uppercase">العميل</label>
            <div className="relative">
                <select value={selectedCustomerId} onChange={e => setSelectedCustomerId(e.target.value)} className="w-full border rounded-lg p-2.5 font-bold bg-slate-50 outline-none focus:border-blue-500 transition-all appearance-none">
                    <option value="">-- اختر العميل --</option>
                    {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <Search className="absolute left-3 top-3 text-slate-400" size={18} />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-400 mb-1 uppercase">من تاريخ</label>
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="w-full border rounded-lg p-2 bg-slate-50" />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-400 mb-1 uppercase">إلى تاريخ</label>
            <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="w-full border rounded-lg p-2 bg-slate-50" />
          </div>
          <div className="md:col-span-3 flex items-center gap-2 mt-2 pt-4 border-t border-slate-100">
            <input 
              type="checkbox" 
              id="unpostedFilter" 
              checked={showUnpostedOnly} 
              onChange={e => setShowUnpostedOnly(e.target.checked)} 
              className="w-4 h-4 text-blue-600 rounded focus:ring-blue-500 cursor-pointer"
            />
            <label htmlFor="unpostedFilter" className="text-sm font-bold text-slate-700 cursor-pointer select-none">
              إظهار فقط الحركات التي ليس لها قيد يومية (وضع المراجعة والتدقيق)
            </label>
          </div>
      </div>

      {unpostedCount > 0 && (
          <div className="bg-red-50 border-2 border-red-200 p-4 rounded-xl flex items-center justify-between animate-bounce print:hidden">
              <div className="flex items-center gap-4">
                  <div className="bg-red-100 p-2 rounded-lg">
                      <ShieldAlert className="text-red-600" size={24} />
                  </div>
                  <div>
                      <h4 className="font-black text-red-900 text-sm">تنبيه عدم تطابق محاسبي!</h4>
                      <p className="text-red-700 text-xs font-bold">يوجد عدد ({unpostedCount}) مستندات في كشف الحساب لم يتم إنشاء قيود يومية لها. هذا سيجعل رصيد دفتر الأستاذ غير مطابق لرصيد العميل.</p>
                  </div>
              </div>
              <button 
                onClick={handleFixAll}
                disabled={loading}
                className="bg-red-600 text-white px-6 py-2 rounded-lg font-black text-sm hover:bg-red-700 transition-all shadow-md flex items-center gap-2 shrink-0"
              >
                {loading ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
                إصلاح الكل الآن
              </button>
          </div>
      )}

      {selectedCustomerId && (
          <div id="printable-statement" className={`bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden p-8 animate-in fade-in print:break-after-page ${printDoc ? 'print:hidden' : ''}`}>

              <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 border-b pb-6 gap-4">
                  <div>
                      <h1 className="text-2xl font-bold text-slate-900">{settings.companyName}</h1>
                      <p className="text-slate-500 font-bold mt-1">كشف حساب العميل: {selectedCustomer?.name}</p>
                      {selectedCustomer?.phone && <p className="text-xs text-slate-400">هاتف: {selectedCustomer.phone}</p>}
                      <p className="text-xs text-slate-400 mt-0.5">الفترة: من {startDate} إلى {endDate}</p>
                  </div>

                  {/* 🌟 بطاقات الإجماليات الملخصة في أعلى الكشف: إجمالي المدين وإجمالي الدائن بجوار الرصيد */}
                  <div className="flex items-center gap-3 flex-wrap">
                      <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 px-4 py-2 rounded-xl text-center">
                        <span className="text-[10px] font-bold block uppercase tracking-wider">إجمالي المدين (فاتورة)</span>
                        <span className="text-lg font-black font-mono" dir="ltr">{totalDebit.toLocaleString()}</span>
                      </div>
                      <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-2 rounded-xl text-center">
                        <span className="text-[10px] font-bold block uppercase tracking-wider">إجمالي الدائن (سداد)</span>
                        <span className="text-lg font-black font-mono" dir="ltr">{totalCredit.toLocaleString()}</span>
                      </div>
                      <div className="bg-blue-600 text-white px-5 py-2.5 rounded-xl text-center shadow-md">
                        <span className="text-[10px] text-blue-100 font-bold block uppercase tracking-wider">الرصيد الحالي المستحق</span>
                        <span className="text-xl font-black font-mono" dir="ltr">{closingBalance.toLocaleString()} {settings.currency}</span>
                      </div>
                  </div>
              </div>

              {loading ? (
                  <div className="py-12 text-center"><Loader2 className="animate-spin mx-auto text-blue-600" size={32} /></div>
              ) : (
                <>
                  {/* 📱 عرض البطاقات المتجاوبة لشاشات الموبايل (Mobile Cards View) */}
                  <div className="md:hidden space-y-3 print:hidden">
                    {/* بطاقة الرصيد الافتتاحي */}
                    <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 flex justify-between items-center text-xs">
                      <span className="font-bold text-slate-600">رصيد افتتاحي (ما قبل الفترة)</span>
                      <span className="font-mono font-black text-slate-900" dir="ltr">{openingBalance.toLocaleString()} {settings.currency}</span>
                    </div>

                    {displayedTransactions.map((t, idx) => {
                      const isInvoice = t.type === 'invoice';
                      const isReceipt = t.type === 'receipt';
                      const isReturn = t.type === 'return';
                      const isPos = t.type === 'pos_order';
                      const badgeColor = isInvoice ? 'bg-blue-100 text-blue-800' : isReceipt ? 'bg-emerald-100 text-emerald-800' : isReturn ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-800';
                      const badgeLabel = isInvoice ? 'فاتورة مبيعات' : isReceipt ? 'سند قبض' : isReturn ? 'مرتجع مبيعات' : isPos ? 'طلب كاشير' : 'حركة';

                      return (
                        <div key={t.id || idx} className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className={`text-[10px] font-black px-2 py-0.5 rounded-lg ${badgeColor}`}>
                                {badgeLabel}
                              </span>
                              <span className="font-mono font-bold text-xs text-blue-600">
                                {t.reference?.startsWith('OP-CUST-') ? 'رصيد افتتاحي' : t.reference?.replace(/^(CHQ-|RV-|INV-|SR-|OB-|OP-CUST-|OP-)/, '')}
                              </span>
                            </div>
                            <span className="text-[11px] text-slate-400 font-bold">{t.date}</span>
                          </div>

                          {t.description && (
                            <p className="text-xs text-slate-700 font-medium whitespace-pre-line leading-relaxed">
                              {t.description}
                            </p>
                          )}

                          <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2.5 rounded-xl text-xs">
                            <div>
                              <span className="text-[10px] text-slate-400 font-bold block">مدين (فاتورة):</span>
                              <span className={`font-mono font-black ${t.debit > 0 ? 'text-emerald-600' : 'text-slate-400'}`}>
                                {t.debit > 0 ? t.debit.toLocaleString() : '-'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-400 font-bold block">دائن (سداد):</span>
                              <span className={`font-mono font-black ${t.credit > 0 ? 'text-red-600' : 'text-slate-400'}`}>
                                {t.credit > 0 ? t.credit.toLocaleString() : '-'}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-1 border-t border-slate-100">
                            <div>
                              <span className="text-[10px] text-slate-400 font-bold block">الرصيد بعد الحركة:</span>
                              <span className="font-mono font-black text-slate-900 text-sm" dir="ltr">
                                {t.balance.toLocaleString()} {settings.currency}
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={() => handlePrintDoc(t)}
                              disabled={printingDocId === t.id}
                              className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 rounded-xl text-xs font-bold transition-all border border-slate-200 active:scale-95 cursor-pointer"
                            >
                              {printingDocId === t.id ? (
                                <Loader2 size={14} className="animate-spin text-blue-600" />
                              ) : (
                                <Printer size={14} />
                              )}
                              <span>معاينة المستند</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}

                    {displayedTransactions.length === 0 && (
                      <div className="p-8 text-center text-slate-400 bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-xs">
                        لا توجد حركات خلال هذه الفترة
                      </div>
                    )}

                    {/* 📱 بطاقة ملخص الحركات لشاشات الموبايل */}
                    {filteredTransactions.length > 0 && (
                      <div className="bg-slate-100 border border-slate-300 rounded-2xl p-4 space-y-2 text-xs">
                        <div className="font-black text-slate-800 pb-1 border-b border-slate-200">
                          إجمالي حركات الفترة ({filteredTransactions.length} حركة)
                        </div>
                        <div className="flex justify-between items-center text-xs">
                          <span className="text-slate-600 font-bold">إجمالي المدين (فاتورة):</span>
                          <span className="font-mono font-black text-emerald-600 text-sm" dir="ltr">{totalDebit.toLocaleString()} {settings.currency}</span>
                        </div>
                        <div className="flex justify-between items-center text-xs">
                          <span className="text-slate-600 font-bold">إجمالي الدائن (سداد):</span>
                          <span className="font-mono font-black text-red-600 text-sm" dir="ltr">{totalCredit.toLocaleString()} {settings.currency}</span>
                        </div>
                        <div className="flex justify-between items-center text-xs pt-2 border-t border-slate-200 font-black">
                          <span className="text-slate-800">الرصيد الختامي المستحق:</span>
                          <span className="font-mono font-black text-blue-600 text-sm" dir="ltr">{closingBalance.toLocaleString()} {settings.currency}</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* 🖥️ جدول العرض المكتبي والطباعة الورقية */}
                  <div className="hidden md:block overflow-x-auto print:block">
                  <table className="w-full text-right text-sm">
                      <thead className="bg-slate-100 border-y border-slate-200 text-slate-500 font-black uppercase">
                          <tr>
                              <th className="p-4">التاريخ</th>
                              <th className="p-4">المستند</th>
                              <th className="p-4">البيان</th>
                              <th className="p-4 text-center">مدين (فاتورة)</th>
                              <th className="p-4 text-center">دائن (سداد)</th>
                              <th className="p-4 text-center">الرصيد</th>
                              <th className="p-4 text-center print:hidden w-16">طباعة</th>
                          </tr>
                      </thead>
                        {/* 🖥️ جدول العرض التفاعلي على الشاشة (يدعم ترقيم الصفحات وسرعة التصفح) */}
                        <tbody className="divide-y divide-slate-100 print:hidden">
                            <tr className="bg-slate-50 font-bold text-slate-500">
                                <td colSpan={5} className="p-4">رصيد افتتاحي (ما قبل الفترة)</td>
                                <td className="p-4 text-center font-mono" dir="ltr">{openingBalance.toLocaleString()}</td>
                                <td className="p-4 print:hidden"></td>
                            </tr>
                            {displayedTransactions.map((t, idx) => (
                                <tr key={t.id || idx} className="hover:bg-slate-50 transition-colors">
                                    <td className="p-4 text-slate-500 whitespace-nowrap">{t.date}</td>
                                    <td className="p-4 font-mono font-bold text-blue-600 flex items-center gap-2">
                                        {/* إخفاء البادئات عند العرض فقط ليكون المظهر أنيقاً وموحداً */}
                                        {t.reference.startsWith('OP-CUST-') ? 'رصيد افتتاحي' : t.reference.replace(/^(CHQ-|RV-|INV-|SR-|OB-|OP-CUST-|OP-)/, '')}
                                        {!t.isPosted && t.type !== 'pos_order' && (
                                            <span title="هذا المستند ليس له قيد يومية!"><AlertTriangle size={14} className="text-red-500" /></span>
                                        )}
                                        {t.type === 'pos_order' && !t.isPosted && (
                                            <span className="text-[10px] bg-amber-50 text-amber-600 px-2 py-0.5 rounded border border-amber-200 font-bold">
                                                بانتظار إغلاق الوردية
                                            </span>
                                        )}
                                    </td>
                                    <td className="p-4 text-slate-700">{t.description}</td>
                                    <td className="p-4 text-center font-bold text-emerald-600">{t.debit > 0 ? t.debit.toLocaleString() : '-'}</td>
                                    <td className="p-4 text-center font-bold text-red-600">{t.credit > 0 ? t.credit.toLocaleString() : '-'}</td>
                                    <td className="p-4 text-center font-mono font-black bg-slate-50/50" dir="ltr">{t.balance.toLocaleString()}</td>
                                    <td className="p-4 text-center print:hidden">
                                        <button
                                          type="button"
                                          onClick={() => handlePrintDoc(t)}
                                          disabled={printingDocId === t.id}
                                          className="p-1.5 text-slate-400 hover:text-blue-700 hover:bg-blue-50 rounded-lg border border-slate-200 transition-all shadow-sm hover:scale-105 active:scale-95 cursor-pointer"
                                          title={`طباعة ${t.type === 'invoice' ? 'فاتورة المبيعات' : t.type === 'receipt' ? 'سند القبض' : t.type === 'return' ? 'مرتجع المبيعات' : t.type === 'pos_order' ? 'طلب الكاشير' : 'المستند'}`}
                                        >
                                          {printingDocId === t.id ? (
                                            <Loader2 size={15} className="animate-spin text-blue-600" />
                                          ) : (
                                            <Printer size={15} />
                                          )}
                                        </button>
                                    </td>
                                </tr>
                            ))}
                            {displayedTransactions.length === 0 && (
                                <tr><td colSpan={7} className="p-8 text-center text-slate-400">لا توجد حركات خلال هذه الفترة</td></tr>
                            )}
                        </tbody>

                        {/* 🖨️ جدول الطباعة الشامل (يظهر فقط عند أمر الطباعة لطباعة 100% من الحركات) */}
                        <tbody className="divide-y divide-slate-100 hidden print:table-row-group">
                            <tr className="bg-slate-50 font-bold text-slate-500">
                                <td colSpan={5} className="p-4">رصيد افتتاحي (ما قبل الفترة)</td>
                                <td className="p-4 text-center font-mono" dir="ltr">{openingBalance.toLocaleString()}</td>
                            </tr>
                            {filteredTransactions.map((t, idx) => (
                                <tr key={t.id || idx}>
                                    <td className="p-4 text-slate-500 whitespace-nowrap">{t.date}</td>
                                    <td className="p-4 font-mono font-bold text-blue-600">
                                        {t.reference.startsWith('OP-CUST-') ? 'رصيد افتتاحي' : t.reference.replace(/^(CHQ-|RV-|INV-|SR-|OB-|OP-CUST-|OP-)/, '')}
                                    </td>
                                    <td className="p-4 text-slate-700">{t.description}</td>
                                    <td className="p-4 text-center font-bold text-emerald-600">{t.debit > 0 ? t.debit.toLocaleString() : '-'}</td>
                                    <td className="p-4 text-center font-bold text-red-600">{t.credit > 0 ? t.credit.toLocaleString() : '-'}</td>
                                    <td className="p-4 text-center font-mono font-black" dir="ltr">{t.balance.toLocaleString()}</td>
                                </tr>
                            ))}
                        </tbody>

                        {/* 🌟 خانة جمع المدين وخانة جمع الدائن في نهاية الكشف (تظهر في الشاشة والطباعة) */}
                        <tfoot className="border-t-2 border-slate-300 font-bold bg-slate-100/90 text-sm">
                          <tr className="border-b border-slate-200">
                            <td colSpan={3} className="p-4 text-slate-900 font-black">
                              إجمالي حركات الفترة ({filteredTransactions.length} حركة)
                            </td>
                            <td className="p-4 text-center font-black text-emerald-600 bg-emerald-50/70 font-mono text-base" dir="ltr">
                              {totalDebit.toLocaleString()}
                            </td>
                            <td className="p-4 text-center font-black text-red-600 bg-red-50/70 font-mono text-base" dir="ltr">
                              {totalCredit.toLocaleString()}
                            </td>
                            <td className="p-4 text-center font-mono font-black text-slate-900 bg-slate-200/80 text-base" dir="ltr">
                              {closingBalance.toLocaleString()}
                            </td>
                            <td className="p-4 print:hidden"></td>
                          </tr>
                        </tfoot>
                    </table>
                  </div>

                    {/* 📄 شريط ترقيم صفحات كشف الحساب وتحديد عدد الحركات */}
                    {filteredTransactions.length > 0 && (
                      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 mt-6 pt-4 border-t border-slate-200 text-xs text-slate-600 font-bold print:hidden">
                        <div className="flex items-center gap-3">
                          <span>عرض</span>
                          <select
                            value={pageSize}
                            onChange={(e) => {
                              const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
                              setPageSize(val);
                              setCurrentPage(1);
                            }}
                            className="bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1 text-slate-800 font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                          >
                            <option value={25}>25 حركة</option>
                            <option value={50}>50 حركة</option>
                            <option value={100}>100 حركة</option>
                            <option value="all">عرض الكل ({filteredTransactions.length})</option>
                          </select>
                          <span>
                            | حركة {pageSize === 'all' ? 1 : (currentPage - 1) * pageSize + 1} إلى {pageSize === 'all' ? filteredTransactions.length : Math.min(currentPage * pageSize, filteredTransactions.length)} من أصل {filteredTransactions.length}
                          </span>
                        </div>

                        {pageSize !== 'all' && totalPages > 1 && (
                          <div className="flex items-center gap-1.5" dir="ltr">
                            <button
                              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                              disabled={currentPage === 1}
                              className="px-2.5 py-1 rounded-lg border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                            >
                              <ChevronLeft size={14} />
                              <span>السابق</span>
                            </button>
                            <span className="px-3 py-1 bg-blue-50 text-blue-700 border border-blue-200 rounded-lg font-black font-mono">
                              {currentPage} / {totalPages}
                            </span>
                            <button
                              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                              disabled={currentPage === totalPages}
                              className="px-2.5 py-1 rounded-lg border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                            >
                              <span>التالي</span>
                              <ChevronRight size={14} />
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                </>
              )}
              
              <div className="hidden print:block mt-20 pt-8 border-t border-slate-100 text-center text-slate-400 text-xs font-bold">
                {settings.footerText} | طُبع في {new Date().toLocaleString('ar-EG')}
              </div>
          </div>
      )}
    </div>
  );
};

export default CustomerStatement;
