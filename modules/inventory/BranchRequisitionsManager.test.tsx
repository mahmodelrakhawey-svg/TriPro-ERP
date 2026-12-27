import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import BranchRequisitionsManager from './BranchRequisitionsManager';
import InTransitTransfersManager from './InTransitTransfersManager';
import DailyBatchProduction from '../manufacturing/components/DailyBatchProduction';
import BranchRequisitionService, {
  type BranchRequisition,
  buildTransferPrefillFromRequisition,
  mergeRequisitionsIntoProductionRows,
} from './services/branchRequisitionService';
import { supabase } from '../../supabaseClient';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import StockTransferService from '../../services/stockTransferService';

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: vi.fn(),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../../context/ToastContext', () => ({
  useToast: vi.fn(),
}));

vi.mock('../../services/tenantContext', () => ({
  getActiveOrgIdSync: vi.fn(() => '11111111-1111-4111-8111-111111111111'),
  resolveActiveOrgId: vi.fn(async () => '11111111-1111-4111-8111-111111111111'),
}));

vi.mock('../../services/queryClient', () => ({
  invalidateProducts: vi.fn(),
}));

vi.mock('../../services/wmsLocationService', () => ({
  default: {
    getBinsByWarehouse: vi.fn().mockResolvedValue([]),
    allocateStockToBin: vi.fn().mockResolvedValue(undefined),
    deallocateStockFromBin: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockOrgId = '11111111-1111-4111-8111-111111111111';
const mockFactoryWhId = '22222222-2222-4222-8222-222222222222';
const mockBranch1WhId = '33333333-3333-4333-8333-333333333333';
const mockBranch2WhId = '44444444-4444-4444-8444-444444444444';
const mockProd1Id = '55555555-5555-4555-8555-555555555555';
const mockProd2Id = '66666666-6666-4666-8666-666666666666';
const mockReq1Id = '77777777-7777-4777-8777-777777777777';
const mockReq2Id = '88888888-8888-4888-8888-888888888888';
const mockReq3Id = '99999999-9999-4999-8999-999999999999';

const mockWarehouses = [
  { id: mockFactoryWhId, name: 'مستودع المصنع الرئيسي', organization_id: mockOrgId },
  { id: mockBranch1WhId, name: 'معرض المعادي', organization_id: mockOrgId },
  { id: mockBranch2WhId, name: 'معرض مدينة نصر', organization_id: mockOrgId },
];

const mockProducts = [
  {
    id: mockProd1Id,
    name: 'تورتة شوكولاتة لينزا',
    sku: 'TRT-101',
    product_type: 'MANUFACTURED',
    item_type: 'MANUFACTURED',
    mfg_type: 'standard',
    unit: 'قطعة',
    sales_price: 450,
    cost: 220,
    stock: 10,
    is_active: true,
  },
  {
    id: mockProd2Id,
    name: 'بقلاوة فستق',
    sku: 'OR-201',
    product_type: 'MANUFACTURED',
    item_type: 'MANUFACTURED',
    mfg_type: 'standard',
    unit: 'كجم',
    sales_price: 550,
    cost: 300,
    stock: 15,
    is_active: true,
  },
  {
    id: 'raw-flour-1',
    name: 'دقيق فاخر خام',
    sku: 'RM-01',
    product_type: 'RAW_MATERIAL',
    item_type: 'RAW_MATERIAL',
    mfg_type: 'raw',
    unit: 'كجم',
    sales_price: 0,
    cost: 25,
    stock: 100,
    is_active: true,
  },
];

let storedRequisitions: BranchRequisition[] = [];
let insertedHeaders: Array<Record<string, unknown>> = [];
let insertedItems: Array<Record<string, unknown>> = [];

vi.mock('../../supabaseClient', () => {
  const buildChain = (table: string) => {
    const state = {
      op: 'select' as 'select' | 'insert' | 'update' | 'delete',
      payload: null as unknown,
      filters: {} as Record<string, unknown>,
    };

    const chain: Record<string, unknown> = {
      select: vi.fn(() => chain),
      insert: vi.fn((payload: unknown) => {
        state.op = 'insert';
        state.payload = payload;
        if (table === 'branch_requisitions') {
          const obj = payload as Record<string, unknown>;
          insertedHeaders.push(obj);
          const created: BranchRequisition = {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            organization_id: String(obj.organization_id),
            requisition_number: String(obj.requisition_number),
            requisition_date: String(obj.requisition_date),
            needed_by_date: (obj.needed_by_date as string) || null,
            branch_warehouse_id: String(obj.branch_warehouse_id),
            factory_warehouse_id: (obj.factory_warehouse_id as string) || null,
            status: (obj.status as BranchRequisition['status']) || 'submitted',
            priority: (obj.priority as BranchRequisition['priority']) || 'normal',
            requested_by_name: (obj.requested_by_name as string) || null,
            notes: (obj.notes as string) || null,
            items: [],
          };
          storedRequisitions = [created, ...storedRequisitions];
        } else if (table === 'branch_requisition_items') {
          const arr = Array.isArray(payload) ? payload : [payload];
          insertedItems.push(...(arr as Array<Record<string, unknown>>));
        }
        return chain;
      }),
      update: vi.fn((payload: unknown) => {
        state.op = 'update';
        state.payload = payload;
        return chain;
      }),
      delete: vi.fn(() => {
        state.op = 'delete';
        return chain;
      }),
      eq: vi.fn((col: string, val: unknown) => {
        state.filters[col] = val;
        return chain;
      }),
      in: vi.fn(() => chain),
      is: vi.fn(() => chain),
      ilike: vi.fn(() => chain),
      order: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      range: vi.fn(() => chain),
      single: vi.fn(async () => {
        if (table === 'branch_requisitions' && state.op === 'insert') {
          return { data: storedRequisitions[0], error: null };
        }
        return { data: null, error: null };
      }),
      maybeSingle: vi.fn(async () => ({ data: null, error: null })),
      then: vi.fn((onFulfilled: (val: { data: unknown; error: null }) => unknown) => {
        let data: unknown = [];
        if (table === 'branch_requisitions' && state.op === 'select') {
          data = storedRequisitions.filter((r) => {
            if (state.filters.status && r.status !== state.filters.status) return false;
            if (state.filters.branch_warehouse_id && r.branch_warehouse_id !== state.filters.branch_warehouse_id) {
              return false;
            }
            return true;
          });
        } else if (table === 'branch_requisition_items' && state.op === 'insert') {
          data = insertedItems.map((it, idx) => ({
            ...it,
            id: `item-${idx + 1}`,
            products: mockProducts.find((p) => p.id === it.product_id) || null,
          }));
          if (storedRequisitions[0]) {
            storedRequisitions[0] = {
              ...storedRequisitions[0],
              items: data as BranchRequisition['items'],
            };
          }
        }
        return Promise.resolve({ data, error: null }).then(onFulfilled);
      }),
    };

    return chain;
  };

  return {
    supabase: {
      from: vi.fn((table: string) => buildChain(table)),
      rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    },
  };
});

const RouteProbe: React.FC<{ label: string }> = ({ label }) => {
  const loc = useLocation();
  return (
    <div>
      <div>{label}</div>
      <pre data-testid="route-state">{JSON.stringify(loc.state || {})}</pre>
    </div>
  );
};

describe('🏭 Branch-to-Factory Requisitions Workflow', () => {
  const mockShowToast = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    insertedHeaders = [];
    insertedItems = [];
    storedRequisitions = [
      {
        id: mockReq1Id,
        organization_id: mockOrgId,
        requisition_number: 'REQ-261227-1001',
        requisition_date: '2026-12-27',
        needed_by_date: '2026-12-28',
        branch_warehouse_id: mockBranch1WhId,
        factory_warehouse_id: mockFactoryWhId,
        status: 'submitted',
        priority: 'urgent',
        requested_by_name: 'مشرف المعادي',
        notes: 'طلبية صباح الغد',
        items: [
          {
            id: 'i-1',
            product_id: mockProd1Id,
            requested_qty: 10,
            notes: 'كتابة عيد ميلاد على 2',
            products: mockProducts[0],
          },
          {
            id: 'i-2',
            product_id: mockProd2Id,
            requested_qty: 5,
            products: mockProducts[1],
          },
        ],
      },
      {
        id: mockReq2Id,
        organization_id: mockOrgId,
        requisition_number: 'REQ-261227-1002',
        requisition_date: '2026-12-27',
        needed_by_date: '2026-12-28',
        branch_warehouse_id: mockBranch2WhId,
        factory_warehouse_id: mockFactoryWhId,
        status: 'submitted',
        priority: 'normal',
        requested_by_name: 'مشرف مدينة نصر',
        items: [
          {
            id: 'i-3',
            product_id: mockProd1Id,
            requested_qty: 6,
            products: mockProducts[0],
          },
        ],
      },
      {
        id: mockReq3Id,
        organization_id: mockOrgId,
        requisition_number: 'REQ-261227-1003',
        requisition_date: '2026-12-27',
        needed_by_date: '2026-12-28',
        branch_warehouse_id: mockBranch1WhId,
        factory_warehouse_id: mockFactoryWhId,
        status: 'ready_to_ship',
        priority: 'normal',
        production_batch_ref: 'DAILY-BATCH-261227-999',
        items: [
          {
            id: 'i-4',
            product_id: mockProd2Id,
            requested_qty: 12,
            products: mockProducts[1],
          },
        ],
      },
    ];

    (useToast as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      showToast: mockShowToast,
    });
    (useAccounting as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      warehouses: mockWarehouses,
      products: mockProducts,
      categories: [],
      organization: { id: mockOrgId, name: 'حلواني لينزا' },
      currentSelectedOrgId: mockOrgId,
      currentUser: { id: 'user-sup-1', name: 'أحمد المشرف', role: 'admin', organization_id: mockOrgId },
      refreshData: vi.fn(),
    });
    (useAuth as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      currentUser: { id: 'user-sup-1', name: 'أحمد المشرف', role: 'admin', organization_id: mockOrgId },
      can: vi.fn(() => true),
    });
  });

  it('merges multiple branch requisitions into aggregated DailyBatch rows and builds transfer prefill cleanly', () => {
    const whMap = new Map(mockWarehouses.map((w) => [w.id, w.name]));
    const prefill = mergeRequisitionsIntoProductionRows(
      [storedRequisitions[0], storedRequisitions[1]],
      whMap
    );

    expect(prefill.requisitionIds).toEqual([mockReq1Id, mockReq2Id]);
    expect(prefill.factoryWarehouseId).toBe(mockFactoryWhId);
    // prod1: 10 (Maadi) + 6 (Nasr City) = 16
    const prod1Row = prefill.items.find((i) => i.productId === mockProd1Id);
    expect(prod1Row?.quantity).toBe(16);
    expect(prod1Row?.notes).toContain('معرض المعادي: 10');
    expect(prod1Row?.notes).toContain('معرض مدينة نصر: 6');

    const prod2Row = prefill.items.find((i) => i.productId === mockProd2Id);
    expect(prod2Row?.quantity).toBe(5);

    const transferPrefill = buildTransferPrefillFromRequisition(storedRequisitions[2]);
    expect(transferPrefill.fromWarehouseId).toBe(mockFactoryWhId);
    expect(transferPrefill.toWarehouseId).toBe(mockBranch1WhId);
    expect(transferPrefill.items).toEqual([
      {
        product_id: mockProd2Id,
        product_name: 'بقلاوة فستق',
        quantity: 12,
      },
    ]);
  });

  it('allows a branch to submit a new requisition to the factory without touching stock', async () => {
    render(
      <MemoryRouter initialEntries={['/inventory/branch-requisitions']}>
        <BranchRequisitionsManager />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('REQ-261227-1001')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /طلبية فرع جديدة/ }));

    await waitFor(() => {
      expect(screen.getByText('إنشاء طلبية فرع للمصنع (بدون خصم مخزون)')).toBeDefined();
    });

    // Exclude raw materials from selectable branch products
    const searchInput = screen.getByPlaceholderText('ابحث بالاسم أو الكود لإضافة صنف...');
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: 'تورتة' } });

    await waitFor(() => {
      expect(screen.getByText(/TRT-101/)).toBeDefined();
    });
    expect(screen.queryByText(/RM-01/)).toBeNull();

    fireEvent.mouseDown(screen.getByText(/TRT-101/));

    const qtyInput = screen.getByLabelText('كمية تورتة شوكولاتة لينزا');
    fireEvent.change(qtyInput, { target: { value: '8' } });

    fireEvent.click(screen.getByRole('button', { name: /إرسال الطلبية للمصنع الآن/ }));

    await waitFor(() => {
      expect(insertedHeaders).toHaveLength(1);
    });

    expect(insertedHeaders[0].status).toBe('submitted');
    expect(insertedHeaders[0].branch_warehouse_id).toBe(mockBranch1WhId);
    expect(insertedHeaders[0].factory_warehouse_id).toBe(mockFactoryWhId);
    expect(insertedItems[0]).toMatchObject({
      product_id: mockProd1Id,
      requested_qty: 8,
    });
    // Zero stock mutation RPCs triggered on requisition creation
    expect(supabase.rpc).not.toHaveBeenCalledWith('recalculate_stock_rpc', expect.anything());
  });

  it('merges selected branch requisitions and navigates to DailyBatchProduction with aggregated quantities', async () => {
    render(
      <MemoryRouter initialEntries={['/inventory/branch-requisitions']}>
        <Routes>
          <Route path="/inventory/branch-requisitions" element={<BranchRequisitionsManager />} />
          <Route path="/mfg/daily-batch" element={<RouteProbe label="DAILY_BATCH_ROUTE" />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('REQ-261227-1001')).toBeDefined();
    });

    fireEvent.click(screen.getByLabelText('تحديد الطلبية REQ-261227-1001'));
    fireEvent.click(screen.getByLabelText('تحديد الطلبية REQ-261227-1002'));

    fireEvent.click(screen.getByRole('button', { name: /تحويل المحدد لأمر تصنيع مجمّع \(2\)/ }));

    await waitFor(() => {
      expect(screen.getByText('DAILY_BATCH_ROUTE')).toBeDefined();
    });

    const stateJson = JSON.parse(screen.getByTestId('route-state').textContent || '{}');
    expect(stateJson.branchRequisitionPrefill.requisitionIds).toEqual([mockReq1Id, mockReq2Id]);
    const torteItem = stateJson.branchRequisitionPrefill.items.find(
      (i: { productId: string }) => i.productId === mockProd1Id
    );
    expect(torteItem.quantity).toBe(16);
  });

  it('loads branch requisition prefill inside DailyBatchProduction and links InTransitTransfersManager to dispatch', async () => {
    const prefill = mergeRequisitionsIntoProductionRows([storedRequisitions[0]]);

    const { unmount } = render(
      <MemoryRouter
        initialEntries={[
          { pathname: '/mfg/daily-batch', state: { branchRequisitionPrefill: prefill } },
        ]}
      >
        <DailyBatchProduction />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/هذه الدفعة مرتبطة بطلبيات الفروع:/)).toBeDefined();
      expect(screen.getByLabelText('كمية تورتة شوكولاتة لينزا')).toBeDefined();
    });
    expect((screen.getByLabelText('كمية تورتة شوكولاتة لينزا') as HTMLInputElement).value).toBe('10');

    unmount();

    // Now test shipping ready requisition via InTransitTransfersManager
    const transferPrefill = buildTransferPrefillFromRequisition(storedRequisitions[2]);
    const getTransfersSpy = vi
      .spyOn(StockTransferService, 'getTransfers')
      .mockResolvedValue([]);
    const createTransferSpy = vi
      .spyOn(StockTransferService, 'createTransfer')
      .mockResolvedValue({
        success: true,
        data: {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          organization_id: mockOrgId,
          transfer_number: 'TRN-555111',
          transfer_date: '2026-12-27',
          from_warehouse_id: mockFactoryWhId,
          to_warehouse_id: mockBranch1WhId,
          transfer_type: 'in_transit',
          in_transit_status: 'in_transit',
          status: 'posted',
        },
      });
    const linkSpy = vi
      .spyOn(BranchRequisitionService, 'linkRequisitionToTransfer')
      .mockResolvedValue(undefined);

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/inventory/in-transit-transfers',
            state: { branchRequisitionTransferPrefill: transferPrefill },
          },
        ]}
      >
        <InTransitTransfersManager />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('إنشاء شحنة تحويل بضاعة بالطريق (In-Transit)')).toBeDefined();
      expect(screen.getByDisplayValue(/بقلاوة فستق/)).toBeDefined();
      expect(screen.getByDisplayValue('12')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /تأكيد الصرف والشحن بالطريق/ }));

    await waitFor(() => {
      expect(createTransferSpy).toHaveBeenCalledTimes(1);
      expect(linkSpy).toHaveBeenCalledWith(
        mockReq3Id,
        mockOrgId,
        'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      );
    });

    getTransfersSpy.mockRestore();
    createTransferSpy.mockRestore();
    linkSpy.mockRestore();
  });
});
