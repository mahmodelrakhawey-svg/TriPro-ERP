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

interface ShiftDrawerTransaction {
  id: string;
  transaction_type: string;
  amount: number;
  payment_method?: string;
  reason?: string;
  custodian_or_payer_name?: string;
  customer_phone?: string;
  delivery_date?: string;
  booking_notes?: string;
  created_at: string;
}

interface ShiftRecord {
  id: string;
  organization_id: string;
  user_id: string;
  pos_terminal_id?: string;
  start_time: string;
  end_time?: string;
  status: 'OPEN' | 'CLOSED';
  opening_balance: number;
  actual_cash?: number;
  expected_cash?: number;
  difference?: number;
  total_gross_sales?: number;
  total_cash_sales?: number;
  total_card_sales?: number;
  total_instapay_sales?: number;
  total_wallet_sales?: number;
  total_redeemed_deposits?: number;
  total_credit_sales?: number;
  total_paid_ins?: number;
  total_paid_outs?: number;
  total_safe_drops?: number;
  total_custodian_advances?: number;
  total_cash_returns?: number;
  total_cash_deposits_in?: number;
  total_wallet_deposits_in?: number;
  total_instapay_deposits_in?: number;
  total_card_deposits_in?: number;
  total_deposits_in?: number;
  total_cash_deposits_refund?: number;
  total_wallet_deposits_refund?: number;
  total_instapay_deposits_refund?: number;
  total_deposits_refund?: number;
  notes?: string;
  closing_journal_entry_id?: string;
  created_at: string;
  // Joined fields
  cashier_name?: string;
  org_name?: string;
  terminal_name?: string;
}

interface ShiftOrderItem {
  productId: string;
  productName: string;
  sku: string;
  categoryName: string;
  unitLabel: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  notes?: string;
}

interface ShiftSoldItemSummary {
  productId: string;
  productName: string;
  sku: string;
  categoryName: string;
  unitLabel: string;
  quantity: number;
  totalAmount: number;
}

interface OrderRecord {
  id: string;
  order_number: string;
  created_at: string;
  grand_total: number;
  payment_method: string;
  status: string;
  total_tax?: number;
  total_discount?: number;
  customer_name?: string;
  items?: ShiftOrderItem[];
}

