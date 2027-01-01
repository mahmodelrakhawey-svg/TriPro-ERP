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
import { updatePosBookingStatus } from './posBookingsService';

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
  cashierDiscountPercent?: number;
  cashierDiscountAmount?: number;
  discountApprovedBy?: string | null;
  deliveryFee?: number;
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
  loyaltyEarned: number;
  loyaltyRedeemed: number;
  loyaltyBalance?: number;
  loyaltyTier?: string;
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
    cashierDiscountPercent = 0,
    cashierDiscountAmount = 0,
    discountApprovedBy = null,
    deliveryFee = 0,
    appliedPromotions,
    appliedCoupon,
    couponDiscount,
    settings,
    warehouses,
    isOnline,
    getItemEffectivePrice,
    isItemOfferActive
  } = params;

  const roundMoney = (val: number): number =>
    Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;

  const roundedTotal = roundMoney(total);
  const roundedSubtotal = roundMoney(subtotal);
  const roundedTax = roundMoney(tax);
  const roundedTotalDiscount = roundMoney(totalDiscount);

  const effectivePaid = splitData
    ? roundMoney(
        Number(splitData.cashReceived || 0) +
        Number(splitData.card || 0) +
        Number(splitData.instapay || 0) +
        Number(splitData.wallet || 0) +
        Number(splitData.deposit || 0) +
        Number(splitData.credit || 0) +
        Number(splitData.loyalty || 0) +
        Number(splitData.couponDiscount || 0)
      )
    : roundMoney(amountPaid);

  const change = splitData
    ? Math.max(0, roundMoney(splitData.cashReceived - splitData.cash))
    : Math.max(0, roundMoney(amountPaid - roundedTotal));

  const activeSplitChannels: string[] = [];
  if (splitData) {
    if (splitData.cash > 0) activeSplitChannels.push('CASH');
    if (splitData.card > 0) activeSplitChannels.push('CARD');
    if (splitData.instapay && splitData.instapay > 0) activeSplitChannels.push('INSTAPAY');
    if (splitData.wallet && splitData.wallet > 0) activeSplitChannels.push('WALLET');
    if (splitData.deposit && splitData.deposit > 0) activeSplitChannels.push('DEPOSIT_REDEEMED');
    if (splitData.credit > 0) activeSplitChannels.push('CREDIT');
    if (splitData.loyalty > 0) activeSplitChannels.push('LOYALTY');
  }

  const effectiveMethod = splitData
    ? (activeSplitChannels.length > 1 ? 'SPLIT' : (activeSplitChannels[0] || paymentMethod))
    : paymentMethod;

  // Map cart items to order items schema
  const itemsPayload = cart.map(item => ({
    product_id: item.product.id,
    quantity: item.weight !== undefined ? item.weight : item.quantity,
    unit_price: getItemEffectivePrice(item.product, item.customPrice),
    unit_cost: Number(
      (item.product as any).weighted_average_cost ||
      item.product.cost ||
      (item.product as any).purchase_price ||
      0
    ) || 0,
    uom_id: item.uomId || null,
    notes: item.note?.trim() || null
  }));

  if (itemsPayload.some(item => Number(item.unit_price || 0) <= 0)) {
    throw new Error('لا يمكن إتمام عملية البيع لوجود صنف بسعر صفر أو أقل.');
  }

  const effectiveWarehouseId = selectedTerminal?.warehouse_id || settings?.defaultWarehouseId || settings?.default_warehouse_id || (warehouses && warehouses[0]?.id) || '00000000-0000-0000-0000-000000000000';

  const cachedValidOrg = secureStorage.getItem<string>('tripro_last_valid_org_id') || 
    (typeof window !== 'undefined' ? window.localStorage?.getItem('tripro_last_valid_org_id') : null);
  const effectiveOrgId = (currentUser?.organization_id && currentUser.organization_id !== 'org-default-offline' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(currentUser.organization_id))
    ? currentUser.organization_id
    : (cachedValidOrg || currentUser?.organization_id || '00000000-0000-0000-0000-000000000000');

  const rawConfiguredTreasury =
    selectedTerminal?.cash_account_id ||
    settings?.accountMappings?.CASH ||
    settings?.account_mappings?.CASH ||
    null;
  const baseValidTreasuryId = isValidUUID(rawConfiguredTreasury) ? rawConfiguredTreasury : null;

  const itemNotesSummary = cart
    .filter(i => i.note && i.note.trim())
    .map(i => `${i.product.name}: ${i.note!.trim()}`)
    .join('، ');

  const splitNotesParts = splitData
    ? [
        splitData.cash > 0 ? `كاش ${splitData.cash}` : null,
        splitData.card > 0 ? `فيزا ${splitData.card}` : null,
        splitData.instapay ? `انستاباي ${splitData.instapay}` : null,
        splitData.wallet ? `محفظة ${splitData.wallet}` : null,
        splitData.deposit ? `عربون ${splitData.deposit}` : null,
        splitData.credit > 0 ? `آجل ${splitData.credit}` : null,
        splitData.loyalty > 0 ? `ولاء ${splitData.loyalty}` : null
      ].filter(Boolean)
    : [];

  const cleanApprover = discountApprovedBy?.trim() || null;
  const safeDiscountPercent = Number(cashierDiscountPercent || 0);
  const safeCashierDiscountAmount = Number(cashierDiscountAmount || 0);
  const safeDeliveryFee = Number(deliveryFee || 0);

  const baseOrderNotes = splitData
    ? `مبيعات كاشير تجزئة سريعة [دفع متعدد: ${splitNotesParts.join(', ') || 'متعدد'}]`
    : 'مبيعات كاشير تجزئة سريعة';

  const extraNoteTags: string[] = [];
  if (safeDiscountPercent > 0) {
    extraNoteTags.push(
      `خصم ${safeDiscountPercent}% (-${safeCashierDiscountAmount.toFixed(2)})${cleanApprover ? ` | المسؤول عن الخصم: ${cleanApprover}` : ''}`
    );
  }
  if (safeDeliveryFee > 0) {
    extraNoteTags.push(`دليفري: +${safeDeliveryFee.toFixed(2)}`);
  }
  if (itemNotesSummary) {
    extraNoteTags.push(`ملاحظات: ${itemNotesSummary}`);
  }

  const orderData = {
    sessionId: null,
    userId: currentUser.id,
    orderType: safeDeliveryFee > 0 ? 'DELIVERY' : 'TAKEAWAY',
    notes: extraNoteTags.length > 0 ? `${baseOrderNotes} | ${extraNoteTags.join(' | ')}` : baseOrderNotes,
    items: itemsPayload,
    warehouseId: effectiveWarehouseId,
    orgId: effectiveOrgId,
    customerId: selectedCustomer?.id || null,
    paymentMethod: effectiveMethod,
    paymentAmount: roundedTotal
  };

  // Build multi-channel payments payload for atomic RPC & payments ledger
  const paymentsPayload: Array<{ amount: number; method: string; sub_method?: string; auth_reference?: string }> = [];
  if (splitData) {
    if (splitData.cash > 0) paymentsPayload.push({ amount: roundMoney(splitData.cash), method: 'CASH', sub_method: 'CASH' });
    if (splitData.card > 0) paymentsPayload.push({ amount: roundMoney(splitData.card), method: 'CARD', sub_method: 'CARD' });
    if (splitData.instapay && splitData.instapay > 0) paymentsPayload.push({ amount: roundMoney(splitData.instapay), method: 'INSTAPAY', sub_method: 'INSTAPAY' });
    if (splitData.wallet && splitData.wallet > 0) paymentsPayload.push({ amount: roundMoney(splitData.wallet), method: 'WALLET', sub_method: 'WALLET' });
    if (splitData.deposit && splitData.deposit > 0) paymentsPayload.push({ amount: roundMoney(splitData.deposit), method: 'DEPOSIT_REDEEMED', sub_method: 'DEPOSIT_REDEEMED' });
    if (splitData.credit > 0) paymentsPayload.push({ amount: roundMoney(splitData.credit), method: 'CREDIT', sub_method: 'CREDIT' });
    if (splitData.loyalty > 0) paymentsPayload.push({ amount: roundMoney(splitData.loyalty), method: 'LOYALTY', sub_method: 'LOYALTY' });

    const splitPaymentsSum = roundMoney(paymentsPayload.reduce((acc, p) => acc + Number(p.amount || 0), 0));
    if (Math.abs(splitPaymentsSum - roundedTotal) > 0.05) {
      throw new Error(
        `مجموع قنوات الدفع (${splitPaymentsSum.toFixed(2)}) لا يطابق إجمالي الفاتورة (${roundedTotal.toFixed(2)}).`
      );
    }
  } else {
    paymentsPayload.push({ amount: roundedTotal, method: effectiveMethod, sub_method: effectiveMethod });
  }

  let orderId: string | null = null;
  let actualOrderNumber = '';
  let loyaltyEarned = 0;
  let loyaltyRedeemed = 0;
  let loyaltyDiscountAmount = 0;
  let loyaltyBalance: number | undefined = undefined;
  let loyaltyTier: string | undefined = undefined;

  if (isOnline) {
    let atomicSuccess = false;

    // 🚀 Attempt high-speed atomic POS sale RPC (single database roundtrip)
    const validShiftId = (activeShift?.id && isValidUUID(activeShift.id)) ? activeShift.id : null;
    const validTerminalId = (selectedTerminal?.id && isValidUUID(selectedTerminal.id)) ? selectedTerminal.id : null;

    try {
      const baseAtomicParams = {
        p_items: itemsPayload,
        p_org_id: effectiveOrgId,
        p_user_id: currentUser.id,
        p_warehouse_id: effectiveWarehouseId !== '00000000-0000-0000-0000-000000000000' ? effectiveWarehouseId : null,
        p_customer_id: selectedCustomer?.id || null,
        p_payment_method: effectiveMethod,
        p_payment_amount: roundedTotal,
        p_shift_id: validShiftId,
        p_terminal_id: validTerminalId,
        p_total_discount: roundedTotalDiscount,
        p_notes: orderData.notes,
        p_cash_account_id: baseValidTreasuryId,
        p_tax: roundedTax,
        p_payments: paymentsPayload
      };

      const { data: atomicData, error: atomicErr } = await supabase.rpc('complete_pos_sale_atomic', {
        ...baseAtomicParams,
        p_delivery_fee: safeDeliveryFee,
        p_discount_approved_by: cleanApprover,
        p_discount_percent: safeDiscountPercent,
      });

      if (!atomicErr && atomicData?.success) {
        orderId = atomicData.order_id;
        actualOrderNumber = atomicData.order_number;
        loyaltyEarned = Number(atomicData.loyalty_points_earned || 0);
        loyaltyRedeemed = Number(atomicData.loyalty_points_redeemed || 0);
        loyaltyDiscountAmount = Number(atomicData.loyalty_discount_amount || 0);
        if (atomicData.loyalty_balance !== undefined && atomicData.loyalty_balance !== null) {
          loyaltyBalance = Number(atomicData.loyalty_balance);
        }
        if (atomicData.loyalty_tier) {
          loyaltyTier = String(atomicData.loyalty_tier);
        }
        atomicSuccess = true;
      } else if (
        atomicErr &&
        (atomicErr.code === 'PGRST202' ||
          atomicErr.code === '42883' ||
          String(atomicErr.message || '').includes('function') ||
          String(atomicErr.message || '').includes('candidate'))
      ) {
        const legacyRes = await supabase.rpc('complete_pos_sale_atomic', baseAtomicParams);
        if (!legacyRes.error && legacyRes.data?.success) {
          orderId = legacyRes.data.order_id;
          actualOrderNumber = legacyRes.data.order_number;
          atomicSuccess = true;
          if (orderId && (safeDeliveryFee > 0 || cleanApprover || safeDiscountPercent > 0)) {
            await supabase
              .from('orders')
              .update({
                delivery_fee: safeDeliveryFee,
                discount_approved_by: cleanApprover,
                discount_percent: safeDiscountPercent,
              })
              .eq('id', orderId)
              .then(() => undefined, () => undefined);
          }
        }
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
        p_order_type: safeDeliveryFee > 0 ? 'DELIVERY' : 'TAKEAWAY',
        p_notes: orderData.notes,
        p_items: itemsPayload,
        p_customer_id: selectedCustomer?.id || null,
        p_warehouse_id: effectiveWarehouseId !== '00000000-0000-0000-0000-000000000000' ? effectiveWarehouseId : null,
        p_delivery_info: safeDeliveryFee > 0 ? { delivery_fee: safeDeliveryFee } : null,
        p_org_id: effectiveOrgId
      });

      if (error) throw error;
      orderId = data;

      if (orderId) {
        // Update order with shift_id, terminal_id, total_discount, delivery_fee, discount metadata, total_tax and grand_total
        const updatePayload: Record<string, any> = {
          shift_id: validShiftId,
          total_discount: totalDiscount || 0,
          delivery_fee: safeDeliveryFee,
          discount_approved_by: cleanApprover,
          discount_percent: safeDiscountPercent,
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
        let validTreasuryId = baseValidTreasuryId;
        if (!validTreasuryId) {
          const { data: mappings } = await supabase
            .from('company_settings')
            .select('account_mappings')
            .eq('organization_id', effectiveOrgId)
            .maybeSingle();
          const fetchedCash = mappings?.account_mappings?.CASH || null;
          validTreasuryId = isValidUUID(fetchedCash) ? fetchedCash : null;
        }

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

    // Persist line-level cake/pastry notes onto order_items when present
    if (orderId && cart.some(i => i.note && i.note.trim())) {
      try {
        const baseQuery = supabase
          .from('order_items')
          .select('id, product_id, uom_id, notes')
          .eq('order_id', orderId);
        const orderedQuery =
          baseQuery && typeof (baseQuery as unknown as { order?: unknown }).order === 'function'
            ? baseQuery.order('created_at', { ascending: true })
            : baseQuery;
        const { data: createdRows } = await orderedQuery;

        if (createdRows && createdRows.length > 0) {
          const usedRowIds = new Set<string>();
          for (const item of cart) {
            const matchingRow = createdRows.find(
              row =>
                !usedRowIds.has(row.id) &&
                row.product_id === item.product.id &&
                (row.uom_id || null) === (item.uomId || null)
            );
            if (!matchingRow) continue;
            usedRowIds.add(matchingRow.id);
            const noteText = item.note?.trim();
            if (!noteText || matchingRow.notes === noteText) continue;
            await supabase
              .from('order_items')
              .update({ notes: noteText })
              .eq('id', matchingRow.id);
          }
        }
      } catch (noteSyncErr) {
        logger.warn('Could not persist line-level notes on order_items:', noteSyncErr);
      }
    }

    // 3. Record coupon usage if applied
    if (appliedCoupon) {
      await couponService.recordUsage(appliedCoupon.id, effectiveOrgId);
    }

    // 4. Mark linked POS reservation/booking as FULFILLED when redeemed
    if (splitData?.bookingTransactionId && orderId) {
      await updatePosBookingStatus({
        transactionId: splitData.bookingTransactionId,
        status: 'FULFILLED',
        fulfilledOrderId: orderId,
        fulfilledShiftId: validShiftId,
      });
    }
  } else {
    // Queue order for offline sync with full split/tax/shift metadata
    const offlinePayload = {
      ...orderData,
      shift_id: activeShift?.id || null,
      terminal_id: selectedTerminal?.id || null,
      cash_account_id: baseValidTreasuryId,
      subtotal: Math.max(0, (subtotal || 0) - (totalDiscount || 0)),
      tax: tax || 0,
      totalDiscount: totalDiscount || 0,
      deliveryFee: safeDeliveryFee,
      discountApprovedBy: cleanApprover,
      discountPercent: safeDiscountPercent,
      payments: paymentsPayload,
      is_offline: true
    };
    await offlineService.queueOrder(offlinePayload);
  }

  const finalPromoDiscount = totalPromoDiscount || 0;
  const effectiveCouponDiscount = splitData?.couponDiscount !== undefined ? splitData.couponDiscount : (couponDiscount || 0);
  const totalSavings = finalPromoDiscount + effectiveCouponDiscount + safeCashierDiscountAmount;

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
    customerName: selectedCustomer?.name,
    customerPhone: selectedCustomer?.phone,
    isTaxEnabled: Boolean(settings?.enable_tax ?? settings?.enableTax ?? false),
    items: cart.map(i => ({
      name: i.product.name,
      quantity: i.weight !== undefined ? i.weight : i.quantity,
      price: getItemEffectivePrice(i.product, i.customPrice),
      originalPrice: isItemOfferActive(i.product) && i.customPrice === undefined ? Number(i.product.sales_price || 0) : undefined,
      isOffer: isItemOfferActive(i.product) && i.customPrice === undefined,
      unit: i.weight !== undefined ? 'كجم' : (i.uomName || i.product.unit || i.product.uom || 'قطعة'),
      note: i.note
    })),
    subtotal,
    promoDiscount: finalPromoDiscount,
    appliedPromotions: appliedPromotions || [],
    appliedCoupon: appliedCoupon ? appliedCoupon.name : undefined,
    couponDiscount: effectiveCouponDiscount > 0 ? effectiveCouponDiscount : undefined,
    cashierDiscountPercent: safeDiscountPercent > 0 ? safeDiscountPercent : undefined,
    cashierDiscountAmount: safeCashierDiscountAmount > 0 ? safeCashierDiscountAmount : undefined,
    discountApprovedBy: cleanApprover || undefined,
    deliveryFee: safeDeliveryFee > 0 ? safeDeliveryFee : undefined,
    totalSavings,
    tax,
    total,
    amountPaid: effectivePaid,
    change,
    splitDetails: splitData,
    loyaltyEarned: loyaltyEarned > 0 ? loyaltyEarned : undefined,
    loyaltyRedeemed: loyaltyRedeemed > 0 ? loyaltyRedeemed : undefined,
    loyaltyDiscountAmount: loyaltyDiscountAmount > 0 ? loyaltyDiscountAmount : undefined,
    loyaltyBalance,
    loyaltyTier,
  };

  return {
    orderId,
    actualOrderNumber,
    receiptOrder,
    change,
    effectivePaid,
    loyaltyEarned,
    loyaltyRedeemed,
    loyaltyBalance,
    loyaltyTier,
  };
}
