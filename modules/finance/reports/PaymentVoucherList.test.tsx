import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockAccountingValue = vi.hoisted(() => ({
  currentUser: { id: 'demo-user', role: 'demo', organization_id: 'org-1' },
  vouchers: [
    {
      id: 'pv-1',
      type: 'payment',
      voucher_number: 'PV-1001',
      date: '2026-12-13',
      amount: 400,
      description: 'سداد من الخزينة الرئيسية',
      payment_method: 'cash',
      treasury_account_id: 'acc-cash-1',
      subType: 'supplier',
      party_id: 'sup-1',
      party_name: 'مورد أ',
    },
    {
      id: 'pv-2',
      type: 'payment',
      voucher_number: 'PV-1002',
      date: '2026-12-13',
      amount: 250,
      description: 'صرف مصروف من خزينة الفرع',
      payment_method: 'cash',
      treasury_account_id: 'acc-cash-2',
      party_name: 'مصروف فرع',
    },
  ],
  selectedFiscalYear: 2026,
  suppliers: [{ id: 'sup-1', name: 'مورد أ', code: 'S1' }],
  accounts: [
    { id: 'acc-cash-1', name: 'الخزينة الرئيسية', code: '1231', isGroup: false },
    { id: 'acc-cash-2', name: 'خزينة فرع الجمهورية', code: '1232', isGroup: false },
  ],
  costCenters: [],
  organization: { id: 'org-1', name: 'حلواني لينزا' },
}));

vi.mock('../../../context/AccountingContext', () => ({
  useAccounting: () => mockAccountingValue,
}));

const mockToast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('../../../context/ToastContext', () => ({
  useToast: () => mockToast,
}));

vi.mock('../../../supabaseClient', () => ({
  supabase: {
    rpc: vi.fn(() => ({
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    })),
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({ data: [], error: null, count: 0 }),
    })),
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
    },
  },
}));

import PaymentVoucherList from './PaymentVoucherList';

describe('PaymentVoucherList treasury filter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('filters payment vouchers and stats by selected treasury account', () => {
    render(
      <MemoryRouter>
        <PaymentVoucherList />
      </MemoryRouter>
    );

    expect(screen.getByText('PV-1001')).toBeDefined();
    expect(screen.getByText('PV-1002')).toBeDefined();

    const treasurySelect = screen.getByLabelText('تصفية حسب الخزينة') as HTMLSelectElement;
    fireEvent.change(treasurySelect, { target: { value: 'acc-cash-2' } });

    expect(screen.queryByText('PV-1001')).toBeNull();
    expect(screen.getByText('PV-1002')).toBeDefined();
    expect(screen.getAllByText('250.00').length).toBeGreaterThanOrEqual(2);
  });
});
