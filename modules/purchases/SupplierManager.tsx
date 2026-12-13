import { logger } from '../../utils/logger';
import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../../supabaseClient';
import { useAccounting } from '../../context/AccountingContext';
import { useToast } from '../../context/ToastContext';
import { useQueryClient } from '@tanstack/react-query';
// xlsx loaded dynamically on demand
import { safeJsonToSheet } from '../../utils/excelSanitizer';
import { Truck, Plus, Search, Edit2, Trash2, X, Phone, Mail, Loader2, Upload, Download, RefreshCw, Scale, FileSpreadsheet, ArrowUp, ArrowDown, Printer, ChevronRight, ChevronLeft, ShieldAlert } from 'lucide-react'; // Removed z import
import { createSupplierSchema, updateSupplierSchema } from '../../utils/validationSchemas';
import { useNavigate } from 'react-router-dom';
import { SubledgerRegistry } from '../../services/subledgerRegistry';
import { fetchAllSupplierBalances, fetchCompleteDataset } from '../../services/balanceService';
import { getActiveOrgIdSync, resolveActiveOrgId } from '../../services/tenantContext';


type Supplier = {
  id: string;
  name: string;
  code?: string;
  phone: string;
  email: string;
  tax_number: string;
  address: string;
  credit_limit?: number;
  opening_balance?: number;
  balance?: number; // Added for sorting and display
};

