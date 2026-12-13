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

vi.mock('../../../../supabaseClient', () => {
  const shiftRow = {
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
  };

  const makeChain = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      in: vi.fn(() => chain),
      gte: vi.fn(() => chain),
      lte: vi.fn(() => chain),
      or: vi.fn(() => chain),
      order: vi.fn(() => chain),
      limit: vi.fn(() => Promise.resolve({ data: rows, error: null })),
      then: (resolve: (val: { data: unknown[]; error: null }) => void) =>
        Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return chain;
  };

  return {
    supabase: {
      from: vi.fn((table: string) => {
        if (table === 'shifts') return makeChain([shiftRow]);
        if (table === 'organizations') return makeChain([{ id: 'org-1', name: 'حلواني لينزا' }]);
        if (table === 'profiles') return makeChain([{ id: 'cashier-1', full_name: 'أحمد الكاشير' }]);
        if (table === 'pos_terminals') return makeChain([{ id: 'term-1', name: 'كاشير الحلواني' }]);
        if (table === 'orders') {
          return makeChain([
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
          return makeChain([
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
          return makeChain([{ order_id: 'ord-1', payment_method: 'CASH' }]);
        }
        return makeChain([]);
      }),
      rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    },
  };
});

import CashierShiftsHistory from './CashierShiftsHistory';

describe('CashierShiftsHistory sold items drill-down', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('displays line items inside shift orders and aggregates sold items in dedicated tab', async () => {
    render(
      <MemoryRouter>
        <CashierShiftsHistory />
      </MemoryRouter>
    );

    const detailsBtn = await screen.findByText('الفواتير والحركات');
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
});
