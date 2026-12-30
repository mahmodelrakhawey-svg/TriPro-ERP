import { supabase } from '../supabaseClient';
import { logger } from '../utils/logger';
import { buildArabicSearchVariants } from '../utils/formatters';
import {
  cleanDocumentReference,
  isOpeningBalanceEntry,
  isSupplierControlAccount,
  isValidPaymentVoucher,
  matchesJournalEntryToSupplier,
  normalizeDateOnly,
} from '../utils/supplierMatching';

export interface PaginatedBalanceResult<T> {
  data: T[];
  totalCount: number;
}

export interface SupplierBalanceSummaryRow {
  supplier_id: string;
  supplier_name: string;
  phone: string;
  tax_number: string;
  opening_balance: number;
  total_purchases: number;
  balance: number;
  last_invoice: string | null;
  total_count: number;
}

export interface CustomerBalanceSummaryRow {
  customer_id: string;
  customer_name: string;
  phone: string;
  tax_number: string;
  opening_balance: number;
  total_sales: number;
  balance: number;
  last_invoice: string | null;
  total_count: number;
}

export interface AgingLedgerRow {
  party_id: string;
  party_name: string;
  phone: string;
  range_0_30: number;
  range_31_60: number;
  range_61_90: number;
  range_90_plus: number;
  total_balance: number;
}

export interface RawBalanceRpcRow {
  supplier_id?: string;
  customer_id?: string;
  balance?: number | string | null;
  final_balance?: number | string | null;
  total_count?: number | string | null;
}

// 🛡️ طبقة كاش في الذاكرة لترشيد استهلاك سوباباز (Egress Bandwidth Saver)
interface BalanceCacheEntry<T> {
  data: T;
  timestamp: number;
}
const supplierBalancesCache = new Map<string, BalanceCacheEntry<Map<string, number>>>();
const customerBalancesCache = new Map<string, BalanceCacheEntry<Map<string, number>>>();
const singleSupplierCache = new Map<string, BalanceCacheEntry<number>>();
const BALANCE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 دقائق كاش في الذاكرة لترشيد استهلاك سوباباز ومنع استنزاف الباندويث مع الإبطال الفوري عند التعديل

export function invalidateBalanceCache(orgId?: string) {
  if (orgId) {
    supplierBalancesCache.delete(orgId);
    customerBalancesCache.delete(orgId);
    for (const key of singleSupplierCache.keys()) {
      if (key.startsWith(`${orgId}_`)) {
        singleSupplierCache.delete(key);
      }
    }
  } else {
    supplierBalancesCache.clear();
    customerBalancesCache.clear();
    singleSupplierCache.clear();
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('tripro:balance-invalidated', { detail: { orgId } }));
  }
}

export interface RawCustomerAgingRpcRow {
  customer_id: string;
  customer_name: string;
  phone: string;
  range_0_30?: number | string | null;
  range_31_60?: number | string | null;
  range_61_90?: number | string | null;
  range_90_plus?: number | string | null;
  total_balance?: number | string | null;
}

export interface RawSupplierAgingRpcRow {
  supplier_id: string;
  supplier_name: string;
  phone: string;
  range_0_30?: number | string | null;
  range_31_60?: number | string | null;
  range_61_90?: number | string | null;
  range_90_plus?: number | string | null;
  total_balance?: number | string | null;
}

export interface SubcontractorRecord {
  id: string;
  name?: string | null;
  supplier_id?: string | null;
}

export interface JournalEntryRelationMeta {
  id?: string;
  transaction_date?: string | null;
  description?: string | null;
  reference?: string | null;
  status?: string | null;
  related_document_id?: string | null;
  related_document_type?: string | null;
}

export interface AccountRelationMeta {
  code?: string | null;
  name?: string | null;
}

export interface JournalLineRecord {
  debit?: number | string | null;
  credit?: number | string | null;
  account_id?: string | null;
  description?: string | null;
  party_type?: string | null;
  party_id?: string | null;
  journal_entries?: JournalEntryRelationMeta | JournalEntryRelationMeta[] | null;
  accounts?: AccountRelationMeta | AccountRelationMeta[] | null;
}

type SupabaseRpcCaller = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

/**
 * أداة استعلام تجلب جميع السجلات دفعة واحدة بأمان متجاوزة سقف الـ 1000 الافتراضي في Supabase
 * تقوم بتنفيذ الاستعلام على شكل أجزاء متتابعة (Chunks) بحجم 1000 سجل لكل استدعاء.
 * (تُستخدم كاحتياطي أمان Fallback في حال تعذر تشغيل RPC السيرفر)
 *
 * @template T نوع البيانات المرتجعة لكل صف
 * @param buildQuery دالة منشئ الاستعلام تستلم مدى الصفوف (from, to)
 * @returns وعد بمصفوفة كاملة تحتوي على كافة السجلات المجمعة
 */
export async function fetchCompleteDataset<T = any>(
  buildQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }> | Promise<{ data: T[] | null; error: unknown }> | any
): Promise<T[]> {
  const CHUNK_SIZE = 1000;
  let allRows: T[] = [];
  let currentStart = 0;

  while (true) {
    const { data, error } = await buildQuery(currentStart, currentStart + CHUNK_SIZE - 1);
    if (error) {
      logger.error('[balanceService] Error fetching chunk:', error);
      break;
    }
    if (!data || data.length === 0) break;
    allRows = allRows.concat(data);
    if (data.length < CHUNK_SIZE) break;
    currentStart += CHUNK_SIZE;
  }

  return allRows;
}

/**
 * جلب أرصدة الموردين بالكامل لمنشأة محددة (خريطة: معرف المورد -> الرصيد القائم)
 * آلية العمل الهجينة:
 * 1. الأولوية الأولى: استدعاء دالة قاعدة البيانات السريعة `get_all_supplier_balances_fast` (زمن استجابة < 20ms)
 * 2. الأولوية الثانية (الاحتياطي Fallback): تجميع حركات الفواتير، السندات، الشيكات، المرتجعات، وقيود اليومية محلياً.
 *
 * @param orgId معرف المنظمة أو المؤسسة لعزل الحسابات (Multi-Tenancy)
 * @returns وعد بخريطة Map مفتاحها supplierId وقيمتها الرصيد المالي الحالي
 */
