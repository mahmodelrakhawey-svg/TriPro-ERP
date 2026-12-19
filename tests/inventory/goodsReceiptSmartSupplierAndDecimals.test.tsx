import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GoodsReceiptManager, {
  normalizeDecimalInput,
  parseDecimalQuantity,
  roundGrnQty,
} from '../../modules/inventory/GoodsReceiptManager';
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
const insertedGrnItemsPayloads: any[] = [];
const insertedGrnHeadersPayloads: any[] = [];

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
      id: 'prod-gold',
      name: 'زعفران إيراني فاخر',
      sku: 'SAF-01',
      barcode: '777888999',
      purchase_price: 1000,
      unit: 'جرام',
      base_uom_id: 'uom-g',
    },
  ],
  warehouses: [{ id: TEST_WAREHOUSE_ID, name: 'المخزن الرئيسي', is_primary: true }],
  suppliers: [
    {
      id: TEST_SUPPLIER_ID,
      name: 'شركة المطاحن الكبرى',
      code: 'SUP-01',
      phone: '01011112222',
    },
    {
      id: 'sup-amal',
      name: 'مؤسسة الأمل للتوريدات',
      code: '205',
      phone: '01155556666',
      tax_number: '998-776-554',
    },
  ],
  recalculateStock: vi.fn().mockResolvedValue(undefined),
  settings: { currency: 'ج.م', vatRate: 14, enableTax: true, defaultWarehouseId: TEST_WAREHOUSE_ID },
  currentUser: { id: TEST_USER_ID, role: 'admin', organization_id: TEST_ORG_ID },
  currentSelectedOrgId: TEST_ORG_ID,
  addSupplier: vi.fn(),
  updateSupplier: vi.fn(),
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
    { id: 'uom-g', name: 'جرام', category_id: 'cat-weight', ratio: 1, is_base: true },
  ]),
}));

vi.mock('../../services/tenantContext', () => ({
  getActiveOrgIdSync: () => TEST_ORG_ID,
  resolveActiveOrgId: async () => TEST_ORG_ID,
}));

vi.mock('../../services/balanceService', () => ({
  fetchSingleSupplierBalance: vi.fn().mockResolvedValue(0),
}));

describe('📦 GoodsReceiptManager: Smart Supplier Search & Fractional Quantities', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    insertedGrnItemsPayloads.length = 0;
    insertedGrnHeadersPayloads.length = 0;
    window.localStorage.clear();

    mockSupabaseRpc.mockImplementation(() =>
      createSupabaseChain<any>({ data: [], error: null }, { data: null, error: null })
    );

    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'goods_receipt_notes') {
        const chain = createSupabaseChain<any>(
          { data: [], error: null },
          { data: { id: 'grn-new-1' }, error: null }
        );
        return new Proxy(chain, {
          get(target, prop) {
            if (prop === 'insert') {
              return vi.fn((payload: any) => {
                insertedGrnHeadersPayloads.push(payload);
                return target;
              });
            }
            return target[prop];
          },
        });
      }
      if (table === 'goods_receipt_items') {
        const chain = createSupabaseChain<any>(
          { data: [], error: null },
          { data: null, error: null }
        );
        return new Proxy(chain, {
          get(target, prop) {
            if (prop === 'insert') {
              return vi.fn((payload: any) => {
                insertedGrnItemsPayloads.push(payload);
                return target;
              });
            }
            return target[prop];
          },
        });
      }
      return createSupabaseChain<any>({ data: [], error: null }, { data: null, error: null });
    });
  });

  it('ينظف ويقرأ الكميات الكسرية الأقل من 1 والأرقام العربية بدقة', () => {
    expect(normalizeDecimalInput('0.700')).toBe('0.700');
    expect(normalizeDecimalInput('٠٫٩٤٢')).toBe('0.942');
    expect(parseDecimalQuantity('0.700')).toBe(0.7);
    expect(parseDecimalQuantity('٠٫٩٤٢')).toBe(0.942);
    expect(roundGrnQty(0.1 + 0.2)).toBe(0.3);
  });

  it('يتيح البحث الذكي عن المورد وقبول كميات كسرية أقل من واحد صحيح وحفظها في إذن الاستلام', async () => {
    const {
      getByText,
      getByPlaceholderText,
      getByLabelText,
    } = render(
      <MemoryRouter>
        <GoodsReceiptManager />
      </MemoryRouter>
    );

    fireEvent.click(getByText('إنشاء إذن استلام وفحص جديد'));

    // 1. البحث الذكي عن المورد بدون همزة ("الامل" يطابق "مؤسسة الأمل للتوريدات")
    const supplierInput = getByPlaceholderText(
      'ابحث باسم المورد، الكود، الهاتف، الرقم الضريبي، أو العنوان...'
    );
    fireEvent.focus(supplierInput);
    fireEvent.change(supplierInput, { target: { value: 'الامل' } });

    await waitFor(() => {
      expect(getByText('205')).toBeTruthy();
    });

    fireEvent.keyDown(supplierInput, { key: 'Enter' });

    await waitFor(() => {
      expect(getByText('مؤسسة الأمل للتوريدات')).toBeTruthy();
    });

    // 2. إدخال كمية كسرية أقل من واحد صحيح (0.700 جرام) قبل إدراج الصنف
    const entryQtyInput = getByLabelText('كمية الصنف المراد إدراجها') as HTMLInputElement;
    fireEvent.change(entryQtyInput, { target: { value: '0.700' } });
    expect(entryQtyInput.value).toBe('0.700');

    // اختيار الصنف من قائمة البحث الذكية
    const productInput = getByPlaceholderText(
      'ابحث باسم الصنف، الكود (SKU)، أو الباركود لإدراجه فوراً...'
    );
    fireEvent.focus(productInput);
    fireEvent.change(productInput, { target: { value: 'زعفران' } });
    fireEvent.keyDown(productInput, { key: 'Enter' });

    await waitFor(() => {
      expect(getByText('زعفران إيراني فاخر')).toBeTruthy();
    });

    // التحقق أن الكمية المستلمة في الجدول أصبحت 0.7 وليس 1
    const tableQtyInput = getByLabelText('الكمية المستلمة لـ زعفران إيراني فاخر') as HTMLInputElement;
    expect(Number(tableQtyInput.value)).toBe(0.7);

    // تعديل الكمية مباشرة في الجدول إلى 0.942
    fireEvent.change(tableQtyInput, { target: { value: '0.942' } });
    expect(tableQtyInput.value).toBe('0.942');

    // اعتماد وحفظ إذن الاستلام
    fireEvent.click(getByText('اعتماد إذن الاستلام وتحديث المخزون'));

    await waitFor(() => {
      expect(insertedGrnHeadersPayloads.length).toBe(1);
      expect(insertedGrnItemsPayloads.length).toBe(1);
    });

    expect(insertedGrnHeadersPayloads[0][0].vendor_id).toBe('sup-amal');
    expect(insertedGrnItemsPayloads[0][0].received_quantity).toBe(0.942);
  });
});
