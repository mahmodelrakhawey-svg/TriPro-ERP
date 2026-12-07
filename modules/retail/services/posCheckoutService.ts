type ProductParam = any;
/**
 * TriPro ERP — POS Checkout Service
 * تنفيذ عمليات الدفع، إغلاق الأوردر، وإرسال البيانات لقاعدة البيانات أو طابور الأوفلاين
 */

import { logger } from '../../../utils/logger';
import { supabase } from '../../../supabaseClient';
import { offlineService, isValidUUID } from '../../../services/offlineService';
import { secureStorage } from '../../../utils/securityMiddleware';
import { couponService, RetailCoupon } from './couponService';
import type { PosCartItem } from '../hooks/usePosCart';
import type { SplitPaymentDetails } from '../components/POS/SplitPaymentModal';

export interface PosCheckoutParams {
  cart: PosCartItem[];
  currentUser: any;
  organization: any;
  selectedTerminal: any;
  activeShift: any;
  selectedCustomer: any;
  paymentMethod: 'CASH' | 'CARD';
  splitData?: SplitPaymentDetails;
  amountPaid: number;
  total: number;
  subtotal: number;
  tax: number;
  totalDiscount: number;
  totalPromoDiscount: number;
  appliedPromotions: any[];
  appliedCoupon: RetailCoupon | null;
  couponDiscount: number;
  settings: any;
  warehouses: any[];
  isOnline: boolean;
  getItemEffectivePrice: (product: ProductParam, customPrice?: number) => number;
  isItemOfferActive: (product: ProductParam) => boolean;
}

export interface PosCheckoutResult {
  orderId: string | null;
  actualOrderNumber: string;
  receiptOrder: any;
  change: number;
  effectivePaid: number;
}

