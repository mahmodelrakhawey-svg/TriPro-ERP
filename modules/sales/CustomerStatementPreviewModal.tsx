import React from 'react';
import { FileText, MessageCircle, Printer, X } from 'lucide-react';
import { SalesInvoicePrint } from './SalesInvoicePrint';
import { SalesReturnPrint } from './SalesReturnPrint';
import { ReceiptVoucherPrint } from '../finance/reports/ReceiptVoucherPrint';

export interface CustomerStatementPrintDoc {
  type: 'invoice' | 'receipt' | 'return' | 'credit_note';
  data: Record<string, unknown>;
}

interface CustomerStatementPreviewModalProps {
  printDoc: CustomerStatementPrintDoc | null;
  customerName?: string;
  currency?: string;
  companySettings: Record<string, unknown>;
  onClose: () => void;
  onShareWhatsApp: () => void;
}

export const CustomerStatementPreviewModal: React.FC<CustomerStatementPreviewModalProps> = ({
  printDoc,
  customerName,
  currency,
  companySettings,
  onClose,
  onShareWhatsApp,
}) => {
  if (!printDoc) return null;

  const doc = printDoc.data;
  const docItems = Array.isArray(doc.items)
    ? doc.items
    : Array.isArray(doc.invoice_items)
    ? doc.invoice_items
    : [];

  return (
    <>
      {/* فرد طباعة المستندات المستقلة */}
      {printDoc.type === 'invoice' && (
        <SalesInvoicePrint invoice={printDoc.data} companySettings={companySettings} />
      )}
      {printDoc.type === 'receipt' && (
        <ReceiptVoucherPrint voucher={printDoc.data} companySettings={companySettings} />
      )}
      {printDoc.type === 'return' && (
        <SalesReturnPrint returnData={printDoc.data} companySettings={companySettings} />
      )}

      {/* 📱 نافذة معاينة وطباعة المستند للموبايل وسطح المكتب */}
      <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 print:hidden animate-in fade-in">
        <div className="bg-white rounded-3xl w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden" dir="rtl">
          {/* Modal Header */}
          <div className="p-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-blue-500/20 text-blue-400 flex items-center justify-center">
                <FileText size={18} />
              </div>
              <div>
                <h3 className="font-black text-sm sm:text-base">
                  {printDoc.type === 'invoice'
                    ? 'معاينة فاتورة المبيعات'
                    : printDoc.type === 'receipt'
                    ? 'معاينة سند القبض'
                    : printDoc.type === 'return'
                    ? 'معاينة مرتجع المبيعات'
                    : 'معاينة المستند'}
                </h3>
                <p className="text-[10px] text-slate-400 font-mono">
                  {printDoc.type === 'invoice'
                    ? String(doc.invoice_number || '-')
                    : printDoc.type === 'receipt'
                    ? String(doc.voucher_number || '-')
                    : printDoc.type === 'return'
                    ? String(doc.return_number || '-')
                    : '-'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition-colors"
              title="إغلاق"
            >
              <X size={20} />
            </button>
          </div>

          {/* Modal Body */}
          <div className="p-4 sm:p-6 overflow-y-auto flex-1 bg-slate-50 space-y-4">
            {printDoc.type === 'invoice' ? (() => {
              const total = Number(doc.total_amount || doc.total || 0);
              const paid = Number(doc.paid_amount || 0);
              const remaining = Math.max(0, total - paid);

              return (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-3 bg-white p-3.5 rounded-2xl border border-slate-200 text-xs">
                    <div>
                      <span className="text-slate-400 font-bold block text-[10px]">العميل:</span>
                      <span className="font-black text-slate-800 text-sm">{customerName || '-'}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 font-bold block text-[10px]">تاريخ الفاتورة:</span>
                      <span className="font-mono font-bold text-slate-700">{String(doc.invoice_date || '-')}</span>
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                    <div className="p-3 bg-slate-100 border-b border-slate-200 font-black text-xs text-slate-700">
                      بنود الفاتورة ({docItems.length})
                    </div>
                    <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                      {docItems.map((rawItem: unknown, i: number) => {
                        const item = rawItem as Record<string, unknown>;
                        const productName =
                          (item.products as Record<string, unknown> | undefined)?.name ||
                          item.productName ||
                          item.description ||
                          `بند #${i + 1}`;
                        const qty = Number(item.quantity || 1);
                        const unitPrice = Number(item.unit_price || item.unitPrice || 0);
                        const itemTotal = Number(item.total || qty * unitPrice);

                        return (
                          <div key={i} className="p-3 flex justify-between items-center text-xs">
                            <div>
                              <div className="font-bold text-slate-800">{String(productName)}</div>
                              <div className="text-[10px] text-slate-400">
                                {qty} × {unitPrice.toLocaleString()} {currency}
                              </div>
                            </div>
                            <div className="font-mono font-black text-slate-900" dir="ltr">
                              {itemTotal.toLocaleString()}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 space-y-2">
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-slate-600 font-bold">إجمالي الفاتورة:</span>
                      <span className="font-mono font-black text-blue-700 text-base" dir="ltr">
                        {total.toLocaleString()} {currency}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-slate-600 font-bold">المسدد فورياً:</span>
                      <span className="font-mono font-black text-emerald-600" dir="ltr">
                        {paid.toLocaleString()} {currency}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-xs pt-2 border-t border-blue-200/60 font-black">
                      <span className="text-slate-800">المتبقي على الحساب:</span>
                      <span className="font-mono font-black text-red-600" dir="ltr">
                        {remaining.toLocaleString()} {currency}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })() : printDoc.type === 'receipt' ? (() => {
              const amt = Number(doc.amount || 0);

              return (
                <div className="space-y-4">
                  <div className="bg-white p-4 rounded-2xl border border-slate-200 text-center space-y-1">
                    <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">المبلغ المقبوض</span>
                    <div className="text-3xl font-black font-mono text-emerald-600" dir="ltr">
                      {amt.toLocaleString()} <span className="text-sm font-normal text-slate-600">{currency}</span>
                    </div>
                  </div>

                  <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-2.5 text-xs">
                    <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                      <span className="text-slate-400 font-bold">رقم السند:</span>
                      <span className="font-mono font-black text-slate-800">{String(doc.voucher_number || '-')}</span>
                    </div>
                    <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                      <span className="text-slate-400 font-bold">التاريخ:</span>
                      <span className="font-mono font-bold text-slate-700">{String(doc.receipt_date || doc.date || '-')}</span>
                    </div>
                    <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                      <span className="text-slate-400 font-bold">طريقة القبض:</span>
                      <span className="font-bold text-slate-800">
                        {doc.payment_method === 'cash'
                          ? '💵 نقداً (خزينة)'
                          : doc.payment_method === 'cheque'
                          ? '🏦 شيك بنكي'
                          : '💳 تحويل بنكي'}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400 font-bold">البيان:</span>
                      <span className="font-medium text-slate-800">{String(doc.notes || doc.description || 'تحصيل من عميل')}</span>
                    </div>
                  </div>
                </div>
              );
            })() : (() => {
              const amt = Number(doc.total_amount || doc.amount || 0);

              return (
                <div className="space-y-4">
                  <div className="bg-white p-4 rounded-2xl border border-slate-200 text-center space-y-1">
                    <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">قيمة المستند</span>
                    <div className="text-3xl font-black font-mono text-amber-600" dir="ltr">
                      {amt.toLocaleString()} <span className="text-sm font-normal text-slate-600">{currency}</span>
                    </div>
                  </div>

                  <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-2.5 text-xs">
                    <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                      <span className="text-slate-400 font-bold">رقم المستند:</span>
                      <span className="font-mono font-black text-slate-800">{String(doc.return_number || doc.invoice_number || '-')}</span>
                    </div>
                    <div className="flex justify-between items-center pb-2 border-b border-slate-100">
                      <span className="text-slate-400 font-bold">التاريخ:</span>
                      <span className="font-mono font-bold text-slate-700">{String(doc.return_date || doc.invoice_date || '-')}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400 font-bold">البيان:</span>
                      <span className="font-medium text-slate-800">{String(doc.notes || doc.description || '-')}</span>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Modal Footer */}
          <div className="p-4 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 rounded-xl text-slate-700 hover:bg-slate-100 text-xs font-bold transition-all cursor-pointer"
            >
              إغلاق
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onShareWhatsApp}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all active:scale-95 cursor-pointer"
              >
                <MessageCircle size={15} />
                <span>مشاركة واتساب</span>
              </button>

              <button
                type="button"
                onClick={() => window.print()}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all active:scale-95 cursor-pointer"
              >
                <Printer size={15} />
                <span>طباعة / PDF</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
