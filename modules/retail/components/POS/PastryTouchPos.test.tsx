import React from 'react';
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import RetailPosScreen from './RetailPosScreen';
import { supabase } from '../../../../supabaseClient';
import { useAccounting } from '../../../../context/AccountingContext';
import { useToast } from '../../../../context/ToastContext';
import { secureStorage } from '../../../../utils/securityMiddleware';

vi.mock('../../../../context/AccountingContext', () => ({
  useAccounting: vi.fn(),
}));

vi.mock('../../../../context/ToastContext', () => ({
  useToast: vi.fn(),
}));

vi.mock('../../../../services/offlineService', () => {
  const mockProducts = [
    {
      id: 'pastry-1',
      name: 'تورتة شوكولاتة لينزا',
      barcode: '6221001',
      sales_price: 450,
      stock: 10,
      cost: 220,
      category_id: 'cat-torte',
      product_type: 'MANUFACTURED',
      is_active: true,
      uom: 'قطعة',
    },
    {
      id: 'pastry-2',
      name: 'بسبوسة بالبندق',
      barcode: '6221002',
      sales_price: 200,
      stock: 25,
      cost: 100,
      category_id: 'cat-oriental',
      product_type: 'MANUFACTURED',
      is_scale_item: true,
      is_active: true,
      uom: 'كجم',
    },
    {
      id: 'raw-1',
      name: 'دقيق حلويات خام 50 كجم',
      barcode: '999001',
      sales_price: 0,
      stock: 100,
      cost: 800,
      category_id: 'cat-raw',
      product_type: 'RAW_MATERIAL',
      is_active: true,
    },
    {
      id: 'pack-1',
      name: 'علبة كرتون تورتة 30سم',
      barcode: '999002',
      sales_price: 0,
      stock: 200,
      cost: 12,
      category_id: 'cat-pack',
      product_type: 'STOCK',
      is_active: true,
    },
  ];

  const dbMock = {
    products: {
      where: vi.fn().mockImplementation((field) => ({
        equals: vi.fn().mockImplementation((val) => ({
          first: vi.fn().mockResolvedValue(mockProducts.find(p => (p as any)[field] === val)),
        })),
      })),
      filter: vi.fn().mockImplementation((cb) => ({
        first: vi.fn().mockResolvedValue(mockProducts.find(cb)),
        limit: vi.fn().mockReturnValue({
          toArray: vi.fn().mockResolvedValue(mockProducts.filter(cb)),
        }),
      })),
      toArray: vi.fn().mockResolvedValue(mockProducts),
    },
    queuedOrders: {
      add: vi.fn().mockResolvedValue(1),
      toArray: vi.fn().mockResolvedValue([]),
    },
  };

  return {
    db: dbMock,
    offlineService: {
      syncProductsLocally: vi.fn().mockResolvedValue(undefined),
      queueOrder: vi.fn().mockResolvedValue(undefined),
      processQueue: vi.fn().mockResolvedValue(undefined),
    },
    isValidUUID: vi.fn().mockReturnValue(true),
  };
});

vi.mock('../../../../supabaseClient', () => ({
  supabase: {
    from: vi.fn((table) => {
      if (table === 'pos_terminals') {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          then: vi.fn((onfulfilled) =>
            Promise.resolve({
              data: [{ id: 'term-lenza', name: 'كاشير فرع الجمهورية', cash_account_id: 'cash-acc', warehouse_id: 'wh-1' }],
              error: null,
            }).then(onfulfilled)
          ),
        };
      }
      if (table === 'shifts') {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          is: vi.fn().mockReturnThis(),
          order: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockReturnThis(),
          then: vi.fn((onfulfilled) =>
            Promise.resolve({
              data: {
                id: 'shift-lenza',
                user_id: 'bakery-user-1',
                organization_id: 'org-lenza',
                opening_balance: 500,
                pos_terminals: { id: 'term-lenza', name: 'كاشير فرع الجمهورية' },
              },
              error: null,
            }).then(onfulfilled)
          ),
        };
      }
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        or: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockReturnThis(),
        then: vi.fn((onfulfilled) => Promise.resolve({ data: [], error: null }).then(onfulfilled)),
      };
    }),
    rpc: vi.fn().mockResolvedValue({ data: { success: true, order_id: 'ord-lenza-1', order_number: 'LZ-1001' }, error: null }),
  },
}));

