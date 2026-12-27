/**
 * TriPro ERP — Cashier Sales & Sold Items Report Engine
 * خدمة وتجميع تقرير مبيعات الكاشير اليومي والتفصيلي بالأصناف وطرق الدفع
 */

import { supabase } from '../../../supabaseClient';
import { fetchCompleteDataset } from '../../../services/balanceService';
import { getCategoryDescendantIds, getCategoryPathLabel, type CategoryNodeLike } from '../../../utils/categoryTree';

export type PaymentChannel =
  | 'CASH'
  | 'CARD'
  | 'INSTAPAY'
  | 'WALLET'
  | 'CREDIT'
  | 'DEPOSIT'
  | 'OTHER';

export interface CashierReportOrderItem {
  id: string;
  orderId: string;
  productId: string;
  productName: string;
  sku: string;
  unitLabel: string;
  categoryId: string | null;
  categoryPath: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  notes: string;
}

export interface CashierReportOrder {
  id: string;
  orderNumber: string;
  createdAt: string;
  dateKey: string;
  timeLabel: string;
  cashierId: string;
  cashierName: string;
  terminalId: string | null;
  terminalName: string;
  customerName: string;
  status: string;
  totalDiscount: number;
  totalTax: number;
  grandTotal: number;
  paymentLabel: string;
  paymentChannels: PaymentChannel[];
  paymentAmounts: Record<PaymentChannel, number>;
  items: CashierReportOrderItem[];
}

export interface CashierReportReturnItem {
  productId: string;
  productName: string;
  categoryId: string | null;
  quantity: number;
  total: number;
}

export interface CashierReportReturn {
  id: string;
  returnNumber: string;
  createdAt: string;
  dateKey: string;
  cashierId: string;
  cashierName: string;
  terminalId: string | null;
  totalAmount: number;
  items: CashierReportReturnItem[];
}

export interface DailyCashierSummaryRow {
  key: string;
  dateKey: string;
  cashierId: string;
  cashierName: string;
  terminalNames: string[];
  ordersCount: number;
  itemsQty: number;
  grossSales: number;
  cashAmount: number;
  cardAmount: number;
  instapayAmount: number;
  walletAmount: number;
  creditAmount: number;
  depositAmount: number;
  otherAmount: number;
  returnsAmount: number;
  netSales: number;
}

export interface CashierSoldItemRow {
  key: string;
  dateKey: string;
  cashierId: string;
  cashierName: string;
  productId: string;
  productName: string;
  sku: string;
  unitLabel: string;
  categoryId: string | null;
  categoryPath: string;
  quantity: number;
  returnedQuantity: number;
  netQuantity: number;
  grossAmount: number;
  returnsAmount: number;
  netAmount: number;
}

export interface CashierReportFilters {
  cashierId: string;
  terminalId: string;
  categoryId: string;
  paymentChannel: 'ALL' | PaymentChannel;
  searchQuery: string;
  groupItemsAcrossPeriod?: boolean;
}

export interface AggregatedCashierReport {
  dailySummary: DailyCashierSummaryRow[];
  soldItems: CashierSoldItemRow[];
  filteredOrders: CashierReportOrder[];
  totals: {
    ordersCount: number;
    itemsQty: number;
    grossSales: number;
    returnsAmount: number;
    netSales: number;
    cashAmount: number;
    cardAmount: number;
    instapayAmount: number;
    walletAmount: number;
    creditAmount: number;
    depositAmount: number;
    otherAmount: number;
  };
}

export interface CashierReportDataset {
  orders: CashierReportOrder[];
  returns: CashierReportReturn[];
  cashiers: Array<{ id: string; name: string }>;
  terminals: Array<{ id: string; name: string }>;
}

const CHANNEL_LABELS: Record<PaymentChannel, string> = {
  CASH: 'نقدي',
  CARD: 'بطاقة / فيزا',
  INSTAPAY: 'إنستاباي',
  WALLET: 'محفظة إلكترونية',
  CREDIT: 'آجل',
  DEPOSIT: 'عربون مستهلك',
  OTHER: 'أخرى',
};