export default function CashierShiftsHistory() {
  const { organization, currentUser, currentSelectedOrgId, currencySymbol = 'ج.م', categories = [], products = [], can } = useAccounting() as any;
  const { showToast } = useToast();
  const navigate = useNavigate();

  const normalizedRole = String(currentUser?.role || '').toLowerCase().trim();
  const isFrontlineCashier = POS_FRONTLINE_ROLES.has(normalizedRole);
  const isPrivilegedBackoffice = ['super_admin', 'admin', 'owner', 'manager', 'demo'].includes(normalizedRole);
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

  // Determine Morning vs Evening Shift
  const getShiftPeriodType = (startTimeStr: string): 'MORNING' | 'EVENING' => {
    try {
      const date = new Date(startTimeStr);
      const hour = date.getHours();
      return (hour >= 5 && hour < 16) ? 'MORNING' : 'EVENING';
    } catch {
      return 'MORNING';
    }
  };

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
    const openFloat = shift.opening_balance || 0;
    const grossSales = shift.total_gross_sales || 0;
    const cashSales = shift.total_cash_sales || 0;
    const cardSales = shift.total_card_sales || 0;
    const instapaySales = shift.total_instapay_sales || 0;
    const walletSales = shift.total_wallet_sales || 0;
    const redeemedDeposits = shift.total_redeemed_deposits || 0;
    const creditSales = shift.total_credit_sales || 0;

    const paidIns = shift.total_paid_ins || 0;
    const paidOuts = shift.total_paid_outs || 0;
    const safeDrops = shift.total_safe_drops || 0;
    const custodianAdvances = shift.total_custodian_advances || 0;
    const cashReturns = shift.total_cash_returns || 0;

    const cashDepositsIn = (shift as any).total_cash_deposits_in || (shift as any).cash_deposits_in || 0;
    const walletDepositsIn = (shift as any).total_wallet_deposits_in || (shift as any).wallet_deposits_in || 0;
    const instapayDepositsIn = (shift as any).total_instapay_deposits_in || (shift as any).instapay_deposits_in || 0;
    const cardDepositsIn = (shift as any).total_card_deposits_in || (shift as any).card_deposits_in || 0;
    const totalDepositsIn = (shift as any).total_deposits_in || (cashDepositsIn + walletDepositsIn + instapayDepositsIn + cardDepositsIn);

    const cashDepositsRefund = (shift as any).total_cash_deposits_refund || (shift as any).cash_deposits_refund || 0;
    const walletDepositsRefund = (shift as any).total_wallet_deposits_refund || (shift as any).wallet_deposits_refund || 0;
    const instapayDepositsRefund = (shift as any).total_instapay_deposits_refund || (shift as any).instapay_deposits_refund || 0;
    const totalDepositsRefund = (shift as any).total_deposits_refund || (cashDepositsRefund + walletDepositsRefund + instapayDepositsRefund);

    const expected = shift.expected_cash !== undefined
      ? shift.expected_cash
      : Math.max(0, (openFloat + cashSales + paidIns + cashDepositsIn) - (paidOuts + safeDrops + custodianAdvances + cashReturns + cashDepositsRefund));

    const actual = shift.actual_cash ?? 0;
    const diff = shift.difference ?? (actual - expected);
    const period = getShiftPeriodType(shift.start_time) === 'MORNING' ? 'وردية صباحية ☀️' : 'وردية مسائية 🌙';

    const html = `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>تقرير إغلاق الوردية (Z-Report) - ${shift.cashier_name}</title>
        <style>
          @page { size: 80mm auto; margin: 4mm; }
          body {
            font-family: 'Courier New', monospace, Tahoma, sans-serif;
            font-size: 12px;
            color: #000;
            background: #fff;
            padding: 5px;
            margin: 0;
            direction: rtl;
          }
          .text-center { text-align: center; }
          .font-bold { font-weight: bold; }
          .divider { border-top: 1px dashed #000; margin: 8px 0; }
          .double-divider { border-top: 2px solid #000; margin: 8px 0; }
          .flex { display: flex; justify-content: space-between; margin: 3px 0; }
          .title { font-size: 15px; font-weight: 900; }
          .signature-box { margin-top: 25px; display: flex; justify-content: space-between; font-size: 11px; }
        </style>
      </head>
      <body>
        <div class="text-center">
          <div class="title">تقرير إغلاق الوردية (Z-Report)</div>
          <div style="font-weight: bold; margin-top: 2px;">${shift.org_name || 'TriPro ERP'}</div>
          <div style="font-size: 11px; color: #444;">${shift.terminal_name || 'كاشير'} | ${period}</div>
        </div>
        <div class="divider"></div>
        <div class="flex"><span>الكاشير:</span><span class="font-bold">${shift.cashier_name}</span></div>
        <div class="flex"><span>رقم الوردية:</span><span>#${shift.id.substring(0, 8)}</span></div>
        <div class="flex"><span>وقت البدء:</span><span>${new Date(shift.start_time).toLocaleString('ar-EG')}</span></div>
        <div class="flex"><span>وقت الإغلاق:</span><span>${shift.end_time ? new Date(shift.end_time).toLocaleString('ar-EG') : 'قيد العمل'}</span></div>
        <div class="divider"></div>

        <div class="font-bold" style="margin-bottom: 4px;">📊 مبيعات القنوات (Sales Channels):</div>
        <div class="flex"><span>مبيعات نقدية (Cash):</span><span>${cashSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>بطاقات وشبكة (Card):</span><span>${cardSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>إنستاباي (InstaPay):</span><span>${instapaySales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>محافظ إلكترونية وفودافون كاش:</span><span>${walletSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>عربونات وحجوزات مستهلكة:</span><span>${redeemedDeposits.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>مبيعات آجلة (ذمم عملاء):</span><span>${creditSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="divider"></div>
        <div class="flex font-bold" style="font-size: 13px;"><span>إجمالي المبيعات الكلية:</span><span>${grossSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="double-divider"></div>

        <div class="font-bold" style="margin-bottom: 4px;">🎯 حركة عربونات وحجوزات الوردية (Bookings & Deposits):</div>
        <div class="flex"><span>(+) استلام عربون نقداً بالدرج:</span><span>${cashDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) استلام عربون محفظة (فودافون كاش):</span><span>${walletDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) استلام عربون تحويل إنستاباي:</span><span>${instapayDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) استلام عربون بطاقة وشبكة:</span><span>${cardDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex font-bold" style="background:#f1f5f9; padding:2px 4px; border-radius:4px;"><span>إجمالي العربونات المستلمة:</span><span>${totalDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex" style="margin-top: 3px;"><span>(-) رد عربون ملغي نقداً من الدرج:</span><span>${cashDepositsRefund.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) رد عربون ملغي إلكتروني:</span><span>${(walletDepositsRefund + instapayDepositsRefund).toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex font-bold" style="background:#f1f5f9; padding:2px 4px; border-radius:4px;"><span>إجمالي العربونات المردودة للعملاء:</span><span>${totalDepositsRefund.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex" style="margin-top: 3px;"><span>(~) تنفيذ حجز (عربونات مستهلكة):</span><span>${redeemedDeposits.toFixed(2)} ${currencySymbol}</span></div>
        <div class="double-divider"></div>

        <div class="font-bold" style="margin-bottom: 4px;">💵 حركة نقدية الدرج الفعلية (Drawer Cash Flow):</div>
        <div class="flex"><span>(+) الرصيد الافتتاحي (العهدة):</span><span>${openFloat.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) مبيعات نقدية مقبوضة:</span><span>${cashSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) عربونات حجز مستلمة نقداً:</span><span>${cashDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) تزويد نقدية فكة بالدرج:</span><span>${paidIns.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) مصروفات نثرية منصرفة:</span><span>${paidOuts.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) توريدات نقدية للخزينة:</span><span>${safeDrops.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) عهد نقدية مسحوبة من الدرج:</span><span>${custodianAdvances.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) رد عربونات حجز ملغاة نقداً:</span><span>${cashDepositsRefund.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) مرتجعات مبيعات نقدية:</span><span>${cashReturns.toFixed(2)} ${currencySymbol}</span></div>
        <div class="divider"></div>
        <div class="flex font-bold"><span>النقدية المتوقعة بالدرج:</span><span>${expected.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex font-bold" style="font-size: 13px;"><span>النقدية الفعلية المحصورة:</span><span>${actual.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex font-bold" style="margin-top: 4px;">
          <span>الفارق (عجز / زيادة):</span>
          <span>${diff > 0 ? `+${diff.toFixed(2)} (فائض)` : diff < 0 ? `${diff.toFixed(2)} (عجز)` : '0.00 (متطابق ✔️)'} ${currencySymbol}</span>
        </div>
        ${shift.notes ? `<div class="divider"></div><div style="font-size: 11px;"><strong>ملاحظات:</strong> ${escapeHtml(shift.notes)}</div>` : ''}

        <div class="signature-box">
          <div class="text-center">
            <div>توقيع الكاشير (المسلّم)</div>
            <div style="margin-top: 25px;">...................</div>
          </div>
          <div class="text-center">
            <div>توقيع المشرف (المستلم)</div>
            <div style="margin-top: 25px;">...................</div>
          </div>
        </div>
        <div class="divider"></div>
        <div class="text-center" style="font-size: 10px; color: #555;">TriPro ERP Intelligent POS Audit System</div>
      </body>
      </html>
    `;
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

      const { data, error } = await supabase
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
    const totalOrdersAmount = orders.reduce((sum, o) => sum + o.grand_total, 0);

    const html = `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>كشف مبيعات الوردية - ${shift.cashier_name}</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          body {
            font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
            font-size: 13px;
            color: #1e293b;
            background: #fff;
            padding: 10px;
            direction: rtl;
          }
          .text-center { text-align: center; }
          .font-bold { font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin-top: 15px; }
          th { background: #f1f5f9; color: #0f172a; padding: 8px; border: 1px solid #cbd5e1; font-size: 12px; }
          td { padding: 7px 8px; border: 1px solid #cbd5e1; font-size: 12px; text-align: center; }
          .text-right { text-align: right; }
          .text-left { text-align: left; }
          .header-box { border-bottom: 2px solid #2563eb; padding-bottom: 12px; margin-bottom: 15px; }
          .meta-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; font-size: 12px; background: #f8fafc; padding: 10px; border-radius: 8px; margin-bottom: 15px; }
          .badge { padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: bold; }
        </style>
      </head>
      <body>
        <div class="header-box text-center">
          <h2 style="margin: 0; font-size: 20px; color: #0f172a;">كشف فواتير ومبيعات الوردية للمطابقة المحاسبية</h2>
          <div style="font-size: 13px; color: #64748b; margin-top: 4px;">${shift.org_name || 'TriPro ERP'} | ${shift.terminal_name || 'الكاشير'}</div>
        </div>

        <div class="meta-grid">
          <div><strong>الكاشير:</strong> ${shift.cashier_name}</div>
          <div><strong>رقم الوردية:</strong> #${shift.id.substring(0, 8)}</div>
          <div><strong>الفترة:</strong> ${getShiftPeriodType(shift.start_time) === 'MORNING' ? 'وردية صباحية ☀️' : 'وردية مسائية 🌙'}</div>
          <div><strong>وقت البدء:</strong> ${new Date(shift.start_time).toLocaleString('ar-EG')}</div>
          <div><strong>وقت الإغلاق:</strong> ${shift.end_time ? new Date(shift.end_time).toLocaleString('ar-EG') : 'قيد العمل'}</div>
          <div><strong>إجمالي الفواتير:</strong> ${orders.length} فاتورة</div>
        </div>

        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>رقم الفاتورة</th>
              <th>الوقت</th>
              <th>العميل</th>
              <th>الأصناف المباعة</th>
              <th>طريقة السداد</th>
              <th>الخصم</th>
              <th>الإجمالي الصافي</th>
              <th>الحالة</th>
            </tr>
          </thead>
          <tbody>
            ${orders.map((o, idx) => {
              const itemsText = (o.items || [])
                .map(it => `${escapeHtml(it.productName)} (${it.quantity})`)
                .join('، ');
              return `
              <tr>
                <td>${idx + 1}</td>
                <td class="font-bold">${escapeHtml(o.order_number)}</td>
                <td>${new Date(o.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</td>
                <td class="text-right">${escapeHtml(o.customer_name)}</td>
                <td class="text-right" style="font-size:11px;">${itemsText || '—'}</td>
                <td><span class="badge" style="background:#e0f2fe; color:#0369a1;">${escapeHtml(o.payment_method)}</span></td>
                <td>${o.total_discount ? o.total_discount.toFixed(2) : '0.00'}</td>
                <td class="font-bold text-left">${o.grand_total.toFixed(2)} ${escapeHtml(currencySymbol)}</td>
                <td>${o.status === 'PAID' || o.status === 'COMPLETED' ? 'مسدد ✔️' : escapeHtml(o.status)}</td>
              </tr>`;
            }).join('')}
          </tbody>
          <tfoot>
            <tr style="background:#f8fafc; font-weight:bold; font-size:13px;">
              <td colspan="7" class="text-right">إجمالي مبيعات الوردية المسجلة:</td>
              <td class="text-left" style="color:#2563eb;">${totalOrdersAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>

        <div style="margin-top: 30px; display:flex; justify-content:space-between; font-size: 12px; padding: 0 40px;">
          <div class="text-center">
            <div>توقيع الكاشير المسلّم</div>
            <div style="margin-top: 35px;">___________________</div>
          </div>
          <div class="text-center">
            <div>اعتماد المشرف والمحاسب</div>
            <div style="margin-top: 35px;">___________________</div>
          </div>
        </div>
      </body>
      </html>
    `;
    if (!printHtmlDocument(html, { windowFeatures: 'width=800,height=900', delayMs: 300 })) {
      showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'info');
    }
  };

  // Print Shift Sold Items Summary (ملخص الأصناف المباعة في الوردية)
  const printShiftSoldItemsStatement = (shift: ShiftRecord, items: ShiftSoldItemSummary[]) => {
    const totalAmount = items.reduce((sum, it) => sum + it.totalAmount, 0);
    const totalQty = items.reduce((sum, it) => sum + it.quantity, 0);

    const html = `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>ملخص الأصناف المباعة بالوردية - ${escapeHtml(shift.cashier_name)}</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; font-size: 13px; color: #1e293b; background: #fff; padding: 10px; direction: rtl; }
          .text-center { text-align: center; }
          .text-right { text-align: right; }
          .text-left { text-align: left; }
          .font-bold { font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin-top: 15px; }
          th { background: #f1f5f9; color: #0f172a; padding: 8px; border: 1px solid #cbd5e1; font-size: 12px; }
          td { padding: 7px 8px; border: 1px solid #cbd5e1; font-size: 12px; text-align: center; }
          .header-box { border-bottom: 2px solid #4f46e5; padding-bottom: 12px; margin-bottom: 15px; }
          .meta-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; font-size: 12px; background: #f8fafc; padding: 10px; border-radius: 8px; margin-bottom: 15px; }
        </style>
      </head>
      <body>
        <div class="header-box text-center">
          <h2 style="margin: 0; font-size: 20px;">ملخص الأصناف المباعة في وردية الكاشير</h2>
          <div style="font-size: 13px; color: #64748b; margin-top: 4px;">${escapeHtml(shift.org_name || 'TriPro ERP')} | ${escapeHtml(shift.terminal_name || 'الكاشير')}</div>
        </div>
        <div class="meta-grid">
          <div><strong>الكاشير:</strong> ${escapeHtml(shift.cashier_name)}</div>
          <div><strong>التاريخ:</strong> ${escapeHtml(new Date(shift.start_time).toLocaleDateString('ar-EG'))}</div>
          <div><strong>عدد الأصناف:</strong> ${items.length} صنف</div>
        </div>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>الصنف</th>
              <th>التصنيف</th>
              <th>الكمية المباعة</th>
              <th>الإجمالي (${escapeHtml(currencySymbol)})</th>
            </tr>
          </thead>
          <tbody>
            ${items.map((it, idx) => `
              <tr>
                <td>${idx + 1}</td>
                <td class="text-right font-bold">${escapeHtml(it.productName)}</td>
                <td class="text-right">${escapeHtml(it.categoryName)}</td>
                <td>${it.quantity.toFixed(2)} ${escapeHtml(it.unitLabel)}</td>
                <td class="text-left font-bold">${it.totalAmount.toFixed(2)}</td>
              </tr>
            `).join('')}
          </tbody>
          <tfoot>
            <tr style="background:#f8fafc; font-weight:bold;">
              <td colspan="3" class="text-right">الإجمالي:</td>
              <td>${totalQty.toFixed(2)}</td>
              <td class="text-left">${totalAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</td>
            </tr>
          </tfoot>
        </table>
      </body>
      </html>
    `;
    if (!printHtmlDocument(html, { windowFeatures: 'width=800,height=900', delayMs: 300 })) {
      showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'info');
    }
  };

  // Print Shift Drawer Transactions Statement (كشف حركات الدرج والعربونات والمصروفات)
  const printShiftDrawerStatement = (shift: ShiftRecord, trans: ShiftDrawerTransaction[]) => {
    const html = `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>كشف حركات الدرج والعربونات - ${shift.cashier_name}</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          body {
            font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
            font-size: 13px;
            color: #1e293b;
            background: #fff;
            padding: 10px;
            direction: rtl;
          }
          .text-center { text-align: center; }
          .font-bold { font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin-top: 15px; }
          th { background: #f1f5f9; color: #0f172a; padding: 8px; border: 1px solid #cbd5e1; font-size: 12px; }
          td { padding: 7px 8px; border: 1px solid #cbd5e1; font-size: 12px; text-align: center; }
          .text-right { text-align: right; }
          .text-left { text-align: left; }
          .header-box { border-bottom: 2px solid #059669; padding-bottom: 12px; margin-bottom: 15px; }
          .meta-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; font-size: 12px; background: #f8fafc; padding: 10px; border-radius: 8px; margin-bottom: 15px; }
          .badge { padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: bold; }
        </style>
      </head>
      <body>
        <div class="header-box text-center">
          <h2 style="margin: 0; font-size: 20px; color: #0f172a;">كشف حركات النقدية والعربونات والمصروفات بالدرج</h2>
          <div style="font-size: 13px; color: #64748b; margin-top: 4px;">${shift.org_name || 'TriPro ERP'} | ${shift.terminal_name || 'الكاشير'}</div>
        </div>

        <div class="meta-grid">
          <div><strong>الكاشير:</strong> ${shift.cashier_name}</div>
          <div><strong>رقم الوردية:</strong> #${shift.id.substring(0, 8)}</div>
          <div><strong>الفترة:</strong> ${getShiftPeriodType(shift.start_time) === 'MORNING' ? 'صباحية ☀️' : 'مسائية 🌙'}</div>
          <div><strong>وقت البدء:</strong> ${new Date(shift.start_time).toLocaleString('ar-EG')}</div>
          <div><strong>وقت الإغلاق:</strong> ${shift.end_time ? new Date(shift.end_time).toLocaleString('ar-EG') : 'قيد العمل'}</div>
          <div><strong>إجمالي الحركات:</strong> ${trans.length} حركة</div>
        </div>

        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>الوقت</th>
              <th>نوع الحركة</th>
              <th>طريقة الدفع</th>
              <th>العميل / المستلم</th>
              <th>هاتف العميل</th>
              <th>تاريخ التسليم</th>
              <th>البيان والملاحظات</th>
              <th>المبلغ</th>
            </tr>
          </thead>
          <tbody>
            ${trans.map((t, idx) => {
              const isDepIn = t.transaction_type.includes('ADVANCE_DEPOSIT') || t.transaction_type === 'PAID_IN';
              const isRefund = t.transaction_type.includes('REFUND_DEPOSIT');
              const typeName = t.transaction_type.includes('ADVANCE_DEPOSIT') ? 'استلام عربون حجز' :
                               t.transaction_type.includes('REFUND_DEPOSIT') ? 'رد عربون ملغي' :
                               t.transaction_type === 'PAID_IN' ? 'تزويد فكة' :
                               t.transaction_type === 'PAID_OUT_EXPENSE' ? 'مصروف نثري' :
                               (t.transaction_type === 'CUSTODIAN_ADVANCE' || t.transaction_type === 'CUSTODIAN') ? 'سحب عهدة نقدية' : 'توريد للخزينة';
              const bg = isDepIn ? '#dcfce7; color:#166534;' : isRefund ? '#ffedd5; color:#9a3412;' : '#ffe4e6; color:#9f1239;';
              const method = t.payment_method === 'WALLET' ? 'فودافون كاش' : t.payment_method === 'INSTAPAY' ? 'إنستاباي' : t.payment_method === 'CARD' ? 'فيزا/شبكة' : 'نقداً';
              return `
                <tr>
                  <td>${idx + 1}</td>
                  <td>${new Date(t.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</td>
                  <td><span class="badge" style="background:${bg}">${escapeHtml(typeName)}</span></td>
                  <td>${escapeHtml(method)}</td>
                  <td class="text-right font-bold">${escapeHtml(t.custodian_or_payer_name || t.reason || '—')}</td>
                  <td dir="ltr">${escapeHtml(t.customer_phone || '—')}</td>
                  <td>${t.delivery_date ? new Date(t.delivery_date).toLocaleDateString('ar-EG') : '—'}</td>
                  <td class="text-right">${escapeHtml(t.booking_notes || t.reason || '—')}</td>
                  <td class="font-bold text-left" style="color:${isDepIn ? '#16a34a' : isRefund ? '#ea580c' : '#dc2626'}">
                    ${isDepIn ? '+' : '-'}${Number(t.amount).toFixed(2)} ${currencySymbol}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>

        <div style="margin-top: 30px; display:flex; justify-content:space-between; font-size: 12px; padding: 0 40px;">
          <div class="text-center">
            <div>توقيع الكاشير المسلّم</div>
            <div style="margin-top: 35px;">___________________</div>
          </div>
          <div class="text-center">
            <div>اعتماد المشرف والمحاسب</div>
            <div style="margin-top: 35px;">___________________</div>
          </div>
        </div>
      </body>
      </html>
    `;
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
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-4xl overflow-hidden flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="p-4 border-b border-slate-200 flex justify-between items-center bg-slate-50">
              <div className="flex items-center gap-2.5">
                <div className="p-2.5 bg-blue-100 text-blue-700 rounded-2xl">
                  <Receipt size={20} />
                </div>
                <div>
                  <h3 className="font-bold text-base text-slate-900">
                    تفاصيل فواتير وحركات وردية الكاشير: {selectedShiftForOrders.cashier_name}
                  </h3>
                  <p className="text-xs text-slate-500">
                    الفرع: {selectedShiftForOrders.org_name} • التاريخ: {new Date(selectedShiftForOrders.start_time).toLocaleDateString('ar-EG')}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (modalTab === 'DRAWER') {
                      printShiftDrawerStatement(selectedShiftForOrders, shiftDrawerTrans);
                    } else if (modalTab === 'ITEMS') {
                      printShiftSoldItemsStatement(selectedShiftForOrders, shiftSoldItems);
                    } else {
                      printShiftOrdersStatement(selectedShiftForOrders, shiftOrders);
                    }
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm transition"
                >
                  <Printer size={14} />
                  <span>
                    {modalTab === 'DRAWER'
                      ? 'طباعة كشف حركات الدرج والعربونات'
                      : modalTab === 'ITEMS'
                      ? 'طباعة ملخص الأصناف المباعة'
                      : 'طباعة كشف مبيعات الوردية'}
                  </span>
                </button>
                <button
                  onClick={() => setSelectedShiftForOrders(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg"
                >
                  <X size={20} />
                </button>
              </div>
            </div>

            {/* Navigation Tabs */}
            <div className="flex border-b border-slate-200 bg-slate-50 text-xs font-bold px-4 overflow-x-auto">
              <button
                type="button"
                onClick={() => setModalTab('ORDERS')}
                className={`py-2.5 px-4 border-b-2 flex items-center gap-1.5 transition whitespace-nowrap ${
                  modalTab === 'ORDERS'
                    ? 'border-blue-600 text-blue-600 bg-white'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Receipt size={15} />
                <span>فواتير المبيعات ({shiftOrders.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setModalTab('ITEMS')}
                className={`py-2.5 px-4 border-b-2 flex items-center gap-1.5 transition whitespace-nowrap ${
                  modalTab === 'ITEMS'
                    ? 'border-blue-600 text-blue-600 bg-white'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Package size={15} />
                <span>الأصناف المباعة في الوردية ({shiftSoldItems.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setModalTab('DRAWER')}
                className={`py-2.5 px-4 border-b-2 flex items-center gap-1.5 transition whitespace-nowrap ${
                  modalTab === 'DRAWER'
                    ? 'border-blue-600 text-blue-600 bg-white'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <DollarSign size={15} />
                <span>حركات الدرج والعربونات والمصروفات ({shiftDrawerTrans.length})</span>
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-4 overflow-y-auto flex-1 space-y-3">
              {loadingShiftOrders ? (
                <div className="text-center py-12 text-slate-400">
                  <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
                  <span>جاري تحميل بيانات الوردية...</span>
                </div>
              ) : modalTab === 'ORDERS' ? (
                shiftOrders.length === 0 ? (
                  <div className="text-center py-12 text-slate-400">
                    لا توجد فواتير بيع مسجلة على هذه الوردية (وردية تجريبية أو بدون حركات بيع).
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-right text-xs">
                      <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                        <tr>
                          <th className="p-2.5">#</th>
                          <th className="p-2.5">رقم الفاتورة</th>
                          <th className="p-2.5">الوقت</th>
                          <th className="p-2.5">العميل</th>
                          <th className="p-2.5">الأصناف المباعة</th>
                          <th className="p-2.5 text-center">طريقة الدفع</th>
                          <th className="p-2.5 text-center">الخصم</th>
                          <th className="p-2.5 text-center">الضريبة</th>
                          <th className="p-2.5 text-left font-bold">الإجمالي</th>
                          <th className="p-2.5 text-center">الحالة</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {shiftOrders.map((ord, idx) => (
                          <tr key={ord.id} className="hover:bg-slate-50/50 align-top">
                            <td className="p-2.5 text-slate-400">{idx + 1}</td>
                            <td className="p-2.5 font-bold font-mono text-slate-800">{ord.order_number}</td>
                            <td className="p-2.5 text-slate-500">
                              {new Date(ord.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}
                            </td>
                            <td className="p-2.5 text-slate-700">{ord.customer_name}</td>
                            <td className="p-2.5">
                              {ord.items && ord.items.length > 0 ? (
                                <div className="flex flex-col gap-1 min-w-[180px]">
                                  {ord.items.map((it, itemIdx) => (
                                    <div key={`${ord.id}-it-${itemIdx}`} className="text-[11px] text-slate-700 bg-slate-50 px-2 py-0.5 rounded border border-slate-200/70 flex items-center justify-between gap-2">
                                      <span className="font-bold">
                                        {it.productName}
                                        {it.notes && <span className="text-amber-700 font-normal mr-1">({it.notes})</span>}
                                      </span>
                                      <span className="font-mono text-slate-500 whitespace-nowrap">
                                        {it.quantity} × {it.unitPrice.toFixed(2)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="p-2.5 text-center">
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                                {ord.payment_method}
                              </span>
                            </td>
                            <td className="p-2.5 text-center font-mono text-slate-500">
                              {ord.total_discount ? ord.total_discount.toFixed(2) : '0.00'}
                            </td>
                            <td className="p-2.5 text-center font-mono text-slate-500">
                              {ord.total_tax ? ord.total_tax.toFixed(2) : '0.00'}
                            </td>
                            <td className="p-2.5 text-left font-mono font-bold text-slate-900">
                              {ord.grand_total.toFixed(2)} {currencySymbol}
                            </td>
                            <td className="p-2.5 text-center">
                              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700">
                                {ord.status === 'PAID' || ord.status === 'COMPLETED' ? 'مسددة' : ord.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-50 font-bold border-t border-slate-200">
                        <tr>
                          <td colSpan={8} className="p-2.5 text-slate-700">إجمالي مبيعات فواتير الوردية:</td>
                          <td className="p-2.5 text-left font-mono text-blue-700 font-black">
                            {shiftOrders.reduce((sum, o) => sum + o.grand_total, 0).toFixed(2)} {currencySymbol}
                          </td>
                          <td></td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )
              ) : modalTab === 'ITEMS' ? (
                shiftSoldItems.length === 0 ? (
                  <div className="text-center py-12 text-slate-400">
                    لا توجد أصناف مباعة مسجلة في فواتير هذه الوردية.
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-right text-xs">
                      <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                        <tr>
                          <th className="p-2.5">#</th>
                          <th className="p-2.5">الصنف</th>
                          <th className="p-2.5">التصنيف</th>
                          <th className="p-2.5 text-center">الكمية المباعة</th>
                          <th className="p-2.5 text-center">متوسط السعر</th>
                          <th className="p-2.5 text-left font-bold">الإجمالي</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {shiftSoldItems.map((it, idx) => (
                          <tr key={it.productId || idx} className="hover:bg-slate-50/50">
                            <td className="p-2.5 text-slate-400">{idx + 1}</td>
                            <td className="p-2.5">
                              <div className="font-bold text-slate-800">{it.productName}</div>
                              {it.sku !== '-' && <div className="text-[10px] font-mono text-slate-400">{it.sku}</div>}
                            </td>
                            <td className="p-2.5">
                              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px]">
                                {it.categoryName}
                              </span>
                            </td>
                            <td className="p-2.5 text-center font-mono font-bold text-indigo-700">
                              {it.quantity.toFixed(2)} {it.unitLabel}
                            </td>
                            <td className="p-2.5 text-center font-mono text-slate-600">
                              {(it.quantity > 0 ? it.totalAmount / it.quantity : 0).toFixed(2)} {currencySymbol}
                            </td>
                            <td className="p-2.5 text-left font-mono font-bold text-emerald-700">
                              {it.totalAmount.toFixed(2)} {currencySymbol}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-50 font-bold border-t border-slate-200">
                        <tr>
                          <td colSpan={3} className="p-2.5 text-slate-700">الإجمالي:</td>
                          <td className="p-2.5 text-center font-mono text-indigo-700">
                            {shiftSoldItems.reduce((sum, it) => sum + it.quantity, 0).toFixed(2)}
                          </td>
                          <td></td>
                          <td className="p-2.5 text-left font-mono text-blue-700 font-black">
                            {shiftSoldItems.reduce((sum, it) => sum + it.totalAmount, 0).toFixed(2)} {currencySymbol}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )
              ) : (
                shiftDrawerTrans.length === 0 ? (
                  <div className="text-center py-12 text-slate-400">
                    لا توجد حركات درج أو عربونات أو مصروفات مسجلة على هذه الوردية.
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-right text-xs">
                      <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                        <tr>
                          <th className="p-2.5">#</th>
                          <th className="p-2.5">الوقت</th>
                          <th className="p-2.5">نوع الحركة</th>
                          <th className="p-2.5">طريقة الدفع</th>
                          <th className="p-2.5">العميل / المستلم</th>
                          <th className="p-2.5">هاتف العميل</th>
                          <th className="p-2.5">تاريخ التسليم</th>
                          <th className="p-2.5">البيان والملاحظات</th>
                          <th className="p-2.5 text-left">المبلغ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {shiftDrawerTrans.map((dt, idx) => {
                          const isDepositIn = dt.transaction_type.includes('ADVANCE_DEPOSIT') || dt.transaction_type === 'PAID_IN';
                          const isDepositRefund = dt.transaction_type.includes('REFUND_DEPOSIT');

                          let badgeColor = 'bg-slate-100 text-slate-700';
                          let typeLabel = dt.transaction_type;
                          if (dt.transaction_type.includes('ADVANCE_DEPOSIT')) {
                            badgeColor = 'bg-emerald-100 text-emerald-800';
                            typeLabel = 'استلام عربون حجز';
                          } else if (dt.transaction_type.includes('REFUND_DEPOSIT')) {
                            badgeColor = 'bg-orange-100 text-orange-800';
                            typeLabel = 'رد عربون ملغي';
                          } else if (dt.transaction_type === 'PAID_IN') {
                            badgeColor = 'bg-teal-100 text-teal-800';
                            typeLabel = 'تزويد فكة';
                          } else if (dt.transaction_type === 'PAID_OUT_EXPENSE') {
                            badgeColor = 'bg-rose-100 text-rose-800';
                            typeLabel = 'مصروف نثري';
                          } else if (dt.transaction_type === 'CUSTODIAN_ADVANCE' || dt.transaction_type === 'CUSTODIAN') {
                            badgeColor = 'bg-purple-100 text-purple-800';
                            typeLabel = 'سحب عهدة نقدية';
                          } else if (dt.transaction_type === 'SAFE_DROP') {
                            badgeColor = 'bg-amber-100 text-amber-800';
                            typeLabel = 'توريد للخزينة';
                          }

                          return (
                            <tr key={dt.id} className="hover:bg-slate-50/80">
                              <td className="p-2.5 text-slate-400">{idx + 1}</td>
                              <td className="p-2.5 font-mono text-slate-500">
                                {new Date(dt.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}
                              </td>
                              <td className="p-2.5">
                                <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${badgeColor}`}>
                                  {typeLabel}
                                </span>
                              </td>
                              <td className="p-2.5 font-bold text-slate-700">
                                {dt.payment_method === 'WALLET' ? '📱 فودافون كاش' : dt.payment_method === 'INSTAPAY' ? '⚡ إنستاباي' : dt.payment_method === 'CARD' ? '💳 فيزا/شبكة' : '💵 نقداً'}
                              </td>
                              <td className="p-2.5 font-medium text-slate-900">
                                {dt.custodian_or_payer_name || dt.reason || '—'}
                              </td>
                              <td className="p-2.5 font-mono text-slate-600" dir="ltr">
                                {dt.customer_phone || '—'}
                              </td>
                              <td className="p-2.5 font-mono text-slate-600">
                                {dt.delivery_date ? new Date(dt.delivery_date).toLocaleDateString('ar-EG') : '—'}
                              </td>
                              <td className="p-2.5 text-slate-500 max-w-xs truncate" title={dt.booking_notes || dt.reason || ''}>
                                {dt.booking_notes || dt.reason || '—'}
                              </td>
                              <td className={`p-2.5 font-mono font-bold text-left ${
                                isDepositIn ? 'text-emerald-700' : isDepositRefund ? 'text-orange-700' : 'text-rose-700'
                              }`}>
                                {isDepositIn ? '+' : '-'}{Number(dt.amount).toFixed(2)} {currencySymbol}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-3 border-t border-slate-200 bg-slate-50 flex justify-between items-center text-xs">
              <span className="text-slate-500">
                مطابقة الفواتير مع Z-Report تضمن كشف أي فروقات في نقاط البيع
              </span>
              <button
                type="button"
                onClick={() => setSelectedShiftForOrders(null)}
                className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl font-bold transition"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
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
    </div>
  );
}
