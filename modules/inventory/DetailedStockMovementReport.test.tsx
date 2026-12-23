import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import DetailedStockMovementReport from './DetailedStockMovementReport';

const mockGetSession = vi.fn();
const mockFrom = vi.fn();

vi.mock('../../supabaseClient', () => ({
  supabase: {
    auth: {
      getSession: (...args: any[]) => mockGetSession(...args),
    },
    from: (...args: any[]) => mockFrom(...args),
  },
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    products: [
      { id: 'prod-1', name: 'صنف اختبار', sku: 'SKU-1', unit: 'قطعة', base_uom_id: null, stock: 10 },
    ],
    warehouses: [
      { id: 'wh-1', name: 'المستودع الرئيسي' },
    ],
    settings: { currency: 'SAR' },
    currentUser: { role: 'demo' },
    selectedFiscalYear: '2026',
    fiscalYearRange: { startDate: '2026-01-01', endDate: '2026-12-31' },
  }),
}));

vi.mock('../../components/ReportHeader', () => ({
  default: ({ title }: { title: string }) => <div data-testid="report-header">{title}</div>,
}));

vi.mock('../../components/PaginationBar', () => ({
  default: () => <div data-testid="pagination-bar" />,
}));

vi.mock('../../components/ProductSearchSelect', () => ({
  default: ({ value, onChange }: { value: string; onChange: (id: string) => void }) => (
    <select aria-label="الصنف" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">-- كل الأصناف --</option>
      <option value="prod-1">صنف اختبار</option>
    </select>
  ),
}));

vi.mock('../../services/balanceService', () => ({
  fetchCompleteDataset: vi.fn().mockResolvedValue([]),
}));

describe('DetailedStockMovementReport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockFrom.mockImplementation(() => ({
      select: vi.fn().mockResolvedValue({ data: [] }),
    }));
  });

  it('does not fetch movements on mount or when filters change, and only searches when clicking عرض', async () => {
    render(<DetailedStockMovementReport />);

    // Initial state: prompt is shown, KPI cards and movement rows are not rendered yet
    expect(
      screen.getByText(/حدد الفلاتر المطلوبة \(الفترة، الصنف، المستودع\) ثم اضغط على «عرض» لبدء البحث/)
    ).toBeDefined();
    expect(screen.queryByText(/إجمالي كمية الوارد/)).toBeNull();
    expect(screen.queryByText('PINV-D-01')).toBeNull();
    expect(mockGetSession).not.toHaveBeenCalled();

    // Changing filter values should still not trigger a search
    const warehouseSelect = screen.getByDisplayValue('-- كل المستودعات --');
    fireEvent.change(warehouseSelect, { target: { value: 'wh-1' } });

    expect(screen.queryByText('PINV-D-01')).toBeNull();
    expect(screen.queryByText(/إجمالي كمية الوارد/)).toBeNull();

    // Clicking "عرض" triggers the search and renders KPI cards + results
    fireEvent.click(screen.getByRole('button', { name: /عرض/ }));

    await waitFor(() => {
      expect(screen.getByText(/إجمالي كمية الوارد/)).toBeDefined();
      expect(screen.getByText('PINV-D-01')).toBeDefined();
      expect(screen.getByText('INV-D-01')).toBeDefined();
    });
  });
});
