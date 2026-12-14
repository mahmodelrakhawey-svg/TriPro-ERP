import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PurchaseAnalysisReport from '../../modules/purchases/PurchaseAnalysisReport';
import { fetchCompleteDataset } from '../../services/balanceService';
import { supabase } from '../../supabaseClient';

const mockShowToast = vi.fn();

vi.mock('../../context/ToastContext', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

vi.mock('../../components/ReportHeader', () => ({
  default: ({ title }: { title: string }) => <div data-testid="report-header">{title}</div>,
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    currentUser: { id: 'u1', name: 'مراجع', role: 'admin', organization_id: 'org-1' },
    currentSelectedOrgId: 'org-1',
    effectiveOrgId: 'org-1',
    selectedFiscalYear: 2026,
    fiscalYearRange: { startDate: '2026-01-01', endDate: '2026-12-31' },
    suppliers: [{ id: 'sup-1', name: 'مورد الاختبار' }],
    categories: [{ id: 'cat-1', name: 'خامات' }],
  }),
}));

vi.mock('../../services/balanceService', () => ({
  fetchCompleteDataset: vi.fn(),
}));

vi.mock('../../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: vi.fn(),
    },
    from: vi.fn(),
  },
}));

describe('PurchaseAnalysisReport pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    (supabase.auth.getUser as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { user: { id: 'u1', user_metadata: { org_id: 'org-1' } } },
      error: null,
    });

    const uomsChain = {
      select: vi.fn().mockReturnThis(),
      or: vi.fn().mockResolvedValue({
        data: [{ id: 'uom-kg', name: 'كجم', ratio: 1, uom_type: 'reference', category_id: 'uc-1', organization_id: 'org-1' }],
        error: null,
      }),
    };
    const itemsChain = {
      select: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lte: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    (supabase.from as unknown as ReturnType<typeof vi.fn>).mockImplementation((table: string) =>
      table === 'uoms' ? uomsChain : itemsChain
    );

    const mockItems = Array.from({ length: 60 }, (_, idx) => {
      const code = String(idx + 1).padStart(3, '0');
      const productObj = {
        id: `prod-${code}`,
        name: `خامة رقم ${code}`,
        sku: `SKU-${code}`,
        unit: 'كجم',
        base_uom_id: 'uom-kg',
        purchase_uom_id: 'uom-kg',
        category_id: 'cat-1',
        item_categories: { id: 'cat-1', name: 'خامات' },
      };
      return [
        {
          id: `item-new-${code}`,
          quantity: 10,
          unit_price: 110 + (idx % 10),
          uom_id: 'uom-kg',
          product_id: `prod-${code}`,
          purchase_invoice_id: `inv-new-${code}`,
          uoms: { id: 'uom-kg', name: 'كجم', ratio: 1, uom_type: 'reference' },
          purchase_invoices: {
            id: `inv-new-${code}`,
            invoice_number: `PINV-NEW-${code}`,
            invoice_date: '2026-10-10',
            status: 'posted',
            supplier_id: 'sup-1',
            organization_id: 'org-1',
            suppliers: { id: 'sup-1', name: 'مورد الاختبار' },
          },
          products: productObj,
        },
        {
          id: `item-old-${code}`,
          quantity: 10,
          unit_price: 100,
          uom_id: 'uom-kg',
          product_id: `prod-${code}`,
          purchase_invoice_id: `inv-old-${code}`,
          uoms: { id: 'uom-kg', name: 'كجم', ratio: 1, uom_type: 'reference' },
          purchase_invoices: {
            id: `inv-old-${code}`,
            invoice_number: `PINV-OLD-${code}`,
            invoice_date: '2026-09-10',
            status: 'posted',
            supplier_id: 'sup-1',
            organization_id: 'org-1',
            suppliers: { id: 'sup-1', name: 'مورد الاختبار' },
          },
          products: productObj,
        },
      ];
    }).flat();

    let callNum = 0;
    (fetchCompleteDataset as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      callNum += 1;
      return callNum % 2 === 1 ? [] : mockItems;
    });
  });

  it('paginates price comparison rows (50 per page) and resets to page 1 on search', async () => {
    render(<PurchaseAnalysisReport />);

    await waitFor(() => {
      expect(screen.getByText('عرض 1–50 من أصل 60 صنف')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'الصفحة التالية' }));

    await waitFor(() => {
      expect(screen.getByText('عرض 51–60 من أصل 60 صنف')).toBeTruthy();
    });

    const searchInput = screen.getByPlaceholderText(/اكتب اسم الصنف/i);
    fireEvent.change(searchInput, { target: { value: '001' } });

    await waitFor(() => {
      expect(screen.getByText('خامة رقم 001')).toBeTruthy();
      expect(screen.getByText('عرض 1–1 من أصل 1 صنف')).toBeTruthy();
    });
  });
});
