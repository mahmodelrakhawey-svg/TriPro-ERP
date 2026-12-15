import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import WorkOrderManager from './WorkOrderManager';
import { useAccounting } from '../../../context/AccountingContext';
import { useToast } from '../../../context/ToastContext';
import { useAuth } from '../../../context/AuthContext';

const mockOrders = [
  {
    id: 'wo-1',
    order_number: 'WO-1001',
    product_id: 'prod-1',
    warehouse_id: 'wh-1',
    quantity_to_produce: 25,
    start_date: '2026-12-01',
    status: 'draft',
    notes: 'تشغيلة صباحية',
    products: { name: 'تورتة شوكولاتة فاخرة', sku: 'TRT-100' },
    warehouses: { name: 'مخزن الإنتاج الرئيسي' },
  },
  {
    id: 'wo-2',
    order_number: 'WO-1002',
    product_id: 'prod-2',
    warehouse_id: 'wh-2',
    quantity_to_produce: 50,
    start_date: '2026-12-10',
    status: 'in_progress',
    notes: 'طلبية فرع مدينة نصر',
    products: { name: 'جاتوه فانيليا سادة', sku: 'GAT-200' },
    warehouses: { name: 'مخزن الفرع الثاني' },
  },
  {
    id: 'wo-3',
    order_number: 'WO-1003',
    product_id: 'prod-3',
    warehouse_id: 'wh-1',
    quantity_to_produce: 15,
    start_date: '2026-12-14',
    status: 'completed',
    notes: 'أمر استعواض أسبوعي',
    products: { name: 'كنافة بالمانجو', sku: 'KNF-300' },
    warehouses: { name: 'مخزن الإنتاج الرئيسي' },
  },
];

const mockApprovals = [
  {
    document_id: 'wo-1',
    status: 'PENDING',
    decision_by_name: null,
    workflow: { name: 'اعتماد أوامر التشغيل' },
  },
];

vi.mock('../../../context/AccountingContext', () => ({
  useAccounting: vi.fn(),
}));

vi.mock('../../../context/ToastContext', () => ({
  useToast: vi.fn(),
}));

vi.mock('../../../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../../../services/balanceService', () => ({
  fetchCompleteDataset: vi.fn(async () => mockOrders),
}));

vi.mock('../../../services/approvalWorkflowService', () => ({
  ApprovalWorkflowService: {
    checkAndSubmit: vi.fn(),
  },
}));

vi.mock('../utils/productionExecution', () => ({
  completeOrderLifecycle: vi.fn(),
}));

vi.mock('react-to-print', () => ({
  useReactToPrint: vi.fn(() => vi.fn()),
}));

vi.mock('../components/StageLedger', () => ({
  default: () => <div>StageLedger</div>,
}));

vi.mock('../reports/StageVarianceReport', () => ({
  default: () => <div>StageVarianceReport</div>,
}));

vi.mock('../reports/AdvancedCostingReports', () => ({
  default: () => <div>AdvancedCostingReports</div>,
}));

const mockUpdateEqOrg = vi.fn(async () => ({ error: null }));
const mockUpdateEqId = vi.fn(() => ({ eq: mockUpdateEqOrg }));
const mockUpdate = vi.fn(() => ({ eq: mockUpdateEqId }));

vi.mock('../../../supabaseClient', () => {
  const approvalChain: any = {
    select: vi.fn(() => approvalChain),
    eq: vi.fn(() => approvalChain),
    order: vi.fn(() => approvalChain),
    then: vi.fn((cb: any) => Promise.resolve({ data: mockApprovals, error: null }).then(cb)),
  };

  return {
    supabase: {
      from: vi.fn((table: string) => {
        if (table === 'approval_requests') return approvalChain;
        if (table === 'mfg_production_orders') {
          return {
            update: mockUpdate,
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            then: vi.fn((cb: any) => Promise.resolve({ data: mockOrders, error: null }).then(cb)),
          };
        }
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          order: vi.fn().mockReturnThis(),
          then: vi.fn((cb: any) => Promise.resolve({ data: [], error: null }).then(cb)),
        };
      }),
      rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    },
  };
});

