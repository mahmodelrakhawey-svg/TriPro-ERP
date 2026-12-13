import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CustodyReceiptModal from './CustodyReceiptModal';
import PosBookingsReportModal from './PosBookingsReportModal';

vi.mock('../../../../context/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../../../../utils/printHtml', () => ({
  printHtmlDocument: vi.fn(() => true),
}));

vi.mock('../../services/posBookingsService', () => ({
  fetchPosBookings: vi.fn().mockResolvedValue([
    {
      id: 'b-1',
      organizationId: 'org-1',
      shiftId: 's-1',
      referenceNumber: 'DEP-261213-A1',
      createdAt: '2026-12-12T10:00:00Z',
      deliveryDate: '2026-12-14',
      customerName: 'عميل حجز معلق',
      customerPhone: '01012345678',
      bookingNotes: 'تورتة شوكولاتة دورين',
      paymentMethod: 'CASH',
      amount: 150,
      status: 'PENDING',
      cashierId: 'u-1',
      cashierName: 'كاشير 1',
      fulfilledOrderId: null,
      fulfilledOrderNumber: null,
      fulfilledOrderTotal: null,
      fulfilledAt: null,
    },
    {
      id: 'b-2',
      organizationId: 'org-1',
      shiftId: 's-1',
      referenceNumber: 'DEP-261213-B2',
      createdAt: '2026-12-11T10:00:00Z',
      deliveryDate: '2026-12-12',
      customerName: 'عميل حجز منفذ',
      customerPhone: '01199998888',
      bookingNotes: 'تورتة فواكه م 18',
      paymentMethod: 'INSTAPAY',
      amount: 200,
      status: 'FULFILLED',
      cashierId: 'u-1',
      cashierName: 'كاشير 1',
      fulfilledOrderId: 'ord-99',
      fulfilledOrderNumber: 'ORD-000099',
      fulfilledOrderTotal: 500,
      fulfilledAt: '2026-12-12T14:00:00Z',
    },
  ]),
}));

describe('CustodyReceiptModal & PosBookingsReportModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders signed custody receipt with recipient signature, custody account, and print buttons', () => {
    render(
      <CustodyReceiptModal
        isOpen
        onClose={vi.fn()}
        receipt={{
          referenceNumber: 'CUST-261213-9F1A',
          createdAt: '2026-12-13T12:00:00Z',
          orgName: 'حلواني لينزا',
          terminalName: 'الكاشير الرئيسي 1',
          cashierName: 'أحمد الكاشير',
          receiverName: 'محمد المشرف',
          accountLabel: '1224 — عهد الموظفين',
          amount: 500,
          reason: 'عهدة شراء خامات',
          currencySymbol: 'ج.م',
        }}
      />
    );

    expect(screen.getByText('إيصال صرف واستلام عهدة نقدية')).toBeDefined();
    expect(screen.getByText('1224 — عهد الموظفين')).toBeDefined();
    expect(screen.getAllByText('محمد المشرف').length).toBeGreaterThan(0);
    expect(screen.getByText('500.00 ج.م')).toBeDefined();
    expect(screen.getByText('توقيع المستلم')).toBeDefined();
    expect(screen.getByText('طباعة إيصال توقيع (A5)')).toBeDefined();
  });

  it('shows fulfilled vs pending bookings and filters by status in PosBookingsReportModal', async () => {
    render(
      <PosBookingsReportModal
        isOpen
        onClose={vi.fn()}
        orgId="org-1"
        orgName="حلواني لينزا"
        currencySymbol="ج.م"
      />
    );

    await waitFor(() => {
      expect(screen.getByText('عميل حجز معلق')).toBeDefined();
      expect(screen.getByText('عميل حجز منفذ')).toBeDefined();
    });

    expect(screen.getByText(/ORD-000099/)).toBeDefined();

    fireEvent.click(screen.getByText('غير منفذ (1)'));
    expect(screen.getByText('عميل حجز معلق')).toBeDefined();
    expect(screen.queryByText('عميل حجز منفذ')).toBeNull();

    fireEvent.click(screen.getByText('منفذ (1)'));
    expect(screen.getByText('عميل حجز منفذ')).toBeDefined();
    expect(screen.queryByText('عميل حجز معلق')).toBeNull();
  });
});
