import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Banknote,
  Calendar,
  CreditCard,
  Download,
  FileText,
  Filter,
  Loader2,
  Lock,
  Package,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  Users,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { useAccounting } from '../../../context/AccountingContext';
import { useToast } from '../../../context/ToastContext';
import { flattenCategoryTree } from '../../../utils/categoryTree';
import { escapeHtml } from '../../../utils/htmlSanitizer';
import { printHtmlDocument } from '../../../utils/printHtml';
import { safeJsonToSheet } from '../../../utils/excelSanitizer';
import { POS_FRONTLINE_ROLES } from '../../../utils/permissionEngine';
import { logger } from '../../../utils/logger';
import {
  aggregateCashierSalesReport,
  fetchCashierSalesReportData,
  getPaymentChannelLabel,
  type CashierReportDataset,
  type PaymentChannel,
} from '../services/cashierSalesReportService';

type ActiveTab = 'SUMMARY' | 'ITEMS' | 'ORDERS';

function getTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getOffsetDateStr(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getMonthStartStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
}

const DEMO_DATASET: CashierReportDataset = {
  cashiers: [
    { id: 'c1', name: 'أحمد محمد (كاشير 1)' },
    { id: 'c2', name: 'سارة علي (كاشير 2)' },
  ],
  terminals: [
    { id: 't1', name: 'كاشير الحلواني 1' },
    { id: 't2', name: 'كاشير الفرع 2' },
  ],
  orders: [
    {
      id: 'ord-demo-1',
      orderNumber: 'ORD-1041',
      createdAt: `${getTodayStr()}T11:30:00`,
      dateKey: getTodayStr(),
      timeLabel: '11:30 ص',
      cashierId: 'c1',
      cashierName: 'أحمد محمد (كاشير 1)',
      terminalId: 't1',
      terminalName: 'كاشير الحلواني 1',
      customerName: 'عميل نقدي',
      status: 'PAID',
      totalDiscount: 0,
      totalTax: 0,
      grandTotal: 780,
      paymentLabel: 'نقدي + إنستاباي',
      paymentChannels: ['CASH', 'INSTAPAY'],
      paymentAmounts: {
        CASH: 380,
        CARD: 0,
        INSTAPAY: 400,
        WALLET: 0,
        CREDIT: 0,
        DEPOSIT: 0,
        OTHER: 0,
      },
      items: [
        {
          id: 'oi-1',
          orderId: 'ord-demo-1',
          productId: 'p1',
          productName: 'تورتة مقاس 18 نوتيلا وفانيليا',
          sku: 'TRT-18-01',
          unitLabel: 'تورتة',
          categoryId: null,
          categoryPath: 'التورت › تورت مقاس 18',
          quantity: 2,
          unitPrice: 390,
          totalPrice: 780,
          notes: 'يكتب على التورتة: عيد ميلاد سعيد',
        },
      ],
    },
    {
      id: 'ord-demo-2',
      orderNumber: 'ORD-1042',
      createdAt: `${getTodayStr()}T14:15:00`,
      dateKey: getTodayStr(),
      timeLabel: '02:15 م',
      cashierId: 'c2',
      cashierName: 'سارة علي (كاشير 2)',
      terminalId: 't2',
      terminalName: 'كاشير الفرع 2',
      customerName: 'منى محمود',
      status: 'PAID',
      totalDiscount: 0,
      totalTax: 0,
      grandTotal: 520,
      paymentLabel: 'بطاقة / فيزا',
      paymentChannels: ['CARD'],
      paymentAmounts: {
        CASH: 0,
        CARD: 520,
        INSTAPAY: 0,
        WALLET: 0,
        CREDIT: 0,
        DEPOSIT: 0,
        OTHER: 0,
      },
      items: [
        {
          id: 'oi-2',
          orderId: 'ord-demo-2',
          productId: 'p2',
          productName: 'تورتة مقاس 24 فواكه طازجة',
          sku: 'TRT-24-01',
          unitLabel: 'تورتة',
          categoryId: null,
          categoryPath: 'التورت › تورت مقاس 24',
          quantity: 1,
          unitPrice: 520,
          totalPrice: 520,
          notes: '',
        },
      ],
    },
  ],
  returns: [],
};

