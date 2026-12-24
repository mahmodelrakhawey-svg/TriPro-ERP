type DynamicQuery = any;
/**
 * TriPro ERP — POS Shift Financials Service
 * منطق معزول ومحكم لحسابات نقدية الوردية، المبيعات النقدية، المرتجعات، والمسحوبات
 */
import { logger } from '../../../utils/logger';
import type { SupabaseClient } from '@supabase/supabase-js';
import { db, isValidUUID } from '../../../services/offlineService';

export interface ShiftFinancialsResult {
  cashSales: number;
  cashReturns: number;
  cashDrops: number;
  drawerCash: number;
}

export interface ShiftSummaryData {
  opening_balance: number;
  total_sales: number;
  cash_sales: number;
  card_sales: number;
  cash_returns: number;
  cash_drops: number;
  expected_cash: number;
  [key: string]: any;
}

function filterShiftCashReturnRows(rows: Record<string, any>[], shiftId?: string): number {
  return rows
    .filter((r) => {
      const status = String(r.status || '').toLowerCase();
      if (status === 'cancelled' || status === 'rejected' || status === 'void') return false;
      if (shiftId && r.shift_id && String(r.shift_id) !== String(shiftId)) return false;
      const refundMethod = String(r.refund_method || '').toUpperCase();
      if (refundMethod === 'STORE_CREDIT') return false;
      if (refundMethod === 'CASH') return true;
      return !r.notes || String(r.notes).includes('نقدي') || String(r.notes).includes('CASH');
    })
    .reduce((sum, r) => sum + Number(r.total_amount || 0), 0);
}

/**
 * جلب وتحديث الموقف المالي اللحظي للدرج أثناء عمل الكاشير
 */
