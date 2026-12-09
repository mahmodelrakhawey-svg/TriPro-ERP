import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { mockFetchReportData } = vi.hoisted(() => ({
  mockFetchReportData: vi.fn(),
}));

vi.mock('../services/cashierSalesReportService', async () => {
  const actual = await vi.importActual<typeof import('../services/cashierSalesReportService')>(
    '../services/cashierSalesReportService'
  );
  return {
    ...actual,
    fetchCashierSalesReportData: mockFetchReportData,
  };
});

vi.mock('../../../context/AccountingContext', () => ({
  useAccounting: () => ({
    currentUser: { id: 'admin-1', role: 'admin', organization_id: 'org-1' },
    organization: { id: 'org-1', name: 'حلواني لينزا' },
    currentSelectedOrgId: 'org-1',
    effectiveOrgId: 'org-1',
    settings: { currency: 'ج.م' },
    categories: [
      { id: 'cat-torte', name: 'التورت', parent_id: null },
      { id: 'cat-18', name: 'تورت مقاس 18', parent_id: 'cat-torte' },
      { id: 'cat-12', name: 'تورت مقاس 12', parent_id: 'cat-torte' },
    ],
    products: [],
  }),
}));

vi.mock('../../../context/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

import CashierSalesItemsReport from './CashierSalesItemsReport';

describe('CashierSalesItemsReport component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchReportData.mockResolvedValue({
      cashiers: [
        { id: 'u-1', name: 'أحمد الكاشير' },
        { id: 'u-2', name: 'سارة علي' },
      ],
      terminals: [{ id: 't-1', name: 'نقطة بيع 1' }],
      orders: [
        {
          id: 'ord-1',
          orderNumber: 'ORD-501',
          createdAt: '2026-12-09T12:00:00',
          dateKey: '2026-12-09',
          timeLabel: '12:00 م',
          cashierId: 'u-1',
          cashierName: 'أحمد الكاشير',
          terminalId: 't-1',
          terminalName: 'نقطة بيع 1',
          customerName: 'عميل نقدي',
          status: 'PAID',
          totalDiscount: 0,
          totalTax: 0,
          grandTotal: 400,
          paymentLabel: 'نقدي',
          paymentChannels: ['CASH'],
          paymentAmounts: {
            CASH: 400,
            CARD: 0,
            INSTAPAY: 0,
            WALLET: 0,
            CREDIT: 0,
            DEPOSIT: 0,
            OTHER: 0,
          },
          items: [
            {
              id: 'i-1',
              orderId: 'ord-1',
              productId: 'p-18',
              productName: 'تورتة 18 شوكولاتة',
              sku: 'T18',
              unitLabel: 'تورتة',
              categoryId: 'cat-18',
              categoryPath: 'التورت › تورت مقاس 18',
              quantity: 1,
              unitPrice: 400,
              totalPrice: 400,
              notes: 'كتابة: مبروك',
            },
          ],
        },
        {
          id: 'ord-2',
          orderNumber: 'ORD-502',
          createdAt: '2026-12-09T13:00:00',
          dateKey: '2026-12-09',
          timeLabel: '01:00 م',
          cashierId: 'u-2',
          cashierName: 'سارة علي',
          terminalId: 't-1',
          terminalName: 'نقطة بيع 1',
          customerName: 'نهى',
          status: 'PAID',
          totalDiscount: 0,
          totalTax: 0,
          grandTotal: 250,
          paymentLabel: 'إنستاباي',
          paymentChannels: ['INSTAPAY'],
          paymentAmounts: {
            CASH: 0,
            CARD: 0,
            INSTAPAY: 250,
            WALLET: 0,
            CREDIT: 0,
            DEPOSIT: 0,
            OTHER: 0,
          },
          items: [
            {
              id: 'i-2',
              orderId: 'ord-2',
              productId: 'p-12',
              productName: 'تورتة 12 فانيليا',
              sku: 'T12',
              unitLabel: 'تورتة',
              categoryId: 'cat-12',
              categoryPath: 'التورت › تورت مقاس 12',
              quantity: 1,
              unitPrice: 250,
              totalPrice: 250,
              notes: '',
            },
          ],
        },
      ],
      returns: [],
    });
  });

  it('displays summary, sold items per cashier, and detailed invoices with line items', async () => {
    render(<CashierSalesItemsReport />);

    await waitFor(() => {
      expect(screen.getByText('650.00')).toBeDefined();
      expect(screen.getAllByText('أحمد الكاشير').length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText('سارة علي').length).toBeGreaterThanOrEqual(2);
    });

    // Switch to Sold Items tab
    fireEvent.click(screen.getByText(/الأصناف المباعة لكل كاشير/));
    expect(screen.getByText('تورتة 18 شوكولاتة')).toBeDefined();
    expect(screen.getByText('تورتة 12 فانيليا')).toBeDefined();
    expect(screen.getByText('التورت › تورت مقاس 18')).toBeDefined();

    // Filter by cashier سارة علي
    fireEvent.change(screen.getByLabelText('الكاشير'), { target: { value: 'u-2' } });
    expect(screen.getByText('تورتة 12 فانيليا')).toBeDefined();
    expect(screen.queryByText('تورتة 18 شوكولاتة')).toBeNull();

    // Reset cashier & switch to Detailed Invoices tab
    fireEvent.change(screen.getByLabelText('الكاشير'), { target: { value: 'ALL' } });
    fireEvent.click(screen.getByText(/تفاصيل الفواتير بالأصناف/));
    expect(screen.getByText('ORD-501')).toBeDefined();
    expect(screen.getByText('(كتابة: مبروك)')).toBeDefined();
  });
});
