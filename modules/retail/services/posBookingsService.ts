/**
 * TriPro ERP — POS Advance Bookings & Reservations Service
 * خدمة إدارة وتقارير حجوزات الكاشير (العربونات المستلمة، المنفذة، غير المنفذة، والملغاة)
 */

import { supabase } from '../../../supabaseClient';
import { logger } from '../../../utils/logger';
import { isValidUUID } from '../../../services/offlineService';

export type PosBookingStatus = 'PENDING' | 'FULFILLED' | 'CANCELLED';

export interface PosBookingReservedItem {
  productId: string;
  productName: string;
  quantity: number;
  weight?: number;
  unitPrice: number;
  uomId?: string;
  uomName?: string;
  note?: string;
}

export interface PosBookingRecord {
  id: string;
  organizationId: string;
  shiftId: string;
  referenceNumber: string;
  createdAt: string;
  deliveryDate: string | null;
  customerId?: string | null;
  customerName: string;
  customerPhone: string;
  bookingNotes: string;
  reservedItems?: PosBookingReservedItem[];
  deliveryFee?: number;
  paymentMethod: string;
  amount: number;
  status: PosBookingStatus;
  cashierId: string | null;
  cashierName: string;
  fulfilledOrderId: string | null;
  fulfilledOrderNumber: string | null;
  fulfilledOrderTotal: number | null;
  fulfilledAt: string | null;
}

const BOOKING_TYPES = [
  'ADVANCE_DEPOSIT_IN',
  'ADVANCE_DEPOSIT_WALLET',
  'ADVANCE_DEPOSIT_INSTAPAY',
  'ADVANCE_DEPOSIT_CARD',
];

function parseReservedItems(raw: unknown): PosBookingReservedItem[] {
  if (!raw) return [];
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map((entry: unknown): PosBookingReservedItem | null => {
      if (!entry || typeof entry !== 'object') return null;
      const item = entry as Record<string, unknown>;
      const productId = String(item.productId ?? item.product_id ?? '').trim();
      const productName = String(item.productName ?? item.product_name ?? '').trim();
      if (!productId && !productName) return null;
      const qty = Number(item.quantity ?? 1);
      const rawWeight = item.weight !== undefined && item.weight !== null ? Number(item.weight) : undefined;
      return {
        productId,
        productName: productName || 'صنف محجوز',
        quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
        weight: rawWeight !== undefined && Number.isFinite(rawWeight) && rawWeight > 0 ? rawWeight : undefined,
        unitPrice: Number(item.unitPrice ?? item.unit_price ?? 0) || 0,
        uomId: item.uomId ? String(item.uomId) : item.uom_id ? String(item.uom_id) : undefined,
        uomName: item.uomName ? String(item.uomName) : item.uom_name ? String(item.uom_name) : undefined,
        note: item.note ? String(item.note) : undefined,
      };
    })
    .filter((item): item is PosBookingReservedItem => Boolean(item));
}

function cleanBookingDescription(rawNotes?: string | null, rawReason?: string | null): string {
  const explicit = (rawNotes || '').trim();
  if (explicit) return explicit;
  const reason = (rawReason || '').trim();
  if (!reason) return '—';
  const parts = reason.split('|');
  if (parts.length > 1) {
    return parts.slice(1).join('|').trim() || reason;
  }
  return reason;
}

function parseDeliveryFeeFromNotes(rawNotes?: string | null, rawReason?: string | null): number {
  const text = `${rawNotes || ''} ${rawReason || ''}`;
  const match = text.match(/دليفري:\s*\+?(\d+(?:\.\d+)?)/);
  if (match && match[1]) {
    const val = Number(match[1]);
    if (Number.isFinite(val) && val > 0) return val;
  }
  return 0;
}

