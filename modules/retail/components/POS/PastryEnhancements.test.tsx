import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

vi.mock('../../../../context/AuthContext', () => ({
  useAuth: () => ({ logout: vi.fn() }),
}));

vi.mock('../../../../context/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
  toastNotify: vi.fn(),
}));

const mockReturnOrder = {
  id: 'ord-ret-1',
  order_number: 'ORD-2026',
  created_at: '2026-12-07T15:00:00Z',
  grand_total: 300,
  status: 'PAID',
  order_items: [
    {
      product_id: 'w-cake-1',
      quantity: 1.5,
      unit_price: 200,
      products: {
        name: 'كنافة بالمانجو (وزن)',
        sku: 'KNF-01',
        barcode: '2100001',
        sales_price: 200,
        is_scale_item: true,
        unit: 'kg',
        uom: 'كيلو',
      },
    },
  ],
};

vi.mock('../../../../supabaseClient', () => ({
  supabase: {
    from: vi.fn(() => {
      const chain: any = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        or: vi.fn(() => chain),
        like: vi.fn(() => chain),
        ilike: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => Promise.resolve({ data: [mockReturnOrder], error: null })),
        maybeSingle: vi.fn().mockResolvedValue({ data: mockReturnOrder, error: null }),
      };
      return chain;
    }),
    rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
  },
}));

import { TouchNumpadModal, TouchKeyboardModal } from './TouchInputModals';
import { PastryTouchCatalog } from './PastryTouchCatalog';
import { RetailPosCartTable } from './RetailPosCartTable';
import { RetailPosShiftOpenView } from './RetailPosShiftOpenView';
import SplitPaymentModal from './SplitPaymentModal';
import PosReturnModal from './PosReturnModal';
import RetailPosPrintReceipt from './RetailPosPrintReceipt';
import SupervisorPinModal from './SupervisorPinModal';
import SupervisorBadgePrintModal from './SupervisorBadgePrintModal';
import { supabase } from '../../../../supabaseClient';