export async function getLiveShiftFinancials(
  supabase: SupabaseClient,
  shift: { id: string; opening_balance?: number; opening_float?: number; start_time?: string },
  userId: string,
  cashDropsTotal: number
): Promise<ShiftFinancialsResult> {
  const openingBal = Number(shift.opening_balance ?? shift.opening_float ?? 0) || 0;
  let cashSales = 0;
  let cashReturns = 0;

  // 🛡️ إذا كان معرّف الوردية محلي/أوفلاين أو غير صالح كـ UUID، نحسب النقدية من قاعدة البيانات المحلية Dexie
  if (!shift?.id || !isValidUUID(shift.id)) {
    try {
      const queued = await db.queuedOrders.toArray();
      const shiftOrders = queued.filter(q => q.payload?.shift_id === shift?.id);
      cashSales = shiftOrders
        .filter(q => !q.payload?.payment_method || q.payload?.payment_method === 'CASH')
        .reduce((sum, q) => sum + Number(q.payload?.total || q.payload?.grand_total || 0), 0);
      const drawerCash = Math.max(0, openingBal + cashSales - cashDropsTotal);
      return {
        cashSales,
        cashReturns: 0,
        cashDrops: cashDropsTotal,
        drawerCash
      };
    } catch {
      return {
        cashSales: 0,
        cashReturns: 0,
        cashDrops: cashDropsTotal,
        drawerCash: Math.max(0, openingBal - cashDropsTotal)
      };
    }
  }

  try {
    // 1. محاولة استدعاء الدالة من قاعدة البيانات
    const { data: summary, error: summaryErr } = await supabase.rpc('get_shift_summary', {
      p_shift_id: shift.id
    });

    if (!summaryErr && summary) {
      cashSales = Number(summary.cash_sales) || 0;
      cashReturns = Number(summary.cash_returns) || 0;
      const dbSafeDrops = Number(summary.safe_drops ?? summary.cash_drops ?? 0);
      const dbCustodianAdvances = Number(summary.custodian_advances ?? 0);
      const dbPaidOuts = Number(summary.paid_outs ?? summary.petty_cash ?? 0);
      const dbPaidIns = Number(summary.paid_ins ?? 0);
      const dbDepositsIn = Number(summary.cash_deposits_in ?? 0);
      const dbDepositsRefund = Number(summary.cash_deposits_refund ?? 0);

      const liveExpectedCash = Number(summary.expected_cash !== undefined 
        ? summary.expected_cash 
        : Math.max(0, (openingBal + cashSales + dbPaidIns + dbDepositsIn) - (dbPaidOuts + dbSafeDrops + dbCustodianAdvances + cashReturns + dbDepositsRefund))
      );

      return {
        cashSales,
        cashReturns,
        cashDrops: (dbSafeDrops + dbCustodianAdvances) > 0 ? (dbSafeDrops + dbCustodianAdvances) : cashDropsTotal,
        drawerCash: liveExpectedCash
      };
    } else {
      // Fallback: جلب المبيعات النقدية مباشرة من الطلبات فقط إذا كان shift.id صالحاً
      let ordQuery: Record<string, any> = supabase
        .from('orders')
        .select('grand_total, payment_method, status')
        .eq('shift_id', shift.id);

      if (typeof ordQuery?.in === 'function') {
        ordQuery = ordQuery.in('status', ['PAID', 'COMPLETED', 'posted', 'CONFIRMED']);
      }
      const { data: ords } = await ordQuery;
      const safeOrds = Array.isArray(ords) ? ords : [];
      cashSales = safeOrds
        .filter((o: Record<string, any>) => !o.payment_method || o.payment_method === 'CASH')
        .reduce((sum: number, o: Record<string, any>) => sum + Number(o.grand_total || 0), 0);
    }

    // 2. التحقق من المرتجعات النقدية كخيار احتياطي فقط إذا تعذر جلبها من RPC
    if (cashReturns === 0 && userId && isValidUUID(userId)) {
      try {
        let retQuery: Record<string, any> = supabase
          .from('sales_returns')
          .select('total_amount, notes, user_id, shift_id, refund_method, status, created_at')
          .eq('user_id', userId);

        if (shift.start_time) {
          retQuery = retQuery.gte('created_at', shift.start_time);
        }

        const { data: retRows } = await retQuery;
        const safeRetRows = Array.isArray(retRows) ? retRows : [];

        if (safeRetRows.length > 0) {
          cashReturns = filterShiftCashReturnRows(safeRetRows, shift.id);
        }
      } catch (e) {
        logger.warn('Could not query sales_returns for shift balance:', e);
      }
    }

    const drawerCash = Math.max(0, openingBal + cashSales - cashReturns - cashDropsTotal);

    return {
      cashSales,
      cashReturns,
      cashDrops: cashDropsTotal,
      drawerCash
    };
  } catch (err) {
    logger.error('Error calculating live shift financials:', err);
    return {
      cashSales: 0,
      cashReturns: 0,
      cashDrops: cashDropsTotal,
      drawerCash: Math.max(0, openingBal - cashDropsTotal)
    };
  }
}

/**
 * حساب ملخص الوردية والنقدية المتوقعة عند الإغلاق
 */