const SupplierManager = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { addSupplier, updateSupplier, deleteSupplier, can, currentUser, suppliers: contextSuppliers, addEntry, accounts, getSystemAccount, addOpeningBalanceTransaction } = useAccounting();
  const { showToast } = useToast();
  
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchTerm), 500);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const [serverSuppliers, setServerSuppliers] = useState<Supplier[]>([]);
  const [isServerLoading, setIsServerLoading] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [totalRecords, setTotalRecords] = useState(0);

  // إعادة ضبط الصفحة عند تغيير البحث
  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch]);

  useEffect(() => {
    if (currentUser?.role === 'demo') return;
    
    const fetchSuppliers = async () => {
        setIsServerLoading(true);
        const userOrgId = getActiveOrgIdSync((currentUser as any)?.organization_id) || await resolveActiveOrgId((currentUser as any)?.organization_id);

        if (!userOrgId) {
            setIsServerLoading(false);
            return;
        }

        try {
            // 🚀 محرك الأرصدة السيرفري الفوري مع الترقيم والبحث المقيد (Server-Side Pagination)
            const { data: serverStats, error: rpcError } = await (supabase.rpc as any)('get_all_supplier_balances_fast', {
                p_org_id: userOrgId,
                p_search: debouncedSearch ? debouncedSearch.trim() : null,
                p_limit: pageSize,
                p_offset: (currentPage - 1) * pageSize
            });

            if (!rpcError && serverStats && Array.isArray(serverStats)) {
                const list: Supplier[] = [];
                const statsMap: Record<string, any> = {};
                let count = 0;

                serverStats.forEach((row: Record<string, any>) => {
                    count = Number(row.total_count || 0);
                    list.push({
                        id: row.supplier_id,
                        name: row.supplier_name,
                        phone: row.phone || '',
                        email: '',
                        tax_number: row.tax_number || '',
                        address: '',
                        credit_limit: 0,
                        opening_balance: Number(row.opening_balance || 0),
                        balance: Number(row.balance ?? row.final_balance ?? 0)
                    });
                    statsMap[row.supplier_id] = {
                        balance: Number(row.balance ?? row.final_balance ?? 0),
                        totalPurchases: Number(row.total_purchases ?? row.total_invoices ?? 0),
                        lastInvoice: row.last_invoice || null
                    };
                });

                setTotalRecords(count);
                setServerSuppliers(list);
                setStats(statsMap);
                setIsServerLoading(false);
                return;
            }
        } catch (err) {
            logger.warn('get_all_supplier_balances_fast fallback:', err);
        }

        // مسار بديل بالترقيم الصفحي المقيد
        let query = supabase.from('suppliers')
            .select('*', { count: 'exact' })
            .is('deleted_at', null)
            .eq('organization_id', userOrgId);

        if (debouncedSearch) {
            query = query.or(`name.ilike.%${debouncedSearch}%,tax_number.ilike.%${debouncedSearch}%`);
        }

        const { data, count, error } = await query
            .order('name', { ascending: true })
            .range((currentPage - 1) * pageSize, currentPage * pageSize - 1);

        if (error) {
            showToast('فشل جلب الموردين', 'error');
        } else {
            setServerSuppliers((data || []) as Supplier[]);
            setTotalRecords(count || 0);
        }
        setIsServerLoading(false);
    };

    fetchSuppliers();
  }, [debouncedSearch, currentPage, pageSize, currentUser]);

  const suppliers = (currentUser?.role === 'demo' ? contextSuppliers : serverSuppliers) as Supplier[];
  const isLoading = currentUser?.role === 'demo' ? false : isServerLoading;

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState<Partial<Supplier>>({});
  const [isImporting, setIsImporting] = useState(false);
  const [stats, setStats] = useState<Record<string, { balance: number, totalPurchases: number, lastInvoice: string | null }>>({});
  const [statsLoading, setStatsLoading] = useState(false);
  const [sortConfig, setSortConfig] = useState<{ key: string; direction: 'asc' | 'desc' }>({ key: 'balance', direction: 'desc' });

  useEffect(() => {
    if (suppliers.length > 0) {
        fetchStats();
    }
  }, [suppliers]);

  const fetchStats = async () => {
    if (currentUser?.role === 'demo') {
        setStats({
            'demo-s1': { balance: 12000, totalPurchases: 25000, lastInvoice: '2024-07-20' },
            'demo-s2': { balance: 0, totalPurchases: 18000, lastInvoice: '2024-07-22' },
        });
        return;
    }
    
    setStatsLoading(true);
    try {
        const userOrgId = getActiveOrgIdSync((currentUser as any)?.organization_id) || await resolveActiveOrgId((currentUser as any)?.organization_id);

        if (!userOrgId) throw new Error('Org ID missing');

        // 🚀 محاولة جلب إحصائيات وأرصدة الموردين مجمعة من السيرفر فورياً بأعلى أداء (Database RPC)
        try {
          const { data: serverStats, error: rpcError } = await (supabase.rpc as any)('get_all_supplier_balances_fast', {
            p_org_id: userOrgId,
            p_search: null,
            p_limit: pageSize,
            p_offset: (currentPage - 1) * pageSize
          });

          if (!rpcError && serverStats && Array.isArray(serverStats)) {
            const statsMap: Record<string, any> = {};
            serverStats.forEach((row: Record<string, any>) => {
              statsMap[row.supplier_id] = {
                balance: Number(row.balance ?? row.final_balance ?? 0),
                totalPurchases: Number(row.total_purchases ?? row.total_invoices ?? 0),
                lastInvoice: row.last_invoice || null
              };
            });
            suppliers.forEach(s => {
              if (!statsMap[s.id]) {
                statsMap[s.id] = {
                  balance: Number(s.opening_balance || 0),
                  totalPurchases: 0,
                  lastInvoice: null
                };
              }
            });
            setStats(statsMap);
            setStatsLoading(false);
            return;
          }
        } catch (rpcErr) {
          if (import.meta.env.DEV) logger.warn('Fast RPC get_all_supplier_balances_fast not active, falling back:', rpcErr);
        }

        // احتياطي في حال عدم توفر الدالة: استخدام fetchAllSupplierBalances
        const canonicalBalances = await fetchAllSupplierBalances(userOrgId).catch(() => new Map<string, number>());

        // ⚖️ جلب حساب الموردين لهذه المنظمة (كود 201 في دليل الحسابات القياسي لـ TriPro-ERP)
        let supplierAccId = getSystemAccount('SUPPLIERS')?.id;
        if (!supplierAccId) {
          const { data: supplierAccounts } = await supabase
            .from('accounts')
            .select('id, code, name')
            .eq('organization_id', userOrgId)
            .or('code.ilike.201%,code.ilike.2101%,code.ilike.2201%,code.eq.2111,name.ilike.%الموردين%,name.ilike.%موردين%')
            .not('code', 'in', '("211","2110","21101")')
            .not('name', 'ilike', '%قروض%')
            .limit(1);
          supplierAccId = supplierAccounts?.[0]?.id || null;
        }

        // جلب المديولات المسموحة للمنظمة من جدول organizations
        const { data: orgData } = await supabase
          .from('organizations')
          .select('allowed_modules')
          .eq('id', userOrgId)
          .maybeSingle();
        const allowedModules: string[] | undefined = orgData?.allowed_modules || undefined;

        // 1) جلب مستندات الموردين ومقاولي الباطن من مجمع الأستاذ المساعد (Subledger Registry)
        const modularSupplierDocs = await SubledgerRegistry.fetchSupplierDocs(userOrgId, allowedModules);

        // 2) جلب كافة المستندات المرتبطة بالموردين
        const [
          invData, payData, retData, dnData, chqData, subBillingsData, contractsData, subsData, rebatesData, manualEntriesData
        ] = await Promise.all([
          fetchCompleteDataset<any>(async (from, to) => supabase.from('purchase_invoices').select('id, supplier_id, total_amount, invoice_date, invoice_number, related_journal_entry_id').eq('organization_id', userOrgId).neq('status', 'draft').range(from, to)),
          fetchCompleteDataset<any>(async (from, to) => supabase.from('payment_vouchers').select('id, supplier_id, amount, notes, voucher_number, related_journal_entry_id').eq('organization_id', userOrgId).not('supplier_id', 'is', null).range(from, to)),
          fetchCompleteDataset<any>(async (from, to) => supabase.from('purchase_returns').select('id, supplier_id, total_amount, related_journal_entry_id').eq('organization_id', userOrgId).neq('status', 'draft').range(from, to)),
          fetchCompleteDataset<any>(async (from, to) => supabase.from('debit_notes').select('id, supplier_id, total_amount, related_journal_entry_id').eq('organization_id', userOrgId).eq('status', 'posted').range(from, to)),
          fetchCompleteDataset<any>(async (from, to) => supabase.from('cheques').select('id, party_id, amount, related_journal_entry_id').eq('organization_id', userOrgId).eq('type', 'outgoing').neq('status', 'rejected').range(from, to)),
          fetchCompleteDataset<any>(async (from, to) => supabase.from('subcontractor_billings').select('id, contract_id, net_amount, billing_date, billing_number, related_journal_entry_id').eq('organization_id', userOrgId).neq('status', 'draft').range(from, to)),
          fetchCompleteDataset<any>(async (from, to) => supabase.from('subcontractor_contracts').select('id, subcontractor_id').eq('organization_id', userOrgId).range(from, to)),
          fetchCompleteDataset<any>(async (from, to) => supabase.from('subcontractors').select('id, name').eq('organization_id', userOrgId).range(from, to)),
          fetchCompleteDataset<any>(async (from, to) => supabase.from('vendor_rebate_settlements').select('vendor_id, total_claim_amount').eq('organization_id', userOrgId).in('status', ['APPROVED', 'SETTLED']).range(from, to)),
          fetchCompleteDataset<any>(async (from, to) => supabase.from('journal_entries').select('id, transaction_date, description, reference, status, related_document_id, related_document_type').eq('organization_id', userOrgId).eq('status', 'posted').range(from, to))
        ]);

        const invRes = { data: invData };
        const payRes = { data: payData };
        const retRes = { data: retData };
        const dnRes = { data: dnData };
        const chqRes = { data: chqData };
        const subBillingsRes = { data: subBillingsData };
        const contractsRes = { data: contractsData };
        const subsRes = { data: subsData };
        const rebatesRes = { data: rebatesData };
        const manualEntriesRes = { data: manualEntriesData };

        const allEntryIds = new Set<string>();
        const entryToSupplier: Record<string, string> = {};

        invRes.data?.forEach(i => { if (i.related_journal_entry_id && i.supplier_id) { allEntryIds.add(i.related_journal_entry_id); entryToSupplier[i.related_journal_entry_id] = i.supplier_id; } });
        payRes.data?.forEach(p => { if (p.related_journal_entry_id && p.supplier_id) { allEntryIds.add(p.related_journal_entry_id); entryToSupplier[p.related_journal_entry_id] = p.supplier_id; } });
        retRes.data?.forEach(r => { if (r.related_journal_entry_id && r.supplier_id) { allEntryIds.add(r.related_journal_entry_id); entryToSupplier[r.related_journal_entry_id] = r.supplier_id; } });
        dnRes.data?.forEach(d => { if (d.related_journal_entry_id && d.supplier_id) { allEntryIds.add(d.related_journal_entry_id); entryToSupplier[d.related_journal_entry_id] = d.supplier_id; } });
        chqRes.data?.forEach(c => { if (c.related_journal_entry_id && c.party_id) { allEntryIds.add(c.related_journal_entry_id); entryToSupplier[c.related_journal_entry_id] = c.party_id; } });

        // ربط مستخلصات مقاولي الباطن
        const subContractMap = new Map<string, string>();
        contractsRes.data?.forEach(c => subContractMap.set(c.id, c.subcontractor_id));

        const subToSupplierMap = new Map<string, string>();
        subsRes.data?.forEach(sub => {
            const subName = (sub.name || '').trim().toLowerCase();
            const matchedSupp = suppliers.find(s => {
                const sName = (s.name || '').trim().toLowerCase();
                return sName && (sName === subName || sName.includes(subName) || subName.includes(sName));
            });
            if (matchedSupp) subToSupplierMap.set(sub.id, matchedSupp.id);
        });

        subBillingsRes.data?.forEach(sb => {
            const subId = subContractMap.get(sb.contract_id);
            if (subId && sb.related_journal_entry_id) {
                const suppId = subToSupplierMap.get(subId);
                if (suppId) {
                    allEntryIds.add(sb.related_journal_entry_id);
                    entryToSupplier[sb.related_journal_entry_id] = suppId;
                }
            }
        });

        // ربط مستندات مديولات الأستاذ المساعد
        modularSupplierDocs?.forEach(doc => {
            let sId = doc.supplierId;
            if (!sId && doc.supplierName) {
                const docName = doc.supplierName.trim().toLowerCase();
                const matched = suppliers.find(s => (s.name || '').trim().toLowerCase() === docName);
                if (matched) sId = matched.id;
            }
            if (doc.journalEntryId && sId) {
                allEntryIds.add(doc.journalEntryId);
                entryToSupplier[doc.journalEntryId] = sId;
            }
        });

        // ربط القيود اليدوية بالموردين (بالمعرف أو بالاسم في البيان أو بالمرجع)
        manualEntriesRes.data?.forEach((je: Record<string, any>) => {
            const desc = (je.description || '').toLowerCase();
            const ref = (je.reference || '').toLowerCase();
            const docId = je.related_document_id;
            suppliers.forEach(s => {
                const sName = (s.name || '').trim().toLowerCase();
                const isMatch = (docId && docId === s.id) ||
                                (sName && desc.includes(sName)) ||
                                (ref && ref.includes(s.id.toLowerCase()));
                if (isMatch) {
                    allEntryIds.add(je.id);
                    entryToSupplier[je.id] = s.id;
                }
            });
        });

        // ربط احتياطي لفواتير وسندات بالمرجع (reference)
        const invNumberToSupp: Record<string, string> = {};
        invRes.data?.forEach(i => { if (i.invoice_number) invNumberToSupp[i.invoice_number] = i.supplier_id; });
        const pvNumberToSupp: Record<string, string> = {};
        payRes.data?.forEach(p => { if (p.voucher_number) pvNumberToSupp[p.voucher_number] = p.supplier_id; });

        manualEntriesRes.data?.forEach((je: Record<string, any>) => {
            if (je.reference) {
                const matchedInvSupp = invNumberToSupp[je.reference];
                if (matchedInvSupp) {
                    allEntryIds.add(je.id);
                    entryToSupplier[je.id] = matchedInvSupp;
                }
                const matchedPvSupp = pvNumberToSupp[je.reference];
                if (matchedPvSupp) {
                    allEntryIds.add(je.id);
                    entryToSupplier[je.id] = matchedPvSupp;
                }
            }
        });

        const suppliersWithOpeningEntry = new Set<string>();
        manualEntriesRes.data?.forEach((je: Record<string, any>) => {
            const desc = (je.description || '').toLowerCase();
            const ref = (je.reference || '').toLowerCase();
            const isOpening = je.related_document_type === 'opening_balance' || ref.startsWith('op-supp-') || ref.startsWith('ob-') || desc.includes('رصيد افتتاحي');
            if (isOpening) {
                suppliers.forEach(s => {
                    const sName = (s.name || '').trim().toLowerCase();
                    if ((sName && desc.includes(sName)) || ref.includes(s.id.toLowerCase())) {
                        suppliersWithOpeningEntry.add(s.id);
                    }
                });
            }
        });

        const newStats: Record<string, any> = {};
        suppliers.forEach(s => { 
          newStats[s.id] = { 
            balance: suppliersWithOpeningEntry.has(s.id) ? 0 : Number(s.opening_balance || 0), 
            totalPurchases: 0, 
            lastInvoice: null 
          }; 
        });

        // ⚖️ تجميع أرصدة الأستاذ العام من journal_lines (حساب المورد دائن بطبيعته: credit - debit)
        if (supplierAccId && allEntryIds.size > 0) {
            const ledgerLines = await fetchCompleteDataset<any>(async (from, to) =>
              supabase.from('journal_lines')
                .select('journal_entry_id, debit, credit')
                .eq('account_id', supplierAccId)
                .eq('organization_id', userOrgId)
                .range(from, to)
            );

            ledgerLines?.forEach(line => {
                const suppId = entryToSupplier[line.journal_entry_id];
                if (suppId && newStats[suppId]) {
                    newStats[suppId].balance += (Number(line.credit || 0) - Number(line.debit || 0));
                }
            });
        } else {
            // في حال عدم وجود قيود بالأستاذ العام بعد (أو فواتير مسودة/غير مرحلة)، نستخدم حركة الفواتير والسندات
            invRes.data?.forEach(inv => {
                if (newStats[inv.supplier_id]) {
                    newStats[inv.supplier_id].balance += Number(inv.total_amount || 0);
                }
            });
            payRes.data?.forEach(p => {
                if (newStats[p.supplier_id]) {
                    newStats[p.supplier_id].balance -= Number(p.amount || 0);
                }
            });
            retRes.data?.forEach(r => {
                if (newStats[r.supplier_id]) {
                    newStats[r.supplier_id].balance -= Number(r.total_amount || 0);
                }
            });
            dnRes.data?.forEach(d => {
                if (newStats[d.supplier_id]) {
                    newStats[d.supplier_id].balance -= Number(d.total_amount || 0);
                }
            });
            chqRes.data?.forEach(c => {
                if (newStats[c.party_id]) {
                    newStats[c.party_id].balance -= Number(c.amount || 0);
                }
            });
        }

        // خصم التسويات للبوانص والريباط
        rebatesRes.data?.forEach(reb => {
            if (newStats[reb.vendor_id]) {
                newStats[reb.vendor_id].balance -= Number(reb.total_claim_amount || 0);
            }
        });

        // 📈 إحصائيات إجمالي المشتريات وتاريخ آخر فاتورة
        invRes.data?.forEach(inv => {
          if (newStats[inv.supplier_id]) {
            newStats[inv.supplier_id].totalPurchases += Number(inv.total_amount || 0);
            if (!newStats[inv.supplier_id].lastInvoice || inv.invoice_date > newStats[inv.supplier_id].lastInvoice) {
              newStats[inv.supplier_id].lastInvoice = inv.invoice_date;
            }
          }
        });

        // إضافة مستخلصات مقاولي الباطن لإجمالي المشتريات
        subBillingsRes.data?.forEach(sb => {
            const subId = subContractMap.get(sb.contract_id);
            if (subId) {
                const suppId = subToSupplierMap.get(subId);
                if (suppId && newStats[suppId]) {
                    newStats[suppId].totalPurchases += Number(sb.net_amount || 0);
                    if (sb.billing_date && (!newStats[suppId].lastInvoice || sb.billing_date > newStats[suppId].lastInvoice)) {
                        newStats[suppId].lastInvoice = sb.billing_date;
                    }
                }
            }
        });

        // تطبيق الأرصدة المعتمدة الموحدة بدقة 100%
        suppliers.forEach(s => {
          if (canonicalBalances.has(s.id) && newStats[s.id]) {
            newStats[s.id].balance = canonicalBalances.get(s.id)!;
          }
        });

        setStats(newStats);
    } catch (error) { if (process.env.NODE_ENV === 'development') logger.error("Error fetching supplier stats", error); } finally { setStatsLoading(false); }
  };

  const requestSort = (key: string) => {
    let direction: 'asc' | 'desc' = 'asc';
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setSortConfig({ key, direction });
  };

  const sortedSuppliers = useMemo(() => {
    let sortableItems = [...suppliers];
    if (sortConfig) {
      sortableItems.sort((a, b) => {
        let valA: string | number, valB: string | number;
        switch (sortConfig.key) {
          case 'balance': valA = stats[a.id]?.balance ?? 0; valB = stats[b.id]?.balance ?? 0; break;
          case 'totalPurchases': valA = stats[a.id]?.totalPurchases ?? 0; valB = stats[b.id]?.totalPurchases ?? 0; break;
          case 'credit_limit': valA = a.credit_limit ?? 0; valB = b.credit_limit ?? 0; break;
          case 'name': valA = a.name; valB = b.name; break;
          default: return 0;
        }
        if (typeof valA === 'number' && typeof valB === 'number') {
          if (valA < valB) return sortConfig.direction === 'asc' ? -1 : 1;
          if (valA > valB) return sortConfig.direction === 'asc' ? 1 : -1;
        } else if (typeof valA === 'string' && typeof valB === 'string') {
          return sortConfig.direction === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
        }
        return 0;
      });
    }
    return sortableItems;
  }, [suppliers, stats, sortConfig]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validationResult = (formData.id ? updateSupplierSchema : createSupplierSchema).safeParse(formData);
    if (!validationResult.success) {
        showToast(validationResult.error.issues[0].message, 'warning');
        return;
    }
    try {
        let result;
        if (formData.id) {
            result = await updateSupplier(formData.id, formData);

            // إنشاء / تحديث حركة الرصيد الافتتاحي عند التعديل
            if (formData.opening_balance !== undefined && Number(formData.opening_balance) !== 0) {
              await addOpeningBalanceTransaction(
                formData.id,
                'supplier',
                Number(formData.opening_balance),
                new Date().toISOString().split('T')[0],
                formData.name!
              );
            }
        } else {
            result = await addSupplier(formData as any);

            // إنشاء حركة الرصيد الافتتاحي للمورد الجديد
            if (result && formData.opening_balance && Number(formData.opening_balance) !== 0) {
              await addOpeningBalanceTransaction(
                result.id,
                'supplier',
                Number(formData.opening_balance),
                new Date().toISOString().split('T')[0],
                formData.name!
              );
            }
        }
        queryClient.invalidateQueries({ queryKey: ['suppliers'] });
        setIsModalOpen(false);
        showToast('تم حفظ بيانات المورد بنجاح ✅', 'success');
    } catch (error) {
        showToast('حدث خطأ: ' + error.message, 'error');
    }
  };

  const handleDelete = async (id: string) => {
    const supp = suppliers.find(s => s.id === id);
    const suppStats = stats[id];
    const balance = Math.abs(Number(suppStats?.balance ?? supp?.balance ?? 0));
    const purchases = Number(suppStats?.totalPurchases || 0);

    if (balance > 0.01 || purchases > 0) {
      showToast(`⚠️ لا يمكن حذف هذا المورد لوجود رصيد مالي قائم (${balance.toLocaleString()} ج.م) أو فواتير مسجلة (${purchases.toLocaleString()} ج.م). المتطلبات المحاسبية تمنع الحذف للحفاظ على دقة الأستاذ العام، ويمكنك بدلاً من ذلك إيقاف التعامل معه.`, 'error');
      return;
    }

    if (window.confirm(`هل أنت متأكد من تجميد / إيقاف التعامل مع المورد "${supp?.name || ''}"؟`)) {
      const reason = prompt("الرجاء إدخال سبب إيقاف التعامل (إلزامي للرقابة المالية):");
      if (reason) {
        try {
          await deleteSupplier(id, reason);
          queryClient.invalidateQueries({ queryKey: ['suppliers'] });
          showToast('تم إيقاف التعامل مع المورد بنجاح', 'success');
        } catch (error) {
          showToast('تعذر إيقاف المورد: ' + error.message, 'error');
        }
      }
    }
  };

  const handleExportExcel = async () => {
    if (suppliers.length === 0) {
        showToast('لا يوجد موردين لتصديرهم.', 'info');
        return;
    }
    const dataToExport = sortedSuppliers.map(supplier => ({
        'الاسم': supplier.name,
        'الهاتف': supplier.phone || '-',
        'البريد الإلكتروني': supplier.email || '-',
        'العنوان': supplier.address || '-',
        'الرقم الضريبي': supplier.tax_number || '-',
        'الرصيد الحالي': stats[supplier.id]?.balance ?? 0,
        'إجمالي المشتريات': stats[supplier.id]?.totalPurchases ?? 0,
        'حد الائتمان': supplier.credit_limit ?? 0,
    }));
    const totalBalance = dataToExport.reduce((sum, item) => sum + item['الرصيد الحالي'], 0);
    const totalPurchases = dataToExport.reduce((sum, item) => sum + item['إجمالي المشتريات'], 0);
    dataToExport.push({} as any); 
    dataToExport.push({ 'الاسم': 'الإجمالي:', 'الرصيد الحالي': totalBalance, 'إجمالي المشتريات': totalPurchases } as any);
    const XLSX = await import('xlsx');
    const ws = safeJsonToSheet(dataToExport);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "تقرير الموردين");
    XLSX.writeFile(wb, `Suppliers_Report_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  const handleDownloadTemplate = async () => {
    const XLSX = await import('xlsx');
    const headers = [{ 'اسم المورد': '', 'رقم الهاتف': '', 'البريد الإلكتروني': '', 'الرقم الضريبي': '', 'العنوان': '', 'حد الائتمان': '', 'الرصيد الافتتاحي': '' }];
    const ws = XLSX.utils.json_to_sheet(headers);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "نموذج الموردين");
    XLSX.writeFile(wb, "Suppliers_Template.xlsx");
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const fileInput = e.target;
    const file = fileInput.files?.[0];
    if (!file) return;
    setIsImporting(true);
    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const bstr = evt.target?.result;
        const userOrgId = getActiveOrgIdSync((currentUser as any)?.organization_id) || await resolveActiveOrgId((currentUser as any)?.organization_id);
        if (!userOrgId) throw new Error('تعذر تحديد المنظمة');

        const XLSX = await import('xlsx');
        const wb = XLSX.read(bstr, { type: 'binary' });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        const data = XLSX.utils.sheet_to_json(ws);
        let successCount = 0;
        for (const row of data as any[]) {
          const name = row['اسم المورد'] || row['Name'];
          if (name) {
            const openingBalance = row['الرصيد الافتتاحي'] || row['Opening Balance'] || 0;
            const newSupplier = await addSupplier({
              name: String(name).trim(),
              phone: String(row['رقم الهاتف'] || '').trim(),
              email: String(row['البريد الإلكتروني'] || '').trim(),
              tax_number: String(row['الرقم الضريبي'] || '').trim(),
              address: String(row['العنوان'] || '').trim(),
              credit_limit: Number(row['حد الائتمان'] || 0)
            } as any);
            if (newSupplier && Number(openingBalance) !== 0) {
              const amount = Math.abs(Number(openingBalance));
              const isCredit = Number(openingBalance) > 0;
              const date = new Date().toISOString().split('T')[0];
              const ref = `OB-SUP-${newSupplier.id.slice(0, 6)}`;
              if (isCredit) {
                await supabase.from('purchase_invoices').insert({ organization_id: userOrgId, invoice_number: ref, supplier_id: newSupplier.id, invoice_date: date, total_amount: amount, subtotal: amount, status: 'posted', notes: 'رصيد افتتاحي', created_by: (currentUser as any)?.id });
              } else {
                await supabase.from('debit_notes').insert({ organization_id: userOrgId, debit_note_number: ref, supplier_id: newSupplier.id, note_date: date, total_amount: amount, amount_before_tax: amount, status: 'posted', notes: 'رصيد افتتاحي' });
              }
              const supplierAcc = getSystemAccount('SUPPLIERS');
              const openingAcc = accounts.find(a => a.code === '3999');
              if (supplierAcc && openingAcc) {
                await addEntry({ date, description: `رصيد افتتاحي للمورد ${name}`, reference: ref, status: 'posted', lines: [
                    { accountId: supplierAcc.id, debit: isCredit ? 0 : amount, credit: isCredit ? amount : 0 },
                    { accountId: openingAcc.id, debit: isCredit ? amount : 0, credit: isCredit ? 0 : amount }
                ]});
              }
            }
            successCount++;
          }
        }
        queryClient.invalidateQueries({ queryKey: ['suppliers'] });
        showToast(`تم استيراد ${successCount} مورد بنجاح.`, 'success');
      } catch (error) {
        showToast('حدث خطأ أثناء الاستيراد: ' + error.message, 'error');
      } finally {
        setIsImporting(false);
        if (fileInput) fileInput.value = '';
      }
    };
    reader.readAsBinaryString(file);
  };

  return (
    <div className="space-y-6 animate-in fade-in">
      <div className="hidden print:block text-center mb-4">
          <h1 className="text-2xl font-bold">تقرير أرصدة الموردين</h1>
          <p className="text-sm text-slate-500">تاريخ الطباعة: {new Date().toLocaleDateString('ar-EG')}</p>
      </div>

      <div className="flex justify-between items-center print:hidden">
        <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
          <Truck className="text-blue-600" /> إدارة الموردين
        </h2>
        <div className="flex gap-2 mr-auto">
            <button onClick={() => navigate('/supplier-statement')} className="bg-white border border-slate-300 text-slate-600 px-3 py-2 rounded-lg flex items-center gap-2 hover:bg-slate-50 text-sm font-bold">
                <Scale size={16} /> كشف حساب
            </button>
            <button onClick={fetchStats} className="bg-white border border-slate-300 text-slate-600 px-3 py-2 rounded-lg flex items-center gap-2 hover:bg-slate-50 text-sm font-bold">
                <RefreshCw size={16} className={statsLoading ? 'animate-spin' : ''} />
            </button>
            <button onClick={handleExportExcel} className="bg-emerald-50 border border-emerald-200 text-emerald-700 px-3 py-2 rounded-lg flex items-center gap-2 hover:bg-emerald-100 text-sm font-bold">
                <FileSpreadsheet size={16} /> تصدير Excel
            </button>
            <button onClick={() => window.print()} className="bg-slate-800 text-white px-3 py-2 rounded-lg flex items-center gap-2 hover:bg-slate-700 text-sm font-bold">
                <Printer size={16} /> طباعة
            </button>
            <button onClick={handleDownloadTemplate} className="bg-white border border-slate-300 text-slate-600 px-3 py-2 rounded-lg flex items-center gap-2 hover:bg-slate-50 text-sm font-bold" title="تحميل نموذج Excel">
                <Download size={16} /> نموذج
            </button>
            <div className="relative">
                <input type="file" accept=".xlsx, .xls, .csv" onChange={handleFileUpload} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" disabled={isImporting} />
                <button className="bg-emerald-50 border border-emerald-200 text-emerald-700 px-3 py-2 rounded-lg flex items-center gap-2 hover:bg-emerald-100 text-sm font-bold">
                    {isImporting ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />} استيراد
                </button>
            </div>
            {(currentUser?.role === 'admin' || currentUser?.role === 'super_admin' || can('suppliers', 'create')) && (
            <button onClick={() => { setFormData({}); setIsModalOpen(true); }} className="bg-blue-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 font-bold hover:bg-blue-700">
                <Plus size={18} /> إضافة مورد
            </button>
            )}
        </div>
      </div>

      <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 print:hidden">
        <div className="relative">
          <Search className="absolute right-3 top-3 text-slate-400" size={20} />
          <input type="text" placeholder="بحث باسم المورد أو كود المورد..." value={searchTerm} onChange={e => setSearchTerm(e.target.value)} className="w-full pr-10 pl-4 py-2 border rounded-lg focus:outline-none focus:border-blue-500" />
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12"><Loader2 className="animate-spin text-blue-600" size={32} /></div>
      ) : (
        <>
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-x-auto print:shadow-none print:border-none print:rounded-none">
            <table className="w-full text-right">
                <thead className="bg-slate-50 text-slate-600 font-bold text-sm">
                    <tr>
                        <th className="p-4 cursor-pointer hover:bg-slate-100" onClick={() => requestSort('name')}>
                            <div className="flex items-center gap-1 justify-end">{sortConfig.key === 'name' && (sortConfig.direction === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />)} المورد</div>
                        </th>
                        <th className="p-4">الهاتف</th>
                        <th className="p-4">البريد الإلكتروني</th>
                        <th className="p-4 cursor-pointer hover:bg-slate-100" onClick={() => requestSort('balance')}>
                            <div className="flex items-center gap-1 justify-end">{sortConfig.key === 'balance' && (sortConfig.direction === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />)} الرصيد الحالي</div>
                        </th>
                        <th className="p-4 cursor-pointer hover:bg-slate-100" onClick={() => requestSort('totalPurchases')}>
                            <div className="flex items-center gap-1 justify-end">{sortConfig.key === 'totalPurchases' && (sortConfig.direction === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />)} إجمالي المشتريات</div>
                        </th>
                        <th className="p-4 cursor-pointer hover:bg-slate-100" onClick={() => requestSort('credit_limit')}>
                            <div className="flex items-center gap-1 justify-end">{sortConfig.key === 'credit_limit' && (sortConfig.direction === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />)} حد الائتمان</div>
                        </th>
                        <th className="p-4 text-center print:hidden">إجراءات</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                    {sortedSuppliers.map(supplier => (
                    <tr key={supplier.id} className="hover:bg-slate-50/50">
                        <td className="p-4 font-bold text-slate-800">
                            <div className="flex items-center gap-2">
                                {(supplier.code || supplier.tax_number) && (
                                    <span className="px-2 py-0.5 text-xs font-mono font-bold rounded bg-indigo-50 text-indigo-700 border border-indigo-200" title="كود المورد">
                                        #{supplier.code || supplier.tax_number}
                                    </span>
                                )}
                                <span>{supplier.name}</span>
                            </div>
                        </td>
                        <td className="p-4 text-slate-600 font-mono">{supplier.phone || '-'}</td>
                        <td className="p-4 text-slate-600">{supplier.email || '-'}</td>
                        <td className={`p-4 font-mono font-bold ${stats[supplier.id]?.balance > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                            {statsLoading ? '...' : (stats[supplier.id]?.balance?.toLocaleString() || '0')}
                        </td>
                        <td className="p-4 font-mono font-bold text-slate-700 print:hidden">
                            {statsLoading ? '...' : (stats[supplier.id]?.totalPurchases?.toLocaleString() || '0')}
                        </td>
                        <td className="p-4 font-mono text-emerald-600">{supplier.credit_limit?.toLocaleString() || 0}</td>
                        <td className="p-4 text-center print:hidden">
                            <div className="flex justify-center gap-2">
                                {(currentUser?.role === 'admin' || currentUser?.role === 'super_admin' || can('suppliers', 'update')) && (<button onClick={() => { setFormData(supplier); setIsModalOpen(true); }} className="text-blue-500 hover:bg-blue-50 p-2 rounded-full"><Edit2 size={16} /></button>)}
                                {(currentUser?.role === 'admin' || currentUser?.role === 'super_admin' || can('suppliers', 'delete')) && (<button onClick={() => handleDelete(supplier.id)} className="text-red-500 hover:bg-red-50 p-2 rounded-full"><Trash2 size={16} /></button>)}
                            </div>
                        </td>
                    </tr>
                    ))}
                    {sortedSuppliers.length === 0 && (
                    <tr><td colSpan={7} className="p-8 text-center text-slate-400">لا توجد نتائج مطابقة للبحث.</td></tr>
                    )}
                </tbody>
                <tfoot className="bg-slate-100 font-bold border-t-2 border-slate-300">
                    <tr>
                        <td colSpan={3} className="p-4 text-left">الإجمالي:</td>
                        <td className="p-4 text-red-700 font-mono print:hidden">{Object.values(stats).reduce((acc, s) => acc + (s.balance || 0), 0).toLocaleString()}</td>
                        <td className="p-4 text-slate-800 font-mono">{Object.values(stats).reduce((acc, s) => acc + (s.totalPurchases || 0), 0).toLocaleString()}</td>
                        <td colSpan={2}></td>
                    </tr>
                </tfoot>
            </table>
        </div>

        {/* شريط التنقل بين الصفحات (Server-Side Pagination Controls) */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mt-4 px-4 py-3 bg-white rounded-xl shadow-sm border border-slate-200 print:hidden">
          <div className="flex items-center gap-2 text-sm text-slate-600">
            <span>عرض</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setCurrentPage(1);
              }}
              className="border border-slate-300 rounded px-2 py-1 text-sm bg-white font-mono focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
            <span>سجل لكل صفحة</span>
            <span className="text-slate-400 mx-2">|</span>
            <span>
              إجمالي الموردين: <strong className="font-mono text-slate-800">{totalRecords}</strong>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage <= 1 || isServerLoading}
              className="flex items-center gap-1 px-3 py-1.5 text-sm font-medium rounded-lg border border-slate-300 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              <ChevronRight size={16} />
              <span>السابق</span>
            </button>

            <span className="text-sm font-medium text-slate-700 px-3">
              صفحة <strong className="font-mono text-blue-600">{currentPage}</strong> من <strong className="font-mono">{Math.max(1, Math.ceil(totalRecords / pageSize))}</strong>
            </span>

            <button
              onClick={() => setCurrentPage((p) => Math.min(Math.max(1, Math.ceil(totalRecords / pageSize)), p + 1))}
              disabled={currentPage >= Math.ceil(totalRecords / pageSize) || isServerLoading}
              className="flex items-center gap-1 px-3 py-1.5 text-sm font-medium rounded-lg border border-slate-300 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              <span>التالي</span>
              <ChevronLeft size={16} />
            </button>
          </div>
        </div>
        </>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-6">
            <div className="flex justify-between items-center mb-6">
              <h3 className="font-bold text-xl">{formData.id ? 'تعديل بيانات المورد' : 'إضافة مورد جديد'}</h3>
              <button onClick={() => setIsModalOpen(false)}><X className="text-slate-400 hover:text-red-500" /></button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-sm font-bold mb-1">اسم المورد <span className="text-red-500">*</span></label>
                  <input required type="text" value={formData.name || ''} onChange={e => setFormData({...formData, name: e.target.value})} className="w-full border rounded-lg p-2" />
                </div>
                <div>
                  <label className="block text-sm font-bold mb-1">كود المورد</label>
                  <input type="text" value={formData.code || ''} onChange={e => setFormData({...formData, code: e.target.value})} className="w-full border rounded-lg p-2 font-mono" placeholder="مثال: 10" />
                </div>
              </div>
              <div><label className="block text-sm font-bold mb-1">رقم الهاتف</label><input type="text" value={formData.phone || ''} onChange={e => setFormData({...formData, phone: e.target.value})} className="w-full border rounded-lg p-2" /></div>
              <div><label className="block text-sm font-bold mb-1">البريد الإلكتروني</label><input type="email" value={formData.email || ''} onChange={e => setFormData({...formData, email: e.target.value})} className="w-full border rounded-lg p-2" /></div>
              <div><label className="block text-sm font-bold mb-1">الرقم الضريبي</label><input type="text" value={formData.tax_number || ''} onChange={e => setFormData({...formData, tax_number: e.target.value})} className="w-full border rounded-lg p-2" /></div>
              <div><label className="block text-sm font-bold mb-1">العنوان</label><input type="text" value={formData.address || ''} onChange={e => setFormData({...formData, address: e.target.value})} className="w-full border rounded-lg p-2" /></div>
              <div><label className="block text-sm font-bold mb-1">الرصيد الافتتاحي (دائن)</label><input type="number" step="any" value={formData.opening_balance || ''} onChange={e => setFormData({...formData, opening_balance: Number(e.target.value)})} className="w-full border rounded-lg p-2" placeholder="0.00" /></div>
              <button type="submit" className="w-full bg-blue-600 text-white py-3 rounded-lg font-bold hover:bg-blue-700 mt-4">حفظ البيانات</button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default SupplierManager;