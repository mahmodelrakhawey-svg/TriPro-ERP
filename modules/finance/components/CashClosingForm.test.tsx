import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import CashClosingForm from './CashClosingForm';

const mockShowToast = vi.fn();
const mockAddEntry = vi.fn();
const mockRpc = vi.fn();

let mockCurrentUser: any = { id: 'u1', role: 'admin', organization_id: '11111111-1111-1111-1111-111111111111' };

vi.mock('../../../context/AccountingContext', () => ({
  useAccounting: () => ({
    accounts: [
      { id: '22222222-2222-2222-2222-222222222222', code: '12301', name: 'الخزينة الرئيسية', isGroup: false },
      { id: '33333333-3333-3333-3333-333333333333', code: '4101', name: 'المبيعات', isGroup: false },
    ],
    currentUser: mockCurrentUser,
    addEntry: mockAddEntry,
    settings: {},
    currentSelectedOrgId: '11111111-1111-1111-1111-111111111111',
  }),
}));

vi.mock('../../../context/ToastContext', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

vi.mock('../../../supabaseClient', () => ({
  supabase: {
    rpc: (...args: any[]) => mockRpc(...args),
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            order: () => ({
              limit: () => Promise.resolve({ data: [], error: null }),
            }),
            range: () => Promise.resolve({ data: [], error: null }),
          }),
          order: () => ({
            limit: () => Promise.resolve({ data: [], error: null }),
          }),
        }),
      }),
    }),
  },
}));

describe('💰 CashClosingForm Component Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCurrentUser = { id: 'u1', role: 'admin', organization_id: '11111111-1111-1111-1111-111111111111' };
    mockRpc.mockResolvedValue({
      data: [{ account_id: '22222222-2222-2222-2222-222222222222', closing_balance: 8500 }],
      error: null,
    });
  });

  it('يعرض حسابات الخزينة/الصندوق فقط ويستبعد حسابات المبيعات', () => {
    render(<CashClosingForm />);
    expect(screen.getByText(/الخزينة الرئيسية/)).toBeTruthy();
    expect(screen.queryByText(/المبيعات/)).toBeNull();
  });

  it('يعرض الرصيد التجريبي في وضع demo', async () => {
    mockCurrentUser = { id: 'demo-1', role: 'demo', organization_id: '11111111-1111-1111-1111-111111111111' };
    render(<CashClosingForm />);
    await waitFor(() => {
      expect(screen.getByDisplayValue('12500')).toBeTruthy();
    });
  });
});