export async function fetchAllSupplierBalances(orgId: string): Promise<Map<string, number>> {
  const balances = new Map<string, number>();
  if (!orgId) return balances;

  const cached = supplierBalancesCache.get(orgId);
  if (cached && (Date.now() - cached.timestamp < BALANCE_CACHE_TTL_MS)) {
    return new Map(cached.data);
  }

  // 1. محاولة جلب الأرصدة عبر محرك قاعدة البيانات المباشر
  try {
    let rpcRows: unknown = null;
    let rpcError: unknown = null;

    // استدعاء دالة RPC: نجرب التوقيع ذو المعامل الواحد (المعتمد في التحديث الموحد)، ثم المتعدد كبديل
    const res1 = await (supabase.rpc as unknown as SupabaseRpcCaller)('get_all_supplier_balances_fast', {
      p_org_id: orgId
    });

    if (!res1.error && Array.isArray(res1.data)) {
      rpcRows = res1.data;
    } else {
      const res2 = await (supabase.rpc as unknown as SupabaseRpcCaller)('get_all_supplier_balances_fast', {
        p_org_id: orgId,
        p_search: null,
        p_limit: 10000,
        p_offset: 0
      });
      if (!res2.error && Array.isArray(res2.data)) {
        rpcRows = res2.data;
      } else {
        rpcError = res2.error || res1.error;
      }
    }

    if (!rpcError && Array.isArray(rpcRows)) {
      (rpcRows as RawBalanceRpcRow[]).forEach((row: RawBalanceRpcRow) => {
        if (row.supplier_id) {
          balances.set(row.supplier_id, Number(row.final_balance ?? row.balance ?? 0));
        }
      });
      supplierBalancesCache.set(orgId, { data: new Map(balances), timestamp: Date.now() });
      return balances;
    }
  } catch (rpcEx) {
    logger.warn('[balanceService] Fast RPC failed, falling back to dataset calculation:', rpcEx);
  }

  // 2. الاحتياطي: التجميع بالمتصفح
  const filter = { organization_id: orgId };

  const [
    suppliers,
    invoices,
    payments,
    returns,
    debitNotes,
    cheques,
    rebates,
    subs,
    contracts,
    subBillings,
    manualJournalLines,
    openingJournalLines
  ] = await Promise.all([
    fetchCompleteDataset(async (from, to) => {
      let q = supabase.from('suppliers').select('id, name, opening_balance').is('deleted_at', null);
      if (orgId) q = q.or(`organization_id.eq.${orgId},organization_id.is.null`);
      return q.range(from, to);
    }),
    fetchCompleteDataset(async (from, to) => {
      let q = supabase.from('purchase_invoices').select('supplier_id, total_amount, paid_amount, invoice_number, status').in('status', ['posted', 'paid']);
      if (orgId) q = q.or(`organization_id.eq.${orgId},organization_id.is.null`);
      return q.range(from, to);
    }),
    fetchCompleteDataset(async (from, to) => {
      let q = supabase.from('payment_vouchers').select('supplier_id, amount, notes, voucher_number, status, payment_method, deleted_at').not('supplier_id', 'is', null).is('deleted_at', null);
      if (orgId) q = q.or(`organization_id.eq.${orgId},organization_id.is.null`);
      return q.range(from, to);
    }),
    fetchCompleteDataset(async (from, to) => {
      let q = supabase.from('purchase_returns').select('supplier_id, total_amount, return_number, status').not('status', 'in', '("draft","cancelled","rejected")');
      if (orgId) q = q.or(`organization_id.eq.${orgId},organization_id.is.null`);
      return q.range(from, to);
    }),
    fetchCompleteDataset(async (from, to) => {
      let q = supabase.from('debit_notes').select('supplier_id, total_amount, debit_note_number').eq('status', 'posted');
      if (orgId) q = q.or(`organization_id.eq.${orgId},organization_id.is.null`);
      return q.range(from, to);
    }),
    fetchCompleteDataset(async (from, to) => {
      let q = supabase.from('cheques').select('party_id, amount, cheque_number').eq('type', 'outgoing').not('status', 'in', '("rejected","cancelled")').is('deleted_at', null);
      if (orgId) q = q.or(`organization_id.eq.${orgId},organization_id.is.null`);
      return q.range(from, to);
    }),
    fetchCompleteDataset(async (from, to) => supabase.from('vendor_rebate_settlements').select('vendor_id, total_claim_amount').match(filter).in('status', ['APPROVED', 'SETTLED']).range(from, to)),
    fetchCompleteDataset(async (from, to) => supabase.from('subcontractors').select('id, name, supplier_id').match(filter).range(from, to)),
    fetchCompleteDataset(async (from, to) => supabase.from('subcontractor_contracts').select('id, subcontractor_id').match(filter).range(from, to)),
    fetchCompleteDataset(async (from, to) => supabase.from('subcontractor_billings').select('contract_id, net_amount').match(filter).not('status', 'in', '("draft","cancelled")').range(from, to)),
    // قيود اليومية اليدوية المؤثرة على حسابات الموردين
    fetchCompleteDataset(async (from, to) => {
      let q = supabase.from('journal_lines')
        .select('debit, credit, account_id, description, party_type, party_id, journal_entries!inner(id, transaction_date, description, reference, status, related_document_id, related_document_type), accounts!inner(code, name)')
        .eq('journal_entries.status', 'posted')
        .or('code.ilike.201%,code.ilike.221%,code.ilike.2101%,code.ilike.2201%,code.eq.211,name.ilike.%الموردين%,name.ilike.%موردين%', { foreignTable: 'accounts' });
      if (orgId) {
        q = q.or(`organization_id.eq.${orgId},organization_id.is.null`, { foreignTable: 'journal_entries' });
      }
      return q.range(from, to);
    }),
    // قيود الأرصدة الافتتاحية للموردين
    fetchCompleteDataset(async (from, to) => {
      let q = supabase.from('journal_lines')
        .select('debit, credit, account_id, description, party_type, party_id, journal_entries!inner(id, transaction_date, description, reference, status, related_document_id, related_document_type), accounts!inner(code, name)')
        .eq('journal_entries.status', 'posted')
        .eq('journal_entries.related_document_type', 'opening_balance')
        .or('code.ilike.201%,code.ilike.221%,code.ilike.2101%,code.ilike.2201%,code.eq.211,name.ilike.%الموردين%,name.ilike.%موردين%', { foreignTable: 'accounts' });
      if (orgId) {
        q = q.or(`organization_id.eq.${orgId},organization_id.is.null`, { foreignTable: 'journal_entries' });
      }
      return q.range(from, to);
    })
  ]);

  if (!suppliers) return balances;

  const validPayments = (payments || []).filter((p: Record<string, any>) => isValidPaymentVoucher(p));

  const subContractMap = new Map<string, string>();
  contracts?.forEach(c => subContractMap.set(c.id, c.subcontractor_id));

  const subBillingsTotalBySubId = new Map<string, number>();
  subBillings?.forEach(sb => {
    const subId = subContractMap.get(sb.contract_id);
    if (subId) {
      subBillingsTotalBySubId.set(subId, (subBillingsTotalBySubId.get(subId) || 0) + Number(sb.net_amount || 0));
    }
  });

  suppliers.forEach(supplier => {
    const rawOpening = Number(supplier.opening_balance || 0);
    const sName = (supplier.name || '').trim().toLowerCase();

    // 1. الفواتير
    const suppInvoices = invoices?.filter(i => i.supplier_id === supplier.id) || [];
    const totalInvoiced = suppInvoices.reduce((sum, inv) => {
      const pvPaidForThisInvoice = validPayments?.filter(p => p.supplier_id === supplier.id && p.notes && inv.invoice_number && p.notes.includes(inv.invoice_number)).reduce((s, p) => s + Number(p.amount || 0), 0) || 0;
      const immediatePaidAtCheckout = Math.max(0, Number(inv.paid_amount || 0) - pvPaidForThisInvoice);
      return sum + (Number(inv.total_amount || 0) - immediatePaidAtCheckout);
    }, 0);

    // 2. مستخلصات مقاولي الباطن
    let contractorBillings = 0;
    subs?.forEach((sub: SubcontractorRecord) => {
      const subName = (sub.name || '').trim().toLowerCase();
      if (sub.supplier_id === supplier.id || sub.id === supplier.id || (subName && (sName === subName || sName.includes(subName) || subName.includes(sName)))) {
        contractorBillings += (subBillingsTotalBySubId.get(sub.id) || 0);
      }
    });

    // 3. السدادات والمردودات والخصومات (المعتمدة والنشطة فقط)
    const suppRebates = rebates?.filter(reb => reb.vendor_id === supplier.id) || [];
    const totalRebates = suppRebates.reduce((sum, reb) => sum + Number(reb.total_claim_amount || 0), 0);
    const totalPaid = (validPayments?.filter(p => p.supplier_id === supplier.id).reduce((sum, p) => sum + Number(p.amount || 0), 0) || 0) +
                      (returns?.filter(r => r.supplier_id === supplier.id).reduce((sum, r) => sum + Number(r.total_amount || 0), 0) || 0) +
                      (debitNotes?.filter(d => d.supplier_id === supplier.id).reduce((sum, d) => sum + Number(d.total_amount || 0), 0) || 0) +
                      (cheques?.filter(c => c.party_id === supplier.id).reduce((sum, c) => sum + Number(c.amount || 0), 0) || 0) +
                      totalRebates;

    // 4. تجميع مراجع المستندات لمنع تكرار أي قيد متولد عن مستند
    const docRefs = new Set<string>();
    const addDocRef = (val: unknown) => {
      const cleaned = cleanDocumentReference(val);
      if (cleaned) docRefs.add(cleaned);
    };
    suppInvoices.forEach(i => addDocRef(i.invoice_number));
    returns?.filter(r => r.supplier_id === supplier.id).forEach(r => addDocRef(r.return_number));
    payments?.filter(p => p.supplier_id === supplier.id).forEach(p => addDocRef(p.voucher_number));
    debitNotes?.filter(d => d.supplier_id === supplier.id).forEach(d => addDocRef(d.debit_note_number));
    cheques?.filter(c => c.party_id === supplier.id).forEach(c => addDocRef(c.cheque_number));

    // 5. قيود الرصيد الافتتاحي في اليومية
    let hasOpeningInEntries = false;
    let openingEntriesNet = 0;
    openingJournalLines?.forEach((line: JournalLineRecord) => {
      const je = Array.isArray(line.journal_entries) ? line.journal_entries[0] : line.journal_entries;
      const acc = Array.isArray(line.accounts) ? line.accounts[0] : line.accounts;
      if (!je || !isSupplierControlAccount(acc)) return;
      if (je.related_document_id === supplier.id) {
        hasOpeningInEntries = true;
        openingEntriesNet += (Number(line.credit || 0) - Number(line.debit || 0));
      }
    });

    // 6. قيود اليومية اليدوية والتسويات الخاصة بالمورد (مع استبعاد أي مستند فرعي أو تداخل أسماء)
    let manualEntriesNet = 0;
    manualJournalLines?.forEach((line: JournalLineRecord) => {
      const je = Array.isArray(line.journal_entries) ? line.journal_entries[0] : line.journal_entries;
      const acc = Array.isArray(line.accounts) ? line.accounts[0] : line.accounts;
      if (!je || !isSupplierControlAccount(acc)) return;

      if (!matchesJournalEntryToSupplier(je, supplier, docRefs, suppliers, {
        party_type: line.party_type,
        party_id: line.party_id,
        description: line.description,
      })) return;

      if (isOpeningBalanceEntry(je)) {
        if (!hasOpeningInEntries) {
          hasOpeningInEntries = true;
          openingEntriesNet += (Number(line.credit || 0) - Number(line.debit || 0));
        }
      } else {
        // قيد يدوي: دائن يزيد رصيد المورد، مدين ينقص رصيد المورد
        manualEntriesNet += (Number(line.credit || 0) - Number(line.debit || 0));
      }
    });

    const effectiveOpening = hasOpeningInEntries ? openingEntriesNet : rawOpening;
    const finalBalance = Math.round((effectiveOpening + totalInvoiced + contractorBillings + manualEntriesNet - totalPaid) * 100) / 100;

    balances.set(supplier.id, finalBalance);
  });

  supplierBalancesCache.set(orgId, { data: new Map(balances), timestamp: Date.now() });
  return balances;
}

