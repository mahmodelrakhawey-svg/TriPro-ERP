/**
 * TriPro ERP — POS Cart Custom Hook
 * إدارة حالة وعمليات سلة المشتريات لنقاط البيع والتجزئة والهايبرماركت
 */

import { useState } from 'react';
import type { CachedProduct } from '../../../services/offlineService';
import { getLocalDateString } from '../../../utils/formatters';

export interface PosCartItem {
  lineId?: string;
  product: CachedProduct;
  quantity: number;
  weight?: number; // In case of weight scale product
  uomName?: string;
  customPrice?: number;
  uomId?: string;
  note?: string;
}

const generateCartLineId = (): string =>
  `line_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const roundCartWeight = (value: number): number =>
  Math.max(0.001, Number(value.toFixed(3)));

const matchesCartLine = (
  item: PosCartItem,
  productId: string,
  uomId?: string,
  lineId?: string
): boolean => {
  if (lineId && item.lineId) return item.lineId === lineId;
  if (uomId !== undefined) return item.product.id === productId && item.uomId === uomId;
  return item.product.id === productId;
};

export const normalizeCartLineIds = (items: PosCartItem[]): PosCartItem[] =>
  items.map((item, idx) => ({
    ...item,
    lineId: item.lineId || `${generateCartLineId()}_${idx}`,
    weight: item.weight !== undefined ? roundCartWeight(item.weight) : undefined
  }));

export type PricingTier = 'retail' | 'wholesale' | 'half';

/**
 * 🏷️ دالة التحقق من سريان عرض كارت الصنف (Item Card Offer)
 */
export function isItemOfferActive(product: CachedProduct): boolean {
  const today = getLocalDateString();
  const offerPrice = Number(product.offer_price || 0);
  if (offerPrice > 0) {
    if (product.offer_start_date && product.offer_end_date) {
      return today >= product.offer_start_date && today <= product.offer_end_date;
    }
    if (product.offer_end_date) {
      return today <= product.offer_end_date;
    }
    return true;
  }
  return false;
}

/**
 * 🏷️ دالة تحديد السعر الفعلي للصنف مع الأخذ في الحسبان فئة التسعير وسعر العرض والحد الأدنى
 */
export function getItemEffectivePrice(
  product: CachedProduct,
  customPrice?: number,
  pricingTier: PricingTier = 'retail'
): number {
  let finalPrice = 0;
  if (customPrice !== undefined && customPrice > 0) {
    finalPrice = customPrice;
  } else if (isItemOfferActive(product)) {
    finalPrice = Number(product.offer_price);
  } else if (pricingTier === 'wholesale' && Number(product.wholesale_price || 0) > 0) {
    finalPrice = Number(product.wholesale_price);
  } else if (pricingTier === 'half' && Number(product.half_wholesale_price || 0) > 0) {
    finalPrice = Number(product.half_wholesale_price);
  } else {
    finalPrice = Number(product.sales_price || 0);
  }

  // 🛑 تطبيق الحد الأدنى لسعر البيع المسموح به كحماية (Price Floor)
  const minPrice = Number(product.min_sales_price || 0);
  if (minPrice > 0 && finalPrice < minPrice) {
    finalPrice = minPrice;
  }

  return finalPrice;
}

/**
 * 🧾 احتساب ضريبة السلة مع دعم استثناءات الضريبة لكل صنف (tax_rate_override) وتوزيع الخصم نسبياً
 */
export function calculateCartTax(
  cart: PosCartItem[],
  subtotal: number,
  totalDiscount: number,
  vatRate: number,
  isTaxEnabled: boolean,
  pricingTier: PricingTier = 'retail'
): number {
  if (!isTaxEnabled || subtotal <= 0) return 0;
  const netSubtotal = Math.max(0, subtotal - totalDiscount);
  if (netSubtotal <= 0) return 0;

  const hasOverrides = cart.some(item => {
    const rawOverride = Number((item.product as any).tax_rate_override);
    return Number.isFinite(rawOverride) && rawOverride > 0;
  });

  if (!hasOverrides) {
    return netSubtotal * vatRate;
  }

  const netRatio = netSubtotal / subtotal;
  return cart.reduce((sum, item) => {
    const price = getItemEffectivePrice(item.product, item.customPrice, pricingTier);
    const qty = item.weight !== undefined ? item.weight : item.quantity;
    const itemNet = price * qty * netRatio;
    const rawOverride = Number((item.product as any).tax_rate_override);
    const itemRate = Number.isFinite(rawOverride) && rawOverride > 0 ? rawOverride / 100 : vatRate;
    return sum + itemNet * itemRate;
  }, 0);
}

export function usePosCart(initialItems: PosCartItem[] = []) {
  const [cart, setCart] = useState<PosCartItem[]>(initialItems);
  const [pricingTier, setPricingTier] = useState<PricingTier>('retail');

  // Add Product to Cart with age-restriction check
  const addToCart = (
    product: CachedProduct,
    weight?: number,
    multiplier: number = 1,
    uomName?: string,
    customPrice?: number,
    uomId?: string,
    options?: { note?: string; separateLine?: boolean; skipAgeConfirm?: boolean }
  ): boolean => {
    // 🔞 تحقق من تقييد العمر قبل إضافة الصنف للسلة
    if ((product as any).age_restricted && !options?.skipAgeConfirm) {
      const confirmed = window.confirm(
        `⚠️ تنبيه: هذا الصنف مقيد بالعمر (+18)\n\n` +
        `الصنف: ${product.name}\n\n` +
        `هل تأكدت من أن عمر العميل 18 سنة فأكبر؟\n` +
        `اضغط "موافق" للمتابعة أو "إلغاء" لإلغاء العملية.`
      );
      if (!confirmed) return false;
    }

    const cleanNote = options?.note?.trim() || undefined;

    setCart(prev => {
      const existing = (!options?.separateLine && !cleanNote)
        ? prev.find(item => item.product.id === product.id && item.uomId === uomId && !item.note)
        : undefined;
      if (existing) {
        if (weight !== undefined) {
          return prev.map(item =>
            (item.lineId ? item.lineId === existing.lineId : item.product.id === product.id && item.uomId === uomId && !item.note)
              ? {
                  ...item,
                  quantity: item.quantity + multiplier,
                  weight: roundCartWeight((item.weight || 0) + (weight * multiplier))
                }
              : item
          );
        }
        return prev.map(item =>
          (item.lineId ? item.lineId === existing.lineId : item.product.id === product.id && item.uomId === uomId && !item.note)
            ? { ...item, quantity: item.quantity + multiplier }
            : item
        );
      }
      return [
        ...prev,
        {
          lineId: generateCartLineId(),
          product,
          quantity: multiplier,
          weight: weight !== undefined ? roundCartWeight(weight * multiplier) : undefined,
          uomName,
          customPrice,
          uomId,
          note: cleanNote
        }
      ];
    });

    return true;
  };

  // Update Cart Quantity
  const updateQuantity = (productId: string, delta: number, uomId?: string, lineId?: string) => {
    setCart(prev => prev.map(item => {
      if (matchesCartLine(item, productId, uomId, lineId)) {
        const newQty = item.quantity + delta;
        return newQty > 0 ? { ...item, quantity: newQty } : item;
      }
      return item;
    }).filter(item => item.quantity > 0));
  };

  // Set Exact Quantity (for Touch Numpad)
  const setItemQuantity = (productId: string, quantity: number, uomId?: string, lineId?: string) => {
    const safeQty = Math.max(1, Math.round(quantity));
    setCart(prev => prev.map(item =>
      matchesCartLine(item, productId, uomId, lineId)
        ? { ...item, quantity: safeQty }
        : item
    ));
  };

  // Set Exact Weight in kg (for Touch Weight Numpad)
  const setItemWeight = (productId: string, weight: number, uomId?: string, lineId?: string) => {
    const safeWeight = roundCartWeight(weight);
    setCart(prev => prev.map(item =>
      matchesCartLine(item, productId, uomId, lineId)
        ? { ...item, weight: safeWeight }
        : item
    ));
  };

  // Update Item Note (e.g. Cake Writing / Box Assortment)
  const updateItemNote = (productId: string, note: string, uomId?: string, lineId?: string) => {
    const cleanNote = note.trim();
    setCart(prev => prev.map(item =>
      matchesCartLine(item, productId, uomId, lineId)
        ? { ...item, note: cleanNote || undefined }
        : item
    ));
  };

  // Split 1 unit off a multi-quantity line into a separate customizable line
  const splitCartLine = (lineId: string): string | null => {
    let createdLineId: string | null = null;
    setCart(prev => {
      const targetIndex = prev.findIndex(item => item.lineId === lineId);
      if (targetIndex === -1) return prev;
      const target = prev[targetIndex];
      if (target.weight !== undefined || target.quantity <= 1) return prev;

      createdLineId = generateCartLineId();
      const updated = [...prev];
      updated[targetIndex] = { ...target, quantity: target.quantity - 1 };
      updated.splice(targetIndex + 1, 0, {
        ...target,
        lineId: createdLineId,
        quantity: 1,
        note: undefined
      });
      return updated;
    });
    return createdLineId;
  };

  // Remove Item from Cart
  const removeFromCart = (productId: string, uomId?: string, lineId?: string) => {
    setCart(prev => prev.filter(i => !matchesCartLine(i, productId, uomId, lineId)));
  };

  // Clear Cart
  const clearCart = () => {
    setCart([]);
  };

  return {
    cart,
    setCart,
    pricingTier,
    setPricingTier,
    addToCart,
    updateQuantity,
    setItemQuantity,
    setItemWeight,
    updateItemNote,
    splitCartLine,
    removeFromCart,
    clearCart,
    getItemEffectivePrice: (product: CachedProduct, customPrice?: number) =>
      getItemEffectivePrice(product, customPrice, pricingTier),
    isItemOfferActive
  };
}
