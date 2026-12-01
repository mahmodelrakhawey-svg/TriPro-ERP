import { describe, it, expect } from 'vitest';
import { createJournalEntrySchema } from '../../utils/validationSchemas';
import { calculatePurchaseInvoiceTotals } from '../../modules/purchases/purchaseInvoiceUtils';

describe('📊 QA Audit — Accounting Integrity & Rounding Precision', () => {
  const validAcc1 = '11111111-1111-4111-8111-111111111111';
  const validAcc2 = '22222222-2222-4222-8222-222222222222';

  it('يرفض القيد غير المتوازن (المدين لا يساوي الدائن)', () => {
    const res = createJournalEntrySchema.safeParse({
      date: '2026-12-01',
      reference: 'JE-UNBALANCED',
      description: 'قيد اختبار غير متوازن',
      lines: [
        { accountId: validAcc1, debit: 100, credit: 0 },
        { accountId: validAcc2, debit: 0, credit: 99.5 },
      ],
    });
    expect(res.success).toBe(false);
  });

  it('يرفض السطر الذي يحتوي على مدين ودائن معاً في نفس البند', () => {
    const res = createJournalEntrySchema.safeParse({
      date: '2026-12-01',
      reference: 'JE-BOTH',
      description: 'قيد سطر مزدوج',
      lines: [
        { accountId: validAcc1, debit: 100, credit: 50 },
        { accountId: validAcc2, debit: 0, credit: 50 },
      ],
    });
    expect(res.success).toBe(false);
  });

  it('يقبل القيد المتوازن ضمن عتبة التسامح المحاسبية (<= 0.005)', () => {
    const res = createJournalEntrySchema.safeParse({
      date: '2026-12-01',
      reference: 'JE-BALANCED',
      description: 'قيد متوازن مع تقريب',
      lines: [
        { accountId: validAcc1, debit: 100.004, credit: 0 },
        { accountId: validAcc2, debit: 0, credit: 100 },
      ],
    });
    expect(res.success).toBe(true);
  });

  it('يتحقق من دقة تقريب الضريبة بين مجموع ضرائب البنود وضريبة الفاتورة (Penny Rounding Check)', () => {
    // 3 بنود بقيم كسرية وخصم إجمالي نسبي لاختبار فروق القروش
    const result = calculatePurchaseInvoiceTotals(
      [
        { productId: 'p1', quantity: 1, unitPrice: 33.33 },
        { productId: 'p2', quantity: 1, unitPrice: 33.33 },
        { productId: 'p3', quantity: 1, unitPrice: 33.34 },
      ],
      {
        discountType: 'percentage',
        discountValue: 7,
        enableTax: true,
        globalVatRate: 14,
      }
    );

    const sumItemTaxes = Number(
      result.computedItems.reduce((sum, item) => sum + item.itemTax, 0).toFixed(2)
    );
    // التحقق من عدم وجود فرق قروش بين مجموع ضرائب البنود وإجمالي ضريبة الفاتورة
    expect(sumItemTaxes).toBe(result.taxAmount);
  });

  it('يكشف عن أي فرق قروش (0.01) في ضريبة الفاتورة عند تكرار كسور 14% عبر بنود متعددة', () => {
    const result = calculatePurchaseInvoiceTotals(
      [
        { productId: 'p1', quantity: 1, unitPrice: 10.05 },
        { productId: 'p2', quantity: 1, unitPrice: 10.05 },
        { productId: 'p3', quantity: 1, unitPrice: 10.05 },
      ],
      {
        enableTax: true,
        globalVatRate: 14,
      }
    );

    const sumItemTaxes = Number(
      result.computedItems.reduce((sum, item) => sum + item.itemTax, 0).toFixed(2)
    );
    expect(sumItemTaxes).toBe(result.taxAmount);
  });
});