export function getPaymentChannelLabel(channel: PaymentChannel): string {
  return CHANNEL_LABELS[channel] || 'أخرى';
}

export function normalizePaymentChannel(raw?: string | null): PaymentChannel {
  const upper = String(raw || '').toUpperCase().trim();
  if (!upper || upper === 'CASH' || upper.includes('نقد')) return 'CASH';
  if (upper.includes('CARD') || upper.includes('VISA') || upper.includes('شبك') || upper.includes('فيزا') || upper.includes('بطاق')) return 'CARD';
  if (upper.includes('INSTAPAY') || upper.includes('إنستاباي') || upper.includes('انستاباي')) return 'INSTAPAY';
  if (upper.includes('WALLET') || upper.includes('VODAFONE') || upper.includes('محفظ') || upper.includes('فودافون')) return 'WALLET';
  if (upper.includes('CREDIT') || upper.includes('آجل') || upper.includes('اجل')) return 'CREDIT';
  if (upper.includes('DEPOSIT') || upper.includes('عربون')) return 'DEPOSIT';
  return 'OTHER';
}

const roundMoney = (val: unknown): number =>
  Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;

export function createEmptyPaymentAmounts(): Record<PaymentChannel, number> {
  return {
    CASH: 0,
    CARD: 0,
    INSTAPAY: 0,
    WALLET: 0,
    CREDIT: 0,
    DEPOSIT: 0,
    OTHER: 0,
  };
}

