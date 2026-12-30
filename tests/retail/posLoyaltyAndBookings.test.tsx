import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import SplitPaymentModal from '../../modules/retail/components/POS/SplitPaymentModal';
import { buildRetailPosReceiptHtml } from '../../modules/retail/components/POS/RetailPosPrintReceipt';
import { processPosCheckout } from '../../modules/retail/services/posCheckoutService';
import { fetchPosBookings } from '../../modules/retail/services/posBookingsService';
import { supabase } from '../../supabaseClient';

const mockShowToast = vi.fn();

vi.mock('../../context/ToastContext', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

vi.mock('../../supabaseClient', () => ({
  supabase: {
    from: vi.fn(),
    rpc: vi.fn(),
  },
}));

vi.mock('../../services/offlineService', () => ({
  isValidUUID: (val: unknown) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val),
  offlineService: {
    queueOrder: vi.fn(),
  },
}));

describe('Retail POS Loyalty Program & Booking Customer Sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('SplitPaymentModal computes loyalty cash value from pointRedemptionValue, applies max points, and passes loyaltyPointsUsed', () => {
    const onConfirm = vi.fn();
    (supabase.from as any).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [], error: null }),
    });

    render(
      <SplitPaymentModal
        isOpen={true}
        onClose={vi.fn()}
        totalAmount={200}
        selectedCustomer={{ id: 'cust-1', name: 'أحمد محمود', loyalty_points: 500 }}
        currencySymbol="ج.م"
        loyaltyPointValue={0.10}
        minPointsToRedeem={50}
        onConfirm={onConfirm}
      />
    );

    expect(screen.getByText(/500 نقطة = 50.00 ج\.م/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'أقصى استبدال متاح' }));
    fireEvent.click(screen.getByRole('button', { name: /تأكيد الدفع المتعدد/i }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const payload = onConfirm.mock.calls[0][0];
    expect(payload.loyalty).toBe(50);
    expect(payload.loyaltyPointsUsed).toBe(500);
    expect(payload.cash).toBe(150);
  });

  it('SplitPaymentModal prevents redeeming below minPointsToRedeem', () => {
    const onConfirm = vi.fn();
    render(
      <SplitPaymentModal
        isOpen={true}
        onClose={vi.fn()}
        totalAmount={100}
        selectedCustomer={{ id: 'cust-2', name: 'سارة علي', loyalty_points: 30 }}
        currencySymbol="ج.م"
        loyaltyPointValue={0.10}
        minPointsToRedeem={50}
        onConfirm={onConfirm}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'أقصى استبدال متاح' }));
    expect(mockShowToast).toHaveBeenCalledWith(expect.stringContaining('الحد الأدنى لاستبدال النقاط هو 50 نقطة'), 'warning');
  });

  it('processPosCheckout captures atomic loyalty points and renders them on thermal receipt HTML', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const custId = '33333333-3333-4333-8333-333333333333';
    const prodId = '44444444-4444-4444-8444-444444444444';

    (supabase.rpc as any).mockResolvedValue({
      data: {
        success: true,
        order_id: '55555555-5555-4555-8555-555555555555',
        order_number: 'ORD-901',
        loyalty_points_earned: 15,
        loyalty_points_redeemed: 500,
        loyalty_discount_amount: 50,
        loyalty_balance: 15,
        loyalty_tier: 'SILVER',
      },
      error: null,
    });

    const result = await processPosCheckout({
      cart: [
        {
          product: { id: prodId, name: 'تورتة شوكولاتة', sales_price: 200, cost: 100 } as any,
          quantity: 1,
          unitPrice: 200,
          lineId: 'l1',
        } as any,
      ],
      currentUser: { id: userId, organization_id: orgId, full_name: 'كاشير الجمهورية' },
      organization: { id: orgId, name: 'حلواني لينزا' },
      selectedTerminal: null,
      activeShift: null,
      selectedCustomer: { id: custId, name: 'محمد عادل', phone: '01001234567', loyalty_points: 500 },
      paymentMethod: 'CASH',
      splitData: {
        cash: 150,
        card: 0,
        credit: 0,
        loyalty: 50,
        couponDiscount: 0,
        loyaltyPointsUsed: 500,
        cashReceived: 150,
      },
      amountPaid: 150,
      total: 200,
      subtotal: 200,
      tax: 0,
      totalDiscount: 0,
      totalPromoDiscount: 0,
      cashierDiscountPercent: 0,
      cashierDiscountAmount: 0,
      appliedPromotions: [],
      appliedCoupon: null,
      couponDiscount: 0,
      settings: {},
      warehouses: [],
      isOnline: true,
      getItemEffectivePrice: (p) => Number(p.sales_price || 0),
      isItemOfferActive: () => false,
    });

    expect(result.loyaltyEarned).toBe(15);
    expect(result.loyaltyRedeemed).toBe(500);
    expect(result.loyaltyBalance).toBe(15);

    const html = buildRetailPosReceiptHtml({
      receiptOrder: result.receiptOrder,
      organization: { name: 'حلواني لينزا' },
      currentUser: { full_name: 'كاشير الجمهورية' },
      selectedTerminal: { name: 'كاشير الجمهوريه صباحى' },
      currencySymbol: 'ج.م',
      vatRate: 0,
    });

    expect(html).toContain('برنامج نقاط الولاء');
    expect(html).toContain('+15 نقطة');
    expect(html).toContain('-500 نقطة');
    expect(html).toContain('15 نقطة');
  });

  it('fetchPosBookings preserves customerId from pos_drawer_transactions', async () => {
    const validOrgId = '11111111-1111-4111-8111-111111111111';
    const chain: any = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({
        data: [
          {
            id: 'bkg-1',
            organization_id: validOrgId,
            shift_id: 'sh-1',
            transaction_type: 'ADVANCE_DEPOSIT_IN',
            amount: 300,
            payment_method: 'CASH',
            custodian_or_payer_name: 'عميل حجز تورتة',
            customer_phone: '01099998888',
            customer_id: 'cust-bkg-1',
            booking_status: 'PENDING',
            created_at: '2026-12-30T10:00:00Z',
          },
        ],
        error: null,
      }),
    };
    (supabase.from as any).mockReturnValue(chain);

    const rows = await fetchPosBookings({ orgId: validOrgId });
    expect(rows).toHaveLength(1);
    expect(rows[0].customerId).toBe('cust-bkg-1');
    expect(rows[0].customerName).toBe('عميل حجز تورتة');
  });
});