export default function CashierSalesItemsReport() {
  const {
    currentUser,
    organization,
    currentSelectedOrgId,
    effectiveOrgId,
    settings,
    categories,
    products,
    can,
  } = useAccounting();
  const { showToast } = useToast();

  const normalizedRole = String(currentUser?.role || '').toLowerCase().trim();
  const isFrontlineCashier = POS_FRONTLINE_ROLES.has(normalizedRole);
  const isPrivilegedBackoffice = ['super_admin', 'admin', 'owner', 'manager', 'demo'].includes(normalizedRole);
  const hasCashierReportAccess =
    !isFrontlineCashier &&
    (isPrivilegedBackoffice ||
      !can ||
      can('retail', 'shifts_manage') ||
      can('reports', 'view') ||
      can('reports', 'general_view') ||
      can('accounting', 'view') ||
      can('restaurant', 'manage') ||
      can('sales', 'view'));

  const currencySymbol = String(settings?.currency || 'ج.م');
  const targetOrgId =
    currentSelectedOrgId ||
    effectiveOrgId ||
    (organization as { id?: string } | null)?.id ||
    currentUser?.organization_id ||
    '';

  const [startDate, setStartDate] = useState<string>(() => getTodayStr());
  const [endDate, setEndDate] = useState<string>(() => getTodayStr());
  const [cashierId, setCashierId] = useState<string>('ALL');
  const [terminalId, setTerminalId] = useState<string>('ALL');
  const [categoryId, setCategoryId] = useState<string>('ALL');
  const [paymentChannel, setPaymentChannel] = useState<'ALL' | PaymentChannel>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [groupItemsAcrossPeriod, setGroupItemsAcrossPeriod] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>('SUMMARY');

  const [loading, setLoading] = useState<boolean>(false);
  const [dataset, setDataset] = useState<CashierReportDataset>({
    orders: [],
    returns: [],
    cashiers: [],
    terminals: [],
  });

  const categoriesRef = useRef(categories);
  categoriesRef.current = categories;
  const productsRef = useRef(products);
  productsRef.current = products;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const loadReport = useCallback(async () => {
    if (!hasCashierReportAccess) return;
    if (startDate > endDate) {
      showToastRef.current('تاريخ البداية يجب أن يكون قبل أو مساوياً لتاريخ النهاية', 'warning');
      return;
    }

    if (currentUser?.role === 'demo') {
      setDataset(DEMO_DATASET);
      return;
    }

    if (!targetOrgId || targetOrgId === 'org-default-offline') {
      return;
    }

    setLoading(true);
    try {
      const data = await fetchCashierSalesReportData({
        orgId: targetOrgId,
        startDate,
        endDate,
        categories: categoriesRef.current || [],
        knownProducts: productsRef.current || [],
      });
      setDataset(data);
    } catch (err: unknown) {
      logger.error('Failed to load CashierSalesItemsReport:', err);
      const msg = err instanceof Error ? err.message : String(err);
      showToastRef.current('تعذر تحميل تقرير مبيعات الكاشير: ' + msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [hasCashierReportAccess, startDate, endDate, currentUser?.role, targetOrgId]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const flattenedCategories = useMemo(
    () => flattenCategoryTree(categories || []),
    [categories]
  );

  const report = useMemo(
    () =>
      aggregateCashierSalesReport(dataset, categories || [], {
        cashierId,
        terminalId,
        categoryId,
        paymentChannel,
        searchQuery,
        groupItemsAcrossPeriod,
      }),
    [
      dataset,
      categories,
      cashierId,
      terminalId,
      categoryId,
      paymentChannel,
      searchQuery,
      groupItemsAcrossPeriod,
    ]
  );

  const handleExportExcel = () => {
    const summaryRows = report.dailySummary.map(row => ({
      'التاريخ': row.dateKey,
      'الكاشير': row.cashierName,
      'نقطة البيع': row.terminalNames.join('، ') || '—',
      'عدد الفواتير': row.ordersCount,
      'كمية الأصناف': Number(row.itemsQty.toFixed(3)),
      'نقدي': Number(row.cashAmount.toFixed(2)),
      'بطاقة / فيزا': Number(row.cardAmount.toFixed(2)),
      'إنستاباي': Number(row.instapayAmount.toFixed(2)),
      'محفظة إلكترونية': Number(row.walletAmount.toFixed(2)),
      'آجل / عربون / أخرى': Number((row.creditAmount + row.depositAmount + row.otherAmount).toFixed(2)),
      'إجمالي المبيعات': Number(row.grossSales.toFixed(2)),
      'المرتجعات': Number(row.returnsAmount.toFixed(2)),
      'صافي المبيعات': Number(row.netSales.toFixed(2)),
    }));

    const itemRows = report.soldItems.map(it => ({
      'التاريخ / الفترة': it.dateKey,
      'الكاشير': it.cashierName,
      'كود الصنف': it.sku,
      'اسم الصنف': it.productName,
      'التصنيف': it.categoryPath,
      'الوحدة': it.unitLabel,
      'الكمية المباعة': Number(it.quantity.toFixed(3)),
      'الكمية المرتجعة': Number(it.returnedQuantity.toFixed(3)),
      'صافي الكمية': Number(it.netQuantity.toFixed(3)),
      'إجمالي البيع': Number(it.grossAmount.toFixed(2)),
      'قيمة المرتجع': Number(it.returnsAmount.toFixed(2)),
      'الصافي': Number(it.netAmount.toFixed(2)),
    }));

    const orderRows = report.filteredOrders.map(ord => ({
      'رقم الفاتورة': ord.orderNumber,
      'التاريخ': ord.dateKey,
      'الوقت': ord.timeLabel,
      'الكاشير': ord.cashierName,
      'نقطة البيع': ord.terminalName,
      'العميل': ord.customerName,
      'طريقة الدفع': ord.paymentLabel,
      'الخصم': Number(ord.totalDiscount.toFixed(2)),
      'الضريبة': Number(ord.totalTax.toFixed(2)),
      'الإجمالي': Number(ord.grandTotal.toFixed(2)),
      'الأصناف المباعة': ord.items
        .map(it => `${it.productName} (${it.quantity} × ${it.unitPrice.toFixed(2)})`)
        .join(' | '),
    }));

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, safeJsonToSheet(summaryRows), 'ملخص الكاشير والتاريخ');
    XLSX.utils.book_append_sheet(wb, safeJsonToSheet(itemRows), 'الأصناف المباعة');
    XLSX.utils.book_append_sheet(wb, safeJsonToSheet(orderRows), 'الفواتير التفصيلية');
    XLSX.writeFile(wb, `Cashier_Sales_Items_${startDate}_to_${endDate}.xlsx`);
    showToast('تم تصدير تقرير مبيعات الكاشير والأصناف بنجاح 📊', 'success');
  };

  const handlePrintReport = () => {
    const orgName = String((organization as { name?: string } | null)?.name || 'TriPro ERP');
    const selectedCashierLabel =
      cashierId === 'ALL'
        ? 'جميع الكاشيرية'
        : dataset.cashiers.find(c => c.id === cashierId)?.name || 'كاشير محدد';

    const html = `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>تقرير مبيعات الكاشير والأصناف</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #0f172a; font-size: 12px; direction: rtl; }
          .header { text-align: center; border-bottom: 2px solid #1e293b; padding-bottom: 10px; margin-bottom: 14px; }
          .header h1 { margin: 0; font-size: 18px; }
          .meta { display: flex; justify-content: space-between; background: #f8fafc; padding: 8px 12px; border-radius: 6px; margin-bottom: 14px; font-size: 11px; }
          h3 { margin: 16px 0 6px; font-size: 14px; color: #1e293b; border-right: 4px solid #4f46e5; padding-right: 8px; }
          table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
          th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: center; font-size: 11px; }
          th { background: #f1f5f9; font-weight: bold; }
          .text-right { text-align: right; }
          .font-bold { font-weight: bold; }
          .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 14px; }
          .kpi { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px; text-align: center; background: #fff; }
          .kpi-label { font-size: 10px; color: #64748b; }
          .kpi-val { font-size: 14px; font-weight: 900; margin-top: 2px; }
        </style>
      </head>
      <body>
        <div class="header">
          <h1>تقرير مبيعات الكاشير والأصناف التفصيلي</h1>
          <div>${escapeHtml(orgName)}</div>
        </div>
        <div class="meta">
          <div><strong>الفترة:</strong> من ${escapeHtml(startDate)} إلى ${escapeHtml(endDate)}</div>
          <div><strong>الكاشير:</strong> ${escapeHtml(selectedCashierLabel)}</div>
          <div><strong>تاريخ الطباعة:</strong> ${escapeHtml(new Date().toLocaleString('ar-EG'))}</div>
        </div>
        <div class="kpis">
          <div class="kpi"><div class="kpi-label">إجمالي المبيعات</div><div class="kpi-val">${report.totals.grossSales.toFixed(2)} ${escapeHtml(currencySymbol)}</div></div>
          <div class="kpi"><div class="kpi-label">المرتجعات</div><div class="kpi-val">${report.totals.returnsAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</div></div>
          <div class="kpi"><div class="kpi-label">صافي المبيعات</div><div class="kpi-val">${report.totals.netSales.toFixed(2)} ${escapeHtml(currencySymbol)}</div></div>
          <div class="kpi"><div class="kpi-label">الفواتير / الكميات</div><div class="kpi-val">${report.totals.ordersCount} فاتورة (${report.totals.itemsQty.toFixed(2)})</div></div>
        </div>

        <h3>1. ملخص الكاشير بالتاريخ والمبالغ</h3>
        <table>
          <thead>
            <tr>
              <th>التاريخ</th>
              <th>الكاشير</th>
              <th>الفواتير</th>
              <th>نقدي</th>
              <th>فيزا/بطاقة</th>
              <th>إنستاباي</th>
              <th>محفظة</th>
              <th>آجل/عربون</th>
              <th>المرتجع</th>
              <th>الصافي</th>
            </tr>
          </thead>
          <tbody>
            ${report.dailySummary
              .map(
                r => `
              <tr>
                <td>${escapeHtml(r.dateKey)}</td>
                <td class="text-right font-bold">${escapeHtml(r.cashierName)}</td>
                <td>${r.ordersCount}</td>
                <td>${r.cashAmount.toFixed(2)}</td>
                <td>${r.cardAmount.toFixed(2)}</td>
                <td>${r.instapayAmount.toFixed(2)}</td>
                <td>${r.walletAmount.toFixed(2)}</td>
                <td>${(r.creditAmount + r.depositAmount + r.otherAmount).toFixed(2)}</td>
                <td>${r.returnsAmount.toFixed(2)}</td>
                <td class="font-bold">${r.netSales.toFixed(2)}</td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>

        <h3>2. الأصناف المباعة لكل كاشير</h3>
        <table>
          <thead>
            <tr>
              <th>التاريخ / الفترة</th>
              <th>الكاشير</th>
              <th>الصنف</th>
              <th>التصنيف</th>
              <th>الكمية</th>
              <th>المرتجع</th>
              <th>صافي الكمية</th>
              <th>الصافي (${escapeHtml(currencySymbol)})</th>
            </tr>
          </thead>
          <tbody>
            ${report.soldItems
              .map(
                it => `
              <tr>
                <td>${escapeHtml(it.dateKey)}</td>
                <td class="text-right">${escapeHtml(it.cashierName)}</td>
                <td class="text-right font-bold">${escapeHtml(it.productName)}</td>
                <td class="text-right">${escapeHtml(it.categoryPath)}</td>
                <td>${it.quantity.toFixed(2)} ${escapeHtml(it.unitLabel)}</td>
                <td>${it.returnedQuantity.toFixed(2)}</td>
                <td class="font-bold">${it.netQuantity.toFixed(2)}</td>
                <td class="font-bold">${it.netAmount.toFixed(2)}</td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </body>
      </html>
    `;

    if (!printHtmlDocument(html, { windowFeatures: 'width=950,height=850', delayMs: 300 })) {
      showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'info');
    }
  };

  if (!hasCashierReportAccess) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center text-slate-600" dir="rtl">
        <Lock size={44} className="mb-3 text-rose-500" />
        <h2 className="text-xl font-black text-slate-900">غير مصرح لك بالوصول</h2>
        <p className="text-sm text-slate-500 mt-1">تقرير مبيعات الكاشير والأصناف مخصص للمشرفين والإدارة فقط.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in pb-12" dir="rtl">
      {/* Header */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-sm flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 flex items-center gap-2.5">
            <Users className="text-indigo-600" size={26} />
            <span>تقرير مبيعات الكاشير والأصناف التفصيلي</span>
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            متابعة يومية وتفصيلية لكل كاشير: التاريخ، المبالغ حسب طريقة الدفع، والأصناف والكميات المباعة
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadReport()}
            disabled={loading}
            className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            <span>تحديث</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            disabled={loading || report.filteredOrders.length === 0}
            className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm transition"
          >
            <Download size={15} />
            <span>تصدير Excel</span>
          </button>

          <button
            type="button"
            onClick={handlePrintReport}
            disabled={loading || report.filteredOrders.length === 0}
            className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm transition"
          >
            <Printer size={15} />
            <span>طباعة التقرير</span>
          </button>
        </div>
      </div>

      {/* Filters Panel */}
      <div className="bg-white rounded-3xl border border-slate-200 p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-black text-slate-700">
            <Filter size={15} className="text-indigo-600" />
            <span>فلاتر البحث والتصفية</span>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => {
                const today = getTodayStr();
                setStartDate(today);
                setEndDate(today);
              }}
              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 font-bold text-slate-600 transition"
            >
              اليوم
            </button>
            <button
              type="button"
              onClick={() => {
                setStartDate(getOffsetDateStr(6));
                setEndDate(getTodayStr());
              }}
              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 font-bold text-slate-600 transition"
            >
              آخر 7 أيام
            </button>
            <button
              type="button"
              onClick={() => {
                setStartDate(getMonthStartStr());
                setEndDate(getTodayStr());
              }}
              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 font-bold text-slate-600 transition"
            >
              هذا الشهر
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">
              <Calendar size={12} className="inline ml-1" /> من تاريخ
            </label>
            <input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">
              <Calendar size={12} className="inline ml-1" /> إلى تاريخ
            </label>
            <input
              type="date"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">الكاشير</label>
            <select
              aria-label="الكاشير"
              value={cashierId}
              onChange={e => setCashierId(e.target.value)}
              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
            >
              <option value="ALL">-- كل الكاشيرية --</option>
              {dataset.cashiers.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">التصنيف (يشمل الفرعي)</label>
            <select
              aria-label="التصنيف"
              value={categoryId}
              onChange={e => setCategoryId(e.target.value)}
              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
            >
              <option value="ALL">-- كل التصنيفات --</option>
              {flattenedCategories.map(({ category, depth }) => (
                <option key={category.id!} value={category.id!}>
                  {depth > 0 ? `${'\u00A0\u00A0'.repeat(depth)}↳ ${category.name}` : category.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">طريقة الدفع</label>
            <select
              aria-label="طريقة الدفع"
              value={paymentChannel}
              onChange={e => setPaymentChannel(e.target.value as 'ALL' | PaymentChannel)}
              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
            >
              <option value="ALL">-- كل طرق الدفع --</option>
              {(['CASH', 'CARD', 'INSTAPAY', 'WALLET', 'CREDIT', 'DEPOSIT'] as PaymentChannel[]).map(ch => (
                <option key={ch} value={ch}>
                  {getPaymentChannelLabel(ch)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">نقطة البيع / البحث</label>
            <div className="flex gap-1.5">
              {dataset.terminals.length > 0 && (
                <select
                  aria-label="نقطة البيع"
                  value={terminalId}
                  onChange={e => setTerminalId(e.target.value)}
                  className="w-1/2 border border-slate-200 rounded-xl px-2 py-2 text-xs font-bold bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value="ALL">كل النقاط</option>
                  {dataset.terminals.map(t => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
              <div className="relative flex-1">
                <Search size={14} className="absolute right-2.5 top-2.5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="صنف / فاتورة..."
                  className="w-full border border-slate-200 rounded-xl pr-8 pl-2 py-2 text-xs font-bold bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500">
            <span>صافي مبيعات الكاشير</span>
            <Banknote size={18} className="text-emerald-600" />
          </div>
          <div className="text-2xl font-black text-slate-900 mt-2 font-mono">
            {report.totals.netSales.toFixed(2)}{' '}
            <span className="text-xs font-bold text-slate-500">{currencySymbol}</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            الإجمالي قبل المرتجع: {report.totals.grossSales.toFixed(2)} {currencySymbol}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500">
            <span>الفواتير والأصناف المباعة</span>
            <ShoppingBag size={18} className="text-indigo-600" />
          </div>
          <div className="text-2xl font-black text-slate-900 mt-2 font-mono">
            {report.totals.ordersCount}{' '}
            <span className="text-xs font-bold text-slate-500">فاتورة</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            إجمالي الكميات/الأوزان: {report.totals.itemsQty.toFixed(2)}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500">
            <span>توزيع التحصيل (نقدي / إلكتروني)</span>
            <CreditCard size={18} className="text-blue-600" />
          </div>
          <div className="text-lg font-black text-blue-700 mt-2 font-mono">
            {report.totals.cashAmount.toFixed(2)}{' '}
            <span className="text-xs text-slate-500">نقدي</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            شبكة/إنستاباي/محفظة:{' '}
            {(report.totals.cardAmount + report.totals.instapayAmount + report.totals.walletAmount).toFixed(2)}{' '}
            {currencySymbol}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500">
            <span>المرتجعات المسجلة</span>
            <RotateCcw size={18} className="text-rose-600" />
          </div>
          <div className="text-2xl font-black text-rose-600 mt-2 font-mono">
            {report.totals.returnsAmount.toFixed(2)}{' '}
            <span className="text-xs font-bold text-slate-500">{currencySymbol}</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            يُخصم تلقائياً من صافي المبيعات
          </div>
        </div>
      </div>

      {/* Tabs Switcher */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-4 pt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('SUMMARY')}
              className={`px-4 py-2.5 rounded-t-xl text-xs font-black flex items-center gap-1.5 border-b-2 transition whitespace-nowrap ${
                activeTab === 'SUMMARY'
                  ? 'bg-white text-indigo-700 border-indigo-600'
                  : 'text-slate-500 border-transparent hover:text-slate-800'
              }`}
            >
              <FileText size={15} />
              <span>ملخص الكاشير بالتاريخ والمبالغ ({report.dailySummary.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('ITEMS')}
              className={`px-4 py-2.5 rounded-t-xl text-xs font-black flex items-center gap-1.5 border-b-2 transition whitespace-nowrap ${
                activeTab === 'ITEMS'
                  ? 'bg-white text-indigo-700 border-indigo-600'
                  : 'text-slate-500 border-transparent hover:text-slate-800'
              }`}
            >
              <Package size={15} />
              <span>الأصناف المباعة لكل كاشير ({report.soldItems.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('ORDERS')}
              className={`px-4 py-2.5 rounded-t-xl text-xs font-black flex items-center gap-1.5 border-b-2 transition whitespace-nowrap ${
                activeTab === 'ORDERS'
                  ? 'bg-white text-indigo-700 border-indigo-600'
                  : 'text-slate-500 border-transparent hover:text-slate-800'
              }`}
            >
              <Receipt size={15} />
              <span>تفاصيل الفواتير بالأصناف ({report.filteredOrders.length})</span>
            </button>
          </div>

          {activeTab === 'ITEMS' && (
            <label className="flex items-center gap-2 text-xs font-bold text-slate-700 pb-2 cursor-pointer">
              <input
                type="checkbox"
                checked={groupItemsAcrossPeriod}
                onChange={e => setGroupItemsAcrossPeriod(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>تجميع إجمالي الفترة (بدون تقسيم يومي)</span>
            </label>
          )}
        </div>

        {/* Tab Body */}
        <div className="p-4">
          {loading ? (
            <div className="py-16 text-center text-slate-400">
              <Loader2 size={28} className="animate-spin mx-auto mb-2 text-indigo-600" />
              <span className="text-sm font-bold">جاري تحميل بيانات مبيعات الكاشير والأصناف...</span>
            </div>
          ) : activeTab === 'SUMMARY' ? (
            report.dailySummary.length === 0 ? (
              <div className="py-14 text-center text-sm font-bold text-slate-400">
                لا توجد مبيعات كاشير مطابقة للفلاتر المحددة في هذه الفترة
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 text-slate-700 font-black border-b border-slate-200">
                    <tr>
                      <th className="p-3">التاريخ</th>
                      <th className="p-3">الكاشير</th>
                      <th className="p-3">نقطة البيع</th>
                      <th className="p-3 text-center">الفواتير</th>
                      <th className="p-3 text-center">كمية الأصناف</th>
                      <th className="p-3 text-center">نقدي</th>
                      <th className="p-3 text-center">بطاقة/فيزا</th>
                      <th className="p-3 text-center">إنستاباي</th>
                      <th className="p-3 text-center">محفظة</th>
                      <th className="p-3 text-center">آجل/عربون</th>
                      <th className="p-3 text-center">المرتجع</th>
                      <th className="p-3 text-left">صافي المبيعات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.dailySummary.map(row => (
                      <tr key={row.key} className="hover:bg-slate-50/70">
                        <td className="p-3 font-mono font-bold text-slate-700">{row.dateKey}</td>
                        <td className="p-3 font-bold text-slate-900">{row.cashierName}</td>
                        <td className="p-3 text-slate-600">{row.terminalNames.join('، ') || '—'}</td>
                        <td className="p-3 text-center font-mono font-bold">{row.ordersCount}</td>
                        <td className="p-3 text-center font-mono">{row.itemsQty.toFixed(2)}</td>
                        <td className="p-3 text-center font-mono text-emerald-700">{row.cashAmount.toFixed(2)}</td>
                        <td className="p-3 text-center font-mono text-blue-700">{row.cardAmount.toFixed(2)}</td>
                        <td className="p-3 text-center font-mono text-purple-700">{row.instapayAmount.toFixed(2)}</td>
                        <td className="p-3 text-center font-mono text-amber-700">{row.walletAmount.toFixed(2)}</td>
                        <td className="p-3 text-center font-mono text-slate-600">
                          {(row.creditAmount + row.depositAmount + row.otherAmount).toFixed(2)}
                        </td>
                        <td className="p-3 text-center font-mono text-rose-600">{row.returnsAmount.toFixed(2)}</td>
                        <td className="p-3 text-left font-mono font-black text-indigo-700">
                          {row.netSales.toFixed(2)} {currencySymbol}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-100 font-black border-t border-slate-300">
                    <tr>
                      <td colSpan={3} className="p-3 text-slate-800">الإجمالي العام</td>
                      <td className="p-3 text-center font-mono">{report.totals.ordersCount}</td>
                      <td className="p-3 text-center font-mono">{report.totals.itemsQty.toFixed(2)}</td>
                      <td className="p-3 text-center font-mono">{report.totals.cashAmount.toFixed(2)}</td>
                      <td className="p-3 text-center font-mono">{report.totals.cardAmount.toFixed(2)}</td>
                      <td className="p-3 text-center font-mono">{report.totals.instapayAmount.toFixed(2)}</td>
                      <td className="p-3 text-center font-mono">{report.totals.walletAmount.toFixed(2)}</td>
                      <td className="p-3 text-center font-mono">
                        {(report.totals.creditAmount + report.totals.depositAmount + report.totals.otherAmount).toFixed(2)}
                      </td>
                      <td className="p-3 text-center font-mono text-rose-700">{report.totals.returnsAmount.toFixed(2)}</td>
                      <td className="p-3 text-left font-mono text-indigo-800">
                        {report.totals.netSales.toFixed(2)} {currencySymbol}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )
          ) : activeTab === 'ITEMS' ? (
            report.soldItems.length === 0 ? (
              <div className="py-14 text-center text-sm font-bold text-slate-400">
                لا توجد أصناف مباعة مطابقة للفلاتر المحددة
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 text-slate-700 font-black border-b border-slate-200">
                    <tr>
                      <th className="p-3">التاريخ / الفترة</th>
                      <th className="p-3">الكاشير</th>
                      <th className="p-3">الصنف</th>
                      <th className="p-3">التصنيف</th>
                      <th className="p-3 text-center">الكمية المباعة</th>
                      <th className="p-3 text-center">المرتجع</th>
                      <th className="p-3 text-center">صافي الكمية</th>
                      <th className="p-3 text-left">إجمالي البيع</th>
                      <th className="p-3 text-left">الصافي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.soldItems.map(it => (
                      <tr key={it.key} className="hover:bg-slate-50/70">
                        <td className="p-3 font-mono font-bold text-slate-700">{it.dateKey}</td>
                        <td className="p-3 font-bold text-slate-900">{it.cashierName}</td>
                        <td className="p-3">
                          <div className="font-bold text-slate-900">{it.productName}</div>
                          {it.sku !== '-' && (
                            <div className="text-[10px] font-mono text-slate-400">{it.sku}</div>
                          )}
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-medium">
                            {it.categoryPath}
                          </span>
                        </td>
                        <td className="p-3 text-center font-mono font-bold">
                          {it.quantity.toFixed(2)} {it.unitLabel}
                        </td>
                        <td className="p-3 text-center font-mono text-rose-600">
                          {it.returnedQuantity > 0 ? it.returnedQuantity.toFixed(2) : '0.00'}
                        </td>
                        <td className="p-3 text-center font-mono font-black text-indigo-700">
                          {it.netQuantity.toFixed(2)} {it.unitLabel}
                        </td>
                        <td className="p-3 text-left font-mono text-slate-700">
                          {it.grossAmount.toFixed(2)} {currencySymbol}
                        </td>
                        <td className="p-3 text-left font-mono font-black text-emerald-700">
                          {it.netAmount.toFixed(2)} {currencySymbol}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : report.filteredOrders.length === 0 ? (
            <div className="py-14 text-center text-sm font-bold text-slate-400">
              لا توجد فواتير مطابقة للفلاتر المحددة
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-2xl">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-50 text-slate-700 font-black border-b border-slate-200">
                  <tr>
                    <th className="p-3">رقم الفاتورة</th>
                    <th className="p-3">التاريخ والوقت</th>
                    <th className="p-3">الكاشير</th>
                    <th className="p-3">العميل</th>
                    <th className="p-3 text-center">طريقة الدفع</th>
                    <th className="p-3">الأصناف المباعة والكميات</th>
                    <th className="p-3 text-left">الإجمالي</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.filteredOrders.map(ord => (
                    <tr key={ord.id} className="hover:bg-slate-50/70 align-top">
                      <td className="p-3 font-mono font-black text-slate-900">{ord.orderNumber}</td>
                      <td className="p-3 font-mono text-slate-600 whitespace-nowrap">
                        <div>{ord.dateKey}</div>
                        <div className="text-[10px] text-slate-400">{ord.timeLabel}</div>
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-slate-900">{ord.cashierName}</div>
                        <div className="text-[10px] text-slate-500">{ord.terminalName}</div>
                      </td>
                      <td className="p-3 text-slate-700">{ord.customerName}</td>
                      <td className="p-3 text-center">
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap">
                          {ord.paymentLabel}
                        </span>
                      </td>
                      <td className="p-3">
                        {ord.items.length === 0 ? (
                          <span className="text-slate-400">—</span>
                        ) : (
                          <div className="flex flex-col gap-1">
                            {ord.items.map(it => (
                              <div
                                key={it.id}
                                className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200/70 rounded-lg px-2 py-1"
                              >
                                <div className="font-bold text-slate-800">
                                  {it.productName}
                                  {it.notes && (
                                    <span className="mr-1.5 text-[10px] font-medium text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">
                                      ({it.notes})
                                    </span>
                                  )}
                                </div>
                                <div className="font-mono text-[11px] text-slate-600">
                                  {it.quantity} {it.unitLabel} × {it.unitPrice.toFixed(2)} ={' '}
                                  <span className="font-bold text-slate-900">{it.totalPrice.toFixed(2)}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="p-3 text-left font-mono font-black text-indigo-700 whitespace-nowrap">
                        {ord.grandTotal.toFixed(2)} {currencySymbol}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