export function toLocalDateKey(isoOrDate: string | null | undefined): string {
  if (!isoOrDate) return '';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) {
    return String(isoOrDate).slice(0, 10);
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function toLocalTimeLabel(isoOrDate: string | null | undefined): string {
  if (!isoOrDate) return '';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
}

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

function buildIsoBoundary(dateStr: string, endOfDay: boolean): string {
  const localStr = `${dateStr}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`;
  const parsed = new Date(localStr);
  if (Number.isNaN(parsed.getTime())) {
    return `${dateStr}T${endOfDay ? '23:59:59' : '00:00:00'}`;
  }
  return parsed.toISOString();
}

/**
 * Fetches POS orders, line items, payment channels, returns, and metadata for the report range.
 */
export async function fetchCashierSalesReportData(params: {
  orgId: string;
  startDate: string;
  endDate: string;
  categories: CategoryNodeLike[];
  knownProducts?: Array<{
    id: string;
    name?: string | null;
    sku?: string | null;
    category_id?: string | null;
    unit?: string | null;
    uom?: string | null;
  }>;
}): Promise<CashierReportDataset> {
  const { orgId, startDate, endDate, categories, knownProducts = [] } = params;
  const startIso = buildIsoBoundary(startDate, false);
  const endIso = buildIsoBoundary(endDate, true);

  const [profilesRes, terminalsRes, ordersData, returnsData] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, full_name, role')
      .eq('organization_id', orgId)
      .order('full_name'),
    supabase
      .from('pos_terminals')
      .select('id, name')
      .eq('organization_id', orgId)
      .order('name'),
    fetchCompleteDataset<Record<string, unknown>>(async (from, to) =>
      supabase
        .from('orders')
        .select(
          'id, order_number, created_at, grand_total, subtotal, total_discount, total_tax, status, user_id, cashier_id, shift_id, terminal_id, customer_id, notes, payment_method'
        )
        .eq('organization_id', orgId)
        .not('status', 'in', '("CANCELLED","DRAFT","VOID","REFUNDED","HELD","draft","cancelled","void","refunded")')
        .gte('created_at', startIso)
        .lte('created_at', endIso)
        .order('created_at', { ascending: false })
        .range(from, to)
    ),
    fetchCompleteDataset<Record<string, unknown>>(async (from, to) =>
      supabase
        .from('sales_returns')
        .select('id, return_number, return_date, total_amount, refund_method, shift_id, user_id, cashier_id, status, created_at')
        .eq('organization_id', orgId)
        .gte('created_at', startIso)
        .lte('created_at', endIso)
        .order('created_at', { ascending: false })
        .range(from, to)
    ).catch(() => [] as Array<Record<string, unknown>>),
  ]);

  const cashierNameMap = new Map<string, string>();
  for (const prof of (profilesRes.data || []) as Array<{ id: string; full_name?: string | null }>) {
    if (prof.id) {
      cashierNameMap.set(prof.id, prof.full_name || 'كاشير');
    }
  }

  const terminalNameMap = new Map<string, string>();
  for (const term of (terminalsRes.data || []) as Array<{ id: string; name?: string | null }>) {
    if (term.id) {
      terminalNameMap.set(term.id, term.name || 'نقطة بيع');
    }
  }

  const orderIds = (ordersData || []).map(o => String(o.id || '')).filter(Boolean);
  const returnIds = (returnsData || []).map(r => String(r.id || '')).filter(Boolean);

  // Resolve shifts (for overnight shifts or orders missing terminal_id / cashier_id)
  const shiftIds = Array.from(
    new Set(
      [...(ordersData || []), ...(returnsData || [])]
        .map(r => (r.shift_id ? String(r.shift_id) : ''))
        .filter(Boolean)
    )
  );
  const shiftMap = new Map<string, { user_id?: string | null; cashier_id?: string | null; terminal_id?: string | null }>();
  if (shiftIds.length > 0) {
    for (const chunk of chunkArray(shiftIds, 200)) {
      const { data: sRows } = await supabase
        .from('shifts')
        .select('id, user_id, cashier_id, terminal_id')
        .in('id', chunk);
      for (const s of (sRows || []) as Array<{ id: string; user_id?: string | null; cashier_id?: string | null; terminal_id?: string | null }>) {
        if (s.id) shiftMap.set(s.id, s);
      }
    }
  }

  // Fetch order_items & payments in batches
  const rawOrderItems: Array<Record<string, unknown>> = [];
  const rawPayments: Array<Record<string, unknown>> = [];
  if (orderIds.length > 0) {
    for (const chunk of chunkArray(orderIds, 200)) {
      const [itemsRes, payRes] = await Promise.all([
        supabase
          .from('order_items')
          .select('id, order_id, product_id, quantity, unit_price, total_price, notes')
          .in('order_id', chunk),
        supabase
          .from('payments')
          .select('order_id, amount, payment_method, method, sub_method')
          .in('order_id', chunk),
      ]);
      if (itemsRes.data) rawOrderItems.push(...(itemsRes.data as Array<Record<string, unknown>>));
      if (payRes.data) rawPayments.push(...(payRes.data as Array<Record<string, unknown>>));
    }
  }

  // Fetch sales_return_items in batches
  const rawReturnItems: Array<Record<string, unknown>> = [];
  if (returnIds.length > 0) {
    for (const chunk of chunkArray(returnIds, 200)) {
      try {
        const { data: retItems } = await supabase
          .from('sales_return_items')
          .select('sales_return_id, product_id, quantity, total')
          .in('sales_return_id', chunk);
        if (retItems) rawReturnItems.push(...(retItems as Array<Record<string, unknown>>));
      } catch {
        // Ignore if table lacks rows or columns
      }
    }
  }

  // Fetch customer names
  const customerIds = Array.from(
    new Set((ordersData || []).map(o => (o.customer_id ? String(o.customer_id) : '')).filter(Boolean))
  );
  const customerMap = new Map<string, string>();
  if (customerIds.length > 0) {
    for (const chunk of chunkArray(customerIds, 200)) {
      const { data: custs } = await supabase.from('customers').select('id, name').in('id', chunk);
      for (const c of (custs || []) as Array<{ id: string; name?: string | null }>) {
        if (c.id) customerMap.set(c.id, c.name || 'عميل');
      }
    }
  }

  // Build product lookup map and fetch any missing product metadata
  const productMap = new Map<
    string,
    { id: string; name: string; sku: string; category_id: string | null; unitLabel: string }
  >();
  for (const kp of knownProducts) {
    if (kp.id) {
      productMap.set(kp.id, {
        id: kp.id,
        name: String(kp.name || 'صنف'),
        sku: String(kp.sku || '-'),
        category_id: kp.category_id || null,
        unitLabel: String(kp.uom || kp.unit || 'قطعة'),
      });
    }
  }

  const allReferencedProdIds = Array.from(
    new Set(
      [...rawOrderItems, ...rawReturnItems]
        .map(it => (it.product_id ? String(it.product_id) : ''))
        .filter(pid => pid && !productMap.has(pid))
    )
  );
  if (allReferencedProdIds.length > 0) {
    for (const chunk of chunkArray(allReferencedProdIds, 200)) {
      const { data: fetchedProds } = await supabase
        .from('products')
        .select('id, name, sku, category_id, unit, uom')
        .in('id', chunk);
      for (const p of (fetchedProds || []) as Array<Record<string, unknown>>) {
        const pid = String(p.id || '');
        if (pid) {
          productMap.set(pid, {
            id: pid,
            name: String(p.name || 'صنف'),
            sku: String(p.sku || '-'),
            category_id: (p.category_id as string | null) || null,
            unitLabel: String(p.uom || p.unit || 'قطعة'),
          });
        }
      }
    }
  }

  // Group items & payments by order_id
  const itemsByOrder = new Map<string, CashierReportOrderItem[]>();
  for (const row of rawOrderItems) {
    const orderId = String(row.order_id || '');
    if (!orderId) continue;
    const productId = String(row.product_id || '');
    const prod = productMap.get(productId);
    const categoryId = prod?.category_id || null;
    const qty = Number(row.quantity || 0);
    const unitPrice = Number(row.unit_price || 0);
    const storedTotalPrice = Number(row.total_price || 0);
    const resolvedTotalPrice =
      storedTotalPrice > 0 ? roundMoney(storedTotalPrice) : roundMoney(qty * unitPrice);
    const itemObj: CashierReportOrderItem = {
      id: String(row.id || `${orderId}-${productId}`),
      orderId,
      productId,
      productName: prod?.name || 'صنف غير محدد',
      sku: prod?.sku || '-',
      unitLabel: prod?.unitLabel || 'قطعة',
      categoryId,
      categoryPath: categoryId ? getCategoryPathLabel(categoryId, categories) || 'بدون تصنيف' : 'بدون تصنيف',
      quantity: qty,
      unitPrice,
      totalPrice: resolvedTotalPrice,
      notes: String(row.notes || ''),
    };
    const list = itemsByOrder.get(orderId);
    if (list) list.push(itemObj);
    else itemsByOrder.set(orderId, [itemObj]);
  }

  const paymentsByOrder = new Map<string, Array<{ channel: PaymentChannel; amount: number }>>();
  for (const row of rawPayments) {
    const orderId = String(row.order_id || '');
    if (!orderId) continue;
    const channel = normalizePaymentChannel(
      String(row.sub_method || row.payment_method || row.method || 'CASH')
    );
    const amount = Number(row.amount || 0);
    if (amount <= 0) continue;
    const list = paymentsByOrder.get(orderId);
    if (list) list.push({ channel, amount });
    else paymentsByOrder.set(orderId, [{ channel, amount }]);
  }

  // Missing cashiers lookup if any order references a profile not loaded
  const missingCashierIds = Array.from(
    new Set(
      [...(ordersData || []), ...(returnsData || [])]
        .map(r => {
          const shiftInfo = r.shift_id ? shiftMap.get(String(r.shift_id)) : undefined;
          return String(r.cashier_id || r.user_id || shiftInfo?.cashier_id || shiftInfo?.user_id || '');
        })
        .filter(uid => uid && !cashierNameMap.has(uid))
    )
  );
  if (missingCashierIds.length > 0) {
    for (const chunk of chunkArray(missingCashierIds, 200)) {
      const { data: extraProfs } = await supabase
        .from('profiles')
        .select('id, full_name')
        .in('id', chunk);
      for (const p of (extraProfs || []) as Array<{ id: string; full_name?: string | null }>) {
        if (p.id) cashierNameMap.set(p.id, p.full_name || 'كاشير');
      }
    }
  }

  // Map Orders
  const orders: CashierReportOrder[] = (ordersData || []).map(o => {
    const id = String(o.id || '');
    const shiftInfo = o.shift_id ? shiftMap.get(String(o.shift_id)) : undefined;
    const cashierId = String(o.cashier_id || o.user_id || shiftInfo?.cashier_id || shiftInfo?.user_id || 'unassigned');
    const cashierName =
      cashierNameMap.get(cashierId) ||
      (cashierId === 'unassigned' ? 'كاشير عام' : `كاشير (${cashierId.slice(0, 6)})`);
    const terminalId = (o.terminal_id as string | null) || shiftInfo?.terminal_id || null;
    const terminalName = (terminalId && terminalNameMap.get(terminalId)) || 'نقطة بيع';
    const grandTotal = roundMoney(o.grand_total ?? o.total_amount ?? 0);
    const createdAt = String(o.created_at || '');
    const customerId = o.customer_id ? String(o.customer_id) : '';
    const customerName = (customerId && customerMap.get(customerId)) || 'عميل نقدي';

    const paymentAmounts = createEmptyPaymentAmounts();
    const orderPmts = paymentsByOrder.get(id) || [];
    if (orderPmts.length > 0) {
      for (const pmt of orderPmts) {
        paymentAmounts[pmt.channel] += pmt.amount;
      }
    } else {
      const fallbackChannel = normalizePaymentChannel(
        String(o.payment_method || o.notes || 'CASH')
      );
      paymentAmounts[fallbackChannel] = grandTotal;
    }

    const activeChannels = (Object.keys(paymentAmounts) as PaymentChannel[]).filter(
      ch => paymentAmounts[ch] > 0
    );
    const paymentChannels: PaymentChannel[] = activeChannels.length > 0 ? activeChannels : ['CASH'];
    const paymentLabel = paymentChannels.map(getPaymentChannelLabel).join(' + ');

    return {
      id,
      orderNumber: String(o.order_number || `#${id.slice(0, 6)}`),
      createdAt,
      dateKey: toLocalDateKey(createdAt),
      timeLabel: toLocalTimeLabel(createdAt),
      cashierId,
      cashierName,
      terminalId,
      terminalName,
      customerName,
      status: String(o.status || 'PAID'),
      totalDiscount: Number(o.total_discount || 0),
      totalTax: Number(o.total_tax || 0),
      grandTotal,
      paymentLabel,
      paymentChannels,
      paymentAmounts,
      items: itemsByOrder.get(id) || [],
    };
  });

  // Group return items by return_id
  const retItemsByReturn = new Map<string, CashierReportReturnItem[]>();
  for (const row of rawReturnItems) {
    const retId = String(row.sales_return_id || '');
    if (!retId) continue;
    const productId = String(row.product_id || '');
    const prod = productMap.get(productId);
    const list = retItemsByReturn.get(retId) || [];
    list.push({
      productId,
      productName: prod?.name || 'صنف',
      categoryId: prod?.category_id || null,
      quantity: Number(row.quantity || 0),
      total: Number(row.total || 0),
    });
    retItemsByReturn.set(retId, list);
  }

  // Map Returns
  const returns: CashierReportReturn[] = (returnsData || [])
    .filter(r => String(r.status || '').toLowerCase() !== 'cancelled')
    .map(r => {
      const id = String(r.id || '');
      const shiftInfo = r.shift_id ? shiftMap.get(String(r.shift_id)) : undefined;
      const cashierId = String(r.cashier_id || r.user_id || shiftInfo?.cashier_id || shiftInfo?.user_id || 'unassigned');
      const createdAt = String(r.created_at || r.return_date || '');
      return {
        id,
        returnNumber: String(r.return_number || `#RET-${id.slice(0, 6)}`),
        createdAt,
        dateKey: toLocalDateKey(createdAt),
        cashierId,
        cashierName: cashierNameMap.get(cashierId) || 'كاشير عام',
        terminalId: shiftInfo?.terminal_id || null,
        totalAmount: Number(r.total_amount || 0),
        items: retItemsByReturn.get(id) || [],
      };
    });

  // Build unique cashiers and terminals lists (include both profile cashiers and any assigned in orders)
  const cashierOptionsMap = new Map<string, string>();
  for (const [id, name] of cashierNameMap.entries()) {
    cashierOptionsMap.set(id, name);
  }
  for (const ord of orders) {
    if (!cashierOptionsMap.has(ord.cashierId)) {
      cashierOptionsMap.set(ord.cashierId, ord.cashierName);
    }
  }
  const cashiers = Array.from(cashierOptionsMap.entries())
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  const terminals = Array.from(terminalNameMap.entries())
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  return { orders, returns, cashiers, terminals };
}

