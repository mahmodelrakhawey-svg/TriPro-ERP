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
  suppliers: [
    { id: 'sup-1', name: 'شركة الأمل للتوريدات', code: 'S1', phone: '01099887766', balance: 1500 },
    { id: 'sup-2', name: 'مؤسسة النور الحديثة', code: 'S2', phone: '01122334455', balance: 0 },
  ],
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

  it('supports smart Arabic supplier search, payment stats badge, activity filter, and quick action bar', () => {
    render(
      <MemoryRouter>
        <PaymentVoucherList />
      </MemoryRouter>
    );

    const supplierTrigger = screen.getByRole('button', { name: 'تصفية حسب المورد' });
    fireEvent.click(supplierTrigger);

    // زر فلترة الموردين الذين لديهم صرف فقط (مورد واحد فقط لديه سند صرف في البيانات التجريبية)
    const activeOnlyToggle = screen.getByRole('button', { name: 'لديهم صرف (1)' });
    fireEvent.click(activeOnlyToggle);
    expect(screen.queryByText('مؤسسة النور الحديثة')).toBeNull();
    expect(screen.getByText('شركة الأمل للتوريدات')).toBeDefined();

    // إعادة إظهار الكل ثم البحث الذكي بدون همزة ("الامل")
    fireEvent.click(activeOnlyToggle);
    expect(screen.getByText('مؤسسة النور الحديثة')).toBeDefined();

    const searchInput = screen.getByPlaceholderText('ابحث بالاسم، الكود، الهاتف، أو الرقم الضريبي...');
    fireEvent.change(searchInput, { target: { value: 'الامل' } });

    expect(screen.queryByText('مؤسسة النور الحديثة')).toBeNull();
    const matchedRow = screen.getByText((_, el) => el?.tagName === 'BUTTON' && el.className.includes('combobox-item') && Boolean(el.textContent?.includes('شركة الأمل للتوريدات')));
    fireEvent.click(matchedRow);

    // يتم تصفية السندات ليظهر سند المورد فقط مع شريط الإجراءات السريع
    expect(screen.getByText('PV-1001')).toBeDefined();
    expect(screen.queryByText('PV-1002')).toBeNull();
    expect(screen.getByRole('button', { name: 'سند صرف للمورد' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'كشف حساب' })).toBeDefined();
  });
});
