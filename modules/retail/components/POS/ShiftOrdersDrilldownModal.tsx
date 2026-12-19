import React from 'react';
import { DollarSign, Package, Printer, Receipt, RefreshCw, X } from 'lucide-react';
import {
  OrderRecord,
  ShiftDrawerTransaction,
  ShiftRecord,
  ShiftSoldItemSummary,
} from './shiftHistoryTypes';

interface ShiftOrdersDrilldownModalProps {
  shift: ShiftRecord;
  modalTab: 'ORDERS' | 'ITEMS' | 'DRAWER';
  setModalTab: (tab: 'ORDERS' | 'ITEMS' | 'DRAWER') => void;
  loadingShiftOrders: boolean;
  shiftOrders: OrderRecord[];
  shiftSoldItems: ShiftSoldItemSummary[];
  shiftDrawerTrans: ShiftDrawerTransaction[];
  currencySymbol: string;
  onClose: () => void;
  onPrintOrders: (shift: ShiftRecord, orders: OrderRecord[]) => void;
  onPrintSoldItems: (shift: ShiftRecord, items: ShiftSoldItemSummary[]) => void;
  onPrintDrawer: (shift: ShiftRecord, trans: ShiftDrawerTransaction[]) => void;
}

export const ShiftOrdersDrilldownModal: React.FC<ShiftOrdersDrilldownModalProps> = ({
  shift,
  modalTab,
  setModalTab,
  loadingShiftOrders,
  shiftOrders,
  shiftSoldItems,
  shiftDrawerTrans,
  currencySymbol,
  onClose,
  onPrintOrders,
  onPrintSoldItems,
  onPrintDrawer,
}) => {
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-4xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="p-4 border-b border-slate-200 flex justify-between items-center bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className="p-2.5 bg-blue-100 text-blue-700 rounded-2xl">
              <Receipt size={20} />
            </div>
            <div>
              <h3 className="font-bold text-base text-slate-900">
                تفاصيل فواتير وحركات وردية الكاشير: {shift.cashier_name}
              </h3>
              <p className="text-xs text-slate-500">
                الفرع: {shift.org_name} • التاريخ: {new Date(shift.start_time).toLocaleDateString('ar-EG')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (modalTab === 'DRAWER') {
                  onPrintDrawer(shift, shiftDrawerTrans);
                } else if (modalTab === 'ITEMS') {
                  onPrintSoldItems(shift, shiftSoldItems);
                } else {
                  onPrintOrders(shift, shiftOrders);
                }
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm transition"
            >
              <Printer size={14} />
              <span>
                {modalTab === 'DRAWER'
                  ? 'طباعة كشف حركات الدرج والعربونات'
                  : modalTab === 'ITEMS'
                  ? 'طباعة ملخص الأصناف المباعة'
                  : 'طباعة كشف مبيعات الوردية'}
              </span>
            </button>
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-slate-200 bg-slate-50 text-xs font-bold px-4 overflow-x-auto">
          <button
            type="button"
            onClick={() => setModalTab('ORDERS')}
            className={`py-2.5 px-4 border-b-2 flex items-center gap-1.5 transition whitespace-nowrap ${
              modalTab === 'ORDERS'
                ? 'border-blue-600 text-blue-600 bg-white'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Receipt size={15} />
            <span>فواتير المبيعات ({shiftOrders.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setModalTab('ITEMS')}
            className={`py-2.5 px-4 border-b-2 flex items-center gap-1.5 transition whitespace-nowrap ${
              modalTab === 'ITEMS'
                ? 'border-blue-600 text-blue-600 bg-white'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Package size={15} />
            <span>الأصناف المباعة في الوردية ({shiftSoldItems.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setModalTab('DRAWER')}
            className={`py-2.5 px-4 border-b-2 flex items-center gap-1.5 transition whitespace-nowrap ${
              modalTab === 'DRAWER'
                ? 'border-blue-600 text-blue-600 bg-white'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <DollarSign size={15} />
            <span>حركات الدرج والعربونات والمصروفات ({shiftDrawerTrans.length})</span>
          </button>
        </div>

        {/* Modal Content */}
        <div className="p-4 overflow-y-auto flex-1 space-y-3">
          {loadingShiftOrders ? (
            <div className="text-center py-12 text-slate-400">
              <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
              <span>جاري تحميل بيانات الوردية...</span>
            </div>
          ) : modalTab === 'ORDERS' ? (
            shiftOrders.length === 0 ? (
              <div className="text-center py-12 text-slate-400">
                لا توجد فواتير بيع مسجلة على هذه الوردية (وردية تجريبية أو بدون حركات بيع).
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                    <tr>
                      <th className="p-2.5">#</th>
                      <th className="p-2.5">رقم الفاتورة</th>
                      <th className="p-2.5">الوقت</th>
                      <th className="p-2.5">العميل</th>
                      <th className="p-2.5">الأصناف المباعة</th>
                      <th className="p-2.5 text-center">طريقة الدفع</th>
                      <th className="p-2.5 text-center">الخصم</th>
                      <th className="p-2.5 text-center">الضريبة</th>
                      <th className="p-2.5 text-left font-bold">الإجمالي</th>
                      <th className="p-2.5 text-center">الحالة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shiftOrders.map((ord, idx) => (
                      <tr key={ord.id} className="hover:bg-slate-50/50 align-top">
                        <td className="p-2.5 text-slate-400">{idx + 1}</td>
                        <td className="p-2.5 font-bold font-mono text-slate-800">{ord.order_number}</td>
                        <td className="p-2.5 text-slate-500">
                          {new Date(ord.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="p-2.5 text-slate-700">{ord.customer_name}</td>
                        <td className="p-2.5">
                          {ord.items && ord.items.length > 0 ? (
                            <div className="flex flex-col gap-1 min-w-[180px]">
                              {ord.items.map((it, itemIdx) => (
                                <div key={`${ord.id}-it-${itemIdx}`} className="text-[11px] text-slate-700 bg-slate-50 px-2 py-0.5 rounded border border-slate-200/70 flex items-center justify-between gap-2">
                                  <span className="font-bold">
                                    {it.productName}
                                    {it.notes && <span className="text-amber-700 font-normal mr-1">({it.notes})</span>}
                                  </span>
                                  <span className="font-mono text-slate-500 whitespace-nowrap">
                                    {it.quantity} × {it.unitPrice.toFixed(2)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="p-2.5 text-center">
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                            {ord.payment_method}
                          </span>
                        </td>
                        <td className="p-2.5 text-center font-mono text-slate-500">
                          <div>{ord.total_discount ? ord.total_discount.toFixed(2) : '0.00'}</div>
                          {ord.discount_approved_by && (
                            <div className="text-[10px] text-amber-700 font-sans font-bold mt-0.5">
                              {ord.discount_percent ? `${ord.discount_percent}% • ` : ''}{ord.discount_approved_by}
                            </div>
                          )}
                        </td>
                        <td className="p-2.5 text-center font-mono text-slate-500">
                          <div>{ord.total_tax ? ord.total_tax.toFixed(2) : '0.00'}</div>
                          {Number(ord.delivery_fee || 0) > 0 && (
                            <div className="text-[10px] text-sky-700 font-bold mt-0.5">
                              دليفري: +{Number(ord.delivery_fee).toFixed(2)}
                            </div>
                          )}
                        </td>
                        <td className="p-2.5 text-left font-mono font-bold text-slate-900">
                          {ord.grand_total.toFixed(2)} {currencySymbol}
                        </td>
                        <td className="p-2.5 text-center">
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700">
                            {ord.status === 'PAID' || ord.status === 'COMPLETED' ? 'مسددة' : ord.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-50 font-bold border-t border-slate-200">
                    <tr>
                      <td colSpan={8} className="p-2.5 text-slate-700">إجمالي مبيعات فواتير الوردية:</td>
                      <td className="p-2.5 text-left font-mono text-blue-700 font-black">
                        {shiftOrders.reduce((sum, o) => sum + o.grand_total, 0).toFixed(2)} {currencySymbol}
                      </td>
                      <td></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )
          ) : modalTab === 'ITEMS' ? (
            shiftSoldItems.length === 0 ? (
              <div className="text-center py-12 text-slate-400">
                لا توجد أصناف مباعة مسجلة في فواتير هذه الوردية.
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                    <tr>
                      <th className="p-2.5">#</th>
                      <th className="p-2.5">الصنف</th>
                      <th className="p-2.5">التصنيف</th>
                      <th className="p-2.5 text-center">الكمية المباعة</th>
                      <th className="p-2.5 text-center">متوسط السعر</th>
                      <th className="p-2.5 text-left font-bold">الإجمالي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shiftSoldItems.map((it, idx) => (
                      <tr key={it.productId || idx} className="hover:bg-slate-50/50">
                        <td className="p-2.5 text-slate-400">{idx + 1}</td>
                        <td className="p-2.5">
                          <div className="font-bold text-slate-800">{it.productName}</div>
                          {it.sku !== '-' && <div className="text-[10px] font-mono text-slate-400">{it.sku}</div>}
                        </td>
                        <td className="p-2.5">
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px]">
                            {it.categoryName}
                          </span>
                        </td>
                        <td className="p-2.5 text-center font-mono font-bold text-indigo-700">
                          {it.quantity.toFixed(2)} {it.unitLabel}
                        </td>
                        <td className="p-2.5 text-center font-mono text-slate-600">
                          {(it.quantity > 0 ? it.totalAmount / it.quantity : 0).toFixed(2)} {currencySymbol}
                        </td>
                        <td className="p-2.5 text-left font-mono font-bold text-emerald-700">
                          {it.totalAmount.toFixed(2)} {currencySymbol}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-50 font-bold border-t border-slate-200">
                    <tr>
                      <td colSpan={3} className="p-2.5 text-slate-700">الإجمالي:</td>
                      <td className="p-2.5 text-center font-mono text-indigo-700">
                        {shiftSoldItems.reduce((sum, it) => sum + it.quantity, 0).toFixed(2)}
                      </td>
                      <td></td>
                      <td className="p-2.5 text-left font-mono text-blue-700 font-black">
                        {shiftSoldItems.reduce((sum, it) => sum + it.totalAmount, 0).toFixed(2)} {currencySymbol}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )
          ) : shiftDrawerTrans.length === 0 ? (
            <div className="text-center py-12 text-slate-400">
              لا توجد حركات درج أو عربونات أو مصروفات مسجلة على هذه الوردية.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                  <tr>
                    <th className="p-2.5">#</th>
                    <th className="p-2.5">الوقت</th>
                    <th className="p-2.5">نوع الحركة</th>
                    <th className="p-2.5">طريقة الدفع</th>
                    <th className="p-2.5">العميل / المستلم</th>
                    <th className="p-2.5">هاتف العميل</th>
                    <th className="p-2.5">تاريخ التسليم</th>
                    <th className="p-2.5">البيان والملاحظات</th>
                    <th className="p-2.5 text-left">المبلغ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shiftDrawerTrans.map((dt, idx) => {
                    const isDepositIn =
                      dt.transaction_type.includes('ADVANCE_DEPOSIT') || dt.transaction_type === 'PAID_IN';
                    const isDepositRefund = dt.transaction_type.includes('REFUND_DEPOSIT');

                    let badgeColor = 'bg-slate-100 text-slate-700';
                    let typeLabel = dt.transaction_type;
                    if (dt.transaction_type.includes('ADVANCE_DEPOSIT')) {
                      badgeColor = 'bg-emerald-100 text-emerald-800';
                      typeLabel = 'استلام عربون حجز';
                    } else if (dt.transaction_type.includes('REFUND_DEPOSIT')) {
                      badgeColor = 'bg-orange-100 text-orange-800';
                      typeLabel = 'رد عربون ملغي';
                    } else if (dt.transaction_type === 'PAID_IN') {
                      badgeColor = 'bg-teal-100 text-teal-800';
                      typeLabel = 'تزويد فكة';
                    } else if (dt.transaction_type === 'PAID_OUT_EXPENSE') {
                      badgeColor = 'bg-rose-100 text-rose-800';
                      typeLabel = 'مصروف نثري';
                    } else if (dt.transaction_type === 'CUSTODIAN_ADVANCE' || dt.transaction_type === 'CUSTODIAN') {
                      badgeColor = 'bg-purple-100 text-purple-800';
                      typeLabel = 'سحب عهدة نقدية';
                    } else if (dt.transaction_type === 'SAFE_DROP') {
                      badgeColor = 'bg-amber-100 text-amber-800';
                      typeLabel = 'توريد للخزينة';
                    }

                    return (
                      <tr key={dt.id} className="hover:bg-slate-50/80">
                        <td className="p-2.5 text-slate-400">{idx + 1}</td>
                        <td className="p-2.5 font-mono text-slate-500">
                          {new Date(dt.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="p-2.5">
                          <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${badgeColor}`}>
                            {typeLabel}
                          </span>
                        </td>
                        <td className="p-2.5 font-bold text-slate-700">
                          {dt.payment_method === 'WALLET'
                            ? '📱 فودافون كاش'
                            : dt.payment_method === 'INSTAPAY'
                            ? '⚡ إنستاباي'
                            : dt.payment_method === 'CARD'
                            ? '💳 فيزا/شبكة'
                            : '💵 نقداً'}
                        </td>
                        <td className="p-2.5 font-medium text-slate-900">
                          {dt.custodian_or_payer_name || dt.reason || '—'}
                        </td>
                        <td className="p-2.5 font-mono text-slate-600" dir="ltr">
                          {dt.customer_phone || '—'}
                        </td>
                        <td className="p-2.5 font-mono text-slate-600">
                          {dt.delivery_date ? new Date(dt.delivery_date).toLocaleDateString('ar-EG') : '—'}
                        </td>
                        <td className="p-2.5 text-slate-500 max-w-xs truncate" title={dt.booking_notes || dt.reason || ''}>
                          {dt.booking_notes || dt.reason || '—'}
                        </td>
                        <td
                          className={`p-2.5 font-mono font-bold text-left ${
                            isDepositIn ? 'text-emerald-700' : isDepositRefund ? 'text-orange-700' : 'text-rose-700'
                          }`}
                        >
                          {isDepositIn ? '+' : '-'}
                          {Number(dt.amount).toFixed(2)} {currencySymbol}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="p-3 border-t border-slate-200 bg-slate-50 flex justify-between items-center text-xs">
          <span className="text-slate-500">
            مطابقة الفواتير مع Z-Report تضمن كشف أي فروقات في نقاط البيع
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl font-bold transition"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};
