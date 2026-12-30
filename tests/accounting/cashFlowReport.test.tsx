import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CashFlowReport from '../../modules/accounting/CashFlowReport';
import { supabase } from '../../supabaseClient';
import * as XLSX from 'xlsx';

const mockShowToast = vi.fn();

vi.mock('../../context/ToastContext', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

vi.mock('../../components/ReportHeader', () => ({
  default: ({ title }: { title: string }) => <div data-testid="report-header">{title}</div>,
}));

const mockAccountingValue = {
  organization: { id: 'org-1' },
  accounts: [
    { id: 'acc-cash', code: '1231', name: 'الصندوق الرئيسي', type: 'asset', parent_id: null, is_group: false },
    { id: 'acc-bank', code: '1232', name: 'البنك الأهلي', type: 'asset', parent_id: null, is_group: false },
  ],
  currentUser: { id: 'u1', name: 'محاسب', role: 'admin', organization_id: 'org-1' },
  currentSelectedOrgId: 'org-1',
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

vi.mock('xlsx', () => ({
  utils: {
    book_new: vi.fn(() => ({})),
    aoa_to_sheet: vi.fn((data: any) => ({ data })),
    book_append_sheet: vi.fn(),
  },
  writeFile: vi.fn(),
}));

describe('CashFlowReport server-side pagination & manual filter trigger', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not query on mount, loads page 1 after clicking عرض التقرير, caches pages, searches, and exports', async () => {
    const rpcCalls: Array<{ fn: string; params: Record<string, any> }> = [];

    (supabase.rpc as any).mockImplementation((fn: string, params: Record<string, any>) => {
      rpcCalls.push({ fn, params });
      if (fn !== 'get_cash_flow_report_page_rpc') {
        return Promise.resolve({ data: null, error: null });
      }

      if (params.p_page_size === 5000) {
        return Promise.resolve({
          data: {
            opening_balance: 2000,
            total_in: 12000,
            total_out: 3000,
            closing_balance: 11000,
            unfiltered_count: 120,
            total_count: 120,
            page: 1,
            rows: [
              { id: 'r1', date: '2026-01-05', reference: 'RCV-001', account_id: 'acc-cash', account_name: 'الصندوق الرئيسي', description: 'تحصيل', debit: 500, credit: 0, balance: 2500 },
              { id: 'r2', date: '2026-01-06', reference: 'PAY-001', account_id: 'acc-bank', account_name: 'البنك الأهلي', description: 'صرف', debit: 0, credit: 200, balance: 2300 },
            ],
          },
          error: null,
        });
      }

      if (params.p_search === 'PAY-055') {
        return Promise.resolve({
          data: {
            opening_balance: 2000,
            total_in: 12000,
            total_out: 3000,
            closing_balance: 11000,
            unfiltered_count: 120,
            total_count: 1,
            page: 1,
            rows: [
              { id: 'r55', date: '2026-05-01', reference: 'PAY-055', account_id: 'acc-cash', account_name: 'الصندوق الرئيسي', description: 'سند 55', debit: 0, credit: 300, balance: 9700 },
            ],
          },
          error: null,
        });
      }

      if (params.p_page === 2) {
        return Promise.resolve({
          data: {
            opening_balance: 2000,
            total_in: 12000,
            total_out: 3000,
            closing_balance: 11000,
            unfiltered_count: 120,
            total_count: 120,
            page: 2,
            rows: [
              { id: 'r51', date: '2026-04-10', reference: 'RCV-051', account_id: 'acc-cash', account_name: 'الصندوق الرئيسي', description: 'صفحة 2', debit: 100, credit: 0, balance: 8100 },
            ],
          },
          error: null,
        });
      }

      return Promise.resolve({
        data: {
          opening_balance: 2000,
          total_in: 12000,
          total_out: 3000,
          closing_balance: 11000,
          unfiltered_count: 120,
          total_count: 120,
          page: 1,
          rows: [
            { id: 'r1', date: '2026-01-05', reference: 'RCV-001', account_id: 'acc-cash', account_name: 'الصندوق الرئيسي', description: 'تحصيل', debit: 500, credit: 0, balance: 2500 },
          ],
        },
        error: null,
      });
    });

    const { container } = render(<CashFlowReport />);

    // 1. On initial open: NO database query runs automatically
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(supabase.from).not.toHaveBeenCalled();
    expect(screen.getByText('حدد الحساب والفترة الزمنية ثم اضغط على «عرض التقرير» لعرض حركة الصندوق والبنوك.')).toBeTruthy();

    // Changing account or dates before clicking عرض التقرير still does NOT fetch
    const accountSelect = container.querySelector('select') as HTMLSelectElement;
    fireEvent.change(accountSelect, { target: { value: 'acc-cash' } });
    const dateInputs = container.querySelectorAll('input[type="date"]');
    fireEvent.change(dateInputs[0], { target: { value: '2026-02-01' } });
    expect(supabase.rpc).not.toHaveBeenCalled();

    // 2. Click عرض التقرير -> executes exactly 1 RPC call for page 1
    fireEvent.click(screen.getByRole('button', { name: /عرض التقرير/i }));

    await waitFor(() => {
      expect(screen.getByText('RCV-001')).toBeTruthy();
    });

    expect(supabase.from).not.toHaveBeenCalled();
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe('get_cash_flow_report_page_rpc');
    expect(rpcCalls[0].params.p_account_ids).toEqual(['acc-cash']);
    expect(rpcCalls[0].params.p_start_date).toBe('2026-02-01');
    expect(rpcCalls[0].params.p_page).toBe(1);
    expect(rpcCalls[0].params.p_page_size).toBe(50);
    expect(screen.getByText('عرض 1–1 من أصل 120 حركة')).toBeTruthy();
    expect(screen.getAllByText((11000).toLocaleString()).length).toBeGreaterThan(0);

    // Changing date after a search shows pending hint without auto-fetching
    fireEvent.change(dateInputs[1], { target: { value: '2026-06-30' } });
    expect(screen.getByText('تم تعديل الفلاتر — اضغط على «عرض التقرير» لتحديث النتائج.')).toBeTruthy();
    expect(rpcCalls).toHaveLength(1);

    // 3. Next page calls RPC page 2 using applied filters
    fireEvent.click(screen.getByRole('button', { name: 'الصفحة التالية' }));
    await waitFor(() => {
      expect(screen.getByText('RCV-051')).toBeTruthy();
    });
    expect(rpcCalls.some(c => c.params.p_page === 2)).toBe(true);

    // 4. Previous page hits in-memory page cache (no extra RPC call!)
    const callsBeforeBack = rpcCalls.length;
    fireEvent.click(screen.getByRole('button', { name: 'الصفحة السابقة' }));
    await waitFor(() => {
      expect(screen.getByText('RCV-001')).toBeTruthy();
    });
    expect(rpcCalls.length).toBe(callsBeforeBack);

    // 5. Excel export fetches full rows cleanly via export chunk size 5000
    fireEvent.click(screen.getByRole('button', { name: /تصدير Excel/i }));
    await waitFor(() => {
      expect(XLSX.writeFile).toHaveBeenCalledTimes(1);
    });
    expect(rpcCalls.some(c => c.params.p_page_size === 5000)).toBe(true);

    // 6. Search via Enter triggers server search immediately while keeping period closing balance 11,000
    const searchInput = screen.getByPlaceholderText('مرجع أو بيان...');
    fireEvent.change(searchInput, { target: { value: 'PAY-055' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByText('PAY-055')).toBeTruthy();
    });
    expect(screen.getByText('عرض 1–1 من أصل 1 حركة')).toBeTruthy();
    expect(screen.getAllByText((11000).toLocaleString()).length).toBeGreaterThan(0);
  });
});