export async function fetchPosBookings(params: {
  orgId: string;
}): Promise<PosBookingRecord[]> {
  const { orgId } = params;
  if (!orgId || !isValidUUID(orgId)) return [];

  let rows: Array<Record<string, any>> = [];
  let hasBookingColumns = true;

  const fullRes = await supabase
    .from('pos_drawer_transactions')
    .select(
      'id, organization_id, shift_id, cashier_id, transaction_type, amount, payment_method, reason, custodian_or_payer_name, customer_phone, customer_id, delivery_date, booking_notes, reserved_items, delivery_fee, reference_number, booking_status, fulfilled_order_id, fulfilled_at, created_at'
    )
    .eq('organization_id', orgId)
    .in('transaction_type', BOOKING_TYPES)
    .order('created_at', { ascending: false })
    .limit(500);

  if (!fullRes.error) {
    rows = (fullRes.data || []) as Array<Record<string, any>>;
  } else {
    const midRes = await supabase
      .from('pos_drawer_transactions')
      .select(
        'id, organization_id, shift_id, cashier_id, transaction_type, amount, payment_method, reason, custodian_or_payer_name, customer_phone, delivery_date, booking_notes, reserved_items, reference_number, booking_status, fulfilled_order_id, fulfilled_at, created_at'
      )
      .eq('organization_id', orgId)
      .in('transaction_type', BOOKING_TYPES)
      .order('created_at', { ascending: false })
      .limit(500);

    if (!midRes.error) {
      rows = (midRes.data || []) as Array<Record<string, any>>;
    } else {
      hasBookingColumns = false;
      logger.warn('Fallback querying pos_drawer_transactions without booking_status columns:', midRes.error);
      const fallbackRes = await supabase
        .from('pos_drawer_transactions')
        .select(
          'id, organization_id, shift_id, cashier_id, transaction_type, amount, payment_method, reason, custodian_or_payer_name, customer_phone, delivery_date, booking_notes, reference_number, created_at'
        )
        .eq('organization_id', orgId)
        .in('transaction_type', BOOKING_TYPES)
        .order('created_at', { ascending: false })
        .limit(500);
      if (fallbackRes.error) {
        throw fallbackRes.error;
      }
      rows = (fallbackRes.data || []) as Array<Record<string, any>>;
    }
  }

  const cashierIds = Array.from(
    new Set(rows.map((r) => (r.cashier_id ? String(r.cashier_id) : '')).filter(Boolean))
  );
  const fulfilledOrderIds = Array.from(
    new Set(rows.map((r) => (r.fulfilled_order_id ? String(r.fulfilled_order_id) : '')).filter(Boolean))
  );

  const cashierMap = new Map<string, string>();
  const orderMap = new Map<string, { order_number: string; grand_total: number }>();

  await Promise.all([
    cashierIds.length > 0
      ? supabase
          .from('profiles')
          .select('id, full_name')
          .in('id', cashierIds)
          .then(({ data }) => {
            ((data || []) as Array<{ id?: string; full_name?: string | null }>).forEach((p) => {
              if (p?.id) cashierMap.set(String(p.id), String(p.full_name || 'كاشير'));
            });
          })
      : Promise.resolve(),
    fulfilledOrderIds.length > 0
      ? supabase
          .from('orders')
          .select('id, order_number, grand_total')
          .in('id', fulfilledOrderIds)
          .then(({ data }) => {
            ((data || []) as Array<{ id?: string; order_number?: string | null; grand_total?: number | null }>).forEach((o) => {
              if (o?.id) {
                orderMap.set(String(o.id), {
                  order_number: String(o.order_number || o.id.slice(0, 8)),
                  grand_total: Number(o.grand_total || 0),
                });
              }
            });
          })
      : Promise.resolve(),
  ]);

  return rows.map((r) => {
    const rawStatus = hasBookingColumns ? String(r.booking_status || 'PENDING').toUpperCase().trim() : 'PENDING';
    const status: PosBookingStatus =
      rawStatus === 'FULFILLED' || rawStatus === 'CANCELLED' ? rawStatus : 'PENDING';
    const ord = r.fulfilled_order_id ? orderMap.get(String(r.fulfilled_order_id)) : undefined;

    return {
      id: String(r.id),
      organizationId: String(r.organization_id || orgId),
      shiftId: String(r.shift_id || ''),
      referenceNumber: String(r.reference_number || `DEP-${String(r.id).slice(0, 6).toUpperCase()}`),
      createdAt: String(r.created_at || ''),
      deliveryDate: r.delivery_date ? String(r.delivery_date) : null,
      customerId: r.customer_id ? String(r.customer_id) : null,
      customerName: String(r.custodian_or_payer_name || 'عميل حجز'),
      customerPhone: String(r.customer_phone || ''),
      bookingNotes: cleanBookingDescription(r.booking_notes, r.reason),
      reservedItems: parseReservedItems(r.reserved_items),
      deliveryFee:
        r.delivery_fee !== undefined && r.delivery_fee !== null && Number(r.delivery_fee) > 0
          ? Number(r.delivery_fee)
          : parseDeliveryFeeFromNotes(r.booking_notes, r.reason),
      paymentMethod: String(r.payment_method || 'CASH').toUpperCase(),
      amount: Number(r.amount || 0),
      status,
      cashierId: r.cashier_id ? String(r.cashier_id) : null,
      cashierName: r.cashier_id ? cashierMap.get(String(r.cashier_id)) || 'كاشير' : 'كاشير',
      fulfilledOrderId: r.fulfilled_order_id ? String(r.fulfilled_order_id) : null,
      fulfilledOrderNumber: ord?.order_number || null,
      fulfilledOrderTotal: ord?.grand_total ?? null,
      fulfilledAt: r.fulfilled_at ? String(r.fulfilled_at) : null,
    };
  });
}

export async function updatePosBookingStatus(params: {
  transactionId: string;
  status: PosBookingStatus;
  fulfilledOrderId?: string | null;
  fulfilledShiftId?: string | null;
}): Promise<boolean> {
  const { transactionId, status, fulfilledOrderId = null, fulfilledShiftId = null } = params;
  if (!isValidUUID(transactionId)) return false;

  try {
    const { data, error } = await supabase.rpc('update_pos_booking_status', {
      p_transaction_id: transactionId,
      p_new_status: status,
      p_fulfilled_order_id: isValidUUID(fulfilledOrderId) ? fulfilledOrderId : null,
      p_fulfilled_shift_id: isValidUUID(fulfilledShiftId) ? fulfilledShiftId : null,
    });
    if (!error && (data as any)?.success !== false) {
      return true;
    }
    if (error) {
      logger.warn('update_pos_booking_status RPC fallback:', error);
    }
  } catch (err) {
    logger.warn('update_pos_booking_status RPC threw:', err);
  }

  try {
    const { error: updErr } = await supabase
      .from('pos_drawer_transactions')
      .update({
        booking_status: status,
        fulfilled_order_id: status === 'FULFILLED' && isValidUUID(fulfilledOrderId) ? fulfilledOrderId : null,
        fulfilled_shift_id: isValidUUID(fulfilledShiftId) ? fulfilledShiftId : null,
        fulfilled_at: status === 'PENDING' ? null : new Date().toISOString(),
      })
      .eq('id', transactionId);
    return !updErr;
  } catch {
    return false;
  }
}
