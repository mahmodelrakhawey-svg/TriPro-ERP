import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import MaterialRequestsList from '../../modules/manufacturing/components/MaterialRequestsList';
import CashFlowReport from '../../modules/accounting/CashFlowReport';
import GeneralLedger from '../../modules/accounting/GeneralLedger';
import { supabase } from '../../supabaseClient';

const mockShowToast = vi.fn();

vi.mock('../../context/ToastContext', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

vi.mock('../../components/ReportHeader', () => ({
  default: ({ title }: { title: string }) => <div data-testid="report-header">{title}</div>,
}));

const mockAccounts = [
  { id: 'acc-cash', code: '1231', name: 'الصندوق الرئيسي', type: 'asset', parent_id: null, is_group: false },
  { id: 'acc-bank', code: '1232', name: 'البنك الأهلي', type: 'asset', parent_id: null, is_group: false },
];

const mockAccountingValue = {
  organization: { id: 'org-1' },
  accounts: mockAccounts,
  currentUser: { id: 'u1', name: 'محاسب', role: 'admin', organization_id: 'org-1' },
  currentSelectedOrgId: 'org-1',
  customers: [],
  selectedFiscalYear: 2026,
  fiscalYearRange: { startDate: '2026-01-01', endDate: '2026-12-31' },
};

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => mockAccountingValue,
}));

vi.mock('../../supabaseClient', () => ({
  supabase: {
    from: vi.fn(),
    rpc: vi.fn(),
  },
}));

describe('Pagination across MaterialRequestsList, CashFlowReport, and GeneralLedger', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('MaterialRequestsList uses server-side range pagination and advances pages cleanly', async () => {
    const rangeCalls: Array<[number, number]> = [];
    const chain: any = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      ilike: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockReturnThis(),
      range: vi.fn((from: number, to: number) => {
        rangeCalls.push([from, to]);
        return Promise.resolve({
          data: [
            {
              id: `req-${from}`,
              request_number: `MR-${from + 1}`,
              status: 'pending',
              mfg_production_orders: { order_number: 'PO-1', products: { name: 'تورتة' } },
              mfg_material_request_items: [],
            },
          ],
          count: 45,
          error: null,
        });
      }),
    };
    (supabase.from as any).mockReturnValue(chain);

    render(<MaterialRequestsList />);

    await waitFor(() => {
      expect(screen.getByText('MR-1')).toBeTruthy();
    });
    expect(rangeCalls[0]).toEqual([0, 19]);
    expect(screen.getByText('عرض 1–1 من أصل 45 طلب')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'الصفحة التالية' }));

    await waitFor(() => {
      expect(screen.getByText('MR-21')).toBeTruthy();
    });
    expect(rangeCalls[1]).toEqual([20, 39]);
  });

  it('CashFlowReport fetches opening balance via RPC and paginates rows while preserving full totals', async () => {
    const mockLines = Array.from({ length: 60 }, (_, idx) => ({
      id: `cf-${idx + 1}`,
      debit: 100,
      credit: 0,
      description: `حركة ${idx + 1}`,
      account_id: 'acc-cash',
      journal_entries: {
        id: `je-${idx + 1}`,
        transaction_date: '2026-03-01',
        reference: `REF-${String(idx + 1).padStart(3, '0')}`,
        description: `بيان ${idx + 1}`,
        status: 'posted',
        organization_id: 'org-1',
      },
    }));

    const chain: any = {
      select: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lte: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({ data: mockLines, error: null }),
    };
    (supabase.from as any).mockReturnValue(chain);
    (supabase.rpc as any).mockResolvedValue({ data: 1000, error: null });

    render(<CashFlowReport />);

    // Does not query until filters are confirmed via عرض التقرير
    expect(supabase.from).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /عرض التقرير/i }));

    await waitFor(() => {
      expect(screen.getByText('REF-001')).toBeTruthy();
    });

    // Page 1 shows 50 rows out of 60, while summary totalIn stays 6,000 (60 * 100) and closing is 7,000
    expect(screen.getByText('عرض 1–50 من أصل 60 حركة')).toBeTruthy();
    expect(screen.queryByText('REF-055')).toBeNull();
    expect(screen.getAllByText((6000).toLocaleString()).length).toBeGreaterThan(0);
    expect(screen.getAllByText((7000).toLocaleString()).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'الصفحة التالية' }));

    await waitFor(() => {
      expect(screen.getByText('REF-055')).toBeTruthy();
    });
    expect(screen.getByText('عرض 51–60 من أصل 60 حركة')).toBeTruthy();
  });

  it('GeneralLedger paginates server-side with accurate carried running balance across pages', async () => {
    const page1Lines = Array.from({ length: 50 }, (_, idx) => ({
      id: `gl-${idx + 1}`,
      debit: 10,
      credit: 0,
      journal_entries: {
        id: `je-${idx + 1}`,
        transaction_date: '2026-02-01',
        reference: `GL-${idx + 1}`,
        description: `قيد ${idx + 1}`,
        status: 'posted',
      },
    }));
    const page2Lines = [
      {
        id: 'gl-51',
        debit: 25,
        credit: 0,
        journal_entries: {
          id: 'je-51',
          transaction_date: '2026-02-02',
          reference: 'GL-51',
          description: 'قيد 51',
          status: 'posted',
        },
      },
    ];

    const chain: any = {
      select: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lte: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn((from: number) => {
        if (from === 0) {
          return Promise.resolve({ data: page1Lines, count: 51, error: null });
        }
        return Promise.resolve({ data: page2Lines, count: 51, error: null });
      }),
    };
    (supabase.from as any).mockReturnValue(chain);
    (supabase.rpc as any).mockResolvedValue({ data: 100, error: null });

    render(
      <BrowserRouter>
        <GeneralLedger />
      </BrowserRouter>
    );

    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0], { target: { value: 'acc-cash' } });
    fireEvent.click(screen.getByRole('button', { name: /عرض التقرير/i }));

    await waitFor(() => {
      expect(screen.getByText('GL-1')).toBeTruthy();
    });
    expect(screen.getByText('عرض 1–50 من أصل 51 حركة')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'الصفحة التالية' }));

    await waitFor(() => {
      expect(screen.getByText('GL-51')).toBeTruthy();
    });
    // Opening 100 + 50 * 10 = 600 carried into page 2; + 25 = 625.00
    expect(screen.getByText('600.00')).toBeTruthy();
    expect(screen.getAllByText('625.00').length).toBeGreaterThan(0);
    expect(screen.getByText('عرض 51–51 من أصل 51 حركة')).toBeTruthy();
  });
});
