import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../../context/AccountingContext', () => ({
  useAccounting: () => ({
    organization: { id: 'org-1', name: 'حلواني لينزا' },
    currentUser: { id: 'admin-1', role: 'admin', organization_id: 'org-1' },
    currentSelectedOrgId: 'org-1',
    currencySymbol: 'ج.م',
    categories: [
      { id: 'cat-torte', name: 'التورت', parent_id: null },
      { id: 'cat-18', name: 'تورت مقاس 18', parent_id: 'cat-torte' },
    ],
    products: [
      { id: 'p-18', name: 'تورتة 18 هاف', sku: 'T18H', category_id: 'cat-18', unit: 'تورتة' },
    ],
  }),
}));

vi.mock('../../../../context/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const rpcMock = vi.fn((fnName: string) => {
  if (fnName === 'get_shift_summary') {
    return Promise.resolve({
      data: {
        opening_balance: 0,
        total_sales: 32984.6,
        cash_sales: 18500,
        card_sales: 10000,
        instapay_sales: 2000,
        wallet_sales: 1500,
        redeemed_deposits: 984.6,
        credit_sales: 0,
        paid_ins: 0,
        paid_outs: 1720,
        safe_drops: 0,
        custodian_advances: 0,
        cash_returns: 0,
        cash_deposits_in: 0,
        wallet_deposits_in: 720,
        instapay_deposits_in: 1380,
        card_deposits_in: 0,
        total_deposits_in: 2100,
        cash_deposits_refund: 0,
        wallet_deposits_refund: 999,
        instapay_deposits_refund: 0,
        total_deposits_refund: 999,
        expected_cash: 16780,
        order_count: 75,
      },
      error: null,
    });
  }
  if (fnName === 'close_shift') {
    return Promise.resolve({
      data: { success: true, shift_id: '8a500b11-0000-0000-0000-000000000000', difference: 0 },
      error: null,
    });
  }
  return Promise.resolve({ data: null, error: null });
});

let mockShiftsRows: Array<Record<string, unknown>> = [];

vi.mock('../../../../supabaseClient', () => {
  const makeChain = (getRows: () => unknown[]) => {
    const chain: Record<string, unknown> = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      in: vi.fn(() => chain),
      gte: vi.fn(() => chain),
      lte: vi.fn(() => chain),
      or: vi.fn(() => chain),
      order: vi.fn(() => chain),
      limit: vi.fn(() => Promise.resolve({ data: getRows(), error: null })),
      then: (resolve: (val: { data: unknown[]; error: null }) => void) =>
        Promise.resolve({ data: getRows(), error: null }).then(resolve),
    };
    return chain;
  };

  return {
    supabase: {
      from: vi.fn((table: string) => {
        if (table === 'shifts') return makeChain(() => mockShiftsRows);
        if (table === 'organizations') return makeChain(() => [{ id: 'org-1', name: 'حلواني لينزا' }]);
        if (table === 'profiles') return makeChain(() => [{ id: 'cashier-1', full_name: 'أحمد الكاشير' }]);
        if (table === 'pos_terminals') return makeChain(() => [{ id: 'term-1', name: 'كاشير الحلواني' }]);
        if (table === 'orders') {
          return makeChain(() => [
            {
              id: 'ord-1',
              order_number: 'ORD-701',
              created_at: '2026-12-09T11:30:00Z',
              grand_total: 700,
              status: 'PAID',
              total_tax: 0,
              total_discount: 0,
              customer_id: null,
              notes: '',
            },
          ]);
        }
        if (table === 'order_items') {
          return makeChain(() => [
            {
              id: 'oi-1',
              order_id: 'ord-1',
              product_id: 'p-18',
              quantity: 2,
              unit_price: 350,
              total_price: 700,
              notes: 'تغليف خاص',
            },
          ]);
        }
        if (table === 'payments') {
          return makeChain(() => [{ order_id: 'ord-1', payment_method: 'CASH' }]);
        }
        return makeChain(() => []);
      }),
      rpc: (...args: unknown[]) => rpcMock(...(args as [string])),
    },
  };
});

import CashierShiftsHistory from './CashierShiftsHistory';

describe('CashierShiftsHistory sold items drill-down', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockShiftsRows = [
      {
        id: 'shift-1',
        organization_id: 'org-1',
        user_id: 'cashier-1',
        terminal_id: 'term-1',
        start_time: '2026-12-09T09:00:00Z',
        end_time: '2026-12-09T17:00:00Z',
        status: 'CLOSED',
        opening_balance: 500,
        actual_cash: 1200,
        expected_cash: 1200,
        difference: 0,
        total_gross_sales: 700,
        total_cash_sales: 700,
        created_at: '2026-12-09T09:00:00Z',
      },
    ];
  });

  it('displays line items inside shift orders and aggregates sold items in dedicated tab', async () => {
    render(
      <MemoryRouter>
        <CashierShiftsHistory />
      </MemoryRouter>
    );

    const detailsBtn = await screen.findByText('الفواتير والحركات');
    expect(screen.queryByText('إغلاق الوردية')).toBeNull();
    fireEvent.click(detailsBtn);

    await waitFor(() => {
      expect(screen.getByText('ORD-701')).toBeDefined();
      expect(screen.getByText('تورتة 18 هاف')).toBeDefined();
      expect(screen.getByText('(تغليف خاص)')).toBeDefined();
    });

    fireEvent.click(screen.getByText(/الأصناف المباعة في الوردية/));
    expect(screen.getByText('تورتة 18 هاف')).toBeDefined();
    expect(screen.getByText('التورت › تورت مقاس 18')).toBeDefined();
    expect(screen.getByText('2.00 تورتة')).toBeDefined();
  });

  it('allows closing an OPEN shift directly from CashierShiftsHistory via get_shift_summary and close_shift', async () => {
    mockShiftsRows = [
      {
        id: '8a500b11-0000-4000-8000-000000000000',
        organization_id: 'org-1',
        user_id: 'cashier-1',
        terminal_id: 'term-1',
        start_time: '2026-12-31T07:22:00Z',
        end_time: null,
        status: 'OPEN',
        opening_balance: 0,
        total_gross_sales: 0,
        total_cash_sales: 0,
        created_at: '2026-12-31T07:22:00Z',
      },
    ];

    render(
      <MemoryRouter>
        <CashierShiftsHistory />
      </MemoryRouter>
    );

    const closeShiftBtn = await screen.findByText('إغلاق الوردية');
    fireEvent.click(closeShiftBtn);

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith('get_shift_summary', {
        p_shift_id: '8a500b11-0000-4000-8000-000000000000',
      });
      expect(screen.getByText('إغلاق الوردية وجرد النقدية والقنوات')).toBeDefined();
    });

    const confirmCloseBtn = screen.getByText('إغلاق الوردية وترحيل القيد');
    fireEvent.click(confirmCloseBtn);

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith('close_shift', {
        p_shift_id: '8a500b11-0000-4000-8000-000000000000',
        p_actual_cash: 16780,
        p_notes: 'إغلاق إداري للوردية (8a500b) من سجل الورديات',
        p_org_id: 'org-1',
        p_reconciliation: {
          card_slip_total: 10000,
          card_diff: 0,
          instapay_slip_total: 2000,
          instapay_diff: 0,
          wallet_slip_total: 1500,
          wallet_diff: 0,
        },
      });
    });
  });
});