describe('WorkOrderManager Search & Filters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (useAccounting as any).mockReturnValue({
      products: [
        { id: 'prod-1', name: 'تورتة شوكولاتة فاخرة', sku: 'TRT-100', barcode: '62210001', product_type: 'MANUFACTURED' },
        { id: 'prod-2', name: 'جاتوه فانيليا سادة', sku: 'GAT-200', barcode: '62220002', product_type: 'MANUFACTURED' },
        { id: 'prod-3', name: 'كنافة بالمانجو', sku: 'KNF-300', barcode: '62230003', product_type: 'MANUFACTURED' },
      ],
      warehouses: [
        { id: 'wh-1', name: 'مخزن الإنتاج الرئيسي' },
        { id: 'wh-2', name: 'مخزن الفرع الثاني' },
      ],
      settings: { companyName: 'Lenza', address: 'Cairo' },
      organization: { id: 'org-1', name: 'Lenza' },
      currentSelectedOrgId: 'org-1',
    });
    (useAuth as any).mockReturnValue({
      currentUser: { id: 'u-1', name: 'مدير الإنتاج', organization_id: 'org-1' },
    });
    (useToast as any).mockReturnValue({
      showToast: vi.fn(),
    });
  });

  it('renders all orders and filters by order number, Arabic-normalized product name, SKU, barcode, and notes', async () => {
    render(<WorkOrderManager />);

    await waitFor(() => {
      expect(screen.getByText('WO-1001')).toBeDefined();
      expect(screen.getByText('WO-1002')).toBeDefined();
      expect(screen.getByText('WO-1003')).toBeDefined();
    });

    const searchInput = screen.getByLabelText('بحث في أوامر الإنتاج');

    // Search by order number
    fireEvent.change(searchInput, { target: { value: 'WO-1002' } });
    expect(screen.queryByText('WO-1001')).toBeNull();
    expect(screen.getByText('WO-1002')).toBeDefined();
    expect(screen.queryByText('WO-1003')).toBeNull();

    // Search with Arabic normalization (تاء مربوطة -> هاء, أ -> ا)
    fireEvent.change(searchInput, { target: { value: 'تورته شوكولاته' } });
    expect(screen.getByText('WO-1001')).toBeDefined();
    expect(screen.queryByText('WO-1002')).toBeNull();

    // Search by product SKU
    fireEvent.change(searchInput, { target: { value: 'KNF-300' } });
    expect(screen.getByText('WO-1003')).toBeDefined();
    expect(screen.queryByText('WO-1001')).toBeNull();

    // Search by product barcode from context
    fireEvent.change(searchInput, { target: { value: '62220002' } });
    expect(screen.getByText('WO-1002')).toBeDefined();
    expect(screen.queryByText('WO-1003')).toBeNull();

    // Search by notes
    fireEvent.change(searchInput, { target: { value: 'استعواض' } });
    expect(screen.getByText('WO-1003')).toBeDefined();
    expect(screen.queryByText('WO-1002')).toBeNull();

    // Clear search button
    fireEvent.click(screen.getByLabelText('مسح نص البحث'));
    expect(screen.getByText('WO-1001')).toBeDefined();
    expect(screen.getByText('WO-1002')).toBeDefined();
    expect(screen.getByText('WO-1003')).toBeDefined();
  });

  it('filters by status, warehouse, and date range and resets empty results cleanly', async () => {
    render(<WorkOrderManager />);

    await waitFor(() => {
      expect(screen.getByText('WO-1001')).toBeDefined();
    });

    // Status filter: pending_approval
    fireEvent.change(screen.getByLabelText('تصفية حسب الحالة'), { target: { value: 'pending_approval' } });
    expect(screen.getByText('WO-1001')).toBeDefined();
    expect(screen.queryByText('WO-1002')).toBeNull();
    expect(screen.queryByText('WO-1003')).toBeNull();

    // Reset filters
    fireEvent.click(screen.getByText('مسح الفلاتر'));
    expect(screen.getByText('WO-1002')).toBeDefined();

    // Warehouse filter
    fireEvent.change(screen.getByLabelText('تصفية حسب المستودع'), { target: { value: 'wh-2' } });
    expect(screen.queryByText('WO-1001')).toBeNull();
    expect(screen.getByText('WO-1002')).toBeDefined();
    expect(screen.queryByText('WO-1003')).toBeNull();

    // Combine with dateFrom that excludes WO-1002 -> empty match state
    fireEvent.change(screen.getByLabelText('تاريخ البدء من'), { target: { value: '2026-12-12' } });
    expect(screen.getByText('لا توجد أوامر تشغيل مطابقة لبحثك')).toBeDefined();

    // Reset from empty state
    fireEvent.click(screen.getByText('إعادة ضبط البحث والفلاتر'));
    expect(screen.getByText('WO-1001')).toBeDefined();
    expect(screen.getByText('WO-1002')).toBeDefined();
    expect(screen.getByText('WO-1003')).toBeDefined();
  });

  it('shows edit action for draft and in_progress orders (not completed) and updates draft order fields', async () => {
    const mockShowToast = vi.fn();
    (useToast as any).mockReturnValue({ showToast: mockShowToast });

    render(<WorkOrderManager />);

    await waitFor(() => {
      expect(screen.getByText('WO-1001')).toBeDefined();
    });

    expect(screen.getByLabelText('تعديل أمر التشغيل WO-1001')).toBeDefined();
    expect(screen.getByLabelText('تعديل أمر التشغيل WO-1002')).toBeDefined();
    expect(screen.queryByLabelText('تعديل أمر التشغيل WO-1003')).toBeNull();

    // Edit draft order WO-1001
    fireEvent.click(screen.getByLabelText('تعديل أمر التشغيل WO-1001'));
    expect(screen.getByText('تعديل أمر التشغيل (WO-1001)')).toBeDefined();

    fireEvent.change(screen.getByLabelText('الكمية'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('مستودع الإنتاج'), { target: { value: 'wh-2' } });
    fireEvent.change(screen.getByLabelText('تاريخ الانتهاء المتوقع'), { target: { value: '2026-12-05' } });
    fireEvent.change(screen.getByLabelText('ملاحظات'), { target: { value: 'كمية معدلة' } });

    fireEvent.click(screen.getByText('حفظ التعديلات'));

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledWith({
        product_id: 'prod-1',
        warehouse_id: 'wh-2',
        quantity_to_produce: 40,
        start_date: '2026-12-01',
        end_date: '2026-12-05',
        notes: 'كمية معدلة',
      });
    });

    expect(mockUpdateEqId).toHaveBeenCalledWith('id', 'wo-1');
    expect(mockUpdateEqOrg).toHaveBeenCalledWith('organization_id', 'org-1');
    expect(mockShowToast).toHaveBeenCalledWith('تم تعديل أمر التشغيل (WO-1001) بنجاح ✅', 'success');
  });

  it('locks core fields when editing an in_progress order and only updates dates and notes', async () => {
    render(<WorkOrderManager />);

    await waitFor(() => {
      expect(screen.getByText('WO-1002')).toBeDefined();
    });

    fireEvent.click(screen.getByLabelText('تعديل أمر التشغيل WO-1002'));
    expect(screen.getByText('تعديل أمر التشغيل (WO-1002)')).toBeDefined();
    expect((screen.getByLabelText('الكمية') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('مستودع الإنتاج') as HTMLSelectElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('تاريخ الانتهاء المتوقع'), { target: { value: '2026-12-15' } });
    fireEvent.change(screen.getByLabelText('ملاحظات'), { target: { value: 'تحديث موعد التسليم' } });
    fireEvent.click(screen.getByText('حفظ التعديلات'));

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledWith({
        start_date: '2026-12-10',
        end_date: '2026-12-15',
        notes: 'تحديث موعد التسليم',
      });
    });
    expect(mockUpdateEqId).toHaveBeenCalledWith('id', 'wo-2');
    expect(mockUpdateEqOrg).toHaveBeenCalledWith('organization_id', 'org-1');
  });
});