describe('🎂 Pastry Touch Mode & Touch-Only Controls (Lenza Bakery POS)', () => {
  const mockShowToast = vi.fn();
  const originalPrint = window.print;

  beforeAll(() => {
    window.print = vi.fn();
  });

  afterAll(() => {
    window.print = originalPrint;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    secureStorage.removeItem('tripro_retail_pos_layout_mode');
    secureStorage.setItem('tripro_shift_bakery-user-1', {
      id: 'shift-lenza',
      user_id: 'bakery-user-1',
      organization_id: 'org-lenza',
      opening_balance: 500,
      pos_terminals: { id: 'term-lenza', name: 'كاشير فرع الجمهورية' },
    });

    (useToast as any).mockReturnValue({ showToast: mockShowToast });
    (useAccounting as any).mockReturnValue({
      currentUser: { id: 'bakery-user-1', name: 'كاشير لينزا', role: 'bakery_cashier', organization_id: 'org-lenza' },
      organization: { id: 'org-lenza', name: 'مصنع حلويات لينزا', activity_type: 'bakery_confectionery' },
      settings: { currency: 'ج.م', enable_tax: false },
      menuCategories: [
        { id: 'cat-torte', name: 'تورت وجاتوهات' },
        { id: 'cat-oriental', name: 'حلويات شرقي' },
        { id: 'cat-raw', name: 'خامات الحلويات الأولية' },
        { id: 'cat-pack', name: 'خامات التعبئة والتغليف' },
      ],
      refreshData: vi.fn(),
    });
  });

  it('auto-activates pastry touch catalog and hides raw materials & packaging from catalog and search', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByText('نقطة بيع الحلواني (تاتش)')).toBeDefined();
      expect(screen.getByText('تورتة شوكولاتة لينزا')).toBeDefined();
      expect(screen.getByText('بسبوسة بالبندق')).toBeDefined();
    });

    // Raw material & packaging items and categories must never show
    expect(screen.queryByText('دقيق حلويات خام 50 كجم')).toBeNull();
    expect(screen.queryByText('علبة كرتون تورتة 30سم')).toBeNull();
    expect(screen.queryByText('خامات الحلويات الأولية')).toBeNull();
    expect(screen.queryByText('خامات التعبئة والتغليف')).toBeNull();

    // Even when searching for raw material/packaging names, they stay excluded
    const searchInput = screen.getByPlaceholderText('بحث سريع بالاسم...');
    fireEvent.change(searchInput, { target: { value: 'دقيق' } });
    await waitFor(() => {
      expect(screen.queryByText('دقيق حلويات خام 50 كجم')).toBeNull();
    });
  });

  it('supports touch weight selection, touch item notes, and touch cash numpad without a physical keyboard', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByText('تورتة شوكولاتة لينزا')).toBeDefined();
    });

    // 1. Tap Torte card -> added immediately (450.00)
    fireEvent.click(screen.getByText('تورتة شوكولاتة لينزا'));
    await waitFor(() => {
      expect(screen.getByText('ملاحظة')).toBeDefined();
    });

    // 2. Tap Note button -> opens Touch Keyboard -> add quick preset 'شمعة عيد ميلاد'
    fireEvent.click(screen.getByText('ملاحظة'));
    await waitFor(() => {
      expect(screen.getByText('+ شمعة عيد ميلاد')).toBeDefined();
    });
    fireEvent.click(screen.getByText('+ شمعة عيد ميلاد'));
    fireEvent.click(screen.getByText('اعتماد'));

    await waitFor(() => {
      expect(screen.getByText('شمعة عيد ميلاد')).toBeDefined();
    });

    // 3. Tap weighed oriental sweet ('بسبوسة بالبندق') -> opens Touch Weight Numpad -> pick 0.500 kg preset (100.00)
    fireEvent.click(screen.getByText('بسبوسة بالبندق'));
    await waitFor(() => {
      expect(screen.getByText('نصف كيلو (0.500)')).toBeDefined();
    });
    fireEvent.click(screen.getByText('نصف كيلو (0.500)'));

    // Total is 450 + 100 = 550.00
    await waitFor(() => {
      expect(screen.getAllByText('550.00 ج.م').length).toBeGreaterThanOrEqual(2);
    });

    // 4. Open Touch Cash Numpad -> enter 600 -> confirm -> checkout
    fireEvent.click(screen.getByText('لوحة أرقام التاتش'));
    await waitFor(() => {
      expect(screen.getByText('إدخال المبلغ المستلم من العميل')).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: '6' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByText('تأكيد'));

    fireEvent.click(screen.getByText('دفع وطباعة الفاتورة (F8)'));

    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith(
        'complete_pos_sale_atomic',
        expect.objectContaining({
          p_payment_amount: 550,
          p_notes: expect.stringContaining('شمعة عيد ميلاد'),
        })
      );
      expect(mockShowToast).toHaveBeenCalledWith('تم إتمام العملية بنجاح. المتبقي للعميل: 50.00 ج.م', 'success');
    });
  });

  it('rounds fractional weight+VAT totals to 2 decimals and supports instant CARD checkout', async () => {
    (useAccounting as any).mockReturnValue({
      currentUser: { id: 'bakery-user-1', name: 'كاشير لينزا', role: 'bakery_cashier', organization_id: 'org-lenza' },
      organization: { id: 'org-lenza', name: 'مصنع حلويات لينزا', activity_type: 'bakery_confectionery' },
      settings: { currency: 'ج.م', enable_tax: true, vat_rate: 0.14 },
      menuCategories: [
        { id: 'cat-torte', name: 'تورت وجاتوهات' },
        { id: 'cat-oriental', name: 'حلويات شرقي' },
      ],
      refreshData: vi.fn(),
    });

    render(<RetailPosScreen />);
    await waitFor(() => {
      expect(screen.getByText('بسبوسة بالبندق')).toBeDefined();
    });

    // Weight 0.333 kg * 200 = 66.60, + 14% VAT (9.324 -> 9.32) => 75.92 (rounded cleanly)
    fireEvent.click(screen.getByText('بسبوسة بالبندق'));
    await waitFor(() => {
      expect(screen.getByText(/تحديد وزن/)).toBeDefined();
    });
    for (const ch of ['0', '.', '3', '3', '3']) {
      fireEvent.click(screen.getByRole('button', { name: ch }));
    }
    fireEvent.click(screen.getByText('تأكيد'));

    await waitFor(() => {
      expect(screen.getByText('75.92 ج.م')).toBeDefined();
    });

    // Switch to CARD payment -> checkout immediately without needing cash entry
    fireEvent.click(screen.getByText(/بطاقة بنكية \(فيزا\)/));
    expect(screen.getByText(/جاهز للتحصيل الفوري عبر جهاز الشبكة/)).toBeDefined();
    fireEvent.click(screen.getByText('دفع وطباعة الفاتورة (F8)'));

    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith(
        'complete_pos_sale_atomic',
        expect.objectContaining({
          p_payment_method: 'CARD',
          p_payment_amount: 75.92,
        })
      );
    });
  });
});
