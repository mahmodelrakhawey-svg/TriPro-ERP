import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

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
});
