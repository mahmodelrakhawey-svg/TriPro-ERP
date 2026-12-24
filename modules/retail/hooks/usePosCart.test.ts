import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const { mockQueueOrder } = vi.hoisted(() => ({
  mockQueueOrder: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../supabaseClient', () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      or: vi.fn().mockResolvedValue({ data: [], error: null }),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    })),
    rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
  },
}));

vi.mock('../../../services/offlineService', () => ({
  db: {
    products: {
      where: vi.fn(() => ({
        equals: vi.fn(() => ({
          filter: vi.fn(() => ({ toArray: vi.fn().mockResolvedValue([]) })),
          toArray: vi.fn().mockResolvedValue([]),
        })),
      })),
      filter: vi.fn(() => ({ toArray: vi.fn().mockResolvedValue([]) })),
      toArray: vi.fn().mockResolvedValue([]),
    },
  },
  isValidUUID: (val: string) =>
    typeof val === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val),
  offlineService: {
    queueOrder: mockQueueOrder,
  },
}));

import {
  usePosCart,
  calculateCartTax,
  normalizeCartLineIds,
} from './usePosCart';
import {
  isPosSellableProduct,
  isWeightProduct,
  getDisplayUnitLabel,
  getProductAvailableStock,
} from '../utils/posProductFilter';
import {
  resolveScannedBarcode,
  parseScaleBarcode,
  getScaleBarcodeMode,
  setScaleBarcodeMode,
} from '../services/posProductResolver';
import { processPosCheckout } from '../services/posCheckoutService';
import { db } from '../../../services/offlineService';