export async function calculateClosingShiftSummary(
  supabase: SupabaseClient,
  shift: { id: string; opening_balance?: number; opening_float?: number; start_time?: string },
  userId: string,
  cashDropsTotal: number
): Promise<{ summary: ShiftSummaryData; calculatedExpectedCash: number }> {
  const openingBal = Number(shift.opening_balance ?? shift.opening_float ?? 0) || 0;

  // 🛡️ إذا كان معرّف الوردية محلي/أوفلاين أو غير صالح كـ UUID، نحسب ملخص الإغلاق من Dexie
  if (!shift?.id || !isValidUUID(shift.id)) {
    let cashSales = 0;
    let cardSales = 0;
    let totalSales = 0;
    try {
      const queued = await db.queuedOrders.toArray();
      const shiftOrders = queued.filter(q => q.payload?.shift_id === shift?.id);
      totalSales = shiftOrders.reduce((sum, q) => sum + Number(q.payload?.total || q.payload?.grand_total || 0), 0);
      cashSales = shiftOrders
        .filter(q => !q.payload?.payment_method || q.payload?.payment_method === 'CASH')
        .reduce((sum, q) => sum + Number(q.payload?.total || q.payload?.grand_total || 0), 0);
      cardSales = totalSales - cashSales;
    } catch {}
    const calculatedExpectedCash = Math.max(0, openingBal + cashSales - cashDropsTotal);
    return {
      summary: {
        opening_balance: openingBal,
        total_sales: totalSales,
        cash_sales: cashSales,
        card_sales: cardSales,
        cash_returns: 0,
        cash_drops: cashDropsTotal,
        expected_cash: calculatedExpectedCash
      },
      calculatedExpectedCash
    };
  }

  // 1. استدعاء get_shift_summary
  const { data, error } = await supabase.rpc('get_shift_summary', {
    p_shift_id: shift.id
  });

  // 2. التحقق من المرتجعات النقدية كمسار احتياطي فقط إذا لم يرجع RPC قيمة cash_returns لتفادي تضاربها مع expected_cash
  const hasRpcCashReturns = !error && data?.cash_returns !== undefined && data?.cash_returns !== null;
  let detectedCashReturns = hasRpcCashReturns ? (Number(data?.cash_returns) || 0) : 0;
  if (!hasRpcCashReturns && userId && isValidUUID(userId)) {
    try {
      let retQuery: DynamicQuery = supabase
        .from('sales_returns')
        .select('total_amount, notes, user_id, shift_id, refund_method, status, created_at')
        .eq('user_id', userId);

      if (shift.start_time) {
        retQuery = retQuery.gte('created_at', shift.start_time);
      }

      const { data: retRows } = await retQuery;
      const safeRetRows = Array.isArray(retRows) ? retRows : [];

      if (safeRetRows.length > 0) {
        detectedCashReturns = filterShiftCashReturnRows(safeRetRows, shift.id);
      }
    } catch (reErr) {
      logger.warn('Could not query sales_returns for shift close:', reErr);
    }
  }

  let calculatedExpectedCash = 0;
  let resultSummary: ShiftSummaryData;

  if (error) {
    // Fallback في حالة عدم توفر الدالة
    const { data: orders } = await supabase
      .from('orders')
      .select('grand_total, payment_method')
      .eq('shift_id', shift.id);
    const safeOrders = Array.isArray(orders) ? orders : [];
    const totalSales = safeOrders.reduce((sum, o) => sum + Number(o.grand_total || 0), 0);
    const cashSales = safeOrders.filter(o => !o.payment_method || o.payment_method === 'CASH').reduce((sum, o) => sum + Number(o.grand_total || 0), 0);
    const cardSales = totalSales - cashSales;
    calculatedExpectedCash = Math.max(0, openingBal + cashSales - detectedCashReturns - cashDropsTotal);

    resultSummary = {
      opening_balance: openingBal,
      total_sales: totalSales,
      cash_sales: cashSales,
      card_sales: cardSales,
      cash_returns: detectedCashReturns,
      cash_drops: cashDropsTotal,
      expected_cash: calculatedExpectedCash
    };
  } else {
    const cashSales = Number(data?.cash_sales) || 0;
    const totalSales = Number(data?.total_sales) || 0;
    const cardSales = Number(data?.card_sales) || 0;
    const pettyCash = Number(data?.petty_cash) || 0;

    const dbSafeDrops = Number(data?.safe_drops ?? data?.cash_drops ?? 0);
    const dbCustodians = Number(data?.custodian_advances ?? 0);
    const resolvedSafeDrops = dbSafeDrops;
    const resolvedTotalOutDrops = (dbSafeDrops + dbCustodians) > 0 ? (dbSafeDrops + dbCustodians) : cashDropsTotal;

    calculatedExpectedCash = (data?.expected_cash !== undefined && data?.cash_returns !== undefined)
      ? Math.max(0, Number(data.expected_cash))
      : Math.max(0, openingBal + cashSales - detectedCashReturns - resolvedTotalOutDrops - pettyCash);

    resultSummary = {
      ...data,
      opening_balance: openingBal,
      total_sales: totalSales,
      cash_sales: cashSales,
      card_sales: cardSales,
      cash_returns: detectedCashReturns,
      safe_drops: resolvedSafeDrops,
      custodian_advances: dbCustodians,
      cash_drops: resolvedSafeDrops,
      expected_cash: calculatedExpectedCash
    };
  }

  return {
    summary: resultSummary,
    calculatedExpectedCash
  };
}