export interface SupplierLedgerTransaction {
  id: string;
  docId?: string;
  date: string;
  type: 'invoice' | 'payment' | 'return' | 'debit_note' | 'manual';
  reference: string;
  description: string;
  debit: number;
  credit: number;
  paid_amount?: number;
  balance: number;
}

export interface SupplierStatementLedgerResult {
  supplier: {
    id: string;
    name: string;
    phone?: string | null;
    opening_balance?: number | null;
    created_at?: string | null;
  } | null;
  openingBalance: number;
  closingBalance: number;
  transactions: SupplierLedgerTransaction[]; // newest-first to match SupplierStatement default
}

/**
 * المحرك الموحد الوحيد لكشف حساب ورصيد المورد الفردي
 * يضمن تطابقاً بنسبة 100% بين: كشف الحساب، سند الصرف، فاتورة الشراء، وتقارير الموردين.
 */
export async function fetchSupplierStatementLedger(
  supplierId: string,
  orgId: string,
  options?: {
    supplierName?: string;
    startDate?: string;
    endDate?: string;
    allSuppliers?: Array<{ id: string; name?: string | null }>;
  }
): Promise<SupplierStatementLedgerResult> {
  if (!supplierId || !orgId) {
    return { supplier: null, openingBalance: 0, closingBalance: 0, transactions: [] };
  }

  const startDate = normalizeDateOnly(options?.startDate);
  const endDate = normalizeDateOnly(options?.endDate);
  const orgOrNullFilter = `organization_id.eq.${orgId},organization_id.is.null`;

  // 1. جلب بيانات المورد الأساسية وقائمة الموردين (لمنع تداخل الأسماء المتشابهة)
  const [supplierRecRes, allSuppliersList] = await Promise.all([
    supabase
      .from('suppliers')
      .select('id, name, phone, opening_balance, created_at')
      .eq('id', supplierId)
      .maybeSingle(),
    options?.allSuppliers && options.allSuppliers.length > 0
      ? Promise.resolve(options.allSuppliers)
      : fetchCompleteDataset<{ id: string; name?: string | null }>(async (from, to) =>
          supabase
            .from('suppliers')
            .select('id, name')
            .or(orgOrNullFilter)
            .is('deleted_at', null)
            .range(from, to)
        ),
  ]);

  const supplierRecord = supplierRecRes.data as {
    id: string;
    name: string;
    phone?: string | null;
    opening_balance?: number | null;
    created_at?: string | null;
  } | null;

  const effectiveSupplierName = (supplierRecord?.name || options?.supplierName || '').trim();
  const rawOpening = Number(supplierRecord?.opening_balance || 0);

  // 2. جلب مستندات المورد المعتمدة بالتوازي
  const [
    invoices,
    returns,
    rawPayments,
    debitNotes,
    cheques,
    rebates,
    matchedSubsRes,
  ] = await Promise.all([
    fetchCompleteDataset<Record<string, any>>(async (from, to) =>
      supabase
        .from('purchase_invoices')
        .select('id, invoice_number, invoice_date, total_amount, notes, paid_amount, status')
        .eq('supplier_id', supplierId)
        .in('status', ['posted', 'paid'])
        .or(orgOrNullFilter)
        .range(from, to)
    ),
    fetchCompleteDataset<Record<string, any>>(async (from, to) =>
      supabase
        .from('purchase_returns')
        .select('id, return_number, return_date, total_amount, notes, status')
        .eq('supplier_id', supplierId)
        .not('status', 'in', '("draft","cancelled","rejected")')
        .or(orgOrNullFilter)
        .range(from, to)
    ),
    fetchCompleteDataset<Record<string, any>>(async (from, to) =>
      supabase
        .from('payment_vouchers')
        .select('id, voucher_number, payment_date, amount, notes, status, payment_method, deleted_at')
        .eq('supplier_id', supplierId)
        .is('deleted_at', null)
        .or(orgOrNullFilter)
        .range(from, to)
    ),
    fetchCompleteDataset<Record<string, any>>(async (from, to) =>
      supabase
        .from('debit_notes')
        .select('id, debit_note_number, note_date, total_amount, notes')
        .eq('supplier_id', supplierId)
        .eq('status', 'posted')
        .or(orgOrNullFilter)
        .range(from, to)
    ),
    fetchCompleteDataset<Record<string, any>>(async (from, to) =>
      supabase
        .from('cheques')
        .select('id, cheque_number, due_date, amount, notes, created_at')
        .eq('party_id', supplierId)
        .eq('type', 'outgoing')
        .not('status', 'in', '("rejected","cancelled")')
        .is('deleted_at', null)
        .or(orgOrNullFilter)
        .range(from, to)
    ),
    fetchCompleteDataset<Record<string, any>>(async (from, to) =>
      supabase
        .from('vendor_rebate_settlements')
        .select('id, settlement_number, period_end, total_claim_amount, notes')
        .eq('vendor_id', supplierId)
        .eq('organization_id', orgId)
        .in('status', ['APPROVED', 'SETTLED'])
        .range(from, to)
    ),
    effectiveSupplierName
      ? supabase
          .from('subcontractors')
          .select('id, name, supplier_id')
          .or(`supplier_id.eq.${supplierId},name.ilike.%${effectiveSupplierName.replace(/[,()"%]/g, ' ').trim()}%`)
          .eq('organization_id', orgId)
      : supabase
          .from('subcontractors')
          .select('id, name, supplier_id')
          .eq('supplier_id', supplierId)
          .eq('organization_id', orgId),
  ]);

  const payments = (rawPayments || []).filter((p) => isValidPaymentVoucher(p));

  // 3. جلب مستخلصات مقاولي الباطن إن وجدت
  let subBillingsData: Record<string, any>[] = [];
  const matchedSubs = (matchedSubsRes.data || []) as SubcontractorRecord[];
  if (matchedSubs.length > 0) {
    const subIds = matchedSubs.map((s) => s.id);
    const { data: contracts } = await supabase
      .from('subcontractor_contracts')
      .select('id')
      .in('subcontractor_id', subIds)
      .eq('organization_id', orgId);

    if (contracts && contracts.length > 0) {
      const contractIds = contracts.map((c) => c.id);
      const { data: billings } = await supabase
        .from('subcontractor_billings')
        .select('id, billing_number, billing_date, net_amount')
        .in('contract_id', contractIds)
        .eq('organization_id', orgId)
        .not('status', 'in', '("draft","cancelled")');

      if (billings) subBillingsData = billings;
    }
  }

  // 4. جلب قيود اليومية اليدوية والافتتاحية المؤثرة على حسابات الموردين (بدون تصفية نصية مسبقة في PostgREST لتطابق 100% مع محرك قاعدة البيانات)
  const supplierAccountsOr =
    'code.ilike.201%,code.ilike.221%,code.ilike.2101%,code.ilike.2201%,code.eq.211,name.ilike.%الموردين%,name.ilike.%موردين%';

  const [unlinkedSupplierAccountLinesData, directPartySupplierLinesData, allSupplierLinkedEntriesData] = await Promise.all([
    fetchCompleteDataset<Record<string, any>>(async (from, to) =>
      supabase
        .from('journal_lines')
        .select(
          'id, debit, credit, description, party_type, party_id, journal_entries!inner(id, transaction_date, description, reference, status, related_document_id, related_document_type, organization_id), accounts!inner(code, name)'
        )
        .eq('journal_entries.status', 'posted')
        .is('journal_entries.related_document_id', null)
        .or(supplierAccountsOr, { foreignTable: 'accounts' })
        .or(orgOrNullFilter, { foreignTable: 'journal_entries' })
        .range(from, to)
    ),
    fetchCompleteDataset<Record<string, any>>(async (from, to) =>
      supabase
        .from('journal_lines')
        .select(
          'id, debit, credit, description, party_type, party_id, journal_entries!inner(id, transaction_date, description, reference, status, related_document_id, related_document_type, organization_id), accounts!inner(code, name)'
        )
        .eq('journal_entries.status', 'posted')
        .eq('party_type', 'supplier')
        .eq('party_id', supplierId)
        .or(supplierAccountsOr, { foreignTable: 'accounts' })
        .or(orgOrNullFilter, { foreignTable: 'journal_entries' })
        .range(from, to)
    ),
    fetchCompleteDataset<Record<string, any>>(async (from, to) =>
      supabase
        .from('journal_lines')
        .select(
          'id, debit, credit, description, party_type, party_id, journal_entries!inner(id, transaction_date, description, reference, status, related_document_id, related_document_type, organization_id), accounts!inner(code, name)'
        )
        .eq('journal_entries.status', 'posted')
        .eq('journal_entries.related_document_id', supplierId)
        .or(supplierAccountsOr, { foreignTable: 'accounts' })
        .or(orgOrNullFilter, { foreignTable: 'journal_entries' })
        .range(from, to)
    ),
  ]);

  // 5. تجميع الحركات وبناء مجموعة المراجع لمنع أي ازدواجية
  const allTrans: Array<{
    docId?: string;
    date: string;
    type: 'invoice' | 'payment' | 'return' | 'debit_note' | 'manual';
    ref: string;
    desc: string;
    credit: number;
    debit: number;
    paid_amount?: number;
  }> = [];

  const docRefs = new Set<string>();
  const addDocRef = (val: unknown) => {
    const cleaned = cleanDocumentReference(val);
    if (cleaned) docRefs.add(cleaned);
  };

  invoices.forEach((inv) => {
    addDocRef(inv.invoice_number);
    const pvPaidForThisInvoice = payments
      .filter((p) => p.notes && inv.invoice_number && p.notes.includes(inv.invoice_number))
      .reduce((s, p) => s + Number(p.amount || 0), 0);
    const immediatePaidAtCheckout = Math.max(0, Number(inv.paid_amount || 0) - pvPaidForThisInvoice);

    allTrans.push({
      docId: inv.id,
      date: normalizeDateOnly(inv.invoice_date),
      type: 'invoice',
      ref: inv.invoice_number || '-',
      desc: inv.notes?.trim() || 'فاتورة مشتريات',
      credit: Number(inv.total_amount || 0),
      debit: immediatePaidAtCheckout,
      paid_amount: Number(inv.paid_amount || 0),
    });
  });

  subBillingsData.forEach((sb) => {
    addDocRef(sb.billing_number);
    allTrans.push({
      docId: sb.id,
      date: normalizeDateOnly(sb.billing_date),
      type: 'invoice',
      ref: sb.billing_number || '-',
      desc: `مستخلص أعمال مقاول (${sb.billing_number || ''})`,
      credit: Number(sb.net_amount || 0),
      debit: 0,
    });
  });

  returns.forEach((ret) => {
    addDocRef(ret.return_number);
    allTrans.push({
      docId: ret.id,
      date: normalizeDateOnly(ret.return_date),
      type: 'return',
      ref: ret.return_number || '-',
      desc: ret.notes?.trim() || 'مرتجع مشتريات',
      credit: 0,
      debit: Number(ret.total_amount || 0),
    });
  });

  (rawPayments || []).forEach((pay) => addDocRef(pay.voucher_number));
  payments.forEach((pay) => {
    allTrans.push({
      docId: pay.id,
      date: normalizeDateOnly(pay.payment_date),
      type: 'payment',
      ref: pay.voucher_number || '-',
      desc: pay.notes?.trim() || 'سند صرف',
      credit: 0,
      debit: Number(pay.amount || 0),
    });
  });

  debitNotes.forEach((dn) => {
    addDocRef(dn.debit_note_number);
    allTrans.push({
      docId: dn.id,
      date: normalizeDateOnly(dn.note_date),
      type: 'debit_note',
      ref: dn.debit_note_number || '-',
      desc: dn.notes?.trim() || 'إشعار مدين',
      credit: 0,
      debit: Number(dn.total_amount || 0),
    });
  });

  cheques.forEach((chq) => {
    addDocRef(chq.cheque_number);
    allTrans.push({
      docId: chq.id,
      date: normalizeDateOnly(chq.created_at || chq.due_date),
      type: 'payment',
      ref: chq.cheque_number || '-',
      desc: `شيك رقم ${chq.cheque_number || ''} (استحقاق ${normalizeDateOnly(chq.due_date)})`,
      credit: 0,
      debit: Number(chq.amount || 0),
    });
  });

  rebates.forEach((reb) => {
    addDocRef(reb.settlement_number);
    allTrans.push({
      docId: reb.id,
      date: normalizeDateOnly(reb.period_end),
      type: 'debit_note',
      ref: reb.settlement_number || 'REB',
      desc: reb.notes?.trim() || `تسوية بونص ومستهدف مورد (${reb.settlement_number || ''})`,
      credit: 0,
      debit: Number(reb.total_claim_amount || 0),
    });
  });

  // 6. معالجة القيود الافتتاحية واليدوية بنفس القواعد الموحدة الصارمة
  let hasOpeningInTrans = false;
  const seenJournalLineKeys = new Set<string>();
  const combinedJournalLines = [
    ...(directPartySupplierLinesData || []),
    ...(allSupplierLinkedEntriesData || []),
    ...(unlinkedSupplierAccountLinesData || []),
  ];
  const supplierMatchTarget = { id: supplierId, name: effectiveSupplierName };

  combinedJournalLines.forEach((line, idx) => {
    const je = Array.isArray(line.journal_entries) ? line.journal_entries[0] : line.journal_entries;
    const acc = Array.isArray(line.accounts) ? line.accounts[0] : line.accounts;
    if (!je || !isSupplierControlAccount(acc)) return;
    if (je.organization_id && je.organization_id !== orgId) return;

    const lineKey = line.id
      ? `id_${line.id}`
      : `${je.id || idx}_${Number(line.debit || 0)}_${Number(line.credit || 0)}_${acc?.code || ''}`;
    if (seenJournalLineKeys.has(lineKey)) return;

    if (!matchesJournalEntryToSupplier(je, supplierMatchTarget, docRefs, allSuppliersList, {
      party_type: line.party_type,
      party_id: line.party_id,
      description: line.description,
    })) {
      return;
    }

    // منع تكرار مستند مسجل مسبقاً بـ docId
    if (je.related_document_id && allTrans.some((t) => t.docId && t.docId === je.related_document_id)) {
      return;
    }

    seenJournalLineKeys.add(lineKey);
    const isOpening = isOpeningBalanceEntry(je);
    if (isOpening) {
      hasOpeningInTrans = true;
    }

    const lineDesc = (line.description || '').trim();
    const jeDesc = (je.description || '').trim();
    const displayDesc = lineDesc && jeDesc && lineDesc !== jeDesc
      ? `${jeDesc} — ${lineDesc}`
      : (lineDesc || jeDesc || (isOpening ? `رصيد افتتاحي للمورد: ${effectiveSupplierName}` : 'قيد يومية'));

    allTrans.push({
      docId: je.id,
      date: normalizeDateOnly(je.transaction_date),
      type: 'manual',
      ref: je.reference || (isOpening ? 'OP-SUPP' : 'JV'),
      desc: displayDesc,
      credit: Number(line.credit || 0),
      debit: Number(line.debit || 0),
    });
  });

  // 7. الرصيد الافتتاحي من بطاقة المورد (يدعم الموجب والسالب إذا لم يوجد قيد افتتاحي)
  if (!hasOpeningInTrans && Math.abs(rawOpening) > 0.001) {
    allTrans.push({
      date: normalizeDateOnly(supplierRecord?.created_at, startDate || '1900-01-01'),
      type: 'manual',
      ref: 'OP-SUPP',
      desc: `رصيد افتتاحي للمورد: ${effectiveSupplierName}`,
      credit: rawOpening > 0 ? rawOpening : 0,
      debit: rawOpening < 0 ? Math.abs(rawOpening) : 0,
    });
  }

  // ترتيب زمني حتمي بصيغة YYYY-MM-DD
  allTrans.sort((a, b) => a.date.localeCompare(b.date));

  let openBal = 0;
  const periodTrans: SupplierLedgerTransaction[] = [];

  allTrans.forEach((t, idx) => {
    if (startDate && t.date && t.date < startDate) {
      openBal += t.credit - t.debit;
    } else if (!endDate || !t.date || t.date <= endDate) {
      periodTrans.push({
        id: t.docId ? `${t.docId}-${t.type}-${idx}` : `trans-${idx}`,
        docId: t.docId,
        date: t.date,
        type: t.type,
        reference: t.ref,
        description: t.desc,
        debit: t.debit,
        credit: t.credit,
        paid_amount: t.paid_amount,
        balance: 0,
      });
    }
  });

  let runningBal = Math.round(openBal * 100) / 100;
  const finalTrans = periodTrans.map((t) => {
    runningBal = Math.round((runningBal + (t.credit - t.debit)) * 100) / 100;
    return { ...t, balance: runningBal };
  });

  return {
    supplier: supplierRecord
      ? {
          id: supplierRecord.id,
          name: supplierRecord.name,
          phone: supplierRecord.phone,
          opening_balance: supplierRecord.opening_balance,
          created_at: supplierRecord.created_at,
        }
      : effectiveSupplierName
      ? { id: supplierId, name: effectiveSupplierName, opening_balance: rawOpening }
      : null,
    openingBalance: Math.round(openBal * 100) / 100,
    closingBalance: Math.round(runningBal * 100) / 100,
    transactions: [...finalTrans].reverse(),
  };
}

