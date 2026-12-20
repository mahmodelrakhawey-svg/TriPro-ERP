import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GoodsReceiptManager from '../../modules/inventory/GoodsReceiptManager';
import PurchaseInvoiceForm from '../../modules/purchases/PurchaseInvoiceForm';
import {
  buildPurchaseInvoiceFromGrn,
  GrnHeaderRecord,
  GrnItemRecord,
} from '../../modules/purchases/utils/grnToInvoiceHelpers';
import {
  TEST_ORG_ID,
  TEST_SUPPLIER_ID,
  TEST_USER_ID,
  TEST_WAREHOUSE_ID,
} from '../helpers/factories';
import { createSupabaseChain } from '../helpers/mockSupabase';

const mockNavigate = vi.fn();
const mockShowToast = vi.fn();
const mockSupabaseFrom = vi.fn();
const mockSupabaseRpc = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../../supabaseClient', () => ({
  supabase: {
    from: (...args: any[]) => mockSupabaseFrom(...args),
    rpc: (...args: any[]) => mockSupabaseRpc(...args),
  },
}));

const mockAccountingState = {
  products: [
    {
      id: 'prod-1',
      name: 'دقيق فاخر',
      sku: 'SKU-001',
      barcode: '111222333',
      purchase_price: 100,
      unit: 'كجم',
      base_uom_id: 'uom-kg',
      purchase_uom_id: 'uom-bag',
      tax_rate_override: 14,
    },
    {
      id: 'prod-2',
      name: 'سكر تالف',
      sku: 'SKU-002',
      barcode: '444555666',
      purchase_price: 50,
      unit: 'كجم',
      base_uom_id: 'uom-kg',
    },
  ],
  warehouses: [{ id: TEST_WAREHOUSE_ID, name: 'المخزن الرئيسي', is_primary: true }],
  suppliers: [{ id: TEST_SUPPLIER_ID, name: 'شركة المطاحن الكبرى' }],
  approvePurchaseInvoice: vi.fn(),
  unpostPurchaseInvoice: vi.fn(),
  deletePurchaseInvoice: vi.fn(),
  recalculateStock: vi.fn(),
  settings: { currency: 'ج.م', vatRate: 14, enableTax: true, defaultWarehouseId: TEST_WAREHOUSE_ID },
  can: ((_mod: string, _act: string) => true) as (mod: string, act: string) => boolean,
  currentUser: { id: TEST_USER_ID, role: 'admin', organization_id: TEST_ORG_ID },
  addDemoPurchaseInvoice: vi.fn(),
  accounts: [{ id: 'acc-cash', code: '1231', name: 'الخزينة الرئيسية', is_group: false }],
  currentSelectedOrgId: TEST_ORG_ID,
  addProduct: vi.fn(),
  updateProduct: vi.fn(),
  categories: [],
  getSystemAccount: vi.fn(),
  refreshData: vi.fn(),
};

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => mockAccountingState,
}));