describe('Pastry POS Product Filtering, Cart Lines, Tax & Offline Checkout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('posProductFilter helpers', () => {
    it('filters soft-deleted items and raw/packaging items categorized only by category_id', () => {
      const categories = [
        { id: 'cat-cake', name: 'تورتات المناسبات' },
        { id: 'cat-raw', name: 'خامات ومكونات الشوكولاتة' },
        { id: 'cat-pack', name: 'علب وتغليف فاخر' },
      ];

      expect(
        isPosSellableProduct(
          {
            id: 'p-active',
            name: 'تورتة شوكولاتة',
            category_id: 'cat-cake',
            is_active: true,
          },
          categories
        )
      ).toBe(true);

      expect(
        isPosSellableProduct(
          {
            id: 'p-deleted',
            name: 'تورتة قديمة',
            category_id: 'cat-cake',
            deleted_at: '2026-12-01T10:00:00Z',
            is_active: true,
          },
          categories
        )
      ).toBe(false);

      expect(
        isPosSellableProduct(
          {
            id: 'p-raw-cat',
            name: 'شوكولاتة خام بلجيكي 70%',
            category_id: 'cat-raw',
            is_active: true,
          },
          categories
        )
      ).toBe(false);

      expect(
        isPosSellableProduct(
          {
            id: 'p-pack-cat',
            name: 'علبة كرتون 30×30',
            category_id: 'cat-pack',
            is_active: true,
          },
          categories
        )
      ).toBe(false);
    });

    it('detects weight products accurately from unit/uom without substring false positives', () => {
      expect(isWeightProduct({ name: 'كنافة بالمانجو', unit: 'kg' })).toBe(true);
      expect(isWeightProduct({ name: 'بسبوسة بالقشطة', uom: 'كيلو' })).toBe(true);
      expect(isWeightProduct({ name: 'مجموعة جاتوه 6 قطع', unit: 'مجموعة', uom: 'علبة' })).toBe(false);
      expect(getDisplayUnitLabel({ name: 'بقلاوة', unit: 'kg' })).toBe('كجم');
      expect(getDisplayUnitLabel({ name: 'بوكس سبيشيال', unit: 'علبة' })).toBe('علبة');
    });

    it('resolves branch warehouse stock before global stock', () => {
      const prod = {
        stock: 50,
        warehouse_stock: { 'wh-branch-1': 12, 'wh-branch-2': 0 },
      };
      expect(getProductAvailableStock(prod, 'wh-branch-1')).toBe(12);
      expect(getProductAvailableStock(prod, 'wh-branch-2')).toBe(0);
      expect(getProductAvailableStock(prod, 'wh-missing')).toBe(50);
      expect(getProductAvailableStock(prod, 'wh-missing', true)).toBe(0);
    });
  });

  describe('resolveScannedBarcode sellable category check', () => {
    it('rejects raw/packaging scanned barcode when categories identify non-sellable item', async () => {
      (db.products.toArray as any).mockResolvedValue([
        {
          id: 'raw-1',
          name: 'دقيق فاخر للحلويات',
          barcode: '998877',
          category_id: 'cat-raw',
          is_active: true,
        },
      ]);

      const res = await resolveScannedBarcode('998877', 'org-1', [
        { id: 'cat-raw', name: 'خامات الإنتاج' },
      ]);
      expect(res.rejectedReason).toBe('NOT_SELLABLE');
      expect(res.matchedProduct).toBeUndefined();
    });

    it('resolves Rongta price-embedded scale barcode (2000153324006) using PRICE mode', async () => {
      (db.products.toArray as any).mockResolvedValue([
        {
          id: 'ice-153',
          name: 'كيلو أيس كريم',
          plu_number: 153,
          scale_prefix: '20',
          sales_price: 300,
          is_scale_item: true,
          is_active: true,
        },
      ]);

      const parsed = parseScaleBarcode('2000153324006');
      expect(parsed).toEqual({
        prefix: '20',
        productCode: '00153',
        rawValue: '32400',
        weight: 32.4,
        totalPrice: 324,
      });

      const res = await resolveScannedBarcode('2000153324006', 'org-1', undefined, 'PRICE');
      expect(res.matchedProduct?.id).toBe('ice-153');
      expect(res.weight).toBe(1.08);
    });

    it('resolves price-embedded scale barcode when product scale_prefix ends with P even in WEIGHT mode', async () => {
      (db.products.toArray as any).mockResolvedValue([
        {
          id: 'ice-153',
          name: 'كيلو أيس كريم',
          plu_number: 153,
          scale_prefix: '20P',
          sales_price: 300,
          is_scale_item: true,
          is_active: true,
        },
      ]);

      const res = await resolveScannedBarcode('2000153324006', 'org-1', undefined, 'WEIGHT');
      expect(res.matchedProduct?.id).toBe('ice-153');
      expect(res.weight).toBe(1.08);
    });

    it('preserves standard weight-embedded scale barcode behavior in WEIGHT mode', async () => {
      (db.products.toArray as any).mockResolvedValue([
        {
          id: 'ice-153',
          name: 'كيلو أيس كريم',
          plu_number: 153,
          scale_prefix: '22',
          sales_price: 300,
          is_scale_item: true,
          is_active: true,
        },
      ]);

      const res = await resolveScannedBarcode('2200153010805', 'org-1', undefined, 'WEIGHT');
      expect(res.matchedProduct?.id).toBe('ice-153');
      expect(res.weight).toBe(1.08);
    });

    it('persists scale barcode mode in localStorage via setScaleBarcodeMode/getScaleBarcodeMode', () => {
      setScaleBarcodeMode('PRICE');
      expect(getScaleBarcodeMode()).toBe('PRICE');
      setScaleBarcodeMode('WEIGHT');
      expect(getScaleBarcodeMode()).toBe('WEIGHT');
    });

    it('protects against 55kg / 33000 EGP misread on price-embedded scale sticker (2000104550003) even in WEIGHT mode', async () => {
      (db.products.toArray as any).mockResolvedValue([
        {
          id: 'baklava-104',
          name: 'بقلاوة أساور فستق',
          plu_number: 104,
          scale_prefix: '20',
          sales_price: 550,
          is_scale_item: true,
          is_active: true,
        },
      ]);

      const resFallback = await resolveScannedBarcode('2000104550003', 'org-1', undefined, 'WEIGHT');
      expect(resFallback.matchedProduct?.id).toBe('baklava-104');
      expect(resFallback.weight).toBe(1);
      expect(resFallback.scalePriceFallback).toBe(true);
      expect(resFallback.parsedScale?.totalPrice).toBe(550);

      const resPriceMode = await resolveScannedBarcode('2000104550003', 'org-1', undefined, 'PRICE');
      expect(resPriceMode.weight).toBe(1);
      expect(resPriceMode.scalePriceFallback).toBe(false);
    });

    it('resolves the printed Rongta label barcode 2000104600005 (600.00 JD, PLU 104, Dept 20) to 1 unit', async () => {
      (db.products.toArray as any).mockResolvedValue([
        {
          id: 'baklava-104',
          name: 'بقلاوة أساور فستق',
          plu_number: 104,
          scale_prefix: '20',
          sales_price: 600,
          is_scale_item: true,
          is_active: true,
        },
      ]);

      const res = await resolveScannedBarcode('2000104600005', 'org-1', undefined, 'WEIGHT');
      expect(res.matchedProduct?.id).toBe('baklava-104');
      expect(res.parsedScale?.prefix).toBe('20');
      expect(res.parsedScale?.productCode).toBe('00104');
      expect(res.parsedScale?.totalPrice).toBe(600);
      expect(res.weight).toBe(1);
    });
  });

  describe('usePosCart line isolation, splitting, and item tax overrides', () => {
    const cakeProduct: any = {
      id: 'cake-1',
      name: 'تورتة ريد فيلفيت',
      sales_price: 450,
      wholesale_price: 380,
      tax_rate_override: 5,
    };

    const exemptProduct: any = {
      id: 'petit-1',
      name: 'بيتي فور لوكس',
      sales_price: 200,
    };

    it('keeps two cakes with separate notes isolated and supports splitCartLine & UOM isolation', () => {
      const { result } = renderHook(() => usePosCart());

      act(() => {
        result.current.addToCart(cakeProduct, undefined, 2, 'قطعة', undefined, 'uom-pc', {
          skipAgeConfirm: true,
        });
      });
      expect(result.current.cart).toHaveLength(1);
      const firstLineId = result.current.cart[0].lineId!;

      // Split 1 cake off the 2-qty row so each cake can get its own writing
      act(() => {
        result.current.splitCartLine(firstLineId);
      });
      expect(result.current.cart).toHaveLength(2);
      expect(result.current.cart[0].quantity).toBe(1);
      expect(result.current.cart[1].quantity).toBe(1);

      const secondLineId = result.current.cart[1].lineId!;
      act(() => {
        result.current.updateItemNote('cake-1', 'عيد ميلاد سعيد يا آدم', 'uom-pc', firstLineId);
        result.current.updateItemNote('cake-1', 'ألف مبروك التخرج', 'uom-pc', secondLineId);
      });

      expect(result.current.cart[0].note).toBe('عيد ميلاد سعيد يا آدم');
      expect(result.current.cart[1].note).toBe('ألف مبروك التخرج');

      // Updating quantity on second line only affects second line
      act(() => {
        result.current.updateQuantity('cake-1', 1, 'uom-pc', secondLineId);
      });
      expect(result.current.cart[0].quantity).toBe(1);
      expect(result.current.cart[1].quantity).toBe(2);

      // Adding another identical cake without note creates a fresh line instead of altering customized lines
      act(() => {
        result.current.addToCart(cakeProduct, undefined, 1, 'قطعة', undefined, 'uom-pc', {
          skipAgeConfirm: true,
        });
      });
      expect(result.current.cart).toHaveLength(3);
    });

    it('normalizes held order cart line IDs and rounds weight precision', () => {
      const normalized = normalizeCartLineIds([
        { product: cakeProduct, quantity: 1, weight: 0.3333333 },
      ]);
      expect(normalized[0].lineId).toBeTruthy();
      expect(normalized[0].weight).toBe(0.333);
    });

    it('computes cart tax honoring per-item tax_rate_override and proportional discount', () => {
      const cart: any[] = [
        { product: cakeProduct, quantity: 1 }, // 450 @ 5%
        { product: exemptProduct, quantity: 1 }, // 200 @ default 14%
      ];
      const subtotal = 650;
      const discount = 65; // 10% cart discount -> cake net = 405, exempt net = 180
      const tax = calculateCartTax(cart, subtotal, discount, 0.14, true);
      // 405 * 0.05 + 180 * 0.14 = 20.25 + 25.20 = 45.45
      expect(tax).toBeCloseTo(45.45, 2);

      expect(calculateCartTax(cart, subtotal, discount, 0.14, false)).toBe(0);
    });
  });

  describe('processPosCheckout offline split & unit labels', () => {
    it('queues complete offline payload with multi-channel payments, cash account, line notes & product unit', async () => {
      const res = await processPosCheckout({
        cart: [
          {
            lineId: 'l1',
            product: { id: 'p1', name: 'تورتة لوتس', sales_price: 500, cost: 0, purchase_price: 220, unit: 'تورتة' } as any,
            quantity: 1,
            note: 'كل عام وأنتم بخير',
          },
        ],
        currentUser: { id: 'user-1', organization_id: '11111111-1111-1111-1111-111111111111' },
        organization: { id: '11111111-1111-1111-1111-111111111111' },
        selectedTerminal: {
          id: '22222222-2222-2222-2222-222222222222',
          cash_account_id: '33333333-3333-3333-3333-333333333333',
          warehouse_id: '44444444-4444-4444-4444-444444444444',
        },
        activeShift: { id: '55555555-5555-5555-5555-555555555555' },
        selectedCustomer: { id: 'cust-1', name: 'منى محمد', phone: '01099998888' },
        paymentMethod: 'CASH',
        splitData: {
          cash: 200,
          cashReceived: 250,
          card: 0,
          instapay: 300,
          wallet: 0,
          deposit: 0,
          credit: 0,
          loyalty: 0,
          couponDiscount: 0,
        },
        amountPaid: 550,
        total: 500,
        subtotal: 500,
        tax: 0,
        totalDiscount: 0,
        totalPromoDiscount: 0,
        appliedPromotions: [],
        appliedCoupon: null,
        couponDiscount: 0,
        settings: { enable_tax: false },
        warehouses: [],
        isOnline: false,
        getItemEffectivePrice: (p) => Number(p.sales_price || 0),
        isItemOfferActive: () => false,
      });

      expect(res.effectivePaid).toBe(550);
      expect(res.change).toBe(50);
      expect(res.receiptOrder.customerName).toBe('منى محمد');
      expect(res.receiptOrder.items[0].unit).toBe('تورتة');
      expect(mockQueueOrder).toHaveBeenCalledTimes(1);

      const queued = mockQueueOrder.mock.calls[0][0];
      expect(queued.paymentMethod).toBe('SPLIT');
      expect(queued.cash_account_id).toBe('33333333-3333-3333-3333-333333333333');
      expect(queued.payments).toEqual([
        { amount: 200, method: 'CASH', sub_method: 'CASH' },
        { amount: 300, method: 'INSTAPAY', sub_method: 'INSTAPAY' },
      ]);
      expect(queued.items[0].notes).toBe('كل عام وأنتم بخير');
      expect(queued.items[0].unit_cost).toBe(220);
    });

    it('defaults getScaleBarcodeMode to PRICE when unset and resolves <= 300 EGP price-embedded labels cleanly', async () => {
      window.localStorage.clear();
      expect(getScaleBarcodeMode()).toBe('PRICE');

      (db.products.toArray as any).mockResolvedValue([
        {
          id: 'inactive-104',
          name: 'صنف معطل',
          plu_number: 104,
          scale_prefix: '20',
          sales_price: 550,
          is_scale_item: true,
          is_active: false,
        },
        {
          id: 'baklava-104',
          name: 'بقلاوة أساور فستق',
          plu_number: 104,
          scale_prefix: '20',
          sales_price: 500,
          is_scale_item: true,
          is_active: true,
        },
      ]);

      // 20 00104 15000 0 -> 150.00 <= 300 (would be misread as 15kg if default was WEIGHT)
      const res = await resolveScannedBarcode('2000104150000', 'org-1');
      expect(res.matchedProduct?.id).toBe('baklava-104');
      expect(res.weight).toBe(0.3);
    });
  });
});