/**
 * Pure aggregation helper transforming fetched orders/returns and active filters
 * into Daily Cashier Summary, Cashier Sold Items, Filtered Invoices, and KPIs.
 */
export function aggregateCashierSalesReport(
  dataset: Pick<CashierReportDataset, 'orders' | 'returns'>,
  categories: CategoryNodeLike[],
  filters: CashierReportFilters
): AggregatedCashierReport {
  const allowedCategoryIds =
    filters.categoryId && filters.categoryId !== 'ALL'
      ? getCategoryDescendantIds(filters.categoryId, categories)
      : null;

  const q = filters.searchQuery.trim().toLowerCase();
  const hasCategoryFilter = Boolean(allowedCategoryIds);

  const filteredOrders: CashierReportOrder[] = [];
  for (const ord of dataset.orders) {
    if (filters.cashierId !== 'ALL' && ord.cashierId !== filters.cashierId) continue;
    if (filters.terminalId !== 'ALL' && ord.terminalId !== filters.terminalId) continue;
    if (filters.paymentChannel !== 'ALL' && !ord.paymentChannels.includes(filters.paymentChannel)) {
      continue;
    }

    const categoryMatchedItems = allowedCategoryIds
      ? ord.items.filter(it => it.categoryId && allowedCategoryIds.has(it.categoryId))
      : ord.items;

    if (allowedCategoryIds && categoryMatchedItems.length === 0) continue;

    if (q) {
      const orderMatches =
        ord.orderNumber.toLowerCase().includes(q) ||
        ord.cashierName.toLowerCase().includes(q) ||
        ord.customerName.toLowerCase().includes(q) ||
        ord.terminalName.toLowerCase().includes(q);
      const itemMatches = categoryMatchedItems.some(
        it =>
          it.productName.toLowerCase().includes(q) ||
          it.sku.toLowerCase().includes(q) ||
          it.categoryPath.toLowerCase().includes(q) ||
          it.notes.toLowerCase().includes(q)
      );
      if (!orderMatches && !itemMatches) continue;
    }

    filteredOrders.push(
      hasCategoryFilter ? { ...ord, items: categoryMatchedItems } : ord
    );
  }

  // Filter returns symmetrically (if no search query or matching return number/cashier)
  const filteredReturns: CashierReportReturn[] = [];
  if (filters.paymentChannel === 'ALL') {
    for (const ret of dataset.returns) {
      if (filters.cashierId !== 'ALL' && ret.cashierId !== filters.cashierId) continue;
      if (filters.terminalId !== 'ALL' && ret.terminalId !== filters.terminalId) continue;
      if (allowedCategoryIds) {
        const catItems = ret.items.filter(it => it.categoryId && allowedCategoryIds.has(it.categoryId));
        if (catItems.length === 0) continue;
        filteredReturns.push({
          ...ret,
          totalAmount: catItems.reduce((sum, it) => sum + it.total, 0),
          items: catItems,
        });
      } else {
        filteredReturns.push(ret);
      }
    }
  }

  const dailyMap = new Map<string, DailyCashierSummaryRow>();
  const itemMap = new Map<string, CashierSoldItemRow>();

  const ensureDailyRow = (dateKey: string, cashierId: string, cashierName: string): DailyCashierSummaryRow => {
    const key = `${dateKey}__${cashierId}`;
    let row = dailyMap.get(key);
    if (!row) {
      row = {
        key,
        dateKey,
        cashierId,
        cashierName,
        terminalNames: [],
        ordersCount: 0,
        itemsQty: 0,
        grossSales: 0,
        cashAmount: 0,
        cardAmount: 0,
        instapayAmount: 0,
        walletAmount: 0,
        creditAmount: 0,
        depositAmount: 0,
        otherAmount: 0,
        returnsAmount: 0,
        netSales: 0,
      };
      dailyMap.set(key, row);
    }
    return row;
  };

  for (const ord of filteredOrders) {
    const daily = ensureDailyRow(ord.dateKey, ord.cashierId, ord.cashierName);
    if (ord.terminalName && !daily.terminalNames.includes(ord.terminalName)) {
      daily.terminalNames.push(ord.terminalName);
    }
    daily.ordersCount += 1;

    const effectiveOrderAmount = hasCategoryFilter
      ? ord.items.reduce((sum, it) => sum + it.totalPrice, 0)
      : ord.grandTotal;
    daily.grossSales += effectiveOrderAmount;

    if (!hasCategoryFilter) {
      daily.cashAmount += ord.paymentAmounts.CASH;
      daily.cardAmount += ord.paymentAmounts.CARD;
      daily.instapayAmount += ord.paymentAmounts.INSTAPAY;
      daily.walletAmount += ord.paymentAmounts.WALLET;
      daily.creditAmount += ord.paymentAmounts.CREDIT;
      daily.depositAmount += ord.paymentAmounts.DEPOSIT;
      daily.otherAmount += ord.paymentAmounts.OTHER;
    }

    for (const it of ord.items) {
      if (q && !ord.orderNumber.toLowerCase().includes(q) && !ord.cashierName.toLowerCase().includes(q)) {
        const matchesItem =
          it.productName.toLowerCase().includes(q) ||
          it.sku.toLowerCase().includes(q) ||
          it.categoryPath.toLowerCase().includes(q) ||
          it.notes.toLowerCase().includes(q);
        if (!matchesItem) continue;
      }

      daily.itemsQty += it.quantity;

      const scopeDate = filters.groupItemsAcrossPeriod ? 'ALL_PERIOD' : ord.dateKey;
      const itemKey = `${scopeDate}__${ord.cashierId}__${it.productId}`;
      let itemRow = itemMap.get(itemKey);
      if (!itemRow) {
        itemRow = {
          key: itemKey,
          dateKey: filters.groupItemsAcrossPeriod ? 'كامل الفترة' : ord.dateKey,
          cashierId: ord.cashierId,
          cashierName: ord.cashierName,
          productId: it.productId,
          productName: it.productName,
          sku: it.sku,
          unitLabel: it.unitLabel,
          categoryId: it.categoryId,
          categoryPath: it.categoryPath,
          quantity: 0,
          returnedQuantity: 0,
          netQuantity: 0,
          grossAmount: 0,
          returnsAmount: 0,
          netAmount: 0,
        };
        itemMap.set(itemKey, itemRow);
      }
      itemRow.quantity += it.quantity;
      itemRow.grossAmount += it.totalPrice;
    }
  }

  for (const ret of filteredReturns) {
    if (q && !ret.cashierName.toLowerCase().includes(q) && !ret.returnNumber.toLowerCase().includes(q)) {
      const hasMatchingItem = ret.items.some(it => it.productName.toLowerCase().includes(q));
      if (!hasMatchingItem) continue;
    }
    const daily = ensureDailyRow(ret.dateKey, ret.cashierId, ret.cashierName);
    daily.returnsAmount += ret.totalAmount;

    for (const rItem of ret.items) {
      const scopeDate = filters.groupItemsAcrossPeriod ? 'ALL_PERIOD' : ret.dateKey;
      const itemKey = `${scopeDate}__${ret.cashierId}__${rItem.productId}`;
      const existing = itemMap.get(itemKey);
      if (existing) {
        existing.returnedQuantity += rItem.quantity;
        existing.returnsAmount += rItem.total;
      }
    }
  }

  const dailySummary = Array.from(dailyMap.values())
    .map(r => ({
      ...r,
      grossSales: roundMoney(r.grossSales),
      cashAmount: roundMoney(r.cashAmount),
      cardAmount: roundMoney(r.cardAmount),
      instapayAmount: roundMoney(r.instapayAmount),
      walletAmount: roundMoney(r.walletAmount),
      creditAmount: roundMoney(r.creditAmount),
      depositAmount: roundMoney(r.depositAmount),
      otherAmount: roundMoney(r.otherAmount),
      returnsAmount: roundMoney(r.returnsAmount),
      netSales: roundMoney(r.grossSales - r.returnsAmount),
    }))
    .sort((a, b) => {
      const dateCmp = b.dateKey.localeCompare(a.dateKey);
      if (dateCmp !== 0) return dateCmp;
      return b.netSales - a.netSales;
    });

  const soldItems = Array.from(itemMap.values())
    .map(it => ({
      ...it,
      grossAmount: roundMoney(it.grossAmount),
      returnsAmount: roundMoney(it.returnsAmount),
      netQuantity: it.quantity - it.returnedQuantity,
      netAmount: roundMoney(it.grossAmount - it.returnsAmount),
    }))
    .sort((a, b) => {
      if (!filters.groupItemsAcrossPeriod) {
        const dateCmp = b.dateKey.localeCompare(a.dateKey);
        if (dateCmp !== 0) return dateCmp;
      }
      return b.netAmount - a.netAmount;
    });

  const totals = dailySummary.reduce(
    (acc, r) => {
      acc.ordersCount += r.ordersCount;
      acc.itemsQty += r.itemsQty;
      acc.grossSales = roundMoney(acc.grossSales + r.grossSales);
      acc.returnsAmount = roundMoney(acc.returnsAmount + r.returnsAmount);
      acc.netSales = roundMoney(acc.netSales + r.netSales);
      acc.cashAmount = roundMoney(acc.cashAmount + r.cashAmount);
      acc.cardAmount = roundMoney(acc.cardAmount + r.cardAmount);
      acc.instapayAmount = roundMoney(acc.instapayAmount + r.instapayAmount);
      acc.walletAmount = roundMoney(acc.walletAmount + r.walletAmount);
      acc.creditAmount = roundMoney(acc.creditAmount + r.creditAmount);
      acc.depositAmount = roundMoney(acc.depositAmount + r.depositAmount);
      acc.otherAmount = roundMoney(acc.otherAmount + r.otherAmount);
      return acc;
    },
    {
      ordersCount: 0,
      itemsQty: 0,
      grossSales: 0,
      returnsAmount: 0,
      netSales: 0,
      cashAmount: 0,
      cardAmount: 0,
      instapayAmount: 0,
      walletAmount: 0,
      creditAmount: 0,
      depositAmount: 0,
      otherAmount: 0,
    }
  );

  return {
    dailySummary,
    soldItems,
    filteredOrders,
    totals,
  };
}