vi.mock('../../context/ToastContext', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

vi.mock('../../services/uomService', () => ({
  fetchUoms: vi.fn().mockResolvedValue([
    { id: 'uom-kg', name: 'كجم', category_id: 'cat-weight', ratio: 1, is_base: true },
    { id: 'uom-bag', name: 'شيكارة', category_id: 'cat-weight', ratio: 5, is_base: false },
    { id: 'uom-carton', name: 'كرتونة', category_id: 'cat-weight', ratio: 12, is_base: false },
  ]),
}));

vi.mock('../../services/sequenceService', () => ({
  getNextDocumentNumber: vi.fn().mockResolvedValue('PUR-000500'),
}));

vi.mock('../../services/tenantContext', () => ({
  getActiveOrgIdSync: () => TEST_ORG_ID,
  resolveActiveOrgId: async () => TEST_ORG_ID,
}));

const sampleGrn: GrnHeaderRecord = {
  id: 'grn-100',
  grn_number: 'GRN-2026-1001',
  purchase_order_id: 'po-777',
  vendor_id: TEST_SUPPLIER_ID,
  warehouse_id: TEST_WAREHOUSE_ID,
  vendor_invoice_number: 'SUP-INV-99',
  receipt_date: '2026-12-15',
  status: 'APPROVED',
  notes: 'استلام كامل سليم',
};

const sampleGrnItems: GrnItemRecord[] = [
  {
    id: 'gi-1',
    grn_id: 'grn-100',
    product_id: 'prod-1',
    uom_id: 'uom-bag',
    ordered_quantity: 12,
    received_quantity: 10,
    rejected_quantity: 2,
    unit_cost: 120,
    batch_number: 'BATCH-88',
    expiry_date: '2027-06-30',
  },
  {
    id: 'gi-2',
    grn_id: 'grn-100',
    product_id: 'prod-2',
    uom_id: 'uom-kg',
    ordered_quantity: 5,
    received_quantity: 0, // مرفوض كلياً — لا يجب إدراجه في الفاتورة
    rejected_quantity: 5,
    unit_cost: 50,
  },
];

describe('📦 GRN to Purchase Invoice Conversion (تحويل إذن الاستلام إلى فاتورة شراء)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();

    mockSupabaseRpc.mockImplementation(() =>
      createSupabaseChain<any>({ data: [], error: null }, { data: null, error: null })
    );
    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'goods_receipt_notes') {
        return createSupabaseChain<any>(
          { data: [sampleGrn], error: null },
          { data: sampleGrn, error: null }
        );
      }
      if (table === 'goods_receipt_items') {
        return createSupabaseChain<any>(
          { data: sampleGrnItems, error: null },
          { data: sampleGrnItems[0], error: null }
        );
      }
      if (table === 'purchase_invoices') {
        return createSupabaseChain<any>(
          { data: [], error: null },
          { data: null, error: null }
        );
      }
      return createSupabaseChain<any>({ data: [], error: null }, { data: null, error: null });
    });
  });

  it('يحول بيانات إذن الاستلام وبنوده المقبولة فقط إلى حمولة فاتورة مشتريات بدقة', () => {
    const result = buildPurchaseInvoiceFromGrn(
      sampleGrn,
      sampleGrnItems,
      mockAccountingState.products as any,
      { currency: 'ج.م', enableTax: true, vatRate: 14 },
      '2026-12-18'
    );

    expect(result.grnId).toBe('grn-100');
    expect(result.grnNumber).toBe('GRN-2026-1001');
    expect(result.purchaseOrderId).toBe('po-777');
    expect(result.formData.supplierId).toBe(TEST_SUPPLIER_ID);
    expect(result.formData.warehouseId).toBe(TEST_WAREHOUSE_ID);
    expect(result.formData.invoiceNumber).toBe('SUP-INV-99');
    expect(result.formData.status).toBe('draft');
    expect(result.formData.notes).toContain('GRN-2026-1001');

    // تم استبعاد الصنف ذي الكمية المستلمة 0 (المرفوض كلياً)
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      productId: 'prod-1',
      productName: 'دقيق فاخر',
      quantity: 10,
      unitPrice: 120,
      uomId: 'uom-bag',
      total: 1200,
      taxRate: 14,
      batchNumber: 'BATCH-88',
      expiryDate: '2027-06-30',
    });
  });

  it('يعرض زر تحويل لفاتورة شراء في شاشة أذون الاستلام وينقل المستخدم لفاتورة الشراء بمعرف الإذن', async () => {
    const { getByText } = render(
      <MemoryRouter>
        <GoodsReceiptManager />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(getByText('GRN-2026-1001')).toBeTruthy();
      expect(getByText('تحويل لفاتورة شراء')).toBeTruthy();
    });

    fireEvent.click(getByText('تحويل لفاتورة شراء'));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/purchase-invoice', {
        state: { fromGrnId: 'grn-100' },
      });
    });
  });

  it('يفتح شاشة فاتورة الشراء ببيانات إذن الاستلام تلقائياً عند التوجيه عبر fromGrnId', async () => {
    const { getByText, getByDisplayValue, getAllByText } = render(
      <MemoryRouter
        initialEntries={[
          { pathname: '/purchase-invoice', state: { fromGrnId: 'grn-100' } },
        ]}
      >
        <PurchaseInvoiceForm />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(getByText(/فاتورة مرتبطة بإذن استلام مخزني \(GRN\):/)).toBeTruthy();
      expect(getByDisplayValue('SUP-INV-99')).toBeTruthy();
      expect(getByText('دقيق فاخر')).toBeTruthy();
    });

    // 10 * 120 = 1200 + 14% ضريبة (168) = 1368
    const fmt = (n: number) =>
      n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    expect(getAllByText(new RegExp(fmt(1368))).length).toBeGreaterThan(0);
  });

  it('يتيح استيراد إذن استلام معتمد مباشرة من داخل شاشة فاتورة المشتريات عبر زر الاستيراد', async () => {
    const { getByText } = render(
      <MemoryRouter>
        <PurchaseInvoiceForm />
      </MemoryRouter>
    );

    fireEvent.click(getByText('استيراد من إذن استلام'));

    await waitFor(() => {
      expect(getByText('إنشاء فاتورة شراء من إذن استلام مخزني (GRN)')).toBeTruthy();
      expect(getByText('GRN-2026-1001')).toBeTruthy();
      expect(getByText('استيراد وتحويل لفاتورة')).toBeTruthy();
    });

    fireEvent.click(getByText('استيراد وتحويل لفاتورة'));

    await waitFor(() => {
      expect(getByText(/فاتورة مرتبطة بإذن استلام مخزني \(GRN\):/)).toBeTruthy();
      expect(getByText('دقيق فاخر')).toBeTruthy();
    });
  });

  it('يدعم اختيار الوحدة (كرتونة / شيكارة / كجم) داخل إذن الاستلام ويحدث تكلفة الوحدة تلقائياً حسب معامل التحويل', async () => {
    const { getByText, getByPlaceholderText, getByLabelText } = render(
      <MemoryRouter>
        <GoodsReceiptManager />
      </MemoryRouter>
    );

    fireEvent.click(getByText('إنشاء إذن استلام وفحص جديد'));

    await waitFor(() => {
      expect(getByText('ماسح الباركود')).toBeTruthy();
    });

    fireEvent.click(getByText('ماسح الباركود'));
    const barcodeInput = getByPlaceholderText('امسح باركود الصنف المستلم هنا لزيادة الكمية ومطابقتها مباشرة...');
    fireEvent.change(barcodeInput, { target: { value: '111222333' } });
    fireEvent.submit(barcodeInput.closest('form')!);

    await waitFor(() => {
      expect(getByText('دقيق فاخر')).toBeTruthy();
    });

    const uomSelect = getByLabelText('وحدة دقيق فاخر') as HTMLSelectElement;
    const costInput = getByLabelText('تكلفة دقيق فاخر') as HTMLInputElement;

    // السعر الأساسي 100 وافتراضياً وحدة الشراء uom-bag (معامل 5) => 500
    expect(uomSelect.value).toBe('uom-bag');
    expect(Number(costInput.value)).toBe(500);

    // تغيير الوحدة إلى كرتونة (معامل 12) => 100 * 12 = 1200
    fireEvent.change(uomSelect, { target: { value: 'uom-carton' } });
    expect(uomSelect.value).toBe('uom-carton');
    expect(Number(costInput.value)).toBe(1200);
  });

  it('يتيح للمدير اعتماد مسودة إذن الاستلام مباشرة أو من نافذة المعاينة ثم تحويله لفاتورة شراء', async () => {
    const draftGrn: GrnHeaderRecord = {
      ...sampleGrn,
      id: 'grn-draft-1',
      grn_number: 'GRN-2026-2002',
      status: 'DRAFT',
    };
    const updatePayloads: any[] = [];

    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'goods_receipt_notes') {
        const chain = createSupabaseChain<any>(
          { data: [draftGrn], error: null },
          { data: { ...draftGrn, status: 'APPROVED' }, error: null }
        );
        return new Proxy(chain, {
          get(target, prop) {
            if (prop === 'update') {
              return vi.fn((payload: any) => {
                updatePayloads.push(payload);
                return target;
              });
            }
            return target[prop];
          },
        });
      }
      if (table === 'goods_receipt_items') {
        return createSupabaseChain<any>(
          { data: sampleGrnItems, error: null },
          { data: sampleGrnItems[0], error: null }
        );
      }
      if (table === 'purchase_invoices' || table === 'purchase_orders') {
        return createSupabaseChain<any>({ data: [], error: null }, { data: null, error: null });
      }
      return createSupabaseChain<any>({ data: [], error: null }, { data: null, error: null });
    });

    const { getByText, queryByText } = render(
      <MemoryRouter>
        <GoodsReceiptManager />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(getByText('GRN-2026-2002')).toBeTruthy();
      expect(getByText('مسودة بانتظار الاعتماد')).toBeTruthy();
      expect(getByText('تعديل')).toBeTruthy();
      expect(getByText('اعتماد الإذن')).toBeTruthy();
      expect(getByText('رفض')).toBeTruthy();
      expect(queryByText('تحويل لفاتورة شراء')).toBeNull();
    });

    // اعتماد الإذن مباشرة من جدول الإجراءات
    fireEvent.click(getByText('اعتماد الإذن'));

    await waitFor(() => {
      expect(updatePayloads.some(p => p.status === 'APPROVED')).toBe(true);
      expect(mockAccountingState.recalculateStock).toHaveBeenCalledWith('prod-1');
      expect(getByText('تحويل لفاتورة شراء')).toBeTruthy();
    });
  });

  it('يمنع مسؤول الاستلامات غير المصرح له بالاعتماد من رؤية أزرار الاعتماد ويكتفي بالحفظ كمسودة', async () => {
    const draftGrn: GrnHeaderRecord = {
      ...sampleGrn,
      id: 'grn-draft-2',
      grn_number: 'GRN-2026-2003',
      status: 'DRAFT',
    };
    const prevRole = mockAccountingState.currentUser.role;
    const prevCan = mockAccountingState.can;
    mockAccountingState.currentUser = { ...mockAccountingState.currentUser, role: 'warehouse_keeper' };
    mockAccountingState.can = (mod: string, act: string) => !(mod === 'inventory' && act === 'approve');

    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'goods_receipt_notes') {
        return createSupabaseChain<any>({ data: [draftGrn], error: null }, { data: draftGrn, error: null });
      }
      if (table === 'goods_receipt_items') {
        return createSupabaseChain<any>({ data: sampleGrnItems, error: null }, { data: sampleGrnItems[0], error: null });
      }
      return createSupabaseChain<any>({ data: [], error: null }, { data: null, error: null });
    });

    try {
      const { getByText, queryByText } = render(
        <MemoryRouter>
          <GoodsReceiptManager />
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(getByText('GRN-2026-2003')).toBeTruthy();
        expect(getByText('معاينة البنود')).toBeTruthy();
        expect(getByText('تعديل')).toBeTruthy();
        expect(queryByText('اعتماد الإذن')).toBeNull();
      });

      // في شاشة الإنشاء يظهر فقط حفظ كمسودة
      fireEvent.click(getByText('إنشاء إذن استلام وفحص جديد'));
      await waitFor(() => {
        expect(getByText('حفظ كمسودة')).toBeTruthy();
        expect(queryByText('اعتماد إذن الاستلام وتحديث المخزون')).toBeNull();
      });
    } finally {
      mockAccountingState.currentUser = { ...mockAccountingState.currentUser, role: prevRole };
      mockAccountingState.can = prevCan;
    }
  });
});
