import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import QualityControlManager from './QualityControlManager';
import ShopFloorManager from './ShopFloorManager';
import ManufacturingDashboard from './ManufacturingDashboard';
import { supabase } from '@/supabaseClient';
import { useAccounting } from '@/context/AccountingContext';
import { useToast } from '@/context/ToastContext';

const mockDashboardOrders = [
  {
    order_id: 'ord-ready',
    order_number: 'WO-601',
    product_name: 'تورتة مانجو',
    quantity_to_produce: 12,
    completion_percentage: 100,
    status: 'in_progress',
    total_steps: 2,
    completed_steps: 2,
    qc_passed_steps: 2,
    can_finalize: true,
  },
];

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: any) => <div>{children}</div>,
  BarChart: () => <div />,
  Bar: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  PieChart: () => <div />,
  Pie: () => null,
  Cell: () => null,
  LineChart: () => <div />,
  Line: () => null,
}));

const mockQcRows = [
  {
    id: 'prog-1',
    produced_qty: 10,
    mfg_production_orders: { order_number: 'WO-501', status: 'in_progress', products: { name: 'تورتة فستق' } },
    mfg_routing_steps: { operation_name: 'التزيين والتغليف' },
  },
  {
    id: 'prog-cancelled',
    produced_qty: 5,
    mfg_production_orders: { order_number: 'WO-502', status: 'cancelled', products: { name: 'صنف ملغي' } },
    mfg_routing_steps: { operation_name: 'الخبز' },
  },
];

const mockShopFloorTasks = [
  {
    progress_id: 'prog-rework',
    step_id: 'step-1',
    order_number: 'WO-501',
    product_name: 'تورتة فستق',
    operation_name: 'التزيين والتغليف',
    status: 'active',
    target_qty: 10,
    produced_qty: 10,
  },
];

vi.mock('@/context/AccountingContext', () => ({
  useAccounting: vi.fn(),
}));

vi.mock('@/context/ToastContext', () => ({
  useToast: vi.fn(),
}));

vi.mock('./ByProductModal', () => ({
  ByProductModal: () => null,
}));

vi.mock('@/supabaseClient', () => ({
  supabase: {
    from: vi.fn((table: string) => {
      const chain: any = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        neq: vi.fn(() => chain),
        gt: vi.fn(() => chain),
        gte: vi.fn(() => chain),
        lte: vi.fn(() => chain),
        is: vi.fn(() => chain),
        in: vi.fn(() => chain),
        order: vi.fn(() => chain),
        then: vi.fn((cb: any) => {
          const data =
            table === 'mfg_order_progress'
              ? mockQcRows
              : table === 'v_mfg_dashboard'
                ? mockDashboardOrders
                : table === 'v_mfg_bom_variance'
                  ? [{ variance_percentage: 15 }, { variance_percentage: 22 }]
                  : [];
          return Promise.resolve({ data, error: null, count: 0 }).then(cb);
        }),
      };
      return chain;
    }),
    rpc: vi.fn(),
  },
}));