/**
 * جلب رصيد مورد فردي بدقة فورية فائقة مطابقة 100% لكشف الحساب
 * تشمل: الفواتير، السدادات، الشيكات، مستخلصات المقاولين، البوانص، وقيود اليومية اليدوية والافتتاحية
 */
export async function fetchSingleSupplierBalance(
  supplierId: string,
  orgId: string,
  supplierName?: string,
  forceRefresh = false
): Promise<number> {
  if (!supplierId || !orgId) return 0;

  const cacheKey = `${orgId}_${supplierId}`;
  if (!forceRefresh) {
    const cached = singleSupplierCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < BALANCE_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  try {
    const ledger = await fetchSupplierStatementLedger(supplierId, orgId, { supplierName });
    const rounded = Math.round(ledger.closingBalance * 100) / 100;
    singleSupplierCache.set(cacheKey, { data: rounded, timestamp: Date.now() });
    return rounded;
  } catch (err) {
    logger.warn('[balanceService] fetchSingleSupplierBalance calculation error, falling back:', err);
    const balances = await fetchAllSupplierBalances(orgId);
    return balances.get(supplierId) || 0;
  }
}

/**
 * جلب أرصدة العملاء بالكامل (Map: customerId -> balance)
 * الأولوية 1: استدعاء دالة قاعدة البيانات السريعة get_all_customer_balances_fast
 * الأولوية 2: تجميع المتصفح كاحتياطي أمان (Fallback)
 */
export async function fetchAllCustomerBalances(orgId: string): Promise<Map<string, number>> {
  const balances = new Map<string, number>();
  if (!orgId) return balances;

  const cached = customerBalancesCache.get(orgId);
  if (cached && (Date.now() - cached.timestamp < BALANCE_CACHE_TTL_MS)) {
    return new Map(cached.data);
  }

  // 1. محاولة جلب الأرصدة عبر محرك قاعدة البيانات المباشر
  try {
    const { data: rpcRows, error: rpcError } = await (supabase.rpc as unknown as SupabaseRpcCaller)('get_all_customer_balances_fast', {
      p_org_id: orgId,
      p_search: null,
      p_limit: 10000,
      p_offset: 0
    });

    if (!rpcError && Array.isArray(rpcRows)) {
      (rpcRows as RawBalanceRpcRow[]).forEach((row: RawBalanceRpcRow) => {
        if (row.customer_id) {
          balances.set(row.customer_id, Number(row.balance ?? row.final_balance ?? 0));
        }
      });
      customerBalancesCache.set(orgId, { data: new Map(balances), timestamp: Date.now() });
      return balances;
    }
  } catch (rpcEx) {
    logger.warn('[balanceService] Fast customer RPC failed, falling back to dataset calculation:', rpcEx);
  }

  // 2. الاحتياطي: التجميع بالمتصفح
  const filter = { organization_id: orgId };

  const [
    customers,
    invoices,
    receipts,
    creditNotes,
    cheques,
    projectBillings
  ] = await Promise.all([
    fetchCompleteDataset(async (from, to) => supabase.from('customers').select('id, opening_balance').match(filter).is('deleted_at', null).range(from, to)),
    fetchCompleteDataset(async (from, to) => supabase.from('invoices').select('customer_id, total_amount, paid_amount').match(filter).neq('status', 'draft').neq('status', 'cancelled').neq('status', 'rejected').range(from, to)),
    fetchCompleteDataset(async (from, to) => supabase.from('receipt_vouchers').select('customer_id, amount, notes, status, deleted_at').match(filter).not('customer_id', 'is', null).is('deleted_at', null).range(from, to)),
    fetchCompleteDataset(async (from, to) => supabase.from('credit_notes').select('customer_id, total_amount').match(filter).eq('status', 'posted').range(from, to)),
    fetchCompleteDataset(async (from, to) => supabase.from('cheques').select('party_id, amount').match(filter).eq('type', 'incoming').neq('status', 'rejected').range(from, to)),
    fetchCompleteDataset(async (from, to) => supabase.from('project_progress_billings').select('net_amount, projects(customer_id)').match(filter).neq('status', 'draft').range(from, to))
  ]);

  if (!customers) return balances;

  const validReceipts = (receipts || []).filter((r: Record<string, any>) => {
    if (r.deleted_at) return false;
    const st = (r.status || '').toLowerCase();
    if (st === 'rejected' || st === 'cancelled' || st === 'draft' || st === 'pending_approval') return false;
    const notes = (r.notes || '').trim();
    if (notes.startsWith('[مرفوض') || notes.startsWith('[معلق للاعتماد')) return false;
    return true;
  });

  // 🛡️ تجميع القيم مسبقاً في قواميس O(1) لتسريع المعالجة بآلاف المرات ومنع تجميد المتصفح
  const invoiceNetByCust = new Map<string, number>();
  invoices?.forEach((inv: Record<string, any>) => {
    if (inv.customer_id) {
      const net = Number(inv.total_amount || 0) - Number(inv.paid_amount || 0);
      invoiceNetByCust.set(inv.customer_id, (invoiceNetByCust.get(inv.customer_id) || 0) + net);
    }
  });

  const projectBillingsByCust = new Map<string, number>();
  projectBillings?.forEach((p: Record<string, any>) => {
    const proj = Array.isArray(p.projects) ? p.projects[0] : p.projects;
    const custId = proj?.customer_id || p.customer_id;
    if (custId) {
      projectBillingsByCust.set(custId, (projectBillingsByCust.get(custId) || 0) + Number(p.net_amount || 0));
    }
  });

  const receiptsByCust = new Map<string, number>();
  validReceipts?.forEach((r: Record<string, any>) => {
    if (r.customer_id) {
      receiptsByCust.set(r.customer_id, (receiptsByCust.get(r.customer_id) || 0) + Number(r.amount || 0));
    }
  });

  const creditNotesByCust = new Map<string, number>();
  creditNotes?.forEach((c: Record<string, any>) => {
    if (c.customer_id) {
      creditNotesByCust.set(c.customer_id, (creditNotesByCust.get(c.customer_id) || 0) + Number(c.total_amount || 0));
    }
  });

  const chequesByCust = new Map<string, number>();
  cheques?.forEach((c: Record<string, any>) => {
    if (c.party_id) {
      chequesByCust.set(c.party_id, (chequesByCust.get(c.party_id) || 0) + Number(c.amount || 0));
    }
  });

  customers.forEach(customer => {
    const opening = Number(customer.opening_balance || 0);
    const totalInvoiced = invoiceNetByCust.get(customer.id) || 0;
    const totalProjectBillings = projectBillingsByCust.get(customer.id) || 0;
    const totalReceipts = receiptsByCust.get(customer.id) || 0;
    const totalCreditNotes = creditNotesByCust.get(customer.id) || 0;
    const totalCheques = chequesByCust.get(customer.id) || 0;

    balances.set(customer.id, opening + totalInvoiced + totalProjectBillings - totalReceipts - totalCreditNotes - totalCheques);
  });

  customerBalancesCache.set(orgId, { data: new Map(balances), timestamp: Date.now() });
  return balances;
}

/**
 * جلب أرصدة الموردين مع الترقيم الصفحي والبحث المباشر من السيرفر (Server-Side Pagination)
 */
export async function fetchPaginatedSupplierBalances(
  orgId: string,
  options?: { search?: string; page?: number; pageSize?: number }
): Promise<PaginatedBalanceResult<SupplierBalanceSummaryRow>> {
  const page = Math.max(1, options?.page || 1);
  const pageSize = Math.max(1, options?.pageSize || 50);
  const offset = (page - 1) * pageSize;
  const search = options?.search?.trim() || null;

  try {
    const { data, error } = await (supabase.rpc as unknown as SupabaseRpcCaller)('get_all_supplier_balances_fast', {
      p_org_id: orgId,
      p_search: search,
      p_limit: pageSize,
      p_offset: offset
    });

    if (!error && Array.isArray(data)) {
      const rows = data as SupplierBalanceSummaryRow[];
      const totalCount = rows.length > 0 ? Number(rows[0].total_count || 0) : 0;
      return {
        data: rows,
        totalCount
      };
    }
  } catch (err) {
    logger.warn('[balanceService] Error in fetchPaginatedSupplierBalances:', err);
  }

  return { data: [], totalCount: 0 };
}

/**
 * جلب أرصدة العملاء مع الترقيم الصفحي والبحث المباشر من السيرفر (Server-Side Pagination)
 */
export async function fetchPaginatedCustomerBalances(
  orgId: string,
  options?: { search?: string; page?: number; pageSize?: number }
): Promise<PaginatedBalanceResult<CustomerBalanceSummaryRow>> {
  const page = Math.max(1, options?.page || 1);
  const pageSize = Math.max(1, options?.pageSize || 50);
  const offset = (page - 1) * pageSize;
  const search = options?.search?.trim() || null;

  try {
    const { data, error } = await (supabase.rpc as unknown as SupabaseRpcCaller)('get_all_customer_balances_fast', {
      p_org_id: orgId,
      p_search: search,
      p_limit: pageSize,
      p_offset: offset
    });

    if (!error && Array.isArray(data)) {
      const rows = data as CustomerBalanceSummaryRow[];
      const totalCount = rows.length > 0 ? Number(rows[0].total_count || 0) : 0;
      return {
        data: rows,
        totalCount
      };
    }
  } catch (err) {
    logger.warn('[balanceService] Error in fetchPaginatedCustomerBalances:', err);
  }

  return { data: [], totalCount: 0 };
}

/**
 * جلب تقرير أعمار ديون العملاء المباشر من قاعدة البيانات
 */
export async function fetchCustomerAgingLedger(orgId: string): Promise<AgingLedgerRow[]> {
  try {
    const { data, error } = await (supabase.rpc as unknown as SupabaseRpcCaller)('get_customer_aging_ledger', {
      p_org_id: orgId
    });

    if (!error && Array.isArray(data)) {
      return (data as RawCustomerAgingRpcRow[]).map((row: RawCustomerAgingRpcRow) => ({
        party_id: row.customer_id,
        party_name: row.customer_name,
        phone: row.phone,
        range_0_30: Number(row.range_0_30 || 0),
        range_31_60: Number(row.range_31_60 || 0),
        range_61_90: Number(row.range_61_90 || 0),
        range_90_plus: Number(row.range_90_plus || 0),
        total_balance: Number(row.total_balance || 0)
      }));
    }
  } catch (err) {
    logger.warn('[balanceService] Error in fetchCustomerAgingLedger:', err);
  }
  return [];
}

/**
 * جلب تقرير أعمار ديون الموردين المباشر من قاعدة البيانات
 */
export async function fetchSupplierAgingLedger(orgId: string): Promise<AgingLedgerRow[]> {
  try {
    const { data, error } = await (supabase.rpc as unknown as SupabaseRpcCaller)('get_supplier_aging_ledger', {
      p_org_id: orgId
    });

    if (!error && Array.isArray(data)) {
      return (data as RawSupplierAgingRpcRow[]).map((row: RawSupplierAgingRpcRow) => ({
        party_id: row.supplier_id,
        party_name: row.supplier_name,
        phone: row.phone,
        range_0_30: Number(row.range_0_30 || 0),
        range_31_60: Number(row.range_31_60 || 0),
        range_61_90: Number(row.range_61_90 || 0),
        range_90_plus: Number(row.range_90_plus || 0),
        total_balance: Number(row.total_balance || 0)
      }));
    }
  } catch (err) {
    logger.warn('[balanceService] Error in fetchSupplierAgingLedger:', err);
  }
  return [];
}