export async function processPosCheckout(params: PosCheckoutParams): Promise<PosCheckoutResult> {
  const {
    cart,
    currentUser,
    selectedTerminal,
    activeShift,
    selectedCustomer,
    paymentMethod,
    splitData,
    amountPaid,
    total,
    subtotal,
    tax,
    totalDiscount,
    totalPromoDiscount,
    appliedPromotions,
    appliedCoupon,
    couponDiscount,
    settings,
    warehouses,
    isOnline,
    getItemEffectivePrice,
    isItemOfferActive
  } = params;

  const effectivePaid = splitData
    ? (splitData.cashReceived + splitData.card + splitData.credit + splitData.loyalty + (splitData.couponDiscount || 0))
    : amountPaid;

  const change = splitData
    ? Math.max(0, splitData.cashReceived - splitData.cash)
    : Math.max(0, amountPaid - total);

  const effectiveMethod = splitData
    ? ((splitData.card > 0 && splitData.cash > 0) ? 'SPLIT' : (splitData.card > 0 ? 'CARD' : 'CASH'))
    : paymentMethod;

  // Map cart items to order items schema
  const itemsPayload = cart.map(item => ({
    product_id: item.product.id,
    quantity: item.weight !== undefined ? item.weight : item.quantity,
    unit_price: getItemEffectivePrice(item.product, item.customPrice),
    uom_id: item.uomId || null
  }));

  const effectiveWarehouseId = selectedTerminal?.warehouse_id || settings?.defaultWarehouseId || settings?.default_warehouse_id || (warehouses && warehouses[0]?.id) || '00000000-0000-0000-0000-000000000000';

  const cachedValidOrg = secureStorage.getItem<string>('tripro_last_valid_org_id') || 
    (typeof window !== 'undefined' ? window.localStorage?.getItem('tripro_last_valid_org_id') : null);
  const effectiveOrgId = (currentUser?.organization_id && currentUser.organization_id !== 'org-default-offline' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(currentUser.organization_id))
    ? currentUser.organization_id
    : (cachedValidOrg || currentUser?.organization_id || '00000000-0000-0000-0000-000000000000');

  const itemNotesSummary = cart
    .filter(i => i.note && i.note.trim())
    .map(i => `${i.product.name}: ${i.note!.trim()}`)
    .join('، ');

  const baseOrderNotes = splitData
    ? `مبيعات كاشير تجزئة سريعة [دفع متعدد: كاش ${splitData.cash}, فيزا ${splitData.card}, آجل ${splitData.credit}, ولاء ${splitData.loyalty}]`
    : 'مبيعات كاشير تجزئة سريعة';

  const orderData = {
    sessionId: null,
    userId: currentUser.id,
    orderType: 'TAKEAWAY',
    notes: itemNotesSummary ? `${baseOrderNotes} | ملاحظات: ${itemNotesSummary}` : baseOrderNotes,
    items: itemsPayload,
    warehouseId: effectiveWarehouseId,
    orgId: effectiveOrgId,
    customerId: selectedCustomer?.id || null,
    paymentMethod: effectiveMethod,
    paymentAmount: total
  };

  // Build multi-channel payments payload for atomic RPC & payments ledger
  const paymentsPayload: Array<{ amount: number; method: string; sub_method?: string; auth_reference?: string }> = [];
  if (splitData) {
    if (splitData.cash > 0) paymentsPayload.push({ amount: splitData.cash, method: 'CASH', sub_method: 'CASH' });
    if (splitData.card > 0) paymentsPayload.push({ amount: splitData.card, method: 'CARD', sub_method: 'CARD' });
    if (splitData.instapay && splitData.instapay > 0) paymentsPayload.push({ amount: splitData.instapay, method: 'INSTAPAY', sub_method: 'INSTAPAY' });
    if (splitData.wallet && splitData.wallet > 0) paymentsPayload.push({ amount: splitData.wallet, method: 'WALLET', sub_method: 'WALLET' });
    if (splitData.deposit && splitData.deposit > 0) paymentsPayload.push({ amount: splitData.deposit, method: 'DEPOSIT_REDEEMED', sub_method: 'DEPOSIT_REDEEMED' });
    if (splitData.credit > 0) paymentsPayload.push({ amount: splitData.credit, method: 'CREDIT', sub_method: 'CREDIT' });
    if (splitData.loyalty > 0) paymentsPayload.push({ amount: splitData.loyalty, method: 'LOYALTY', sub_method: 'LOYALTY' });
  } else {
    paymentsPayload.push({ amount: total, method: effectiveMethod, sub_method: effectiveMethod });
  }

  let orderId: string | null = null;
  let actualOrderNumber = '';

  if (isOnline) {
    let atomicSuccess = false;

    // 🚀 Attempt high-speed atomic POS sale RPC (single database roundtrip)
    const validShiftId = (activeShift?.id && isValidUUID(activeShift.id)) ? activeShift.id : null;
    const validTerminalId = (selectedTerminal?.id && isValidUUID(selectedTerminal.id)) ? selectedTerminal.id : null;

    try {
      let treasuryId = selectedTerminal?.cash_account_id;
      if (!treasuryId || !isValidUUID(treasuryId)) {
        treasuryId = settings?.accountMappings?.CASH || settings?.account_mappings?.CASH || null;
      }
      const validTreasuryId = isValidUUID(treasuryId) ? treasuryId : null;

      const { data: atomicData, error: atomicErr } = await supabase.rpc('complete_pos_sale_atomic', {
        p_items: itemsPayload,
        p_org_id: effectiveOrgId,
        p_user_id: currentUser.id,
        p_warehouse_id: effectiveWarehouseId !== '00000000-0000-0000-0000-000000000000' ? effectiveWarehouseId : null,
        p_customer_id: selectedCustomer?.id || null,
        p_payment_method: effectiveMethod,
        p_payment_amount: total,
        p_shift_id: validShiftId,
        p_terminal_id: validTerminalId,
        p_total_discount: totalDiscount || 0,
        p_notes: orderData.notes,
        p_cash_account_id: validTreasuryId,
        p_tax: tax || 0,
        p_payments: paymentsPayload
      });

      if (!atomicErr && atomicData?.success) {
        orderId = atomicData.order_id;
        actualOrderNumber = atomicData.order_number;
        atomicSuccess = true;
      }
    } catch (atomicException) {
      logger.warn('Atomic POS checkout RPC fallback to standard flow:', atomicException);
    }

    // Graceful fallback to legacy multi-roundtrip if atomic RPC is not yet executed in database
    if (!atomicSuccess) {
      // 1. Create order on Supabase
      const { data, error } = await supabase.rpc('create_restaurant_order', {
        p_session_id: null,
        p_user_id: currentUser.id,
        p_order_type: 'TAKEAWAY',
        p_notes: orderData.notes,
        p_items: itemsPayload,
        p_customer_id: selectedCustomer?.id || null,
        p_warehouse_id: effectiveWarehouseId !== '00000000-0000-0000-0000-000000000000' ? effectiveWarehouseId : null,
        p_delivery_info: null,
        p_org_id: effectiveOrgId
      });

      if (error) throw error;
      orderId = data;

      if (orderId) {
        // Update order with shift_id, terminal_id, total_discount, total_tax and grand_total
        const updatePayload: Record<string, any> = {
          shift_id: validShiftId,
          total_discount: totalDiscount || 0,
          total_tax: tax || 0,
          subtotal: Math.max(0, (subtotal || 0) - (totalDiscount || 0)),
          grand_total: total
        };
        if (validTerminalId) {
          updatePayload.terminal_id = validTerminalId;
        }

        await supabase
          .from('orders')
          .update(updatePayload)
          .eq('id', orderId);

        // 2. Complete order (process payment & stock)
        let treasuryId = selectedTerminal?.cash_account_id;
        if (!treasuryId || !isValidUUID(treasuryId)) {
          treasuryId = settings?.accountMappings?.CASH || settings?.account_mappings?.CASH || null;
          if (!treasuryId || !isValidUUID(treasuryId)) {
            const { data: mappings } = await supabase
              .from('company_settings')
              .select('account_mappings')
              .eq('organization_id', effectiveOrgId)
              .maybeSingle();
            treasuryId = mappings?.account_mappings?.CASH || null;
          }
        }
        const validTreasuryId = isValidUUID(treasuryId) ? treasuryId : null;

        const { error: payErr } = await supabase.rpc('complete_restaurant_order', {
          p_order_id: orderId,
          p_payment_method: effectiveMethod,
          p_amount: total,
          p_cash_account_id: validTreasuryId,
          p_org_id: effectiveOrgId,
          p_warehouse_id: effectiveWarehouseId !== '00000000-0000-0000-0000-000000000000' ? effectiveWarehouseId : null
        });

        if (payErr) throw payErr;

        // If split payment, insert individual channel records for shift summary accounting
        if (paymentsPayload.length > 1) {
          try {
            await supabase.from('payments').delete().eq('order_id', orderId);
            const splitInserts = paymentsPayload.map(p => ({
              order_id: orderId,
              amount: p.amount,
              payment_method: p.method,
              sub_method: p.sub_method || p.method,
              status: 'COMPLETED',
              organization_id: effectiveOrgId,
              cash_account_id: validTreasuryId,
              shift_id: validShiftId
            }));
            await supabase.from('payments').insert(splitInserts);
          } catch (splitInsertErr) {
            logger.warn('Could not insert split payment detail records:', splitInsertErr);
          }
        }
      }
    }

    // 3. Record coupon usage if applied
    if (appliedCoupon) {
      await couponService.recordUsage(appliedCoupon.id, effectiveOrgId);
    }
  } else {
    // Queue order for offline sync
    const offlinePayload = {
      ...orderData,
      shift_id: activeShift?.id || null,
      terminal_id: selectedTerminal?.id || null,
      is_offline: true
    };
    await offlineService.queueOrder(offlinePayload);
  }

  const finalPromoDiscount = totalPromoDiscount || 0;
  const effectiveCouponDiscount = splitData?.couponDiscount !== undefined ? splitData.couponDiscount : (couponDiscount || 0);
  const totalSavings = finalPromoDiscount + effectiveCouponDiscount;

  // Fetch actual order number from database if not already returned by atomic RPC
  if (orderId && !actualOrderNumber) {
    try {
      const { data: ordRow } = await supabase
        .from('orders')
        .select('order_number')
        .eq('id', orderId)
        .maybeSingle();
      if (ordRow?.order_number) {
        actualOrderNumber = ordRow.order_number;
      }
    } catch (e) {
      logger.warn('Could not fetch real order_number:', e);
    }
  }
  if (!actualOrderNumber) {
    actualOrderNumber = `ORD-${Date.now().toString().slice(-6)}`;
  }

  const receiptOrder = {
    orderNumber: actualOrderNumber,
    date: new Date().toLocaleDateString('ar-EG'),
    time: new Date().toLocaleTimeString('ar-EG'),
    items: cart.map(i => ({
      name: i.product.name,
      quantity: i.weight !== undefined ? i.weight : i.quantity,
      price: getItemEffectivePrice(i.product, i.customPrice),
      originalPrice: isItemOfferActive(i.product) && i.customPrice === undefined ? Number(i.product.sales_price || 0) : undefined,
      isOffer: isItemOfferActive(i.product) && i.customPrice === undefined,
      unit: i.weight !== undefined ? 'كجم' : (i.uomName || 'حبة'),
      note: i.note
    })),
    subtotal,
    promoDiscount: finalPromoDiscount,
    appliedPromotions: appliedPromotions || [],
    appliedCoupon: appliedCoupon ? appliedCoupon.name : undefined,
    couponDiscount: effectiveCouponDiscount > 0 ? effectiveCouponDiscount : undefined,
    totalSavings,
    tax,
    total,
    amountPaid: effectivePaid,
    change,
    splitDetails: splitData
  };

  return {
    orderId,
    actualOrderNumber,
    receiptOrder,
    change,
    effectivePaid
  };
}
