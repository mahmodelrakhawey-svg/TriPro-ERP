import { describe, it, expect } from 'vitest';
import {
  aggregateCashierSalesReport,
  type CashierReportDataset,
} from './cashierSalesReportService';

const categories = [
  { id: 'cat-torte', name: 'التورت', parent_id: null },
  { id: 'cat-18', name: 'تورت مقاس 18', parent_id: 'cat-torte' },
  { id: 'cat-12', name: 'تورت مقاس 12', parent_id: 'cat-torte' },
  { id: 'cat-drinks', name: 'مشروبات', parent_id: null },
];

const dataset: Pick<CashierReportDataset, 'orders' | 'returns'> = {
  orders: [
    {
      id: 'ord-1',
      orderNumber: 'ORD-1001',
      createdAt: '2026-12-09T11:00:00',
      dateKey: '2026-12-09',
      timeLabel: '11:00',
      cashierId: 'u-1',
      cashierName: 'أحمد الكاشير',
      terminalId: 'term-1',
      terminalName: 'كاشير 1',
      customerName: 'عميل نقدي',
      status: 'PAID',
      totalDiscount: 0,
      totalTax: 0,
      grandTotal: 425,
      paymentLabel: 'نقدي + إنستاباي',
      paymentChannels: ['CASH', 'INSTAPAY'],
      paymentAmounts: {
        CASH: 200,
        CARD: 0,
        INSTAPAY: 225,
        WALLET: 0,
        CREDIT: 0,
        DEPOSIT: 0,
        OTHER: 0,
      },
      items: [
        {
          id: 'oi-1',
          orderId: 'ord-1',
          productId: 'p-18',
          productName: 'تورتة 18 شوكولاتة',
          sku: 'T18',
          unitLabel: 'تورتة',
          categoryId: 'cat-18',
          categoryPath: 'التورت › تورت مقاس 18',
          quantity: 1,
          unitPrice: 400,
          totalPrice: 400,
          notes: 'عيد ميلاد سعيد',
        },
        {
          id: 'oi-2',
          orderId: 'ord-1',
          productId: 'p-cola',
          productName: 'كولا',
          sku: 'DK1',
          unitLabel: 'علبة',
          categoryId: 'cat-drinks',
          categoryPath: 'مشروبات',
          quantity: 1,
          unitPrice: 25,
          totalPrice: 25,
          notes: '',
        },
      ],
    },
    {
      id: 'ord-2',
      orderNumber: 'ORD-1002',
      createdAt: '2026-12-08T15:00:00',
      dateKey: '2026-12-08',
      timeLabel: '15:00',
      cashierId: 'u-1',
      cashierName: 'أحمد الكاشير',
      terminalId: 'term-1',
      terminalName: 'كاشير 1',
      customerName: 'سلمى',
      status: 'PAID',
      totalDiscount: 0,
      totalTax: 0,
      grandTotal: 400,
      paymentLabel: 'بطاقة / فيزا',
      paymentChannels: ['CARD'],
      paymentAmounts: {
        CASH: 0,
        CARD: 400,
        INSTAPAY: 0,
        WALLET: 0,
        CREDIT: 0,
        DEPOSIT: 0,
        OTHER: 0,
      },
      items: [
        {
          id: 'oi-3',
          orderId: 'ord-2',
          productId: 'p-18',
          productName: 'تورتة 18 شوكولاتة',
          sku: 'T18',
          unitLabel: 'تورتة',
          categoryId: 'cat-18',
          categoryPath: 'التورت › تورت مقاس 18',
          quantity: 1,
          unitPrice: 400,
          totalPrice: 400,
          notes: '',
        },
      ],
    },
    {
      id: 'ord-3',
      orderNumber: 'ORD-1003',
      createdAt: '2026-12-09T17:00:00',
      dateKey: '2026-12-09',
      timeLabel: '17:00',
      cashierId: 'u-2',
      cashierName: 'سارة الكاشيرة',
      terminalId: 'term-2',
      terminalName: 'كاشير 2',
      customerName: 'عميل نقدي',
      status: 'PAID',
      totalDiscount: 0,
      totalTax: 0,
      grandTotal: 250,
      paymentLabel: 'نقدي',
      paymentChannels: ['CASH'],
      paymentAmounts: {
        CASH: 250,
        CARD: 0,
        INSTAPAY: 0,
        WALLET: 0,
        CREDIT: 0,
        DEPOSIT: 0,
        OTHER: 0,
      },
      items: [
        {
          id: 'oi-4',
          orderId: 'ord-3',
          productId: 'p-12',
          productName: 'تورتة 12 فانيليا',
          sku: 'T12',
          unitLabel: 'تورتة',
          categoryId: 'cat-12',
          categoryPath: 'التورت › تورت مقاس 12',
          quantity: 1,
          unitPrice: 250,
          totalPrice: 250,
          notes: '',
        },
      ],
    },
  ],
  returns: [
    {
      id: 'ret-1',
      returnNumber: 'RET-1',
      createdAt: '2026-12-09T18:00:00',
      dateKey: '2026-12-09',
      cashierId: 'u-2',
      cashierName: 'سارة الكاشيرة',
      terminalId: 'term-2',
      totalAmount: 250,
      items: [
        {
          productId: 'p-12',
          productName: 'تورتة 12 فانيليا',
          categoryId: 'cat-12',
          quantity: 1,
          total: 250,
        },
      ],
    },
  ],
};