describe('QualityControlManager & ShopFloorManager Rework Flow', () => {
  const mockShowToast = vi.fn();
  const mockRefreshData = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    (useAccounting as any).mockReturnValue({
      organization: { id: 'org-1', name: 'Lenza' },
      currentSelectedOrgId: 'org-1',
      refreshData: mockRefreshData,
    });
    (useToast as any).mockReturnValue({
      showToast: mockShowToast,
    });
    (supabase.rpc as any).mockImplementation(async (fn: string) => {
      if (fn === 'mfg_get_shop_floor_tasks') {
        return { data: mockShopFloorTasks, error: null };
      }
      if (fn === 'mfg_process_scan') {
        return { data: { success: true, message: 'تم إكمال المرحلة بنجاح' }, error: null };
      }
      return { data: null, error: null };
    });
  });

  it('filters out cancelled orders and handles pass, rework, and fail inspections via modal without window.prompt', async () => {
    render(<QualityControlManager />);

    await waitFor(() => {
      expect(screen.getByText('تورتة فستق')).toBeDefined();
    });
    expect(screen.queryByText('صنف ملغي')).toBeNull();

    // 1. Rework via modal
    fireEvent.click(screen.getByText('إصلاح'));
    expect(screen.getByText('إرجاع المرحلة للإصلاح (Rework)')).toBeDefined();
    fireEvent.change(screen.getByLabelText(/ملاحظات الجودة/), { target: { value: 'تعديل الكريمة' } });
    fireEvent.click(screen.getByText('إرجاع للإصلاح'));

    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith('mfg_record_qc_inspection', {
        p_progress_id: 'prog-1',
        p_status: 'rework',
        p_notes: 'تعديل الكريمة',
        p_defect_type: 'عيب تصنيعي / تشغيل',
      });
    });

    // 2. Fail via modal
    fireEvent.click(screen.getByText('رفض'));
    expect(screen.getByText('تسجيل رفض الجودة (Fail)')).toBeDefined();
    fireEvent.change(screen.getByLabelText(/ملاحظات الجودة/), { target: { value: 'احتراق المنتج' } });
    fireEvent.click(screen.getByText('تأكيد الرفض'));

    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith('mfg_record_qc_inspection', {
        p_progress_id: 'prog-1',
        p_status: 'fail',
        p_notes: 'احتراق المنتج',
        p_defect_type: 'عيب تصنيعي / تشغيل',
      });
    });

    // 3. Pass directly
    fireEvent.click(screen.getByText('اعتماد الجودة'));
    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith('mfg_record_qc_inspection', {
        p_progress_id: 'prog-1',
        p_status: 'pass',
        p_notes: 'مطابق للمواصفات',
        p_defect_type: null,
      });
    });
  });

  it('handles RPC errors gracefully in QualityControlManager', async () => {
    (supabase.rpc as any).mockResolvedValueOnce({ error: { message: 'فشل تسجيل الفحص' } });

    render(<QualityControlManager />);
    await waitFor(() => {
      expect(screen.getByText('اعتماد الجودة')).toBeDefined();
    });

    fireEvent.click(screen.getByText('اعتماد الجودة'));
    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith('فشل تسجيل الفحص', 'error');
    });
  });

  it('allows completing a reworked active step in ShopFloorManager even if legacy produced_qty equals target_qty', async () => {
    render(<ShopFloorManager />);

    await waitFor(() => {
      expect(screen.getByText('تورتة فستق')).toBeDefined();
    });

    fireEvent.click(screen.getByText('إكمال'));

    expect(
      screen.getByText('هذه المرحلة معادة من مراقبة الجودة للإصلاح — أدخل الكمية المعاد تشغيلها لإكمال المرحلة وإعادة إرسالها للفحص.')
    ).toBeDefined();

    const confirmBtn = screen.getByText('تأكيد وإكمال') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);

    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith('mfg_complete_step', {
        p_progress_id: 'prog-rework',
        p_qty: 10,
      });
    });
  });

  it('calls mfg_finalize_order with 4 explicit parameters and surfaces PostgrestError message on failure', async () => {
    (supabase.rpc as any).mockResolvedValueOnce({
      error: { message: 'خطأ تجريبي من قاعدة البيانات', details: 'detail' },
    });

    render(<ManufacturingDashboard />);

    await waitFor(() => {
      expect(screen.getByText('WO-601')).toBeDefined();
      expect(screen.getByText('2')).toBeDefined();
    });

    expect(supabase.from).toHaveBeenCalledWith('v_mfg_bom_variance');

    fireEvent.click(screen.getByText('اعتماد'));

    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith('mfg_finalize_order', {
        p_order_id: 'ord-ready',
        p_final_status: 'completed',
        p_qc_notes: 'مطابق للمواصفات',
        p_skip_recalc: false,
      });
      expect(mockShowToast).toHaveBeenCalledWith('خطأ تجريبي من قاعدة البيانات', 'error');
    });
  });
});
