import React from 'react';
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import RetailPosScreen from './RetailPosScreen';
import { buildRetailPosReceiptHtml } from './RetailPosPrintReceipt';
import { supabase } from '../../../../supabaseClient';
import { useAccounting } from '../../../../context/AccountingContext';
import { useToast } from '../../../../context/ToastContext';
import { db, offlineService } from '../../../../services/offlineService';
import { secureStorage } from '../../../../utils/securityMiddleware';

// 1. Mocking Contexts
vi.mock('../../../../context/AccountingContext', () => ({
  useAccounting: vi.fn(),
}));

vi.mock('../../../../context/ToastContext', () => ({
  useToast: vi.fn(),
}));

// 2. Mocking Dexie IndexedDB products & offlineService
vi.mock('../../../../services/offlineService', () => {
  const mockProducts = [
    { id: 'prod-1', name: 'جنية جبنة كيري', barcode: '12345', sales_price: 100, stock: 10, cost: 60 },
    { id: 'prod-2', name: 'لبن جهينة كامل الدسم', barcode: '67890', sales_price: 200, stock: 5, cost: 120 },
    { id: 'prod-3', name: 'شاي العروسة 250جم', barcode: '112233', sales_price: 50, offer_price: 40, offer_start_date: '2020-01-01', offer_end_date: '2099-12-31', stock: 20, cost: 30 },
  ];

  const dbMock = {
    products: {
      where: vi.fn().mockImplementation((field) => ({
        equals: vi.fn().mockImplementation((val) => ({
          first: vi.fn().mockImplementation(() => {
            return Promise.resolve(mockProducts.find(p => (p as any)[field] === val));
          }),
        })),
      })),
      filter: vi.fn().mockImplementation((cb) => ({
        first: vi.fn().mockImplementation(() => {
          return Promise.resolve(mockProducts.find(cb));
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

// 3. Mocking Supabase Client
vi.mock('../../../../supabaseClient', () => {
  const mockTerminalsChain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    insert: vi.fn().mockReturnThis(),
    single: vi.fn().mockReturnThis(),
    then: vi.fn((onfulfilled) => {
      return Promise.resolve({
        data: [{ id: 'term-123', name: 'الكاشير الرئيسي 1', cash_account_id: 'cash-acc', warehouse_id: 'wh-123' }],
        error: null,
      }).then(onfulfilled);
    }),
  };

  const mockShiftsChain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    single: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockReturnThis(),
    then: vi.fn((onfulfilled) => {
      return Promise.resolve({
        data: {
          id: 'shift-123',
          user_id: 'user-123',
          organization_id: 'org-123',
          opening_balance: 1000,
          pos_terminals: { id: 'term-123', name: 'الكاشير الرئيسي 1' },
        },
        error: null,
      }).then(onfulfilled);
    }),
  };

  const mockCustomersChain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    then: vi.fn((onfulfilled) => {
      return Promise.resolve({
        data: [{ id: 'cust-123', name: 'أحمد علي', phone: '01012345678' }],
        error: null,
      }).then(onfulfilled);
    }),
  };

  return {
    supabase: {
      from: vi.fn((table) => {
        if (table === 'pos_terminals') return mockTerminalsChain;
        if (table === 'shifts') return mockShiftsChain;
        if (table === 'customers') return mockCustomersChain;
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          update: vi.fn().mockReturnThis(),
          single: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockReturnThis(),
          then: vi.fn((onfulfilled) => Promise.resolve({ data: { account_mappings: { CASH: 'cash-acc' } }, error: null }).then(onfulfilled)),
        };
      }),
      rpc: vi.fn().mockImplementation((fnName) => {
        if (fnName === 'create_restaurant_order') return Promise.resolve({ data: 'order-123', error: null });
        return Promise.resolve({ data: true, error: null });
      }),
    },
  };
});

describe('🛒 RetailPosScreen Integration Tests', () => {
  const mockShowToast = vi.fn();
  const mockRefreshData = vi.fn();
  
  // Mock window.print to prevent triggering browser print UI during tests
  const originalPrint = window.print;
  beforeAll(() => {
    window.print = vi.fn();
  });
  afterAll(() => {
    window.print = originalPrint;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    secureStorage.removeItem('tripro_shift_user-123');

    // Pre-populate secureStorage with an active shift to bypass cashier shift opening modal
    secureStorage.setItem(
      'tripro_shift_user-123',
      {
        id: 'shift-123',
        user_id: 'user-123',
        organization_id: 'org-123',
        opening_balance: 1000,
        pos_terminals: { id: 'term-123', name: 'الكاشير الرئيسي 1' },
      }
    );

    (useToast as any).mockReturnValue({
      showToast: mockShowToast,
    });

    (useAccounting as any).mockReturnValue({
      currentUser: { id: 'user-123', name: 'صلاح الكاشير', organization_id: 'org-123' },
      organization: { id: 'org-123', name: 'شركة التجزئة العالمية' },
      settings: { currency: 'ج.م', enable_tax: true, vat_rate: 0.14 },
      refreshData: mockRefreshData,
    });

    // Default RPC mock returns success values
    (supabase.rpc as any).mockImplementation((funcName: string) => {
      if (funcName === 'create_restaurant_order') {
        return Promise.resolve({ data: 'order-123', error: null });
      }
      if (funcName === 'complete_restaurant_order') {
        return Promise.resolve({ data: true, error: null });
      }
      if (funcName === 'get_shift_summary') {
        return Promise.resolve({
          data: {
            opening_balance: 1000,
            total_sales: 500,
            cash_sales: 500,
            card_sales: 0,
            cash_returns: 0,
            cash_drops: 0,
            safe_drops: 0,
            paid_ins: 0,
            paid_outs: 0,
            cash_deposits_in: 0,
            cash_deposits_refund: 0,
            expected_cash: 1500,
            order_count: 5,
          },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });
  });

  it('يجب تحميل شاشة المبيعات مباشرة وتفعيل منفذ البيع والوردية الافتتاحية للمستخدم', async () => {
    render(<RetailPosScreen />);

    // يجب تحميل اسم الكاشير من بيانات الوردية النشطة
    await waitFor(() => {
      expect(screen.getByText('الكاشير الرئيسي 1')).toBeDefined();
    });

    // تأكيد عرض حقل البحث ورأس الصفحة
    expect(screen.getByPlaceholderText('بحث سريع بالاسم...')).toBeDefined();
  });

  it('يجب معالجة إدخال الباركود وحساب المجموع الفرعي وضريبة القيمة المضافة 14% والإجمالي بشكل صحيح', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText('بحث سريع بالاسم...')).toBeDefined();
    });

    // محاكاة إدخال باركود لـ "جبنة كيري" (باركود: 12345) والضغط على Enter
    const barcodeInput = screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...');
    fireEvent.change(barcodeInput, { target: { value: '12345' } });
    fireEvent.submit(barcodeInput);

    // الانتظار للتأكد من إضافة الصنف في السلة وحساب الإجماليات
    // السعر الأساسي للجبنة: 100 ج.م
    // الضريبة: 14% = 14 ج.م
    // الإجمالي: 114 ج.م
    await waitFor(() => {
      expect(screen.getByText('جنية جبنة كيري')).toBeDefined();
      expect(screen.getByText('100.00 ج.م')).toBeDefined(); // المجموع الفرعي
      expect(screen.getByText('14.00 ج.م')).toBeDefined();  // الضريبة
      expect(screen.getByText('114.00 ج.م')).toBeDefined(); // الإجمالي
    });
  });

  it('يجب ربط العميل بسلة التسوق بنجاح وعرض اسمه', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText('ابحث عن العميل بالاسم أو رقم الهاتف...')).toBeDefined();
    });

    // كتابة اسم العميل للبحث عنه
    const customerInput = screen.getByPlaceholderText('ابحث عن العميل بالاسم أو رقم الهاتف...');
    fireEvent.change(customerInput, { target: { value: 'أحمد' } });

    // يجب البحث وعرض نتيجة البحث وتحديد العميل
    await waitFor(() => {
      expect(screen.getByText('أحمد علي')).toBeDefined();
    });

    // اختيار العميل من القائمة
    const customerRow = screen.getByText('أحمد علي');
    fireEvent.click(customerRow);

    // التحقق من ربط العميل وعرض اسمه كعميل محدد للطلب
    await waitFor(() => {
      expect(screen.getByText('أحمد علي')).toBeDefined();
    });
  });

  it('يجب منع الدفع إذا كانت سلة المبيعات فارغة وإظهار تنبيه مناسب', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByText('دفع وطباعة الفاتورة (F8)')).toBeDefined();
    });

    // الضغط على F8 لإتمام الدفع
    fireEvent.keyDown(window, { key: 'F8', code: 'F8' });

    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith('سلة التسوق فارغة!', 'error');
    });
  });

  it('يجب منع إتمام الدفع إذا كان المبلغ المدفوع نقدًا أقل من قيمة المشتريات المحددة', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...')).toBeDefined();
    });

    // 1. إضافة صنف إلى السلة بقيمة 114 ج.م (شامل الضريبة)
    const barcodeInput = screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...');
    fireEvent.change(barcodeInput, { target: { value: '12345' } });
    fireEvent.submit(barcodeInput);

    await waitFor(() => {
      expect(screen.getByText('جنية جبنة كيري')).toBeDefined();
    });

    // 2. إدخال مبلغ مدفوع نقدًا (مثلاً 50 ج.م وهو أقل من الإجمالي 114 ج.م)
    const paidInput = screen.getByPlaceholderText('0.00 ج.م');
    fireEvent.change(paidInput, { target: { value: '50' } });

    // 3. الضغط على F8 لإتمام الدفع
    fireEvent.keyDown(window, { key: 'F8', code: 'F8' });

    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith('المبلغ المدفوع أقل من إجمالي الفاتورة', 'error');
    });
  });

  it('يجب إتمام الدفع بنجاح وتحديث قاعدة البيانات (Supabase) بعد دفع المبلغ بالكامل', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...')).toBeDefined();
    });

    // 1. إضافة صنف للسلة
    const barcodeInput = screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...');
    fireEvent.change(barcodeInput, { target: { value: '12345' } });
    fireEvent.submit(barcodeInput);

    await waitFor(() => {
      expect(screen.getByText('جنية جبنة كيري')).toBeDefined();
    });

    // 2. إدخال مبلغ دفع كافٍ (مثلاً 120 ج.م)
    const paidInput = screen.getByPlaceholderText('0.00 ج.م');
    fireEvent.change(paidInput, { target: { value: '120' } });

    // 3. النقر على زر الدفع
    const payButton = screen.getByText('دفع وطباعة الفاتورة (F8)');
    fireEvent.click(payButton);

    // 4. التحقق من تنفيذ المعاملة وحفظها
    // المتبقي (المردود) = 120 - 114 = 6.00 ج.م
    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith('create_restaurant_order', expect.any(Object));
      expect(supabase.rpc).toHaveBeenCalledWith('complete_restaurant_order', expect.any(Object));
      expect(mockShowToast).toHaveBeenCalledWith('تم إتمام العملية بنجاح. المتبقي للعميل: 6.00 ج.م', 'success');
      // التحقق من تصفير سلة المشتريات والمبالغ
      expect(screen.getAllByText('0.00 ج.م').length).toBeGreaterThan(0);
    });
  });

  it('يجب تطبيق سعر العرض من كارت الصنف تلقائياً على الكاشير مع إظهار شارة العرض', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...')).toBeDefined();
    });

    // مسح باركود المنتج الذي عليه عرض (112233)
    // السعر الأساسي: 50 ج.م، سعر العرض: 40 ج.م
    // المجموع الفرعي: 40 ج.م، الضريبة 14%: 5.60 ج.م، الإجمالي: 45.60 ج.م
    const barcodeInput = screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...');
    fireEvent.change(barcodeInput, { target: { value: '112233' } });
    fireEvent.submit(barcodeInput);

    await waitFor(() => {
      expect(screen.getByText('شاي العروسة 250جم')).toBeDefined();
      expect(screen.getByText('🔥 عرض خاص')).toBeDefined();
      expect(screen.getByText('40.00 ج.م')).toBeDefined(); // المجموع الفرعي المحسوب بسعر العرض
      expect(screen.getByText('5.60 ج.م')).toBeDefined();  // الضريبة
      expect(screen.getByText('45.60 ج.م')).toBeDefined(); // الإجمالي
    });
  });

  it('يجب إظهار شارة رصيد الدرج وفتح نافذة إغلاق الوردية مع تفاصيل النقدية والمرتجعات', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      // شارة رصيد الدرج تظهر في شريط الهيدر مع الرصيد الافتتاحي (1000)
      expect(screen.getByText(/الدرج:/)).toBeDefined();
    });

    // النقر على زر إغلاق الوردية
    const closeShiftButton = screen.getByText('إغلاق');
    fireEvent.click(closeShiftButton);

    await waitFor(() => {
      // التحقق من ظهور نافذة إغلاق الوردية ومطابقة النقدية
      expect(screen.getByText(/إغلاق الوردية وجرد النقدية/)).toBeDefined();
      expect(screen.getByText(/رصيد افتتاحي/)).toBeDefined();
      expect(screen.getByText(/مبيعات كاش/)).toBeDefined();
      expect(screen.getByText(/مرتجعات مبيعات/)).toBeDefined();
      expect(screen.getByText(/توريدات للخزينة/)).toBeDefined();
      expect(screen.getByText(/صافي النقدية المفترض بالدرج:/)).toBeDefined();
    });
  });

  it('يجب ضبط قواعد الطباعة الحرارية بمقاس 80mm 297mm ومحاذاتها لليسار لمنع خروج الفاتورة بيضاء', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(document.querySelector('.pos-shell')).not.toBeNull();
    });

    const styleTags = Array.from(document.querySelectorAll('.pos-shell > style'));
    const printCss = styleTags.map(el => el.textContent || '').join('\n');

    expect(printCss).toContain('size: 80mm 297mm;');
    expect(printCss).not.toContain('size: 80mm auto;');
    expect(printCss).toContain('direction: ltr !important;');
    expect(printCss).toContain('margin-left: 0 !important;');
    expect(printCss).toContain('max-width: 70mm !important;');
  });

  it('يجب منع مسح الوردية الأونلاين محلياً إذا انقطع الإنترنت أثناء محاولة إغلاقها', async () => {
    const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');

    try {
      render(<RetailPosScreen />);

      await waitFor(() => {
        expect(screen.getByText('إغلاق')).toBeDefined();
      });

      fireEvent.click(screen.getByText('إغلاق'));

      await waitFor(() => {
        expect(screen.getByText('إغلاق الوردية وترحيل القيد')).toBeDefined();
      });

      // محاكاة انقطاع الإنترنت قبل تأكيد إغلاق الوردية
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });

      fireEvent.click(screen.getByText('إغلاق الوردية وترحيل القيد'));

      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(
          'تعذر إغلاق الوردية وترحيل المبيعات لانقطاع الإنترنت؛ تظل الوردية مفتوحة حتى عودة الاتصال.',
          'error'
        );
      });

      expect(supabase.rpc).not.toHaveBeenCalledWith('close_shift', expect.anything());
      expect(secureStorage.getItem('tripro_shift_user-123')).not.toBeNull();
    } finally {
      if (originalOnLineDescriptor) {
        Object.defineProperty(Navigator.prototype, 'onLine', originalOnLineDescriptor);
      }
      delete (navigator as unknown as { onLine?: boolean }).onLine;
    }
  });

  it('يبني مستند HTML معزول للفاتورة الحرارية ويمرره لـ silentPrint في نسخة سطح المكتب لمنع الطباعة البيضاء', async () => {
    const html = buildRetailPosReceiptHtml({
      receiptOrder: {
        orderNumber: 'ORD-9991',
        date: '2026-12-27',
        time: '14:30',
        customerName: 'عميل <اختبار>',
        items: [{ name: 'تورتة شوكولاتة', quantity: 1, price: 250, unit: 'قطعة' }],
        subtotal: 250,
        tax: 0,
        total: 250,
        amountPaid: 300,
        change: 50,
      },
      organization: { name: 'حلواني لينزا' },
      currentUser: { full_name: 'كاشير 1' },
      selectedTerminal: { name: 'كاشير 1' },
      currencySymbol: 'ج.م',
      vatRate: 0.14,
    });

    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('width: 72mm;');
    expect(html).toContain('direction: ltr;');
    expect(html).toContain('direction: rtl;');
    expect(html).toContain('ORD-9991');
    expect(html).toContain('تورتة شوكولاتة');
    expect(html).toContain('عميل &lt;اختبار&gt;');
    expect(html).toContain('<svg');

    const silentPrintMock = vi.fn().mockResolvedValue({ success: true });
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      isDesktop: true,
      silentPrint: silentPrintMock,
    };

    try {
      render(<RetailPosScreen />);

      await waitFor(() => {
        expect(screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...')).toBeDefined();
      });

      const barcodeInput = screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...');
      fireEvent.change(barcodeInput, { target: { value: '12345' } });
      fireEvent.submit(barcodeInput);

      await waitFor(() => {
        expect(screen.getByText('جنية جبنة كيري')).toBeDefined();
      });

      const paidInput = screen.getByPlaceholderText('0.00 ج.م');
      fireEvent.change(paidInput, { target: { value: '120' } });

      fireEvent.click(screen.getByText('دفع وطباعة الفاتورة (F8)'));

      await waitFor(() => {
        expect(silentPrintMock).toHaveBeenCalledWith(
          expect.objectContaining({
            html: expect.stringContaining('جنية جبنة كيري'),
          })
        );
      });
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    }
  });

  it('يسمح للكاشير بحذف الصنف من السلة مباشرة بدون طلب تصريح المشرف', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...')).toBeDefined();
    });

    const barcodeInput = screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...');
    fireEvent.change(barcodeInput, { target: { value: '12345' } });
    fireEvent.submit(barcodeInput);

    await waitFor(() => {
      expect(screen.getByText('جنية جبنة كيري')).toBeDefined();
    });

    const deleteButtons = screen.getAllByTitle('حذف الصنف من السلة');
    fireEvent.click(deleteButtons[0]);

    await waitFor(() => {
      expect(screen.queryByText('جنية جبنة كيري')).toBeNull();
      expect(screen.queryByText('تصريح المشرف (Supervisor PIN)')).toBeNull();
    });
  });

  it('يسمح للكاشير بفتح شاشة المرتجع مباشرة بدون طلب كارت أو رمز المشرف', async () => {
    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByText('مرتجع (F3)')).toBeDefined();
    });

    fireEvent.click(screen.getByText('مرتجع (F3)'));

    await waitFor(() => {
      expect(screen.queryByText('تصريح المشرف (Supervisor PIN)')).toBeNull();
      expect(screen.getByText('مرتجع مبيعات الكاشير (POS Returns)')).toBeDefined();
    });
  });

  it('لا يفعل الضريبة تلقائياً إذا كانت الإعدادات فارغة ولم تُحمّل بعد', async () => {
    (useAccounting as any).mockReturnValue({
      currentUser: { id: 'user-1', name: 'صلاح الكاشير', organization_id: 'org-123' },
      organization: { id: 'org-123', name: 'حلواني لينزا' },
      settings: {},
      refreshData: mockRefreshData,
    });

    render(<RetailPosScreen />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...')).toBeDefined();
    });

    const barcodeInput = screen.getByPlaceholderText('امسح باركود المنتج هنا مباشرة...');
    fireEvent.change(barcodeInput, { target: { value: '12345' } });
    fireEvent.submit(barcodeInput);

    await waitFor(() => {
      expect(screen.getByText('جنية جبنة كيري')).toBeDefined();
      expect(screen.getByText('الضريبة (معطلة)')).toBeDefined();
      expect(screen.getAllByText('100.00 ج.م').length).toBeGreaterThanOrEqual(2);
    });
  });
});