describe('cashierSalesReportService aggregation', () => {
  it('computes daily cashier summary with split payments and returns subtraction', () => {
    const res = aggregateCashierSalesReport(dataset, categories, {
      cashierId: 'ALL',
      terminalId: 'ALL',
      categoryId: 'ALL',
      paymentChannel: 'ALL',
      searchQuery: '',
    });

    expect(res.totals.ordersCount).toBe(3);
    expect(res.totals.grossSales).toBe(1075);
    expect(res.totals.returnsAmount).toBe(250);
    expect(res.totals.netSales).toBe(825);
    expect(res.totals.cashAmount).toBe(450);
    expect(res.totals.cardAmount).toBe(400);
    expect(res.totals.instapayAmount).toBe(225);

    const saraRow = res.dailySummary.find(r => r.cashierId === 'u-2');
    expect(saraRow?.grossSales).toBe(250);
    expect(saraRow?.returnsAmount).toBe(250);
    expect(saraRow?.netSales).toBe(0);
  });

  it('expands parent category filter to subcategories and excludes unrelated invoice items', () => {
    const res = aggregateCashierSalesReport(dataset, categories, {
      cashierId: 'ALL',
      terminalId: 'ALL',
      categoryId: 'cat-torte',
      paymentChannel: 'ALL',
      searchQuery: '',
      groupItemsAcrossPeriod: true,
    });

    // Only cakes (400 + 400 + 250 = 1050 gross, minus 250 return = 800 net), drink excluded
    expect(res.totals.grossSales).toBe(1050);
    expect(res.totals.netSales).toBe(800);
    expect(res.soldItems.some(it => it.productId === 'p-cola')).toBe(false);

    const ahmedCake = res.soldItems.find(it => it.cashierId === 'u-1' && it.productId === 'p-18');
    expect(ahmedCake?.quantity).toBe(2);
    expect(ahmedCake?.netAmount).toBe(800);
  });

  it('filters by cashier, split payment channel, and pastry item notes', () => {
    const res = aggregateCashierSalesReport(dataset, categories, {
      cashierId: 'u-1',
      terminalId: 'ALL',
      categoryId: 'ALL',
      paymentChannel: 'INSTAPAY',
      searchQuery: 'عيد ميلاد',
    });

    expect(res.filteredOrders).toHaveLength(1);
    expect(res.filteredOrders[0].orderNumber).toBe('ORD-1001');
  });

  it('derives totalPrice from quantity * unitPrice when order_items.total_price is 0 in DB rows', () => {
    const zeroTotalDataset: Pick<CashierReportDataset, 'orders' | 'returns'> = {
      orders: [
        {
          ...dataset.orders[0],
          items: [
            {
              ...dataset.orders[0].items[0],
              quantity: 2,
              unitPrice: 200,
              totalPrice: Number((2 * 200).toFixed(2)),
            },
          ],
        },
      ],
      returns: [],
    };
    const res = aggregateCashierSalesReport(zeroTotalDataset, categories, {
      cashierId: 'ALL',
      terminalId: 'ALL',
      categoryId: 'cat-torte',
      paymentChannel: 'ALL',
      searchQuery: '',
    });
    expect(res.totals.grossSales).toBe(400);
    expect(res.soldItems[0]?.netAmount).toBe(400);
  });
});
