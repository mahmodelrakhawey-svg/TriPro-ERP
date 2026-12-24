import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import EmployeeAdvances from '../../modules/hr/components/EmployeeAdvances';

const { mockFrom, mockShowToast } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockShowToast: vi.fn(),
}));

const VALID_ORG_ID = '11111111-1111-4111-8111-111111111111';
const VALID_TREASURY_ID = '33333333-3333-4333-8333-333333333333';

const SAMPLE_ADVANCES = [
  {
    id: 'adv-1',
    employee_id: 'emp-1',
    amount: 1000,
    request_date: '2026-12-01',
    status: 'paid',
    treasury_account_id: VALID_TREASURY_ID,
    notes: 'سلفة أول ديسمبر',
    employees: { full_name: 'أحمد محمد', department: 'المصنع', position: 'فني', basic_salary: 5000 },
  },
  {
    id: 'adv-2',
    employee_id: 'emp-2',
    amount: 1500,
    advance_date: '2026-12-15',
    status: 'paid',
    treasury_account_id: VALID_TREASURY_ID,
    notes: 'سلفة منتصف ديسمبر',
    employees: { full_name: 'محمود علي', department: 'الإدارة', position: 'محاسب', basic_salary: 7000 },
  },
  {
    id: 'adv-3',
    employee_id: 'emp-3',
    amount: 2000,
    request_date: null,
    advance_date: null,
    created_at: '2026-11-20T10:30:00Z',
    status: 'deducted',
    treasury_account_id: VALID_TREASURY_ID,
    notes: 'سلفة نوفمبر',
    employees: { full_name: 'خالد حسن', department: 'المبيعات', position: 'مندوب', basic_salary: 6000 },
  },
];

vi.mock('../../supabaseClient', () => ({
  supabase: {
    rpc: vi.fn(),
    from: mockFrom,
    auth: {
      getSession: vi.fn(async () => ({ data: { session: null } })),
    },
  },
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    addEntry: vi.fn(),
    getSystemAccount: () => undefined,
    accounts: [
      { id: VALID_TREASURY_ID, code: '1231', name: 'الخزينة الرئيسية', isGroup: false },
    ],
    currentUser: { id: 'user-1', role: 'admin', organization_id: VALID_ORG_ID },
    currentSelectedOrgId: VALID_ORG_ID,
    organization: { id: VALID_ORG_ID, name: 'شركة اختبار' },
    refreshData: vi.fn(),
  }),
}));

vi.mock('../../context/ToastContext', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

vi.mock('../../components/EmployeeSearchSelect', () => ({
  default: () => <div data-testid="emp-select" />,
}));

describe('EmployeeAdvances date filter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation((table: string) => {
      const chain: Record<string, any> = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        is: vi.fn(() => chain),
        or: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        range: vi.fn(async () => ({
          data: table === 'employee_advances' ? SAMPLE_ADVANCES : [],
          error: null,
        })),
        maybeSingle: vi.fn(async () => ({ data: null, error: null })),
        then: (resolve: any) => {
          if (table === 'employees') {
            return Promise.resolve({ data: [], error: null }).then(resolve);
          }
          if (table === 'accounts') {
            return Promise.resolve({
              data: [{ id: VALID_TREASURY_ID, code: '1231', name: 'الخزينة الرئيسية', is_group: false }],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return chain;
    });
  });

  it('filters advances by date range (from / to) and clears the filter', async () => {
    render(<EmployeeAdvances />);

    await waitFor(() => {
      expect(screen.getByText('أحمد محمد')).toBeTruthy();
      expect(screen.getByText('محمود علي')).toBeTruthy();
      expect(screen.getByText('خالد حسن')).toBeTruthy();
    });

    const fromInput = screen.getByLabelText('من تاريخ') as HTMLInputElement;
    const toInput = screen.getByLabelText('إلى تاريخ') as HTMLInputElement;

    // Filter from 2026-12-01 onwards -> excludes 2026-11-20
    fireEvent.change(fromInput, { target: { value: '2026-12-01' } });
    expect(screen.getByText('أحمد محمد')).toBeTruthy();
    expect(screen.getByText('محمود علي')).toBeTruthy();
    expect(screen.queryByText('خالد حسن')).toBeNull();

    // Filter to 2026-12-10 -> only adv-1 (2026-12-01) remains
    fireEvent.change(toInput, { target: { value: '2026-12-10' } });
    expect(screen.getByText('أحمد محمد')).toBeTruthy();
    expect(screen.queryByText('محمود علي')).toBeNull();
    expect(screen.queryByText('خالد حسن')).toBeNull();

    // Clear date filter -> all 3 advances reappear
    fireEvent.click(screen.getByText('مسح التاريخ'));
    expect(fromInput.value).toBe('');
    expect(toInput.value).toBe('');
    expect(screen.getByText('أحمد محمد')).toBeTruthy();
    expect(screen.getByText('محمود علي')).toBeTruthy();
    expect(screen.getByText('خالد حسن')).toBeTruthy();
  });

  it('supports filtering a single day using the "اليوم" button', async () => {
    render(<EmployeeAdvances />);

    await waitFor(() => {
      expect(screen.getByText('أحمد محمد')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('اليوم'));

    const fromInput = screen.getByLabelText('من تاريخ') as HTMLInputElement;
    const toInput = screen.getByLabelText('إلى تاريخ') as HTMLInputElement;
    expect(fromInput.value).not.toBe('');
    expect(fromInput.value).toBe(toInput.value);
    expect(screen.getByText('لا توجد سلف مطابقة للبحث أو التصفية الحالية')).toBeTruthy();
  });
});
