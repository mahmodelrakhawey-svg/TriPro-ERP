import React from 'react';
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { useAccounting } from '../../../../context/AccountingContext';
import { useToast } from '../../../../context/ToastContext';
import { supabase } from '../../../../supabaseClient';
import { secureStorage } from '../../../../utils/securityMiddleware';
import { deriveAccountMappings } from '../../../../utils/financialSafety';

vi.mock('../../../../context/AccountingContext', () => ({
  useAccounting: vi.fn(),
  DEFAULT_OFFLINE_PRODUCTS: [],
}));

vi.mock('../../../../context/ToastContext', () => ({
  useToast: vi.fn(),
}));

vi.mock('../../../../utils/printHtml', () => ({
  printHtmlDocument: vi.fn(() => true),
}));

vi.mock('../../services/posBookingsService', () => ({
  fetchPosBookings: vi.fn().mockResolvedValue([
    {
      id: 'booking-multi-1',
      organizationId: 'org-lenza',
      shiftId: 'shift-1',
      referenceNumber: 'DEP-261219-M1',
      createdAt: '2026-12-19T10:00:00Z',
      deliveryDate: '2026-12-20',
      customerName: 'سارة محمد',
      customerPhone: '01098765432',
      bookingNotes: 'طلب عيد ميلاد',
      reservedItems: [
        { productId: 'cake-1', productName: 'تورتة شوكولاتة', quantity: 1, unitPrice: 400 },
        { productId: 'sweet-1', productName: 'بتي فور مشكل', quantity: 2, unitPrice: 150 },
      ],
      deliveryFee: 50,
      paymentMethod: 'CASH',
      amount: 200,
      status: 'PENDING',
      cashierId: 'u-1',
      cashierName: 'كاشير 1',
      fulfilledOrderId: null,
      fulfilledOrderNumber: null,
      fulfilledOrderTotal: null,
      fulfilledAt: null,
    },
  ]),
  updatePosBookingStatus: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../../../services/offlineService', () => {
  const mockProducts = [
    {
      id: 'cake-1',
      name: 'تورتة شوكولاتة',
      barcode: '1001',
      sales_price: 400,
      stock: 10,
      cost: 200,
      category_id: 'cat-torte',
      is_active: true,
    },
    {
      id: 'sweet-1',
      name: 'بتي فور مشكل',
      barcode: '1002',
      sales_price: 150,
      stock: 20,
      cost: 80,
      category_id: 'cat-torte',
      is_active: true,
    },
  ];

  return {
    db: {
      products: {
        where: vi.fn().mockImplementation((field: string) => ({
          equals: vi.fn().mockImplementation((val: string) => ({
            first: vi.fn().mockResolvedValue(mockProducts.find((p) => (p as any)[field] === val)),
          })),
        })),
        filter: vi.fn().mockImplementation(() => ({
          first: vi.fn().mockResolvedValue(undefined),
        })),
        toArray: vi.fn().mockResolvedValue(mockProducts),
      },
      queuedOrders: {
        add: vi.fn().mockResolvedValue(1),
        toArray: vi.fn().mockResolvedValue([]),
      },
    },
    offlineService: {
      syncProductsLocally: vi.fn().mockResolvedValue(undefined),
      queueOrder: vi.fn().mockResolvedValue(undefined),
      processQueue: vi.fn().mockResolvedValue(undefined),
      adjustLocalProductStock: vi.fn().mockResolvedValue(undefined),
    },
    isValidUUID: vi.fn().mockReturnValue(true),
  };
});

vi.mock('../../../../supabaseClient', () => {
  const makeQueryChain = (rows: unknown) => {
    const chain: Record<string, any> = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      or: vi.fn(() => chain),
      in: vi.fn(() => chain),
      is: vi.fn(() => chain),
      like: vi.fn(() => chain),
      order: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      maybeSingle: vi.fn(() => Promise.resolve({ data: Array.isArray(rows) ? rows[0] || null : rows, error: null })),
      then: (resolve: (val: { data: unknown; error: null }) => void) =>
        Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return chain;
  };

  return {
    supabase: {
      from: vi.fn((table: string) => {
        if (table === 'pos_terminals') {
          return makeQueryChain([{ id: 'term-1', name: 'كاشير 1', cash_account_id: 'cash-acc', warehouse_id: 'wh-1' }]);
        }
        if (table === 'shifts') {
          return makeQueryChain({
            id: '11111111-1111-1111-1111-111111111111',
            user_id: 'user-1',
            organization_id: 'org-lenza',
            opening_balance: 500,
            pos_terminals: { id: 'term-1', name: 'كاشير 1' },
          });
        }
        if (table === 'profiles') {
          return makeQueryChain([
            { id: 'sup-1', full_name: 'أحمد المشرف', role: 'bakery_branch_supervisor' },
            { id: 'user-1', full_name: 'كاشير 1', role: 'bakery_cashier' },
          ]);
        }
        if (table === 'retail_promotions' || table === 'retail_coupons' || table === 'accounts') {
          return makeQueryChain([]);
        }
        return makeQueryChain({ account_mappings: { CASH: 'cash-acc', POS_SUPERVISOR_PIN: '4829' } });
      }),
      rpc: vi.fn().mockImplementation((fnName: string) => {
        if (fnName === 'complete_pos_sale_atomic') {
          return Promise.resolve({
            data: { success: true, order_id: 'ord-1', order_number: 'ORD-5001' },
            error: null,
          });
        }
        if (fnName === 'get_shift_summary') {
          return Promise.resolve({
            data: { expected_cash: 500, cash_sales: 0, cash_returns: 0, safe_drops: 0 },
            error: null,
          });
        }
        return Promise.resolve({ data: true, error: null });
      }),
    },
  };
});

import RetailPosScreen from './RetailPosScreen';
import CashDropModal from './CashDropModal';

describe('POS Discounts (5-35% + Approver), Delivery (20-100 EGP), and Multi-Item Bookings', () => {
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
    secureStorage.removeItem('tripro_shift_user-1');

    (useToast as any).mockReturnValue({ showToast: mockShowToast });
    (useAccounting as any).mockReturnValue({
      currentUser: { id: 'user-1', name: 'كاشير 1', role: 'bakery_cashier', organization_id: 'org-lenza' },
      organization: { id: 'org-lenza', name: 'حلواني لينزا', activity_type: 'bakery_confectionery' },
      settings: {
        currency: 'ج.م',
        enable_tax: false,
        vat_rate: 0,
        accountMappings: { CASH: 'cash-acc', POS_SUPERVISOR_PIN: '4829' },
      },
      menuCategories: [{ id: 'cat-torte', name: 'تورت وجاتوهات' }],
      warehouses: [{ id: 'wh-1', name: 'المعرض' }],
      refreshData: vi.fn(),
    });
  });

  it('applies 5%-35% discount excluding delivery fee, records approver, and sends delivery fee to checkout RPC', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByText('تورتة شوكولاتة')).toBeDefined();
    });

    // Add item worth 400 EGP
    fireEvent.click(screen.getByText('تورتة شوكولاتة'));

    // Open single delivery button -> verify popup list with all sorted values (20..200), test Cancel, then pick 25
    fireEvent.click(screen.getByRole('button', { name: /رسوم الدليفري/ }));
    const deliveryDialog = screen.getByRole('dialog', { name: 'قائمة رسوم الدليفري' });
    expect(deliveryDialog).toBeDefined();
    for (const fee of [20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 100, 120, 150, 200]) {
      expect(within(deliveryDialog).getByRole('button', { name: new RegExp(`دليفري ${fee}\\b`) })).toBeDefined();
    }
    expect(within(deliveryDialog).getByRole('button', { name: 'إلغاء رسم التوصيل' })).toBeDefined();
    fireEvent.click(within(deliveryDialog).getByRole('button', { name: 'إلغاء' }));
    expect(screen.queryByRole('dialog', { name: 'قائمة رسوم الدليفري' })).toBeNull();

    // Re-open delivery list and pick 25
    fireEvent.click(screen.getByRole('button', { name: /رسوم الدليفري/ }));
    const reopenedDeliveryDialog = screen.getByRole('dialog', { name: 'قائمة رسوم الدليفري' });
    fireEvent.click(within(reopenedDeliveryDialog).getByRole('button', { name: /دليفري 25\b/ }));

    // Open single discount button -> verify popup list of 5%..100% + Cancel, test Cancel, then pick 15%
    fireEvent.click(screen.getByRole('button', { name: /خصم نسبة/ }));
    const discountDialog = screen.getByRole('dialog', { name: 'قائمة نسب الخصم' });
    expect(discountDialog).toBeDefined();
    for (const pct of ['5%', '10%', '15%', '20%', '25%', '30%', '35%', '40%', '50%', '100%']) {
      expect(within(discountDialog).getByRole('button', { name: new RegExp(`خصم ${pct}$`) })).toBeDefined();
    }
    fireEvent.click(within(discountDialog).getByRole('button', { name: 'إلغاء' }));
    expect(screen.queryByRole('dialog', { name: 'قائمة نسب الخصم' })).toBeNull();

    // Re-open discount list and pick 15%
    fireEvent.click(screen.getByRole('button', { name: /خصم نسبة/ }));
    const reopenedDialog = screen.getByRole('dialog', { name: 'قائمة نسب الخصم' });
    fireEvent.click(within(reopenedDialog).getByRole('button', { name: /خصم 15%$/ }));

    // Discount Approver Modal opens -> choose أحمد المشرف, enter Supervisor PIN, and approve
    await waitFor(() => {
      expect(screen.getByText('تسجيل المسؤول عن الخصم (15%)')).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: 'أحمد المشرف' }));
    fireEvent.change(screen.getByPlaceholderText('أدخل رمز المشرف المعتمد...'), { target: { value: '4829' } });
    fireEvent.click(screen.getByRole('button', { name: 'اعتماد الخصم (15%)' }));

    // 400 - 15% (60) + 25 delivery = 365.00 EGP (discount did NOT include delivery!)
    await waitFor(() => {
      expect(screen.getByText('365.00 ج.م')).toBeDefined();
    });

    // Pay exact amount and complete sale
    fireEvent.click(screen.getByRole('button', { name: 'المبلغ بالضبط' }));
    fireEvent.click(screen.getByText('دفع وطباعة الفاتورة (F8)'));

    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith(
        'complete_pos_sale_atomic',
        expect.objectContaining({
          p_total_discount: 60,
          p_delivery_fee: 25,
          p_discount_percent: 15,
          p_discount_approved_by: 'أحمد المشرف',
          p_payment_amount: 365,
        })
      );
    });
  }, 15000);

  it('allows entering the 4-digit supervisor PIN via touch keypad when selecting a discount', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByText('تورتة شوكولاتة')).toBeDefined();
    });

    // Add item worth 400 EGP
    fireEvent.click(screen.getByText('تورتة شوكولاتة'));

    // Pick 10% discount
    fireEvent.click(screen.getByRole('button', { name: /خصم نسبة/ }));
    const discountDialog = screen.getByRole('dialog', { name: 'قائمة نسب الخصم' });
    fireEvent.click(within(discountDialog).getByRole('button', { name: /خصم 10%$/ }));

    await waitFor(() => {
      expect(screen.getByText('تسجيل المسؤول عن الخصم (10%)')).toBeDefined();
    });

    // Pick approver via touch button
    fireEvent.click(screen.getByRole('button', { name: 'أحمد المشرف' }));

    const keypad = screen.getByRole('group', { name: 'لوحة أرقام رمز المشرف' });
    // Tap wrong digit, backspace, tap full wrong PIN, check error & reset, then tap 4-8-2-9
    fireEvent.click(within(keypad).getByRole('button', { name: '1' }));
    fireEvent.click(within(keypad).getByRole('button', { name: '2' }));
    fireEvent.click(within(keypad).getByRole('button', { name: /حذف/ }));
    expect(screen.getByText('1/4')).toBeDefined();

    fireEvent.click(within(keypad).getByRole('button', { name: 'مسح' }));
    expect(screen.getByText('0/4')).toBeDefined();

    // Enter wrong 4-digit PIN via touch keypad
    for (const digit of ['1', '1', '1', '1']) {
      fireEvent.click(within(keypad).getByRole('button', { name: digit }));
    }
    expect(screen.getByText('4/4')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'اعتماد الخصم (10%)' }));
    expect(screen.getByText('رمز تصريح المشرف (PIN) غير صحيح')).toBeDefined();
    expect(screen.getByText('0/4')).toBeDefined();

    // Enter valid 4-digit PIN (4829) via touch keypad only
    for (const digit of ['4', '8', '2', '9']) {
      fireEvent.click(within(keypad).getByRole('button', { name: digit }));
    }
    expect(screen.getByText('4/4')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'اعتماد الخصم (10%)' }));

    // 400 - 10% (40) = 360.00 EGP
    await waitFor(() => {
      expect(screen.getByText('360.00 ج.م')).toBeDefined();
    });
  }, 15000);

  it('allows selecting multiple reserved items inside advance deposit booking modal', async () => {
    const onConfirm = vi.fn();
    render(
      <CashDropModal
        isOpen
        onClose={vi.fn()}
        onConfirm={onConfirm}
        currentDrawerTotal={1000}
        cashierName="كاشير 1"
        organizationId="org-lenza"
        initialPayoutType="ADVANCE_DEPOSIT_IN"
        catalogProducts={[
          { id: 'cake-1', name: 'تورتة شوكولاتة', barcode: '1001', sku: 'C1', category_id: 'cat-torte', sales_price: 400, stock: 5, cost: 200 },
          { id: 'sweet-1', name: 'بتي فور مشكل', barcode: '1002', sku: 'S1', category_id: 'cat-torte', sales_price: 150, stock: 10, cost: 80 },
        ]}
      />
    );

    const searchInput = screen.getByPlaceholderText('ابحث باسم الصنف أو الباركود لإضافته للحجز...');
    fireEvent.change(searchInput, { target: { value: 'تورتة' } });
    fireEvent.click(await screen.findByText('تورتة شوكولاتة'));

    fireEvent.change(searchInput, { target: { value: 'بتي' } });
    fireEvent.click(await screen.findByText('بتي فور مشكل'));

    expect(screen.getByText(/2 صنف • الإجمالي التقديري: 550\.00 ج\.م/)).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText('الاسم ثلاثي'), { target: { value: 'أحمد حسن' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '200' } });
    fireEvent.click(screen.getByText('تأكيد وطباعة الإيصال'));

    expect(onConfirm).toHaveBeenCalledWith(
      200,
      expect.stringContaining('أحمد حسن'),
      'أحمد حسن',
      'ADVANCE_DEPOSIT_IN',
      undefined,
      undefined,
      expect.objectContaining({
        reservedItems: expect.arrayContaining([
          expect.objectContaining({ productId: 'cake-1', productName: 'تورتة شوكولاتة', quantity: 1 }),
          expect.objectContaining({ productId: 'sweet-1', productName: 'بتي فور مشكل', quantity: 1 }),
        ]),
      }),
      expect.anything()
    );
  });

  it('auto-populates all reserved items into POS cart when fulfilling a multi-item booking', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByText('تورتة شوكولاتة')).toBeDefined();
    });

    fireEvent.click(screen.getByText('الحجوزات'));

    await waitFor(() => {
      expect(screen.getByText('سارة محمد')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: 'تنفيذ' }));

    await waitFor(() => {
      expect(screen.getByText('تعدد طرق وقنوات الدفع (Split Payment)')).toBeDefined();
      // 400 + (2 * 150) + 50 delivery = 750.00 total, with 200 deposit pre-applied
      expect(screen.getAllByText(/750\.00/).length).toBeGreaterThanOrEqual(2);
    });
  }, 15000);

  it('auto-maps مصروف الدليفري account to DELIVERY_EXPENSE in deriveAccountMappings', () => {
    const res = deriveAccountMappings(
      [
        { id: 'acc-cash', code: '1231', name: 'الخزينة الرئيسية', isGroup: false },
        { id: 'acc-deliv', code: '5209', name: 'مصروف الدليفري', isGroup: false },
      ],
      {}
    );
    expect(res.mappings.DELIVERY_EXPENSE).toBe('acc-deliv');
  });

  it('transfers from advance deposit modal to POS item buttons to pick reserved items without typing, preserves form state, and submits them', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByText('تورتة شوكولاتة')).toBeDefined();
    });

    // Open Cash Drop / Deposit modal and choose "استلام عربون حجز"
    fireEvent.click(screen.getByRole('button', { name: /الدرج والعربون/ }));
    fireEvent.click(await screen.findByRole('button', { name: /استلام عربون حجز/ }));

    // Fill customer name & deposit amount before picking items from POS buttons
    fireEvent.change(screen.getByPlaceholderText('الاسم ثلاثي'), { target: { value: 'محمود علي' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '250' } });

    // Click "اختيار من أزرار الكاشير (بدون كتابة)" to jump to POS catalog buttons
    fireEvent.click(screen.getByRole('button', { name: /اختيار من أزرار الكاشير/ }));

    // Modal should hide and POS booking-picker banner + item buttons should be active
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'شريط اختيار الأصناف المحجوزة' })).toBeDefined();
    });
    expect(screen.queryByPlaceholderText('الاسم ثلاثي')).toBeNull();

    // Pick items directly by tapping POS catalog buttons (2x chocolate cake, 1x petit four)
    const catalogSection = screen.getByRole('region', { name: 'كتالوج الأصناف والتصنيفات' });
    fireEvent.click(within(catalogSection).getByText('تورتة شوكولاتة'));
    fireEvent.click(within(catalogSection).getByText('تورتة شوكولاتة'));
    fireEvent.click(within(catalogSection).getByText('بتي فور مشكل'));

    // Verify badges and estimated total (2*400 + 150 = 950.00)
    expect(within(catalogSection).getByText('✓ × 2')).toBeDefined();
    expect(within(catalogSection).getByText('✓ × 1')).toBeDefined();
    expect(screen.getAllByText(/950\.00/).length).toBeGreaterThanOrEqual(1);

    // Confirm and return to advance deposit modal
    fireEvent.click(screen.getByRole('button', { name: /تأكيد الأصناف والعودة للعربون/ }));

    // Modal returns with customer name, deposit amount, and picked reserved items preserved
    await waitFor(() => {
      expect((screen.getByPlaceholderText('الاسم ثلاثي') as HTMLInputElement).value).toBe('محمود علي');
    });
    expect((screen.getByPlaceholderText('0.00') as HTMLInputElement).value).toBe('250');
    expect(screen.getByText(/2 صنف • الإجمالي التقديري: 950\.00 ج\.م/)).toBeDefined();

    // Submit and verify RPC receives the picked reserved items
    fireEvent.click(screen.getByText('تأكيد وطباعة الإيصال'));

    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith(
        'record_pos_drawer_transaction',
        expect.objectContaining({
          p_transaction_type: 'ADVANCE_DEPOSIT_IN',
          p_amount: 250,
          p_custodian_name: 'محمود علي',
          p_reserved_items: expect.arrayContaining([
            expect.objectContaining({ productId: 'cake-1', productName: 'تورتة شوكولاتة', quantity: 2 }),
            expect.objectContaining({ productId: 'sweet-1', productName: 'بتي فور مشكل', quantity: 1 }),
          ]),
        })
      );
    });
  }, 15000);

  it('supports standalone embedded POS button catalog inside CashDropModal when onStartPosPicking is omitted', async () => {
    const onConfirm = vi.fn();
    render(
      <CashDropModal
        isOpen
        onClose={vi.fn()}
        onConfirm={onConfirm}
        currentDrawerTotal={1000}
        cashierName="كاشير 1"
        organizationId="org-lenza"
        initialPayoutType="ADVANCE_DEPOSIT_IN"
        categories={[{ id: 'cat-torte', name: 'تورت وجاتوهات' }]}
        catalogProducts={[
          { id: 'cake-1', name: 'تورتة شوكولاتة', barcode: '1001', sku: 'C1', category_id: 'cat-torte', sales_price: 400, stock: 5, cost: 200 },
        ]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /اختيار من أزرار الكاشير/ }));
    const catalogDialog = screen.getByRole('dialog', { name: 'اختيار الأصناف المحجوزة من أزرار الكاشير' });
    fireEvent.click(within(catalogDialog).getByText('تورتة شوكولاتة'));
    fireEvent.click(within(catalogDialog).getByRole('button', { name: /تم — العودة للعربون/ }));

    expect(screen.getByText(/1 صنف • الإجمالي التقديري: 400\.00 ج\.م/)).toBeDefined();
  });

  it('allows selecting a delivery fee inside advance deposit booking modal and passes it on submit', async () => {
    const onConfirm = vi.fn();
    render(
      <CashDropModal
        isOpen
        onClose={vi.fn()}
        onConfirm={onConfirm}
        currentDrawerTotal={1000}
        cashierName="كاشير 1"
        organizationId="org-lenza"
        initialPayoutType="ADVANCE_DEPOSIT_IN"
        catalogProducts={[
          { id: 'cake-1', name: 'تورتة شوكولاتة', barcode: '1001', sku: 'C1', category_id: 'cat-torte', sales_price: 400, stock: 5, cost: 200 },
        ]}
      />
    );

    const searchInput = screen.getByPlaceholderText('ابحث باسم الصنف أو الباركود لإضافته للحجز...');
    fireEvent.change(searchInput, { target: { value: 'تورتة' } });
    fireEvent.click(await screen.findByText('تورتة شوكولاتة'));

    fireEvent.click(screen.getByRole('button', { name: /إضافة رسوم دليفري للحجز/ }));
    const deliveryPicker = screen.getByRole('dialog', { name: 'قائمة رسوم دليفري الحجز' });
    fireEvent.click(within(deliveryPicker).getByRole('button', { name: /دليفري 50/ }));

    expect(screen.getByText(/1 صنف \+ دليفري 50 • الإجمالي التقديري: 450\.00 ج\.م/)).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText('الاسم ثلاثي'), { target: { value: 'هدى كمال' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '200' } });
    fireEvent.click(screen.getByText('تأكيد وطباعة الإيصال'));

    expect(onConfirm).toHaveBeenCalledWith(
      200,
      expect.stringContaining('دليفري: +50.00'),
      'هدى كمال',
      'ADVANCE_DEPOSIT_IN',
      undefined,
      undefined,
      expect.objectContaining({
        deliveryFee: 50,
      }),
      expect.anything()
    );
  });
});
