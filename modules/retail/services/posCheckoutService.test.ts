import { describe, it, expect, vi, beforeEach } from 'vitest';

const { rpcMock, fromMock, orderItemUpdates } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  fromMock: vi.fn(),
  orderItemUpdates: [] as Array<{ id: string; notes: string }>,
}));

vi.mock('../../../supabaseClient', () => ({
  supabase: {
    rpc: rpcMock,
    from: fromMock,
  },
}));

vi.mock('../../../services/offlineService', () => ({
  offlineService: {
    queueOrder: vi.fn().mockResolvedValue(undefined),
  },
  isValidUUID: (val: unknown) =>
    typeof val === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val),
}));

import { processPosCheckout } from './posCheckoutService';

describe('posCheckoutService line-level notes & fallback handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    orderItemUpdates.length = 0;

    rpcMock.mockResolvedValue({
      data: {
        success: true,
        order_id: 'ord-split-1',
        order_number: 'ORD-9001',
      },
      error: null,
    });

    fromMock.mockImplementation((table: string) => {
      if (table === 'order_items') {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          order: vi.fn().mockResolvedValue({
            data: [
              { id: 'row-1', product_id: 'cake-1', uom_id: null, notes: null },
              { id: 'row-2', product_id: 'cake-1', uom_id: null, notes: null },
            ],
            error: null,
          }),
          update: vi.fn((payload: { notes: string }) => ({
            eq: vi.fn(async (_col: string, rowId: string) => {
              orderItemUpdates.push({ id: rowId, notes: payload.notes });
              return { error: null };
            }),
          })),
        };
      }
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      };
    });
  });

  it('assigns cake note only to the matching split cart row without overwriting earlier note-less row', async () => {
    await processPosCheckout({
      cart: [
        {
          lineId: 'l-1',
          product: { id: 'cake-1', name: 'تورتة فانيليا', sales_price: 400, cost: 200 } as never,
          quantity: 1,
          note: undefined,
        },
        {
          lineId: 'l-2',
          product: { id: 'cake-1', name: 'تورتة فانيليا', sales_price: 400, cost: 200 } as never,
          quantity: 1,
          note: 'كل عام وأنتم بخير',
        },
      ],
      currentUser: { id: '11111111-1111-1111-1111-111111111111', organization_id: '22222222-2222-2222-2222-222222222222' },
      organization: { id: '22222222-2222-2222-2222-222222222222' },
      selectedTerminal: { id: '33333333-3333-3333-3333-333333333333', cash_account_id: '44444444-4444-4444-4444-444444444444' },
      activeShift: { id: '55555555-5555-5555-5555-555555555555' },
      selectedCustomer: null,
      paymentMethod: 'CASH',
      amountPaid: 800,
      total: 800,
      subtotal: 800,
      tax: 0,
      totalDiscount: 0,
      totalPromoDiscount: 0,
      appliedPromotions: [],
      appliedCoupon: null,
      couponDiscount: 0,
      settings: { enable_tax: false },
      warehouses: [],
      isOnline: true,
      getItemEffectivePrice: (p) => Number(p.sales_price || 0),
      isItemOfferActive: () => false,
    });

    expect(orderItemUpdates).toEqual([{ id: 'row-2', notes: 'كل عام وأنتم بخير' }]);
  });

  it('rejects zero-price items and mismatched split payments exceeding invoice total', async () => {
    const baseParams = {
      currentUser: { id: '11111111-1111-1111-1111-111111111111', organization_id: '22222222-2222-2222-2222-222222222222' },
      organization: { id: '22222222-2222-2222-2222-222222222222' },
      selectedTerminal: null,
      activeShift: null,
      selectedCustomer: null,
      paymentMethod: 'CASH' as const,
      amountPaid: 400,
      total: 400,
      subtotal: 400,
      tax: 0,
      totalDiscount: 0,
      totalPromoDiscount: 0,
      appliedPromotions: [],
      appliedCoupon: null,
      couponDiscount: 0,
      settings: {},
      warehouses: [],
      isOnline: true,
      getItemEffectivePrice: (p: any) => Number(p.sales_price || 0),
      isItemOfferActive: () => false,
    };

    await expect(
      processPosCheckout({
        ...baseParams,
        cart: [{ lineId: 'z-1', product: { id: 'p-zero', name: 'تورتة مجانية', sales_price: 0 } as never, quantity: 1 }],
      })
    ).rejects.toThrow(/صفر/);

    await expect(
      processPosCheckout({
        ...baseParams,
        cart: [{ lineId: 'ok-1', product: { id: 'p-ok', name: 'تورتة', sales_price: 400 } as never, quantity: 1 }],
        splitData: {
          cash: 400,
          card: 0,
          instapay: 400,
          credit: 0,
          loyalty: 0,
          couponDiscount: 0,
          cashReceived: 400,
        },
      })
    ).rejects.toThrow(/مجموع قنوات الدفع/);
  });
});
