import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarCheck,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Phone,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingCart,
  X,
  XCircle,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { useToast } from '../../../../context/ToastContext';
import { escapeHtml } from '../../../../utils/htmlSanitizer';
import { safeJsonToSheet } from '../../../../utils/excelSanitizer';
import { printHtmlDocument } from '../../../../utils/printHtml';
import { logger } from '../../../../utils/logger';
import {
  fetchPosBookings,
  type PosBookingRecord,
  type PosBookingStatus,
} from '../../services/posBookingsService';

export interface PosBookingsReportContentProps {
  orgId: string;
  orgName?: string;
  currencySymbol?: string;
  isOpen?: boolean;
  onFulfillInCart?: (booking: PosBookingRecord) => void;
  onRefundBooking?: (booking: PosBookingRecord) => void;
}

function getMethodLabel(method: string): string {
  const m = String(method || '').toUpperCase();
  if (m === 'WALLET') return 'فودافون كاش / محفظة';
  if (m === 'INSTAPAY') return 'إنستاباي';
  if (m === 'CARD') return 'فيزا / شبكة';
  return 'نقداً بالدرج';
}

function getStatusBadge(status: PosBookingStatus): {
  label: string;
  className: string;
  printBg: string;
} {
  if (status === 'FULFILLED') {
    return {
      label: 'منفذ ✅',
      className: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      printBg: '#dcfce7; color:#166534;',
    };
  }
  if (status === 'CANCELLED') {
    return {
      label: 'ملغي ومردود ↩️',
      className: 'bg-rose-100 text-rose-800 border-rose-200',
      printBg: '#ffe4e6; color:#9f1239;',
    };
  }
  return {
    label: 'غير منفذ (قيد الانتظار) ⏳',
    className: 'bg-amber-100 text-amber-800 border-amber-200',
    printBg: '#fef3c7; color:#92400e;',
  };
}