describe('Pastry POS Touch & Component Enhancements', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('TouchNumpadModal shows inline validation message and prevents invalid confirm', () => {
    const onConfirm = vi.fn();
    render(
      <TouchNumpadModal
        isOpen
        title="تحديد الوزن"
        allowDecimal
        maxDecimalPlaces={3}
        minValue={0.25}
        unitLabel="كجم"
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    fireEvent.click(screen.getByText('تأكيد'));
    expect(screen.getByText('يرجى إدخال قيمة صحيحة قبل التأكيد')).toBeDefined();
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByRole('button', { name: '.' }));
    fireEvent.click(screen.getByRole('button', { name: '1' }));
    fireEvent.click(screen.getByText('تأكيد'));
    expect(screen.getByText('يجب أن تكون القيمة 0.25 على الأقل')).toBeDefined();
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('مسح'));
    fireEvent.click(screen.getByRole('button', { name: '1' }));
    fireEvent.click(screen.getByRole('button', { name: '.' }));
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    fireEvent.click(screen.getByRole('button', { name: '5' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByRole('button', { name: '9' })); // 4th decimal ignored
    fireEvent.click(screen.getByText('تأكيد'));
    expect(onConfirm).toHaveBeenCalledWith('1.250');
  });

  it('TouchKeyboardModal supports English case toggle and pastry note symbols', () => {
    const onConfirm = vi.fn();
    render(
      <TouchKeyboardModal
        isOpen
        title="كتابة على التورتة"
        initialLang="en"
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    fireEvent.click(screen.getByText('abc صغير'));
    fireEvent.click(screen.getByRole('button', { name: 'H' }));
    fireEvent.click(screen.getByText('ABC كبير'));
    fireEvent.click(screen.getByRole('button', { name: 'i' }));
    fireEvent.click(screen.getByRole('button', { name: '!' }));
    fireEvent.click(screen.getByText('اعتماد'));
    expect(onConfirm).toHaveBeenCalledWith('Hi!');
  });

  it('PastryTouchCatalog renders branch stock badges, normalized unit labels, and 86-item lock', () => {
    const onSelect = vi.fn();
    render(
      <PastryTouchCatalog
        products={[
          {
            id: 'box-1',
            name: 'علبة بقلاوة فستق',
            sales_price: 260,
            unit: 'علبة',
            category_id: 'cat-1',
            is_active: true,
            warehouse_stock: { 'wh-1': 9 },
          } as any,
          {
            id: 'sold-out',
            name: 'تورتة مانجو خاصة',
            sales_price: 420,
            is_active: true,
            is_86: true,
            category_id: 'cat-1',
          } as any,
        ]}
        categories={[{ id: 'cat-1', name: 'الحلويات الشرقية' }]}
        searchQuery=""
        currencySymbol="ج.م"
        pricingTier="retail"
        warehouseId="wh-1"
        onSelectProduct={onSelect}
      />
    );

    expect(screen.getByText('9 متاح')).toBeDefined();
    expect(screen.getByText('علبة')).toBeDefined();
    expect(screen.getByText('نفد اليوم')).toBeDefined();

    const blockedBtn = screen.getByText('تورتة مانجو خاصة').closest('button')!;
    expect(blockedBtn.disabled).toBe(true);
    fireEvent.click(screen.getByText('علبة بقلاوة فستق'));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('RetailPosCartTable reflects wholesale pricingTier in search & cart and triggers split line', () => {
    const onSelectSearchResult = vi.fn();
    const onSplitCartLine = vi.fn();
    const cake: any = {
      id: 'c-1',
      name: 'تورتة فانيليا',
      sales_price: 300,
      wholesale_price: 240,
      unit: 'تورتة',
      barcode: '777111',
    };

    render(
      <RetailPosCartTable
        barcodeInput=""
        setBarcodeInput={vi.fn()}
        barcodeInputRef={React.createRef<HTMLInputElement>()}
        handleBarcodeSubmit={vi.fn()}
        searchQuery="فانيليا"
        setSearchQuery={vi.fn()}
        searchResults={[cake]}
        addToCart={vi.fn()}
        onSelectSearchResult={onSelectSearchResult}
        pricingTier="wholesale"
        setPricingTier={vi.fn()}
        cart={[{ lineId: 'line-a', product: cake, quantity: 2 }]}
        currencySymbol="ج.م"
        updateQuantity={vi.fn()}
        onVoidItem={vi.fn()}
        onSplitCartLine={onSplitCartLine}
        appliedPromotions={[]}
        subtotal={480}
        totalPromoDiscount={20}
        totalDiscount={50}
        couponDiscount={30}
        isTaxEnabled={false}
        vatRate={0}
        tax={0}
        total={430}
      />
    );

    expect(screen.getByText('240.00 ج.م')).toBeDefined();
    expect(screen.getByText('480.00')).toBeDefined();
    expect(screen.getByText('-50.00 ج.م')).toBeDefined();
    expect(screen.getByText('العروض والكوبون')).toBeDefined();

    fireEvent.click(screen.getByText('فصل قطعة'));
    expect(onSplitCartLine).toHaveBeenCalledWith('line-a');

    fireEvent.click(screen.getByText('777111', { selector: 'div' }));
    expect(onSelectSearchResult).toHaveBeenCalledWith(cake);
  });

  it('RetailPosShiftOpenView opens touch numpad and applies quick opening presets', () => {
    const setOpeningBalance = vi.fn();
    render(
      <RetailPosShiftOpenView
        terminals={[{ id: 't1', name: 'كاشير الحلواني 1' }]}
        selectedTerminal={{ id: 't1', name: 'كاشير الحلواني 1' }}
        setSelectedTerminal={vi.fn()}
        openingBalance={0}
        setOpeningBalance={setOpeningBalance}
        currencySymbol="ج.م"
        isLoadingTerminals={false}
        isOpeningShift={false}
        onOpenShift={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('1000 ج.م'));
    expect(setOpeningBalance).toHaveBeenCalledWith(1000);

    fireEvent.click(screen.getByTitle('إدخال الرصيد عبر لوحة الأرقام التاتش'));
    expect(screen.getByText('الرصيد الافتتاحي للدرج')).toBeDefined();
  });

  it('SplitPaymentModal opens InstaPay touch numpad and applies payment split', () => {
    const onConfirm = vi.fn();
    render(
      <SplitPaymentModal
        isOpen
        onClose={vi.fn()}
        totalAmount={500}
        selectedCustomer={null}
        currencySymbol="ج.م"
        onConfirm={onConfirm}
      />
    );

    fireEvent.click(screen.getByTitle('إدخال إنستاباي باللمس'));
    expect(screen.getByText('مبلغ إنستاباي (InstaPay)')).toBeDefined();
  });

  it('RetailPosPrintReceipt displays unit, customer name, instapay split, and simplified footer when untaxed', () => {
    render(
      <RetailPosPrintReceipt
        receiptOrder={{
          orderNumber: 'ORD-1009',
          date: '2026-12-07',
          time: '18:00',
          customerName: 'سارة أحمد',
          items: [
            { name: 'كنافة نوتيلا', quantity: 1.25, price: 240, unit: 'كجم', note: 'تغليف هدايا' },
          ],
          subtotal: 300,
          promoDiscount: 0,
          totalSavings: 0,
          tax: 0,
          total: 300,
          amountPaid: 300,
          change: 0,
          splitDetails: { cash: 100, card: 0, instapay: 200, credit: 0, loyalty: 0, cashReceived: 100, couponDiscount: 0 },
        }}
        printAreaRef={React.createRef<HTMLDivElement>()}
        organization={{ name: 'حلواني لينزا' }}
        currentUser={{ full_name: 'كريم الكاشير' }}
        selectedTerminal={{ name: 'كاشير التورت 1' }}
        currencySymbol="ج.م"
        vatRate={0.14}
      />
    );

    expect(screen.getByText('العميل: سارة أحمد')).toBeDefined();
    expect(screen.getByText('1.250 كجم')).toBeDefined();
    expect(screen.getByText('- إنستاباي (InstaPay):')).toBeDefined();
    expect(screen.getByText('فاتورة مبيعات مبسطة')).toBeDefined();

    const printArea = document.querySelector('.print-area') as HTMLElement | null;
    expect(printArea?.style.maxWidth).toBe('70mm');
  });

  it('PosReturnModal supports decimal weight returns via +0.25 step and touch numpad', async () => {
    render(
      <PosReturnModal
        isOpen
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        orgId="org-1"
        cashierId="user-1"
        cashierName="أحمد الكاشير"
      />
    );

    const searchInput = screen.getByPlaceholderText('امسح باركود الفاتورة أو أدخل رقم الفاتورة...');
    fireEvent.change(searchInput, { target: { value: 'ORD-2026' } });
    fireEvent.submit(searchInput.closest('form')!);

    expect(await screen.findByText('كنافة بالمانجو (وزن)')).toBeDefined();
    expect(screen.getByText(/المباع:\s*1\.500\s*كجم/)).toBeDefined();

    const plusBtn = screen.getByRole('button', { name: '+' });
    fireEvent.click(plusBtn);
    expect(screen.getAllByText('50.00 ج.م').length).toBe(2); // row + banner: 0.25 * 200

    fireEvent.click(screen.getByTitle('تحديد وزن المرتجع باللمس'));
    expect(screen.getByText('تحديد الوزن المرتجع')).toBeDefined();
  });

  it('PastryTouchCatalog supports 3+ level hierarchical category drill-down (التورت -> مقاس 18 -> هاف)', () => {
    const onSelect = vi.fn();
    render(
      <PastryTouchCatalog
        products={[
          {
            id: 'cake-18-half',
            name: 'تورتة 18 هاف نوتيلا وفانيليا',
            sales_price: 380,
            unit: 'تورتة',
            category_id: 'cat-18-half',
            is_active: true,
          } as any,
          {
            id: 'cake-18-plain',
            name: 'تورتة 18 سادة شوكولاتة',
            sales_price: 350,
            unit: 'تورتة',
            category_id: 'cat-18-plain',
            is_active: true,
          } as any,
          {
            id: 'cake-24-caramel',
            name: 'تورتة 24 كراميل',
            sales_price: 490,
            unit: 'تورتة',
            category_id: 'cat-24',
            is_active: true,
          } as any,
          {
            id: 'gateau-1',
            name: 'جاتوه شوكولاتة فرنساوي',
            sales_price: 45,
            unit: 'قطعة',
            category_id: 'cat-gateau',
            is_active: true,
          } as any,
        ]}
        categories={[
          { id: 'cat-torte', name: 'التورت', parent_id: null, display_order: 1 },
          { id: 'cat-gateau', name: 'الجاتوهات', parent_id: null, display_order: 2 },
          { id: 'cat-18', name: 'تورت مقاس 18', parent_id: 'cat-torte', display_order: 1 },
          { id: 'cat-24', name: 'تورت مقاس 24', parent_id: 'cat-torte', display_order: 2 },
          { id: 'cat-18-half', name: 'تورت مقاس 18 هاف', parent_id: 'cat-18', display_order: 1 },
          { id: 'cat-18-plain', name: 'تورت مقاس 18 سادة', parent_id: 'cat-18', display_order: 2 },
        ]}
        searchQuery=""
        currencySymbol="ج.م"
        pricingTier="retail"
        onSelectProduct={onSelect}
      />
    );

    // Initially only Level 1 root categories appear in top bar (subcategories hidden until parent clicked)
    expect(screen.getByText('التورت')).toBeDefined();
    expect(screen.getByText('الجاتوهات')).toBeDefined();
    expect(screen.queryByTestId('pastry-subcategory-bar')).toBeNull();
    expect(screen.queryByText('تورت مقاس 18')).toBeNull();

    // Step 1: Click root category "التورت" -> opens Level 2 sizes
    fireEvent.click(screen.getByText('التورت'));
    const subBar1 = screen.getByTestId('pastry-subcategory-bar');
    expect(within(subBar1).getByText('كل التورت')).toBeDefined();
    expect(within(subBar1).getByText('تورت مقاس 18')).toBeDefined();
    expect(within(subBar1).getByText('تورت مقاس 24')).toBeDefined();
    expect(screen.queryByText('جاتوه شوكولاتة فرنساوي')).toBeNull();
    expect(screen.getByText('تورتة 24 كراميل')).toBeDefined();

    // Step 2: Click "تورت مقاس 18" -> opens Level 3 ("تورت مقاس 18 هاف", "تورت مقاس 18 سادة")
    fireEvent.click(within(subBar1).getByText('تورت مقاس 18'));
    const subBar2 = screen.getByTestId('pastry-subcategory-bar');
    expect(within(subBar2).getByText('رجوع')).toBeDefined();
    expect(within(subBar2).getByText('كل تورت مقاس 18')).toBeDefined();
    expect(within(subBar2).getByText('تورت مقاس 18 هاف')).toBeDefined();
    expect(within(subBar2).getByText('تورت مقاس 18 سادة')).toBeDefined();
    expect(screen.queryByText('تورتة 24 كراميل')).toBeNull();

    // Step 3: Click "تورت مقاس 18 هاف" -> displays only products inside that sub-sub-category
    fireEvent.click(within(subBar2).getByText('تورت مقاس 18 هاف'));
    expect(screen.getByText('تورتة 18 هاف نوتيلا وفانيليا')).toBeDefined();
    expect(screen.queryByText('تورتة 18 سادة شوكولاتة')).toBeNull();

    // Click product to ensure selection still works at level 3
    fireEvent.click(screen.getByText('تورتة 18 هاف نوتيلا وفانيليا'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'cake-18-half' }));

    // Step 4: Navigate back one level via "رجوع"
    fireEvent.click(within(screen.getByTestId('pastry-subcategory-bar')).getByText('رجوع'));
    expect(screen.getByText('تورتة 18 سادة شوكولاتة')).toBeDefined();
    expect(screen.getByText('تورتة 18 هاف نوتيلا وفانيليا')).toBeDefined();
  });

  it('PastryTouchCatalog shows newly created child subcategories even when they have 0 products yet', () => {
    render(
      <PastryTouchCatalog
        products={[
          {
            id: 'cake-18-1',
            name: 'تورتة 18 شوكولاتة',
            sales_price: 350,
            unit: 'تورتة',
            category_id: 'cat-18',
            is_active: true,
          } as any,
        ]}
        categories={[
          { id: 'cat-torte', name: 'التورت', parent_id: null, display_order: 1 },
          { id: 'cat-empty-root', name: 'آيس كريم', parent_id: null, display_order: 2 },
          { id: 'cat-18', name: 'تورت مقاس 18', parent_id: 'cat-torte', display_order: 1 },
          { id: 'cat-12', name: 'تورت مقاس 12', parent_id: 'cat-torte', display_order: 2 },
        ]}
        searchQuery=""
        currencySymbol="ج.م"
        pricingTier="retail"
        onSelectProduct={vi.fn()}
      />
    );

    // Unused root categories stay hidden, while active root opens all its child subcategories including empty ones
    expect(screen.queryByText('آيس كريم')).toBeNull();
    fireEvent.click(screen.getByText('التورت'));
    const subBar = screen.getByTestId('pastry-subcategory-bar');
    expect(within(subBar).getByText('تورت مقاس 18')).toBeDefined();
    expect(within(subBar).getByText('تورت مقاس 12')).toBeDefined();

    fireEvent.click(within(subBar).getByText('تورت مقاس 12'));
    expect(screen.getByText('لا توجد أصناف بيع مطابقة في هذا القسم')).toBeDefined();
  });

  it('SupervisorPinModal strictly rejects default/bypass PINs when custom expectedPin is configured', () => {
    const onSuccess = vi.fn();
    const { rerender } = render(
      <SupervisorPinModal
        isOpen
        onClose={vi.fn()}
        onSuccess={onSuccess}
        actionTitle="إلغاء صنف"
        expectedPin="4829"
      />
    );

    for (const bypass of ['1234', '9999', '0000']) {
      for (const ch of bypass) {
        fireEvent.click(screen.getByRole('button', { name: ch }));
      }
      fireEvent.click(screen.getByText('تأكيد الصلاحية'));
      expect(onSuccess).not.toHaveBeenCalled();
    }

    for (const ch of '4829') {
      fireEvent.click(screen.getByRole('button', { name: ch }));
    }
    fireEvent.click(screen.getByText('تأكيد الصلاحية'));
    expect(onSuccess).toHaveBeenCalledTimes(1);

    // Even when fallback mode is active, 9999 and 0000 are never accepted
    rerender(
      <SupervisorPinModal
        isOpen
        onClose={vi.fn()}
        onSuccess={onSuccess}
        actionTitle="إلغاء صنف"
      />
    );
    expect(screen.getByText(/رمز المشرف المخصص غير مضبوط/)).toBeDefined();
    for (const ch of '9999') {
      fireEvent.click(screen.getByRole('button', { name: ch }));
    }
    fireEvent.click(screen.getByText('تأكيد الصلاحية'));
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('PosReturnModal passes shift_id, refund_method, and warehouse_id to restock_pos_return_item', async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    (supabase.from as unknown as ReturnType<typeof vi.fn>).mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        or: vi.fn(() => chain),
        like: vi.fn(() => chain),
        ilike: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => Promise.resolve({ data: [mockReturnOrder], error: null })),
        maybeSingle: vi.fn().mockResolvedValue({ data: { ...mockReturnOrder, id: 'ret-created-1' }, error: null }),
        insert: vi.fn((payload: Record<string, unknown>) => {
          if (table === 'sales_returns') {
            insertCalls.push(payload);
          }
          return chain;
        }),
      };
      return chain;
    });

    render(
      <PosReturnModal
        isOpen
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        orgId="org-1"
        cashierId="11111111-1111-1111-1111-111111111111"
        cashierName="أحمد الكاشير"
        shiftId="22222222-2222-2222-2222-222222222222"
        warehouseId="33333333-3333-3333-3333-333333333333"
      />
    );

    const searchInput = screen.getByPlaceholderText('امسح باركود الفاتورة أو أدخل رقم الفاتورة...');
    fireEvent.change(searchInput, { target: { value: 'ORD-2026' } });
    fireEvent.submit(searchInput.closest('form')!);

    expect(await screen.findByText('كنافة بالمانجو (وزن)')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '+' }));
    fireEvent.click(screen.getByText(/رصيد مشتريات للعميل/));
    fireEvent.click(screen.getByText('اعتماد المرتجع وطباعة الإيصال'));

    await vi.waitFor(() => {
      expect(insertCalls.length).toBeGreaterThan(0);
      expect(supabase.rpc).toHaveBeenCalledWith('restock_pos_return_item', {
        p_product_id: 'w-cake-1',
        p_quantity: 0.25,
        p_warehouse_id: '33333333-3333-3333-3333-333333333333',
      });
    });

    expect(insertCalls[0]).toMatchObject({
      shift_id: '22222222-2222-2222-2222-222222222222',
      refund_method: 'STORE_CREDIT',
      cashier_id: '11111111-1111-1111-1111-111111111111',
      warehouse_id: '33333333-3333-3333-3333-333333333333',
      total_amount: 50,
    });
  });

  it('PosReturnModal preserves warehouse_id in fallback and aborts restocking if sales_returns save fails', async () => {
    const onSuccess = vi.fn();
    const insertCalls: Array<Record<string, unknown>> = [];
    (supabase.from as unknown as ReturnType<typeof vi.fn>).mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        or: vi.fn(() => chain),
        like: vi.fn(() => chain),
        ilike: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => Promise.resolve({ data: [mockReturnOrder], error: null })),
        maybeSingle: vi.fn().mockResolvedValue({ data: null, error: { message: 'DB write rejected' } }),
        insert: vi.fn((payload: Record<string, unknown>) => {
          if (table === 'sales_returns') {
            insertCalls.push(payload);
          }
          return chain;
        }),
      };
      return chain;
    });

    render(
      <PosReturnModal
        isOpen
        onClose={vi.fn()}
        onSuccess={onSuccess}
        orgId="org-1"
        cashierId="11111111-1111-1111-1111-111111111111"
        cashierName="أحمد الكاشير"
        shiftId="22222222-2222-2222-2222-222222222222"
        warehouseId="33333333-3333-3333-3333-333333333333"
      />
    );

    const searchInput = screen.getByPlaceholderText('امسح باركود الفاتورة أو أدخل رقم الفاتورة...');
    fireEvent.change(searchInput, { target: { value: 'ORD-2026' } });
    fireEvent.submit(searchInput.closest('form')!);

    expect(await screen.findByText('كنافة بالمانجو (وزن)')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '+' }));
    fireEvent.click(screen.getByText('اعتماد المرتجع وطباعة الإيصال'));

    await vi.waitFor(() => {
      expect(insertCalls.length).toBe(2);
    });

    expect(insertCalls[1]).toMatchObject({
      status: 'approved',
      warehouse_id: '33333333-3333-3333-3333-333333333333',
    });
    expect(supabase.rpc).not.toHaveBeenCalledWith('restock_pos_return_item', expect.anything());
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('SplitPaymentModal does not double-subtract couponDiscount when totalAmount already reflects coupon', () => {
    const onConfirm = vi.fn();
    render(
      <SplitPaymentModal
        isOpen
        onClose={vi.fn()}
        totalAmount={450} // 500 - 50 coupon already deducted
        couponDiscount={50}
        couponCode="LENZA50"
        selectedCustomer={null}
        currencySymbol="ج.م"
        onConfirm={onConfirm}
      />
    );

    // Initial cash should equal full 450 (NOT 400!), and submitting collects all 450
    fireEvent.click(screen.getByText(/تأكيد الدفع المتعدد \(450\.00/));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      cash: 450,
      couponDiscount: 50,
    });
  });

  it('SplitPaymentModal auto-rebalances cash when InstaPay is entered and blocks overpayment', () => {
    const onConfirm = vi.fn();
    render(
      <SplitPaymentModal
        isOpen
        onClose={vi.fn()}
        totalAmount={1432.63}
        selectedCustomer={null}
        currencySymbol="ج.م"
        onConfirm={onConfirm}
      />
    );

    const numberInputs = document.querySelectorAll('input[type="number"]') as NodeListOf<HTMLInputElement>;
    // [0] cash, [1] cashReceived, [2] card, [3] instapay, [4] wallet, [5] deposit, [6] credit
    const cashInput = numberInputs[0];
    const instapayInput = numberInputs[3];

    expect(cashInput.value).toBe('1432.63');

    // Entering 750 in InstaPay automatically deducts it from pre-filled cash -> 682.63 (prevents ORD-000084 double payment)
    fireEvent.change(instapayInput, { target: { value: '750' } });
    expect(cashInput.value).toBe('682.63');

    fireEvent.click(screen.getByRole('button', { name: /تأكيد الدفع المتعدد \(1432\.63/ }));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        cash: 682.63,
        instapay: 750,
      })
    );

    // Entering InstaPay > totalAmount triggers overpayment error and disables submit
    fireEvent.change(instapayInput, { target: { value: '1500' } });
    expect(cashInput.value).toBe('');
    expect(screen.getByText(/مجموع قنوات الدفع \(1500\.00\) أكبر من إجمالي الفاتورة \(1432\.63\)/)).toBeDefined();
    const submitBtn = screen.getByRole('button', { name: /تأكيد الدفع المتعدد/ }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
  });

  it('SupervisorPinModal refuses default 1234 fallback when custom PIN is not configured', () => {
    const onSuccess = vi.fn();
    render(
      <SupervisorPinModal
        isOpen
        onClose={vi.fn()}
        onSuccess={onSuccess}
        actionTitle="إلغاء صنف"
      />
    );

    for (const ch of '1234') {
      fireEvent.click(screen.getByRole('button', { name: ch }));
    }
    const confirmBtn = screen.getByText('تأكيد الصلاحية') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
    fireEvent.click(confirmBtn);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('SupervisorBadgePrintModal blocks default 1234 badge generation until a valid 4+ digit PIN is set', () => {
    render(
      <SupervisorBadgePrintModal
        isOpen
        onClose={vi.fn()}
        orgName="حلواني لينزا"
        supervisorName="أحمد المشرف"
        supervisorPin=""
      />
    );

    const printBtn = screen.getByRole('button', { name: /طباعة الشارة الآن/ }) as HTMLButtonElement;
    expect(printBtn.disabled).toBe(true);
    expect(screen.queryByText(/SUP-1234/)).toBeNull();

    fireEvent.change(screen.getByPlaceholderText('4 أرقام على الأقل (مثال: 4829)'), {
      target: { value: '4829' },
    });

    expect(printBtn.disabled).toBe(false);
    expect(screen.getAllByText(/SUP-4829/).length).toBeGreaterThan(0);
  });
});
