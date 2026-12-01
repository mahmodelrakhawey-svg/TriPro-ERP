import { describe, it, expect } from 'vitest';
import { calculatePurchaseInvoiceTotals } from './purchaseInvoiceUtils';

describe('📦 Purchase Invoice Calculation Utilities', () => {
  it('يحسب إجمالي الفاتورة الأساسي بدون خصم أو ضريبة', () => {
    const result = calculatePurchaseInvoiceTotals([
      { productId: 'p1', quantity: 2, unitPrice: 100 },
      { productId: 'p2', quantity: 3, unitPrice: 50 },
    ]);

    expect(result.grossTotal).toBe(350);
    expect(result.itemsDiscountTotal).toBe(0);
    expect(result.invoiceDiscountAmount).toBe(0);
    expect(result.taxableBase).toBe(350);
    expect(result.taxAmount).toBe(0);
    expect(result.totalAmount).toBe(350);
  });

  it('يحسب خصم البند الثابت والنسبة المئوية ولا يتجاوز إجمالي البند', () => {
    const result = calculatePurchaseInvoiceTotals([
      { productId: 'p1', quantity: 2, unitPrice: 100, discount: 30 }, // gross 200 -> net 170
      { productId: 'p2', quantity: 1, unitPrice: 100, discountPercent: 10 }, // gross 100 -> net 90
      { productId: 'p3', quantity: 1, unitPrice: 50, discount: 999 }, // capped at 50 -> net 0
    ]);

    expect(result.grossTotal).toBe(350);
    expect(result.itemsDiscountTotal).toBe(90);
    expect(result.subtotalBeforeInvoiceDiscount).toBe(260);
    expect(result.totalAmount).toBe(260);
  });

  it('يوزع الخصم الإجمالي تناسبياً ويحسب ضريبة القيمة المضافة 14% وفق معايير ETA', () => {
    const result = calculatePurchaseInvoiceTotals(
      [
        { productId: 'p1', quantity: 1, unitPrice: 200 },
        { productId: 'p2', quantity: 1, unitPrice: 300 },
      ],
      {
        discountType: 'percentage',
        discountValue: 10, // 50 off 500 -> taxableBase = 450
        enableTax: true,
        globalVatRate: 14,
      }
    );

    expect(result.grossTotal).toBe(500);
    expect(result.invoiceDiscountAmount).toBe(50);
    expect(result.taxableBase).toBe(450);
    expect(result.taxAmount).toBeCloseTo(63, 2); // 450 * 0.14 = 63
    expect(result.totalAmount).toBeCloseTo(513, 2);
  });

  it('يضيف تكلفة الشحن ويعقم الكميات والأسعار السالبة', () => {
    const result = calculatePurchaseInvoiceTotals(
      [
        { productId: 'p1', quantity: -5, unitPrice: 100 }, // sanitized to 0
        { productId: 'p2', quantity: 2, unitPrice: 100 }, // 200
      ],
      {
        enableTax: false,
        shippingCost: 40,
      }
    );

    expect(result.grossTotal).toBe(200);
    expect(result.totalAmount).toBe(240);
  });
});