export const PosBookingsReportContent: React.FC<PosBookingsReportContentProps> = ({
  orgId,
  orgName = 'TriPro POS',
  currencySymbol = 'ج.م',
  isOpen = true,
  onFulfillInCart,
  onRefundBooking,
}) => {
  const { showToast } = useToast();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const [bookings, setBookings] = useState<PosBookingRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'ALL' | PosBookingStatus>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [deliveryDateFilter, setDeliveryDateFilter] = useState('');

  const loadBookings = useCallback(async () => {
    if (!orgId) return;
    setLoading(true);
    try {
      const list = await fetchPosBookings({ orgId });
      setBookings(list);
    } catch (err) {
      logger.error('Failed to load POS bookings:', err);
      showToastRef.current('تعذر تحميل كشف الحجوزات والعربونات', 'error');
    } finally {
      setLoading(false);
    }
  }, [orgId]);

  useEffect(() => {
    if (isOpen) {
      void loadBookings();
    }
  }, [isOpen, loadBookings]);

  const stats = useMemo(() => {
    let totalCount = 0;
    let totalAmount = 0;
    let pendingCount = 0;
    let pendingAmount = 0;
    let fulfilledCount = 0;
    let fulfilledAmount = 0;
    let cancelledCount = 0;
    let cancelledAmount = 0;

    for (const b of bookings) {
      totalCount += 1;
      totalAmount += b.amount;
      if (b.status === 'PENDING') {
        pendingCount += 1;
        pendingAmount += b.amount;
      } else if (b.status === 'FULFILLED') {
        fulfilledCount += 1;
        fulfilledAmount += b.amount;
      } else {
        cancelledCount += 1;
        cancelledAmount += b.amount;
      }
    }

    return {
      totalCount,
      totalAmount,
      pendingCount,
      pendingAmount,
      fulfilledCount,
      fulfilledAmount,
      cancelledCount,
      cancelledAmount,
    };
  }, [bookings]);

  const filteredBookings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return bookings.filter((b) => {
      if (statusFilter !== 'ALL' && b.status !== statusFilter) return false;
      if (deliveryDateFilter && b.deliveryDate !== deliveryDateFilter) return false;
      if (q) {
        const matched =
          b.customerName.toLowerCase().includes(q) ||
          b.customerPhone.toLowerCase().includes(q) ||
          b.bookingNotes.toLowerCase().includes(q) ||
          b.referenceNumber.toLowerCase().includes(q) ||
          (b.fulfilledOrderNumber || '').toLowerCase().includes(q);
        if (!matched) return false;
      }
      return true;
    });
  }, [bookings, statusFilter, deliveryDateFilter, searchQuery]);

  const handlePrint = () => {
    const filterTitle =
      statusFilter === 'PENDING'
        ? 'الحجوزات غير المنفذة (قيد الانتظار)'
        : statusFilter === 'FULFILLED'
        ? 'الحجوزات المنفذة'
        : statusFilter === 'CANCELLED'
        ? 'الحجوزات الملغاة والمردودة'
        : 'جميع الحجوزات (المنفذة وغير المنفذة)';

    const html = `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>تقرير حجوزات وعربونات الكاشير</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #0f172a; font-size: 12px; direction: rtl; }
          .header { text-align: center; border-bottom: 2px solid #0f766e; padding-bottom: 10px; margin-bottom: 14px; }
          .header h1 { margin: 0; font-size: 18px; }
          .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 14px; }
          .kpi { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px; text-align: center; background: #f8fafc; }
          .kpi-label { font-size: 10px; color: #64748b; }
          .kpi-val { font-size: 14px; font-weight: 900; margin-top: 2px; }
          table { width: 100%; border-collapse: collapse; margin-top: 8px; }
          th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: center; font-size: 11px; }
          th { background: #f1f5f9; font-weight: bold; }
          .text-right { text-align: right; }
          .badge { padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: bold; }
        </style>
      </head>
      <body>
        <div class="header">
          <h1>تقرير حجوزات العملاء والعربونات — ${escapeHtml(filterTitle)}</h1>
          <div>${escapeHtml(orgName)} • تاريخ الطباعة: ${escapeHtml(new Date().toLocaleString('ar-EG'))}</div>
        </div>
        <div class="kpis">
          <div class="kpi"><div class="kpi-label">إجمالي الحجوزات (${stats.totalCount})</div><div class="kpi-val">${stats.totalAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</div></div>
          <div class="kpi"><div class="kpi-label">غير منفذ (${stats.pendingCount})</div><div class="kpi-val" style="color:#b45309">${stats.pendingAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</div></div>
          <div class="kpi"><div class="kpi-label">منفذ (${stats.fulfilledCount})</div><div class="kpi-val" style="color:#047857">${stats.fulfilledAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</div></div>
          <div class="kpi"><div class="kpi-label">ملغي ومردود (${stats.cancelledCount})</div><div class="kpi-val" style="color:#be123c">${stats.cancelledAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</div></div>
        </div>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>المرجع</th>
              <th>تاريخ الحجز</th>
              <th>موعد الاستلام</th>
              <th>العميل</th>
              <th>الهاتف</th>
              <th>تفاصيل الأوردر</th>
              <th>القناة</th>
              <th>العربون</th>
              <th>الحالة / الفاتورة</th>
            </tr>
          </thead>
          <tbody>
            ${filteredBookings
              .map((b, idx) => {
                const st = getStatusBadge(b.status);
                return `
                  <tr>
                    <td>${idx + 1}</td>
                    <td>${escapeHtml(b.referenceNumber)}</td>
                    <td>${b.createdAt ? escapeHtml(new Date(b.createdAt).toLocaleDateString('ar-EG')) : '—'}</td>
                    <td>${b.deliveryDate ? escapeHtml(new Date(b.deliveryDate).toLocaleDateString('ar-EG')) : '—'}</td>
                    <td class="text-right"><strong>${escapeHtml(b.customerName)}</strong></td>
                    <td dir="ltr">${escapeHtml(b.customerPhone || '—')}</td>
                    <td class="text-right">
                      <div>${escapeHtml(b.bookingNotes)}</div>
                      ${b.deliveryFee && b.deliveryFee > 0 ? `<div style="margin-top:2px; font-size:10px; color:#0369a1; font-weight:700;">دليفري: +${b.deliveryFee.toFixed(2)} ${escapeHtml(currencySymbol)}</div>` : ''}
                      ${b.reservedItems && b.reservedItems.length > 0
                        ? `<div style="margin-top:3px; font-size:10px; color:#0f766e;">${b.reservedItems
                            .map(
                              (it) =>
                                `${escapeHtml(it.productName)} (${it.weight !== undefined ? `${Number(it.weight).toFixed(3)} كجم` : it.quantity})`
                            )
                            .join(' • ')}</div>`
                        : ''}
                    </td>
                    <td>${escapeHtml(getMethodLabel(b.paymentMethod))}</td>
                    <td><strong>${b.amount.toFixed(2)}</strong></td>
                    <td><span class="badge" style="background:${st.printBg}">${escapeHtml(st.label)}${b.fulfilledOrderNumber ? ` (${escapeHtml(b.fulfilledOrderNumber)})` : ''}</span></td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </body>
      </html>
    `;

    if (!printHtmlDocument(html, { windowFeatures: 'width=960,height=800', delayMs: 300 })) {
      showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'info');
    }
  };

  const handleExportExcel = () => {
    const rows = filteredBookings.map((b, idx) => ({
      'م': idx + 1,
      'رقم الحجز': b.referenceNumber,
      'تاريخ التسجيل': b.createdAt ? new Date(b.createdAt).toLocaleString('ar-EG') : '',
      'موعد الاستلام': b.deliveryDate || '',
      'اسم العميل': b.customerName,
      'رقم الهاتف': b.customerPhone || '',
      'تفاصيل الأوردر': b.bookingNotes,
      'رسوم الدليفري': b.deliveryFee || 0,
      'الأصناف المحجوزة': (b.reservedItems || [])
        .map((it) => `${it.productName} × ${it.weight !== undefined ? `${Number(it.weight).toFixed(3)} كجم` : it.quantity}`)
        .join(' | '),
      'طريقة تحصيل العربون': getMethodLabel(b.paymentMethod),
      'قيمة العربون': b.amount,
      'الحالة': getStatusBadge(b.status).label,
      'رقم الفاتورة المنفذة': b.fulfilledOrderNumber || '',
      'الكاشير': b.cashierName,
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, safeJsonToSheet(rows), 'حجوزات الكاشير');
    XLSX.writeFile(wb, `POS_Bookings_${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast('تم تصدير تقرير الحجوزات إلى Excel بنجاح', 'success');
  };

  return (
    <div className="space-y-4 text-slate-800" dir="rtl">
      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
          <div className="text-[11px] font-bold text-slate-500">إجمالي الحجوزات المسجلة</div>
          <div className="text-xl font-black text-slate-900 mt-1">
            {stats.totalCount} <span className="text-xs font-bold text-slate-500">حجز</span>
          </div>
          <div className="text-xs font-mono font-bold text-slate-600 mt-0.5">
            {stats.totalAmount.toFixed(2)} {currencySymbol}
          </div>
        </div>

        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
          <div className="text-[11px] font-bold text-amber-700 flex items-center gap-1">
            <Clock size={13} /> غير منفذة (قيد الانتظار)
          </div>
          <div className="text-xl font-black text-amber-900 mt-1">
            {stats.pendingCount} <span className="text-xs font-bold text-amber-700">حجز</span>
          </div>
          <div className="text-xs font-mono font-bold text-amber-800 mt-0.5">
            {stats.pendingAmount.toFixed(2)} {currencySymbol}
          </div>
        </div>

        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
          <div className="text-[11px] font-bold text-emerald-700 flex items-center gap-1">
            <CheckCircle2 size={13} /> حجوزات منفذة
          </div>
          <div className="text-xl font-black text-emerald-900 mt-1">
            {stats.fulfilledCount} <span className="text-xs font-bold text-emerald-700">حجز</span>
          </div>
          <div className="text-xs font-mono font-bold text-emerald-800 mt-0.5">
            {stats.fulfilledAmount.toFixed(2)} {currencySymbol}
          </div>
        </div>

        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3">
          <div className="text-[11px] font-bold text-rose-700 flex items-center gap-1">
            <XCircle size={13} /> ملغاة ومردودة
          </div>
          <div className="text-xl font-black text-rose-900 mt-1">
            {stats.cancelledCount} <span className="text-xs font-bold text-rose-700">حجز</span>
          </div>
          <div className="text-xs font-mono font-bold text-rose-800 mt-0.5">
            {stats.cancelledAmount.toFixed(2)} {currencySymbol}
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'ALL', label: `الكل (${stats.totalCount})` },
            { id: 'PENDING', label: `غير منفذ (${stats.pendingCount})` },
            { id: 'FULFILLED', label: `منفذ (${stats.fulfilledCount})` },
            { id: 'CANCELLED', label: `ملغي (${stats.cancelledCount})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id as any)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                statusFilter === tab.id
                  ? 'bg-teal-600 text-white shadow-xs'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute right-2.5 top-2.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث بالعميل / الهاتف / التفاصيل..."
              className="pr-8 pl-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-medium outline-none focus:ring-2 focus:ring-teal-500 w-52"
            />
          </div>

          <input
            type="date"
            value={deliveryDateFilter}
            onChange={(e) => setDeliveryDateFilter(e.target.value)}
            title="تصفية حسب موعد التسليم"
            className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-medium outline-none focus:ring-2 focus:ring-teal-500"
          />
          {deliveryDateFilter && (
            <button
              type="button"
              onClick={() => setDeliveryDateFilter('')}
              className="text-xs text-rose-600 font-bold hover:underline"
            >
              مسح التاريخ
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadBookings()}
            disabled={loading}
            className="flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg text-xs font-bold text-slate-700"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>تحديث</span>
          </button>

          <button
            type="button"
            onClick={handlePrint}
            className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold"
          >
            <Printer size={13} />
            <span>طباعة</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            className="flex items-center gap-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold"
          >
            <Download size={13} />
            <span>Excel</span>
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
        <div className="overflow-x-auto max-h-[52vh]">
          <table className="w-full text-right text-xs">
            <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200 sticky top-0 z-10">
              <tr>
                <th className="p-2.5">المرجع</th>
                <th className="p-2.5">تاريخ الحجز</th>
                <th className="p-2.5">موعد الاستلام</th>
                <th className="p-2.5">العميل والهاتف</th>
                <th className="p-2.5">تفاصيل التورتة / الأوردر</th>
                <th className="p-2.5 text-center">طريقة العربون</th>
                <th className="p-2.5 text-center">قيمة العربون</th>
                <th className="p-2.5 text-center">الحالة</th>
                {(onFulfillInCart || onRefundBooking) && <th className="p-2.5 text-center">إجراء</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    <Loader2 size={24} className="animate-spin mx-auto mb-2 text-teal-600" />
                    <span>جاري تحميل كشف الحجوزات...</span>
                  </td>
                </tr>
              ) : filteredBookings.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    لا توجد حجوزات مطابقة لعوامل التصفية الحالية
                  </td>
                </tr>
              ) : (
                filteredBookings.map((b) => {
                  const badge = getStatusBadge(b.status);
                  return (
                    <tr key={b.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="p-2.5 font-mono font-bold text-slate-700">{b.referenceNumber}</td>
                      <td className="p-2.5 text-slate-600">
                        {b.createdAt ? new Date(b.createdAt).toLocaleDateString('ar-EG') : '—'}
                      </td>
                      <td className="p-2.5 font-bold text-slate-800">
                        {b.deliveryDate ? new Date(b.deliveryDate).toLocaleDateString('ar-EG') : 'غير محدد'}
                      </td>
                      <td className="p-2.5">
                        <div className="font-bold text-slate-900">{b.customerName}</div>
                        {b.customerPhone && (
                          <div className="text-[11px] font-mono text-slate-500 flex items-center gap-1 mt-0.5" dir="ltr">
                            <Phone size={10} /> {b.customerPhone}
                          </div>
                        )}
                      </td>
                      <td className="p-2.5 text-slate-700 max-w-xs">
                        <div>{b.bookingNotes}</div>
                        {(b.deliveryFee || 0) > 0 && (
                          <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-800 text-[10px] font-bold mt-1">
                            🛵 دليفري: +{Number(b.deliveryFee).toFixed(2)} {currencySymbol}
                          </div>
                        )}
                        {b.reservedItems && b.reservedItems.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {b.reservedItems.map((it, idx) => (
                              <span
                                key={`${b.id}-ri-${idx}`}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-800 text-[10px] font-bold"
                              >
                                {it.productName} × {it.weight !== undefined ? `${Number(it.weight).toFixed(3)} كجم` : it.quantity}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="p-2.5 text-center text-slate-700 font-medium">
                        {getMethodLabel(b.paymentMethod)}
                      </td>
                      <td className="p-2.5 text-center font-mono font-black text-teal-700">
                        {b.amount.toFixed(2)} {currencySymbol}
                      </td>
                      <td className="p-2.5 text-center">
                        <span className={`inline-block px-2 py-0.5 rounded-md border text-[11px] font-bold ${badge.className}`}>
                          {badge.label}
                        </span>
                        {b.fulfilledOrderNumber && (
                          <div className="text-[10px] font-mono text-emerald-700 mt-0.5 font-bold">
                            فاتورة: {b.fulfilledOrderNumber}
                          </div>
                        )}
                      </td>
                      {(onFulfillInCart || onRefundBooking) && (
                        <td className="p-2.5 text-center">
                          {b.status === 'PENDING' ? (
                            <div className="flex items-center justify-center gap-1.5">
                              {onFulfillInCart && (
                                <button
                                  type="button"
                                  onClick={() => onFulfillInCart(b)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1"
                                  title="استهلاك العربون وتنفيذ الحجز في فاتورة البيع"
                                >
                                  <ShoppingCart size={12} />
                                  <span>تنفيذ</span>
                                </button>
                              )}
                              {onRefundBooking && (
                                <button
                                  type="button"
                                  onClick={() => onRefundBooking(b)}
                                  className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-bold flex items-center gap-1"
                                  title="إلغاء الحجز ورد العربون للعميل"
                                >
                                  <RotateCcw size={12} />
                                  <span>رد</span>
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-[10px] text-slate-400">مكتمل</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export interface PosBookingsReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  orgId: string;
  orgName?: string;
  currencySymbol?: string;
  onFulfillInCart?: (booking: PosBookingRecord) => void;
  onRefundBooking?: (booking: PosBookingRecord) => void;
}

export default function PosBookingsReportModal({
  isOpen,
  onClose,
  orgId,
  orgName,
  currencySymbol = 'ج.م',
  onFulfillInCart,
  onRefundBooking,
}: PosBookingsReportModalProps) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[105] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
      dir="rtl"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-6xl max-h-[92vh] overflow-hidden flex flex-col">
        <div className="bg-gradient-to-r from-teal-700 to-emerald-700 text-white p-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <CalendarCheck size={22} className="text-teal-200" />
            <div>
              <h2 className="text-base sm:text-lg font-black">
                تقرير ومتابعة حجوزات الكاشير (المنفذة والغير منفذة)
              </h2>
              <p className="text-[11px] text-teal-100">
                متابعة كافة عربونات التورتات والأوردرات المسجلة وحالتها لحظياً
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/10 text-white/80 hover:text-white transition"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-4 sm:p-5 overflow-y-auto flex-1">
          <PosBookingsReportContent
            orgId={orgId}
            orgName={orgName}
            currencySymbol={currencySymbol}
            isOpen={isOpen}
            onFulfillInCart={onFulfillInCart}
            onRefundBooking={onRefundBooking}
          />
        </div>
      </div>
    </div>
  );
}
