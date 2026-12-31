import { logger } from '../../../../utils/logger';
import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../../../../supabaseClient';
import { useAccounting } from '../../../../context/AccountingContext';
import { useToast } from '../../../../context/ToastContext';
import { escapeHtml } from '../../../../utils/htmlSanitizer';
import { printHtmlDocument } from '../../../../utils/printHtml';
import { getCategoryPathLabel } from '../../../../utils/categoryTree';
import { getLocalDateString } from '../../../../utils/formatters';
import { POS_FRONTLINE_ROLES } from '../../../../utils/permissionEngine';
import PosBookingsReportModal from './PosBookingsReportModal';
import PaginationBar from '../../../../components/PaginationBar';
import RetailPosShiftCloseModal, { type ShiftReconciliationPayload } from './RetailPosShiftCloseModal';
import { calculateClosingShiftSummary } from '../../services/posShiftService';
import type { ShiftSummaryData } from '../../../../types';
import {
  ShiftDrawerTransaction,
  ShiftRecord,
  ShiftOrderItem,
  ShiftSoldItemSummary,
  OrderRecord,
  getShiftPeriodType,
} from './shiftHistoryTypes';
import {
  buildZReportHtml,
  buildShiftOrdersStatementHtml,
  buildShiftSoldItemsStatementHtml,
  buildShiftDrawerStatementHtml,
} from './shiftHistoryPrint';
import { ShiftOrdersDrilldownModal } from './ShiftOrdersDrilldownModal';
export type {
  ShiftDrawerTransaction,
  ShiftRecord,
  ShiftOrderItem,
  ShiftSoldItemSummary,
  OrderRecord,
};
import {
  Clock,
  Printer,
  Calendar,
  Building2,
  Users,
  Search,
  Filter,
  ArrowUpDown,
  Download,
  Receipt,
  CheckCircle2,
  AlertTriangle,
  FileText,
  DollarSign,
  CreditCard,
  Zap,
  Smartphone,
  Eye,
  X,
  RefreshCw,
  Sun,
  Moon,
  ChevronRight,
  ExternalLink,
  Lock,
  Unlock,
  Loader2,
  Package
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { useNavigate } from 'react-router-dom';

export default function CashierShiftsHistory() {
  const { organization, currentUser, currentSelectedOrgId, currencySymbol = 'ج.م', categories = [], products = [], can } = useAccounting() as any;
  const { showToast } = useToast();
  const navigate = useNavigate();

  const normalizedRole = String(currentUser?.role || '').toLowerCase().trim();
  const isFrontlineCashier = POS_FRONTLINE_ROLES.has(normalizedRole);
  const isPrivilegedBackoffice = ['super_admin', 'admin', 'owner', 'manager', 'demo'].includes(normalizedRole);
  const canCloseOpenShift =
    !isFrontlineCashier &&
    (isPrivilegedBackoffice ||
      !can ||
      can('retail', 'shifts_manage') ||
      can('accounting', 'manage') ||
      can('restaurant', 'manage'));
  const hasShiftReportAccess =
    !isFrontlineCashier &&
    (isPrivilegedBackoffice ||
      !can ||
      can('retail', 'shifts_manage') ||
      can('reports', 'view') ||
      can('reports', 'general_view') ||
      can('accounting', 'view') ||
      can('restaurant', 'manage') ||
      can('sales', 'view'));

  // 1. Data States
  const [shifts, setShifts] = useState<ShiftRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [organizationsList, setOrganizationsList] = useState<{ id: string; name: string }[]>([]);
  const [cashiersList, setCashiersList] = useState<{ id: string; full_name: string }[]>([]);
  const [terminalsList, setTerminalsList] = useState<{ id: string; name: string }[]>([]);

  // 2. Filter States
  const [selectedOrgId, setSelectedOrgId] = useState<string>('ALL');
  const [selectedCashierId, setSelectedCashierId] = useState<string>('ALL');
  const [startDate, setStartDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return getLocalDateString(d);
  });
  const [endDate, setEndDate] = useState<string>(() => getLocalDateString());
  const [isBookingsModalOpen, setIsBookingsModalOpen] = useState<boolean>(false);
  const [shiftPeriod, setShiftPeriod] = useState<'ALL' | 'MORNING' | 'EVENING'>('ALL');
  const [shiftStatus, setShiftStatus] = useState<'ALL' | 'CLOSED' | 'OPEN'>('ALL');
  const [diffFilter, setDiffFilter] = useState<'ALL' | 'BALANCED' | 'DEFICIT' | 'SURPLUS'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);

  // 3. Drill-down Order Details Modal
  const [selectedShiftForOrders, setSelectedShiftForOrders] = useState<ShiftRecord | null>(null);
  const [shiftOrders, setShiftOrders] = useState<OrderRecord[]>([]);
  const [shiftDrawerTrans, setShiftDrawerTrans] = useState<ShiftDrawerTransaction[]>([]);
  const [modalTab, setModalTab] = useState<'ORDERS' | 'ITEMS' | 'DRAWER'>('ORDERS');

  const shiftSoldItems = useMemo<ShiftSoldItemSummary[]>(() => {
    const map = new Map<string, ShiftSoldItemSummary>();
    for (const ord of shiftOrders) {
      for (const it of ord.items || []) {
        const key = it.productId || it.productName;
        const existing = map.get(key);
        if (existing) {
          existing.quantity += it.quantity;
          existing.totalAmount += it.totalPrice;
        } else {
          map.set(key, {
            productId: it.productId,
            productName: it.productName,
            sku: it.sku,
            categoryName: it.categoryName,
            unitLabel: it.unitLabel,
            quantity: it.quantity,
            totalAmount: it.totalPrice,
          });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => b.totalAmount - a.totalAmount);
  }, [shiftOrders]);
  const [loadingShiftOrders, setLoadingShiftOrders] = useState(false);
  const [repostingShiftId, setRepostingShiftId] = useState<string | null>(null);
  const [isBatchReposting, setIsBatchReposting] = useState(false);

  // 4. Close Open Shift Modal State
  const [shiftToClose, setShiftToClose] = useState<ShiftRecord | null>(null);
  const [closeShiftSummary, setCloseShiftSummary] = useState<ShiftSummaryData | null>(null);
  const [preparingCloseShiftId, setPreparingCloseShiftId] = useState<string | null>(null);
  const [actualCashToClose, setActualCashToClose] = useState<number>(0);
  const [closingNotesInput, setClosingNotesInput] = useState<string>('');
  const [isClosingShift, setIsClosingShift] = useState<boolean>(false);

  // Load Branches & Cashiers lists
  useEffect(() => {
    if (!hasShiftReportAccess) return;
    const loadMetadata = async () => {
      try {
        const [orgsRes, profilesRes, terminalsRes] = await Promise.allSettled([
          supabase.from('organizations').select('id, name').order('name'),
          supabase.from('profiles').select('id, full_name').order('full_name'),
          supabase.from('pos_terminals').select('id, name')
        ]);
        if (orgsRes.status === 'fulfilled' && orgsRes.value.data) setOrganizationsList(orgsRes.value.data);
        if (profilesRes.status === 'fulfilled' && profilesRes.value.data) setCashiersList(profilesRes.value.data);
        if (terminalsRes.status === 'fulfilled' && terminalsRes.value.data) setTerminalsList(terminalsRes.value.data);
      } catch (err) {
        logger.warn('Error loading filter metadata:', err);
      }
    };
    loadMetadata();
  }, [hasShiftReportAccess]);

  // Sync selected branch with global context if chosen
  useEffect(() => {
    if (currentSelectedOrgId) {
      setSelectedOrgId(currentSelectedOrgId);
    }
  }, [currentSelectedOrgId]);

  // Fetch shifts
  const fetchShifts = async () => {
    setLoading(true);
    try {
      let query = supabase
        .from('shifts')
        .select('id, organization_id, user_id, terminal_id, cashier_id, start_time, end_time, status, opening_balance, closing_balance, actual_cash, expected_cash, difference, total_gross_sales, total_cash_sales, total_card_sales, total_instapay_sales, total_wallet_sales, total_redeemed_deposits, total_credit_sales, total_paid_ins, total_paid_outs, total_safe_drops, total_custodian_advances, total_cash_returns, total_cash_deposits_in, total_wallet_deposits_in, total_instapay_deposits_in, total_card_deposits_in, total_cash_deposits_refund, total_wallet_deposits_refund, total_instapay_deposits_refund, non_cash_reconciliation, notes, closing_journal_entry_id, treasury_account_id')
        .order('start_time', { ascending: false });

      if (selectedOrgId && selectedOrgId !== 'ALL') {
        query = query.eq('organization_id', selectedOrgId);
      }
      if (selectedCashierId && selectedCashierId !== 'ALL') {
        query = query.eq('user_id', selectedCashierId);
      }
      if (startDate && endDate) {
        const startIso = new Date(`${startDate}T00:00:00.000`).toISOString();
        const endIso = new Date(`${endDate}T23:59:59.999`).toISOString();
        // تشمل الورديات التي بدأت في الفترة أو أُغلقت خلال الفترة (لمنع اختفاء الورديات الممتدة عبر الأيام)
        query = query.or(
          `and(start_time.gte.${startIso},start_time.lte.${endIso}),and(end_time.gte.${startIso},end_time.lte.${endIso})`
        );
      } else if (startDate) {
        const startIso = new Date(`${startDate}T00:00:00.000`).toISOString();
        query = query.or(`start_time.gte.${startIso},end_time.gte.${startIso}`);
      } else if (endDate) {
        const endIso = new Date(`${endDate}T23:59:59.999`).toISOString();
        query = query.lte('start_time', endIso);
      }
      if (shiftStatus !== 'ALL') {
        query = query.eq('status', shiftStatus);
      }

      const { data, error } = await query.limit(200);

      if (error) throw error;

      // In-memory mapping to avoid PostgREST relationship/foreign-key cache errors
      const orgMap = new Map<string, string>(organizationsList.map(o => [o.id, o.name]));
      const cashierMap = new Map<string, string>(cashiersList.map(c => [c.id, c.full_name]));
      const terminalMap = new Map<string, string>(terminalsList.map(t => [t.id, t.name]));

      // Check missing cashiers
      const missingUserIds = (data || [])
        .map((s: Record<string, unknown>) => s.user_id as string)
        .filter((uid: string) => uid && !cashierMap.has(uid));
      if (missingUserIds.length > 0) {
        try {
          const { data: profs } = await supabase
            .from('profiles')
            .select('id, full_name')
            .in('id', Array.from(new Set(missingUserIds)));
          if (profs) profs.forEach((p: { id: string; full_name: string }) => cashierMap.set(p.id, p.full_name));
        } catch (_) {}
      }

      // Check missing orgs
      const missingOrgIds = (data || [])
        .map((s: Record<string, unknown>) => s.organization_id as string)
        .filter((oid: string) => oid && !orgMap.has(oid));
      if (missingOrgIds.length > 0) {
        try {
          const { data: orgs } = await supabase
            .from('organizations')
            .select('id, name')
            .in('id', Array.from(new Set(missingOrgIds)));
          if (orgs) orgs.forEach((o: { id: string; name: string }) => orgMap.set(o.id, o.name));
        } catch (_) {}
      }

      // Check missing terminals
      const missingTerminalIds = (data || [])
        .map((s: Record<string, unknown>) => (s.terminal_id || s.pos_terminal_id) as string)
        .filter((tid: string) => tid && !terminalMap.has(tid));
      if (missingTerminalIds.length > 0) {
        try {
          const { data: terms } = await supabase
            .from('pos_terminals')
            .select('id, name')
            .in('id', Array.from(new Set(missingTerminalIds)));
          if (terms) terms.forEach((t: { id: string; name: string }) => terminalMap.set(t.id, t.name));
        } catch (_) {}
      }

      const formatted: ShiftRecord[] = (data || []).map((s: Record<string, unknown>) => ({
        ...s,
        opening_balance: Number(s.opening_balance || 0),
        actual_cash: s.actual_cash !== null && s.actual_cash !== undefined ? Number(s.actual_cash) : undefined,
        expected_cash: s.expected_cash !== null && s.expected_cash !== undefined ? Number(s.expected_cash) : undefined,
        difference: s.difference !== null && s.difference !== undefined ? Number(s.difference) : undefined,
        total_gross_sales: Number(s.total_gross_sales || 0),
        total_cash_sales: Number(s.total_cash_sales || 0),
        total_card_sales: Number(s.total_card_sales || 0),
        total_instapay_sales: Number(s.total_instapay_sales || 0),
        total_wallet_sales: Number(s.total_wallet_sales || 0),
        total_redeemed_deposits: Number(s.total_redeemed_deposits || 0),
        total_credit_sales: Number(s.total_credit_sales || 0),
        total_paid_ins: Number(s.total_paid_ins || 0),
        total_paid_outs: Number(s.total_paid_outs || 0),
        total_safe_drops: Number(s.total_safe_drops || 0),
        total_custodian_advances: Number(s.total_custodian_advances || 0),
        total_cash_returns: Number(s.total_cash_returns || 0),
        total_cash_deposits_in: Number(s.total_cash_deposits_in || 0),
        total_wallet_deposits_in: Number(s.total_wallet_deposits_in || 0),
        total_instapay_deposits_in: Number(s.total_instapay_deposits_in || 0),
        total_card_deposits_in: Number(s.total_card_deposits_in || 0),
        total_deposits_in: (Number(s.total_cash_deposits_in || 0) + Number(s.total_wallet_deposits_in || 0) + Number(s.total_instapay_deposits_in || 0) + Number(s.total_card_deposits_in || 0)),
        total_cash_deposits_refund: Number(s.total_cash_deposits_refund || 0),
        total_wallet_deposits_refund: Number(s.total_wallet_deposits_refund || 0),
        total_instapay_deposits_refund: Number(s.total_instapay_deposits_refund || 0),
        total_deposits_refund: (Number(s.total_cash_deposits_refund || 0) + Number(s.total_wallet_deposits_refund || 0) + Number(s.total_instapay_deposits_refund || 0)),
        cashier_name: cashierMap.get(s.user_id as string) || (s.cashier_name as string) || 'كاشير غير محدد',
        org_name: orgMap.get(s.organization_id as string) || organization?.name || 'الفرع الرئيسي',
        terminal_name: terminalMap.get((s.terminal_id || s.pos_terminal_id) as string) || (s.terminal_name as string) || 'جهاز كاشير'
      } as ShiftRecord));

      setShifts(formatted);
    } catch (err: unknown) {
      logger.error('Error fetching shifts history:', err);
      const msg = err instanceof Error ? err.message : '';
      showToast('تعذر تحميل سجل الورديات: ' + msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  // 🔄 إعادة توليد وترحيل القيد لوردية محددة
  const handleRepostShift = async (shift: ShiftRecord) => {
    setRepostingShiftId(shift.id);
    try {
      const { data: res, error } = await supabase.rpc('repost_unposted_shift', {
        p_shift_id: shift.id
      });
      if (error) throw error;
      if (res && res.success === false) {
        showToast('تنبيه: ' + (res.error || 'تعذر ترحيل الوردية'), 'warning');
      } else {
        showToast('تم ترحيل وتوليد القيد المحاسبي للوردية بنجاح ✔️', 'success');
        await fetchShifts();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('فشل ترحيل القيد: ' + msg, 'error');
    } finally {
      setRepostingShiftId(null);
    }
  };

  // 🚀 ترحيل كافة الورديات المعلقة دفعة واحدة
  const handleBatchRepost = async () => {
    if (!window.confirm('هل تريد محاولة توليد وترحيل القيود المحاسبية لكافة الورديات المعلقة دفعة واحدة؟')) return;
    setIsBatchReposting(true);
    try {
      const { data: res, error } = await supabase.rpc('repost_all_unposted_shifts', {
        p_org_id: selectedOrgId && selectedOrgId !== 'ALL' ? selectedOrgId : null
      });
      if (error) throw error;
      showToast(`اكتملت العملية: تم ترحيل ${res?.posted_count || 0} وردية بنجاح 🏁`, 'success');
      await fetchShifts();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('تعذر الترحيل الجماعي: ' + msg, 'error');
    } finally {
      setIsBatchReposting(false);
    }
  };

  // 🔒 فتح نافذة جرد وإغلاق وردية مفتوحة من سجل الورديات
  const handleOpenCloseShiftModal = async (shift: ShiftRecord) => {
    setPreparingCloseShiftId(shift.id);
    try {
      const { summary, calculatedExpectedCash } = await calculateClosingShiftSummary(
        supabase,
        {
          id: shift.id,
          opening_balance: shift.opening_balance,
          start_time: shift.start_time,
        },
        shift.user_id,
        0
      );
      setShiftToClose(shift);
      setCloseShiftSummary(summary as ShiftSummaryData);
      setActualCashToClose(calculatedExpectedCash);
      setClosingNotesInput(`إغلاق إداري للوردية (${shift.id.substring(0, 6)}) من سجل الورديات`);
    } catch (err: unknown) {
      logger.error('Error preparing shift close from history:', err);
      const msg = err instanceof Error ? err.message : String(err);
      showToast('تعذر تحميل ملخص إغلاق الوردية: ' + msg, 'error');
    } finally {
      setPreparingCloseShiftId(null);
    }
  };

  const handleConfirmCloseOpenShift = async (reconciliation?: ShiftReconciliationPayload) => {
    if (!shiftToClose) return;
    const expectedCashVal = Number(closeShiftSummary?.expected_cash || 0);
    if (
      actualCashToClose === 0 &&
      expectedCashVal > 0 &&
      !window.confirm(
        `تنبيه هام: المبلغ الفعلي المدخل 0.00 ${currencySymbol} بينما المتوقع ${expectedCashVal.toFixed(2)} ${currencySymbol}. سيتم تسجيل هذا الفارق كعجز بالكامل. هل تريد المتابعة؟`
      )
    ) {
      return;
    }

    setIsClosingShift(true);
    try {
      const targetOrgId =
        shiftToClose.organization_id ||
        (organization as { id?: string } | null)?.id ||
        currentUser?.organization_id;

      const { error } = await supabase.rpc('close_shift', {
        p_shift_id: shiftToClose.id,
        p_actual_cash: Number(actualCashToClose),
        p_notes: closingNotesInput.trim() || 'إغلاق إداري للوردية من سجل الورديات',
        p_org_id: targetOrgId,
        p_reconciliation: reconciliation || null,
      });

      if (error) throw error;

      showToast('تم إغلاق الوردية وترحيل القيد المحاسبي بنجاح ✔️', 'success');
      setShiftToClose(null);
      setCloseShiftSummary(null);
      await fetchShifts();
    } catch (err: unknown) {
      logger.error('Error closing open shift from history:', err);
      const msg = err instanceof Error ? err.message : (err as { message?: string })?.message || String(err);
      showToast('فشل إغلاق الوردية: ' + msg, 'error');
    } finally {
      setIsClosingShift(false);
    }
  };

  // حصر عدد الورديات المغلقة التي لم يتولد عنها قيد ولها مبيعات
  const unpostedCount = useMemo(() => {
    return shifts.filter(s => s.status === 'CLOSED' && !s.closing_journal_entry_id && ((s.total_gross_sales || 0) > 0 || (s.actual_cash || 0) > 0)).length;
  }, [shifts]);

  useEffect(() => {
    if (!hasShiftReportAccess) {
      setLoading(false);
      return;
    }
    fetchShifts();
  }, [hasShiftReportAccess, selectedOrgId, selectedCashierId, startDate, endDate, shiftStatus]);

  // Filtered shifts in-memory (search, morning/evening, diff)
  const filteredShifts = useMemo(() => {
    return shifts.filter(s => {
      // Period filter
      if (shiftPeriod !== 'ALL') {
        const period = getShiftPeriodType(s.start_time);
        if (period !== shiftPeriod) return false;
      }
      // Difference filter
      if (diffFilter !== 'ALL') {
        const diff = s.difference ?? 0;
        if (diffFilter === 'BALANCED' && Math.abs(diff) > 0.05) return false;
        if (diffFilter === 'DEFICIT' && diff >= -0.05) return false;
        if (diffFilter === 'SURPLUS' && diff <= 0.05) return false;
      }
      // Query search
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchCashier = s.cashier_name?.toLowerCase().includes(q);
        const matchOrg = s.org_name?.toLowerCase().includes(q);
        const matchTerminal = s.terminal_name?.toLowerCase().includes(q);
        const matchId = s.id?.toLowerCase().includes(q);
        if (!matchCashier && !matchOrg && !matchTerminal && !matchId) return false;
      }
      return true;
    });
  }, [shifts, shiftPeriod, diffFilter, searchQuery]);

  useEffect(() => {
    setPage(1);
  }, [selectedOrgId, selectedCashierId, startDate, endDate, shiftPeriod, shiftStatus, diffFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredShifts.length / pageSize));
  const paginatedShifts = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredShifts.slice(start, start + pageSize);
  }, [filteredShifts, page, pageSize]);

  // KPI calculations
  const kpis = useMemo(() => {
    let grossSales = 0;
    let cashSales = 0;
    let nonCashSales = 0;
    let totalDiff = 0;
    let deficitCount = 0;

    filteredShifts.forEach(s => {
      grossSales += s.total_gross_sales || 0;
      cashSales += s.total_cash_sales || 0;
      nonCashSales += (s.total_card_sales || 0) + (s.total_instapay_sales || 0) + (s.total_wallet_sales || 0);
      const diff = s.difference || 0;
      totalDiff += diff;
      if (diff < -0.05) deficitCount++;
    });

    return {
      count: filteredShifts.length,
      grossSales,
      cashSales,
      nonCashSales,
      totalDiff,
      deficitCount
    };
  }, [filteredShifts]);

  // Print Z-Report for a specific shift
  const printZReport = (shift: ShiftRecord) => {
    const html = buildZReportHtml(shift, currencySymbol);
    if (!printHtmlDocument(html, { windowFeatures: 'width=450,height=700', delayMs: 300 })) {
      showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'info');
    }
  };

  // Open Shift Sales Orders Drill-down
  const handleOpenShiftOrders = async (shift: ShiftRecord) => {
    setSelectedShiftForOrders(shift);
    setModalTab('ORDERS');
    setLoadingShiftOrders(true);
    try {
      // جلب حركات الدرج والعربونات للوردية
      try {
        const { data: dTrans } = await supabase
          .from('pos_drawer_transactions')
          .select('id, transaction_type, amount, payment_method, reason, custodian_or_payer_name, customer_phone, delivery_date, booking_notes, created_at')
          .eq('shift_id', shift.id)
          .order('created_at', { ascending: true });
        setShiftDrawerTrans(Array.isArray(dTrans) ? (dTrans as any) : []);
      } catch (dErr) {
        setShiftDrawerTrans([]);
      }

      let data: Array<Record<string, unknown>> | null = null;
      let error: unknown = null;

      const fullOrdersRes = await supabase
        .from('orders')
        .select(`
          id,
          order_number,
          created_at,
          grand_total,
          status,
          total_tax,
          total_discount,
          delivery_fee,
          discount_approved_by,
          discount_percent,
          customer_id,
          notes
        `)
        .eq('shift_id', shift.id)
        .order('created_at', { ascending: true });

      if (!fullOrdersRes.error) {
        data = (fullOrdersRes.data || []) as Array<Record<string, unknown>>;
      } else {
        const fallbackOrdersRes = await supabase
          .from('orders')
          .select(`
            id,
            order_number,
            created_at,
            grand_total,
            status,
            total_tax,
            total_discount,
            customer_id,
            notes
          `)
          .eq('shift_id', shift.id)
          .order('created_at', { ascending: true });
        data = (fallbackOrdersRes.data || []) as Array<Record<string, unknown>>;
        error = fallbackOrdersRes.error;
      }

      if (error) throw error;

      // Lookup customer names safely without foreign key join failures
      const custIds = (data || []).map((o: Record<string, unknown>) => o.customer_id as string).filter(Boolean);
      const custMap = new Map<string, string>();
      if (custIds.length > 0) {
        try {
          const { data: custs } = await supabase
            .from('customers')
            .select('id, name')
            .in('id', Array.from(new Set(custIds)));
          if (custs) custs.forEach((c: { id: string; name: string }) => custMap.set(c.id, c.name));
        } catch (_) {}
      }

      // Lookup payment methods & sold line items safely in parallel
      const orderIds = (data || []).map((o: Record<string, unknown>) => o.id as string).filter(Boolean);
      const paymentMethodMap = new Map<string, string>();
      const orderItemsMap = new Map<string, ShiftOrderItem[]>();
      if (orderIds.length > 0) {
        try {
          const [paymentsRes, itemsRes] = await Promise.all([
            supabase
              .from('payments')
              .select('order_id, payment_method')
              .in('order_id', orderIds),
            supabase
              .from('order_items')
              .select('id, order_id, product_id, quantity, unit_price, total_price, notes')
              .in('order_id', orderIds),
          ]);

          const paymentsData = paymentsRes.data;
          if (paymentsData && paymentsData.length > 0) {
            const orderPayments = new Map<string, string[]>();
            paymentsData.forEach((p: { order_id: string; payment_method: string }) => {
              const list = orderPayments.get(p.order_id) || [];
              list.push(p.payment_method);
              orderPayments.set(p.order_id, list);
            });
            orderPayments.forEach((methods, oid) => {
              const uniqueMethods = Array.from(new Set(methods));
              paymentMethodMap.set(oid, uniqueMethods.join(' + '));
            });
          }

          const rawItems = (itemsRes.data || []) as Array<{
            id: string;
            order_id: string;
            product_id: string | null;
            quantity: number | null;
            unit_price: number | null;
            total_price: number | null;
            notes?: string | null;
          }>;

          const prodLookup = new Map<string, { name: string; sku: string; categoryId: string | null; unitLabel: string }>();
          for (const p of (products || []) as Array<{ id: string; name?: string; sku?: string | null; category_id?: string | null; unit?: string | null; uom?: string | null }>) {
            if (p.id) {
              prodLookup.set(p.id, {
                name: p.name || 'صنف',
                sku: p.sku || '-',
                categoryId: p.category_id || null,
                unitLabel: String(p.uom || p.unit || 'قطعة'),
              });
            }
          }

          const missingProdIds = Array.from(
            new Set(rawItems.map(it => it.product_id || '').filter(pid => pid && !prodLookup.has(pid)))
          );
          if (missingProdIds.length > 0) {
            const { data: fetchedProds } = await supabase
              .from('products')
              .select('id, name, sku, category_id, unit, uom')
              .in('id', missingProdIds);
            for (const p of (fetchedProds || []) as Array<{ id: string; name?: string; sku?: string | null; category_id?: string | null; unit?: string | null; uom?: string | null }>) {
              if (p.id) {
                prodLookup.set(p.id, {
                  name: p.name || 'صنف',
                  sku: p.sku || '-',
                  categoryId: p.category_id || null,
                  unitLabel: String(p.uom || p.unit || 'قطعة'),
                });
              }
            }
          }

          for (const row of rawItems) {
            const oid = row.order_id;
            const pid = row.product_id || '';
            const prodInfo = prodLookup.get(pid);
            const catPath = prodInfo?.categoryId
              ? getCategoryPathLabel(prodInfo.categoryId, categories || []) || 'بدون تصنيف'
              : 'بدون تصنيف';
            const qty = Number(row.quantity || 0);
            const unitPrice = Number(row.unit_price || 0);
            const storedTotalPrice = Number(row.total_price || 0);
            const resolvedTotalPrice =
              storedTotalPrice > 0 ? storedTotalPrice : Number((qty * unitPrice).toFixed(2));
            const mappedItem: ShiftOrderItem = {
              productId: pid,
              productName: prodInfo?.name || 'صنف غير محدد',
              sku: prodInfo?.sku || '-',
              categoryName: catPath,
              unitLabel: prodInfo?.unitLabel || 'قطعة',
              quantity: qty,
              unitPrice,
              totalPrice: resolvedTotalPrice,
              notes: row.notes ? String(row.notes) : '',
            };
            const list = orderItemsMap.get(oid);
            if (list) list.push(mappedItem);
            else orderItemsMap.set(oid, [mappedItem]);
          }
        } catch (_) {}
      }

      const mapped: OrderRecord[] = (data || []).map((o: Record<string, unknown>) => {
        let pMethod = paymentMethodMap.get(o.id as string);
        const notes = (o.notes as string) || '';
        if (!pMethod) {
          if (notes.includes('فيزا') || notes.includes('CARD')) pMethod = 'بطاقة / فيزا';
          else if (notes.includes('دفع متعدد') || notes.includes('SPLIT')) pMethod = 'دفع متعدد';
          else if (notes.includes('محفظة') || notes.includes('WALLET')) pMethod = 'محفظة إلكترونية';
          else if (notes.includes('إنستاباي') || notes.includes('INSTAPAY')) pMethod = 'إنستاباي';
          else pMethod = 'نقدية (كاش)';
        } else {
          if (pMethod === 'CASH') pMethod = 'نقدية (كاش)';
          else if (pMethod === 'CARD') pMethod = 'بطاقة / فيزا';
          else if (pMethod === 'INSTAPAY') pMethod = 'إنستاباي';
          else if (pMethod === 'WALLET') pMethod = 'محفظة إلكترونية';
          else if (pMethod === 'CREDIT') pMethod = 'آجل';
        }

        const customerId = o.customer_id as string | undefined;

        return {
          id: o.id as string,
          order_number: (o.order_number as string) || `#${(o.id as string).substring(0, 6)}`,
          created_at: o.created_at as string,
          grand_total: Number(o.grand_total || 0),
          payment_method: pMethod,
          status: (o.status as string) || 'COMPLETED',
          total_tax: Number(o.total_tax || 0),
          total_discount: Number(o.total_discount || 0),
          delivery_fee: Number(o.delivery_fee || 0),
          discount_percent: Number(o.discount_percent || 0),
          discount_approved_by: o.discount_approved_by ? String(o.discount_approved_by) : null,
          customer_name: (customerId && custMap.get(customerId)) || 'عميل نقدي',
          items: orderItemsMap.get(o.id as string) || [],
        };
      });

      setShiftOrders(mapped);
    } catch (err: unknown) {
      logger.error('Error fetching shift orders:', err);
      const msg = err instanceof Error ? err.message : '';
      showToast('تعذر جلب فواتير الوردية: ' + msg, 'error');
    } finally {
      setLoadingShiftOrders(false);
    }
  };

  // Print Shift Orders Statement (كشف مبيعات الوردية)
  const printShiftOrdersStatement = (shift: ShiftRecord, orders: OrderRecord[]) => {
    const html = buildShiftOrdersStatementHtml(shift, orders, currencySymbol);
    if (!printHtmlDocument(html, { windowFeatures: 'width=800,height=900', delayMs: 300 })) {
      showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'info');
    }
  };

  // Print Shift Sold Items Summary (ملخص الأصناف المباعة في الوردية)
  const printShiftSoldItemsStatement = (shift: ShiftRecord, items: ShiftSoldItemSummary[]) => {
    const html = buildShiftSoldItemsStatementHtml(shift, items, currencySymbol);
    if (!printHtmlDocument(html, { windowFeatures: 'width=800,height=900', delayMs: 300 })) {
      showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'info');
    }
  };

  // Print Shift Drawer Transactions Statement (كشف حركات الدرج والعربونات والمصروفات)
  const printShiftDrawerStatement = (shift: ShiftRecord, trans: ShiftDrawerTransaction[]) => {
    const html = buildShiftDrawerStatementHtml(shift, trans, currencySymbol);
    if (!printHtmlDocument(html, { windowFeatures: 'width=850,height=900', delayMs: 300 })) {
      showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'info');
    }
  };

  // Export Shifts to Excel
  const exportToExcel = () => {
    if (filteredShifts.length === 0) {
      showToast('لا توجد بيانات لتصديرها', 'info');
      return;
    }

    const data = filteredShifts.map((s, idx) => ({
      'م': idx + 1,
      'رقم الوردية': s.id.substring(0, 8),
      'الفرع': s.org_name,
      'الكاشير': s.cashier_name,
      'نقطة البيع': s.terminal_name,
      'الفترة': getShiftPeriodType(s.start_time) === 'MORNING' ? 'صباحية' : 'مسائية',
      'تاريخ البدء': new Date(s.start_time).toLocaleString('ar-EG'),
      'تاريخ الإغلاق': s.end_time ? new Date(s.end_time).toLocaleString('ar-EG') : 'مفتوحة',
      'العهدة الافتتاحية': s.opening_balance,
      'إجمالي المبيعات': s.total_gross_sales,
      'مبيعات كاش': s.total_cash_sales,
      'مبيعات فيزا': s.total_card_sales,
      'مبيعات إنستاباي': s.total_instapay_sales,
      'مبيعات محافظ': s.total_wallet_sales,
      'عربونات مستلمة': s.total_deposits_in || 0,
      'رد عربونات ملغاة': s.total_deposits_refund || 0,
      'عربونات مستهلكة بالحجز': s.total_redeemed_deposits || 0,
      'سحوبات عهد نقدية': s.total_custodian_advances || 0,
      'توريد للخزينة ومصروفات': (s.total_paid_outs || 0) + (s.total_safe_drops || 0),
      'المتوقع بالدرج': s.expected_cash ?? 0,
      'الفعلي المحصور': s.actual_cash ?? 0,
      'الفارق': s.difference ?? 0,
      'الحالة': s.status === 'CLOSED' ? 'مغلقة' : 'مفتوحة',
      'ملاحظات': s.notes || ''
    }));

    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'ورديات الكاشير');
    XLSX.writeFile(wb, `Cashier_Shifts_${startDate}_to_${endDate}.xlsx`);
    showToast('تم تصدير ملف الإكسل بنجاح 📊', 'success');
  };

  if (!hasShiftReportAccess) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center text-slate-600" dir="rtl">
        <Lock size={44} className="mb-3 text-rose-500" />
        <h2 className="text-xl font-black text-slate-900">غير مصرح لك بالوصول</h2>
        <p className="text-sm text-slate-500 mt-1">سجل الورديات ومطابقة المبيعات مخصص للمشرفين والمحاسبين فقط.</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 p-4 sm:p-6 space-y-6" dir="rtl">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-blue-50 text-blue-600 rounded-2xl">
            <Clock className="w-7 h-7" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900">
              سجل إغلاقات الورديات ومطابقة مبيعات الكاشير
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              استعراض وطباعة أوراق الإغلاق (Z-Reports) ومطابقة فواتير كل كاشير ووردية عبر كافة الفروع
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {unpostedCount > 0 && (
            <button
              onClick={handleBatchRepost}
              disabled={isBatchReposting}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-amber-600 to-amber-700 hover:from-amber-700 hover:to-amber-800 text-white rounded-xl text-xs font-bold shadow-sm transition animate-pulse"
              title="توليد وترحيل القيود المحاسبية لكافة الورديات المعلقة ذات المبيعات"
            >
              {isBatchReposting ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
              <span>ترحيل الورديات المعلقة ({unpostedCount})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsBookingsModalOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold shadow-sm transition"
            title="استعراض وطباعة تقرير الحجوزات المنفذة والغير منفذة"
          >
            <CheckCircle2 size={14} />
            <span>الحجوزات (منفذ / غير منفذ)</span>
          </button>
          <button
            onClick={fetchShifts}
            disabled={loading}
            className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            <span>تحديث</span>
          </button>
          <button
            onClick={exportToExcel}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-sm transition"
          >
            <Download size={14} />
            <span>تصدير إكسل</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <span className="text-xs text-slate-500 block font-medium">عدد الورديات المحصورة</span>
          <span className="text-2xl font-black text-slate-900 mt-1 block">{kpis.count}</span>
          <span className="text-[11px] text-slate-400">وردية مطابقة</span>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <span className="text-xs text-slate-500 block font-medium">إجمالي المبيعات الكلية</span>
          <span className="text-2xl font-black text-blue-600 mt-1 block">{kpis.grossSales.toLocaleString()}</span>
          <span className="text-[11px] text-slate-400">{currencySymbol} شامل الضريبة</span>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <span className="text-xs text-slate-500 block font-medium">المقبوضات النقدية (كاش)</span>
          <span className="text-2xl font-black text-emerald-600 mt-1 block">{kpis.cashSales.toLocaleString()}</span>
          <span className="text-[11px] text-slate-400">{currencySymbol} في أدراج الكاشيرية</span>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <span className="text-xs text-slate-500 block font-medium">مقبوضات غير نقدية (شبكة/محافظ)</span>
          <span className="text-2xl font-black text-purple-600 mt-1 block">{kpis.nonCashSales.toLocaleString()}</span>
          <span className="text-[11px] text-slate-400">{currencySymbol} فيزا وإنستاباي</span>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm col-span-2 sm:col-span-1">
          <span className="text-xs text-slate-500 block font-medium">صافي الفارق (عجز / زيادة)</span>
          <span className={`text-2xl font-black mt-1 block font-mono ${kpis.totalDiff < -0.05 ? 'text-red-600' : kpis.totalDiff > 0.05 ? 'text-blue-600' : 'text-emerald-600'}`}>
            {kpis.totalDiff >= 0 ? `+${kpis.totalDiff.toFixed(2)}` : kpis.totalDiff.toFixed(2)}
          </span>
          <span className="text-[11px] text-slate-400">
            {kpis.deficitCount > 0 ? `⚠️ يوجد ${kpis.deficitCount} وردية بها عجز` : '✔️ كافة الورديات متطابقة'}
          </span>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white p-4.5 rounded-2xl border border-slate-200 shadow-sm space-y-3.5">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
          <Filter size={15} className="text-blue-600" />
          <span>تصفية وفلترة الورديات حسب الفرع والكاشير والفترة:</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          {/* Branch Filter */}
          <div>
            <label className="block text-slate-500 mb-1 font-semibold">🏢 الفرع / الشركة:</label>
            <select
              value={selectedOrgId}
              onChange={e => setSelectedOrgId(e.target.value)}
              className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-medium text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="ALL">— كل الفروع والشركات —</option>
              {organizationsList.map(o => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
          </div>

          {/* Cashier Filter */}
          <div>
            <label className="block text-slate-500 mb-1 font-semibold">👤 الكاشير:</label>
            <select
              value={selectedCashierId}
              onChange={e => setSelectedCashierId(e.target.value)}
              className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-medium text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="ALL">— كل الكاشيرية —</option>
              {cashiersList.map(c => (
                <option key={c.id} value={c.id}>{c.full_name}</option>
              ))}
            </select>
          </div>

          {/* Start Date */}
          <div>
            <label className="block text-slate-500 mb-1 font-semibold">📅 من تاريخ:</label>
            <input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-medium text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* End Date */}
          <div>
            <label className="block text-slate-500 mb-1 font-semibold">📅 إلى تاريخ:</label>
            <input
              type="date"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-medium text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Shift Period (Morning / Evening) */}
          <div>
            <label className="block text-slate-500 mb-1 font-semibold">☀️ فترات الوردية:</label>
            <select
              value={shiftPeriod}
              onChange={e => setShiftPeriod(e.target.value as any)}
              className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-medium text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="ALL">جميع الفترات</option>
              <option value="MORNING">وردية صباحية ☀️</option>
              <option value="EVENING">وردية مسائية 🌙</option>
            </select>
          </div>

          {/* Status & Diff Filter */}
          <div>
            <label className="block text-slate-500 mb-1 font-semibold">⚖️ حالة المطابقة:</label>
            <select
              value={diffFilter}
              onChange={e => setDiffFilter(e.target.value as any)}
              className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-medium text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="ALL">كل الحالات</option>
              <option value="BALANCED">متطابقة تماماً ✔️</option>
              <option value="DEFICIT">يوجد عجز ⚠️</option>
              <option value="SURPLUS">يوجد زيادة 📈</option>
            </select>
          </div>
        </div>

        {/* Search Input Bar */}
        <div className="relative">
          <Search size={15} className="absolute right-3 top-3 text-slate-400" />
          <input
            type="text"
            placeholder="بحث سريع باسم الكاشير، اسم الفرع، أو كود الوردية..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="w-full pr-9 pl-4 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-medium text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {/* Shifts Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="bg-slate-100/80 text-slate-700 font-bold border-b border-slate-200">
              <tr>
                <th className="p-3">الوردية</th>
                <th className="p-3">الفرع والكاشير</th>
                <th className="p-3">وقت البدء والإغلاق</th>
                <th className="p-3 text-center">العهدة</th>
                <th className="p-3 text-center">إجمالي المبيعات</th>
                <th className="p-3 text-center">المقبوض نقداً</th>
                <th className="p-3 text-center">غير نقدي (فيزا/شبكة)</th>
                <th className="p-3 text-center">الفعلي بالدرج</th>
                <th className="p-3 text-center">الفارق الصافي</th>
                <th className="p-3 text-center">القيد المحاسبي</th>
                <th className="p-3 text-center">إجراءات المراجعة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={11} className="text-center py-12 text-slate-400">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <RefreshCw className="w-6 h-6 animate-spin text-blue-600" />
                      <span>جاري تحميل سجل الورديات...</span>
                    </div>
                  </td>
                </tr>
              ) : filteredShifts.length === 0 ? (
                <tr>
                  <td colSpan={11} className="text-center py-12 text-slate-400">
                    لا توجد ورديات تطابق معايير البحث والفلترة المحددة
                  </td>
                </tr>
              ) : (
                paginatedShifts.map(s => {
                  const isMorning = getShiftPeriodType(s.start_time) === 'MORNING';
                  const diff = s.difference ?? 0;
                  const isClosed = s.status === 'CLOSED';

                  return (
                    <tr key={s.id} className="hover:bg-slate-50/80 transition-colors">
                      {/* Shift Code & Period */}
                      <td className="p-3">
                        <div className="flex items-center gap-1.5 font-bold font-mono text-slate-900">
                          <span>#{s.id.substring(0, 6)}</span>
                          <span
                            className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                              isMorning ? 'bg-amber-100 text-amber-800' : 'bg-indigo-100 text-indigo-800'
                            }`}
                          >
                            {isMorning ? <Sun size={11} /> : <Moon size={11} />}
                            <span>{isMorning ? 'صباحية' : 'مسائية'}</span>
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-400 block mt-0.5">
                          {new Date(s.start_time).toLocaleDateString('ar-EG')}
                        </span>
                      </td>

                      {/* Branch & Cashier */}
                      <td className="p-3">
                        <div className="font-bold text-slate-900">{s.cashier_name}</div>
                        <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                          <Building2 size={11} className="text-slate-400" />
                          <span>{s.org_name}</span>
                          <span className="text-slate-300">•</span>
                          <span>{s.terminal_name}</span>
                        </div>
                      </td>

                      {/* Start & End Times */}
                      <td className="p-3 text-[11px]">
                        <div className="text-slate-700">
                          <span className="text-slate-400">من: </span>
                          <span className="font-bold">{new Date(s.start_time).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</span>
                        </div>
                        <div className="text-slate-700 mt-0.5">
                          <span className="text-slate-400">إلى: </span>
                          {s.end_time ? (
                            <span className="font-bold">
                              {new Date(s.end_time).toLocaleDateString('ar-EG') !== new Date(s.start_time).toLocaleDateString('ar-EG')
                                ? `${new Date(s.end_time).toLocaleDateString('ar-EG')} `
                                : ''}
                              {new Date(s.end_time).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          ) : (
                            <span className="text-emerald-600 font-bold bg-emerald-50 px-1.5 py-0.2 rounded">مفتوحة حالياً</span>
                          )}
                        </div>
                      </td>

                      {/* Opening Float */}
                      <td className="p-3 text-center font-mono font-bold text-slate-700">
                        {s.opening_balance.toFixed(2)}
                      </td>

                      {/* Gross Sales */}
                      <td className="p-3 text-center font-mono font-bold text-blue-700">
                        <div>{(s.total_gross_sales || 0).toFixed(2)}</div>
                        {((s.total_redeemed_deposits || 0) > 0 || (s.total_credit_sales || 0) > 0) && (
                          <div className="text-[9px] text-slate-500 font-normal mt-0.5">
                            {(s.total_redeemed_deposits || 0) > 0 ? `عربون: ${(s.total_redeemed_deposits || 0).toFixed(0)} ` : ''}
                            {(s.total_credit_sales || 0) > 0 ? `آجل: ${(s.total_credit_sales || 0).toFixed(0)}` : ''}
                          </div>
                        )}
                      </td>

                      {/* Cash Sales */}
                      <td className="p-3 text-center font-mono font-bold text-emerald-700">
                        <div>{(s.total_cash_sales || 0).toFixed(2)}</div>
                        {(s.total_cash_deposits_in || 0) > 0 && (
                          <div className="text-[9px] text-teal-600 font-normal mt-0.5">
                            +عربون: {(s.total_cash_deposits_in || 0).toFixed(0)}
                          </div>
                        )}
                      </td>

                      {/* Non-Cash */}
                      <td className="p-3 text-center font-mono font-bold text-purple-700">
                        {((s.total_card_sales || 0) + (s.total_instapay_sales || 0) + (s.total_wallet_sales || 0)).toFixed(2)}
                      </td>

                      {/* Actual Count */}
                      <td className="p-3 text-center font-mono font-bold text-slate-900">
                        <div>{s.actual_cash !== undefined ? s.actual_cash.toFixed(2) : '—'}</div>
                        {((s.total_safe_drops || 0) + (s.total_custodian_advances || 0) + (s.total_paid_outs || 0)) > 0 && (
                          <div className="text-[9px] text-rose-600 font-normal mt-0.5">
                            منصرف/توريد/عهد: -{((s.total_safe_drops || 0) + (s.total_custodian_advances || 0) + (s.total_paid_outs || 0)).toFixed(0)}
                          </div>
                        )}
                      </td>

                      {/* Difference Badge */}
                      <td className="p-3 text-center">
                        {s.difference !== undefined ? (
                          <span
                            className={`inline-block px-2 py-0.5 rounded-lg font-mono font-bold text-[11px] ${
                              Math.abs(diff) <= 0.05
                                ? 'bg-emerald-100 text-emerald-800'
                                : diff < 0
                                ? 'bg-red-100 text-red-800'
                                : 'bg-blue-100 text-blue-800'
                            }`}
                          >
                            {diff > 0 ? `+${diff.toFixed(2)}` : diff.toFixed(2)}
                          </span>
                        ) : (
                          <span className="text-slate-400 text-[10px]">قيد العمل</span>
                        )}
                      </td>

                      {/* Linked Journal Entry */}
                      <td className="p-3 text-center">
                        {s.closing_journal_entry_id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => navigate(`/general-journal?search=${s.id.substring(0, 4)}`)}
                              className="inline-flex items-center gap-1 text-[11px] font-mono font-bold text-blue-600 hover:text-blue-800 hover:underline"
                              title="الانتقال لعرض القيد في اليومية العامة"
                            >
                              <FileText size={12} />
                              <span>مُرحّل ✔️</span>
                            </button>
                            {s.status === 'CLOSED' && (
                              <button
                                type="button"
                                onClick={() => handleRepostShift(s)}
                                disabled={repostingShiftId === s.id}
                                className="p-1 text-slate-400 hover:text-amber-600 rounded transition"
                                title="إعادة احتساب وترحيل قيد الوردية"
                              >
                                {repostingShiftId === s.id ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                              </button>
                            )}
                          </div>
                        ) : (s.total_gross_sales === 0 && (s.actual_cash || 0) === 0 && (s.total_paid_ins || 0) === 0 && (s.total_paid_outs || 0) === 0) ? (
                          <span
                            className="inline-block px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-500 font-bold"
                            title="وردية فارغة بدون مبيعات أو حركات نقدية (لا تتطلب قيداً محاسبياً)"
                          >
                            بدون حركة
                          </span>
                        ) : s.status === 'CLOSED' ? (
                          <button
                            type="button"
                            onClick={() => handleRepostShift(s)}
                            disabled={repostingShiftId === s.id}
                            className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 px-2 py-1 rounded-md border border-amber-200 transition shadow-xs"
                            title={s.notes?.includes('تنبيه') ? s.notes : 'اضغط لإعادة توليد وترحيل القيد المحاسبي للوردية الآن'}
                          >
                            {repostingShiftId === s.id ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                            <span>ترحيل القيد ⚡</span>
                          </button>
                        ) : (
                          <span className="text-slate-400 text-[10px]">قيد العمل</span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="p-3 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          {/* Print Z-Report */}
                          <button
                            type="button"
                            onClick={() => printZReport(s)}
                            className="p-1.5 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 transition shadow-xs"
                            title="طباعة ورقة الإغلاق (Z-Report) إيصال حراري"
                          >
                            <Printer size={15} />
                          </button>

                          {/* Close Open Shift */}
                          {!isClosed && canCloseOpenShift && (
                            <button
                              type="button"
                              onClick={() => handleOpenCloseShiftModal(s)}
                              disabled={preparingCloseShiftId === s.id}
                              className="p-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-60 transition shadow-xs flex items-center gap-1"
                              title="جرد وإغلاق الوردية المفتوحة وترحيل قيدها المحاسبي"
                            >
                              {preparingCloseShiftId === s.id ? (
                                <Loader2 size={14} className="animate-spin" />
                              ) : (
                                <Lock size={14} />
                              )}
                              <span className="text-[10px] font-bold">إغلاق الوردية</span>
                            </button>
                          )}

                          {/* View Cashier Sales Orders */}
                          <button
                            type="button"
                            onClick={() => handleOpenShiftOrders(s)}
                            className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 transition shadow-xs flex items-center gap-1"
                            title="عرض فواتير ومبيعات الكاشير وحركات الدرج والعربونات والمصروفات"
                          >
                            <Receipt size={15} />
                            <span className="text-[10px] font-bold hidden sm:inline">الفواتير والحركات</span>
                          </button>

                          {/* Show Notes / Warnings if any */}
                          {Boolean(s.notes) && (
                            <button
                              type="button"
                              onClick={() => showToast(`ملاحظات الوردية (${s.id.slice(0, 8)}): ${s.notes}`, (s.notes || '').includes('تنبيه') ? 'warning' : 'info')}
                              className={`p-1.5 rounded-lg transition shadow-xs ${
                                (s.notes || '').includes('تنبيه')
                                  ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                              }`}
                              title={`ملاحظات الوردية: ${s.notes}`}
                            >
                              <AlertTriangle size={15} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          currentCount={paginatedShifts.length}
          totalCount={filteredShifts.length}
          page={page}
          totalPages={totalPages}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
          }}
          itemLabel="وردية"
          onInvalidPage={(msg) => showToast(msg, 'warning')}
        />
      </div>

      {/* 🧾 Drill-down Modal: Shift Orders Details & Statements */}
      {selectedShiftForOrders && (
        <ShiftOrdersDrilldownModal
          shift={selectedShiftForOrders}
          modalTab={modalTab}
          setModalTab={setModalTab}
          loadingShiftOrders={loadingShiftOrders}
          shiftOrders={shiftOrders}
          shiftSoldItems={shiftSoldItems}
          shiftDrawerTrans={shiftDrawerTrans}
          currencySymbol={currencySymbol}
          onClose={() => setSelectedShiftForOrders(null)}
          onPrintOrders={printShiftOrdersStatement}
          onPrintSoldItems={printShiftSoldItemsStatement}
          onPrintDrawer={printShiftDrawerStatement}
        />
      )}

      <PosBookingsReportModal
        isOpen={isBookingsModalOpen}
        onClose={() => setIsBookingsModalOpen(false)}
        orgId={
          (selectedOrgId && selectedOrgId !== 'ALL' ? selectedOrgId : '') ||
          currentSelectedOrgId ||
          (organization as { id?: string } | null)?.id ||
          currentUser?.organization_id ||
          ''
        }
        orgName={(organization as { name?: string } | null)?.name || 'TriPro POS'}
        currencySymbol={currencySymbol}
      />

      <RetailPosShiftCloseModal
        key={shiftToClose?.id || 'history-close-shift'}
        isOpen={Boolean(shiftToClose && closeShiftSummary)}
        shiftSummary={closeShiftSummary}
        currencySymbol={currencySymbol}
        actualCash={actualCashToClose}
        setActualCash={setActualCashToClose}
        closingNotes={closingNotesInput}
        setClosingNotes={setClosingNotesInput}
        isClosingShift={isClosingShift}
        onClose={() => {
          if (!isClosingShift) {
            setShiftToClose(null);
            setCloseShiftSummary(null);
          }
        }}
        onConfirmCloseShift={handleConfirmCloseOpenShift}
      />
    </div>
  );
}
