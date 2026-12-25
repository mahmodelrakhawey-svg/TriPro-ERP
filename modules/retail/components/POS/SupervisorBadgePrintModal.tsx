import React, { useEffect, useState } from 'react';
import { ShieldCheck, Printer, X, CreditCard } from 'lucide-react';
import { generateCode128Svg } from '../../utils/barcodeSvg';
import { printHtmlDocument } from '../../../../utils/printHtml';
import { escapeHtml } from '../../../../utils/htmlSanitizer';
import { useToast } from '../../../../context/ToastContext';

interface SupervisorBadgePrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  orgName?: string;
  supervisorName?: string;
  supervisorPin?: string;
  supervisorId?: string;
}

export default function SupervisorBadgePrintModal({
  isOpen,
  onClose,
  orgName = 'TriPro Hypermarket',
  supervisorName = 'مشرف الوردية الرئيسي',
  supervisorPin = '',
}: SupervisorBadgePrintModalProps) {
  const { showToast } = useToast();
  const [customName, setCustomName] = useState(supervisorName);
  const [customPin, setCustomPin] = useState(supervisorPin);
  const [printFormat, setPrintFormat] = useState<'CARD' | 'RECEIPT'>('CARD');

  useEffect(() => {
    if (isOpen) {
      setCustomName(supervisorName);
      setCustomPin(supervisorPin);
    }
  }, [isOpen, supervisorName, supervisorPin]);

  if (!isOpen) return null;

  const effectiveBadgePin = customPin.trim();
  const hasValidPin = effectiveBadgePin.length >= 4;
  // The barcode payload scanned by barcode reader: SUP-<PIN>
  const barcodeValue = hasValidPin ? `SUP-${effectiveBadgePin}` : '';
  const barcodeSvg = hasValidPin
    ? generateCode128Svg(barcodeValue, { height: 45, barWidth: 2, showText: true })
    : '';

  const handlePrint = () => {
    if (!hasValidPin) {
      showToast('يجب ضبط أو إدخال رمز مشرف سري (4 أرقام على الأقل) قبل طباعة الشارة.', 'error');
      return;
    }
    const widthCss = printFormat === 'CARD' ? '85mm' : '74mm';
    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ar">
      <head>
        <meta charset="UTF-8" />
        <title>شارة تصريح المشرف - ${escapeHtml(customName)}</title>
        <style>
          @page { size: ${printFormat === 'CARD' ? '90mm 60mm' : '80mm auto'}; margin: 2mm; }
          body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; margin: 0; padding: 6px; background: #fff; color: #0f172a; }
          .badge { width: ${widthCss}; margin: 0 auto; border: 2px solid #1e1b4b; border-radius: 10px; padding: 10px; box-sizing: border-box; text-align: center; }
          .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; margin-bottom: 8px; text-align: right; }
          .org { font-size: 13px; font-weight: 900; color: #312e81; }
          .sub { font-size: 9px; color: #475569; font-weight: 700; }
          .name { font-size: 14px; font-weight: 900; margin-bottom: 4px; }
          .role { display: inline-block; background: #e0e7ff; color: #3730a3; font-size: 10px; font-weight: 800; padding: 2px 8px; border-radius: 99px; margin-bottom: 8px; }
          .bc-box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 6px; background: #f8fafc; }
          .bc-code { font-family: monospace; font-size: 9px; color: #475569; margin-top: 3px; }
          .warn { font-size: 8px; font-weight: 700; color: #64748b; border-top: 1px dashed #cbd5e1; margin-top: 8px; padding-top: 5px; }
        </style>
      </head>
      <body>
        <div class="badge">
          <div class="hdr">
            <div>
              <div class="org">${escapeHtml(orgName)}</div>
              <div class="sub">بطاقة اعتماد وصلاحيات كاشير</div>
            </div>
          </div>
          <div class="name">${escapeHtml(customName)}</div>
          <div class="role">مشرف وردية معتمد (Head Cashier)</div>
          <div class="bc-box">
            ${barcodeSvg}
            <div class="bc-code">كود التصريح السريع: ${escapeHtml(barcodeValue)}</div>
          </div>
          <div class="warn">سري ومخصص للاستخدام الإشرافي فقط • يمنع تداول الكارت</div>
        </div>
      </body>
      </html>
    `;
    if (!printHtmlDocument(html, { windowFeatures: 'width=420,height=520', delayMs: 250 })) {
      showToast('تعذر فتح نافذة الطباعة. يرجى السماح بالنوافذ المنبثقة.', 'warning');
    }
  };

  return (
    <div className="fixed inset-0 z-[120] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4" dir="rtl">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl max-w-xl w-full overflow-hidden flex flex-col max-h-[92dvh] animate-in fade-in zoom-in-95 duration-150">
        
        {/* Header */}
        <div className="bg-gradient-to-r from-indigo-700 via-purple-700 to-indigo-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/10 backdrop-blur flex items-center justify-center border border-white/20 shrink-0">
              <ShieldCheck size={22} className="text-amber-300" />
            </div>
            <div>
              <h3 className="font-black text-base sm:text-lg">طباعة شارة باركود المشرف (Supervisor Badge)</h3>
              <p className="text-xs text-purple-200">كارت تصريح رئيس الكاشيرية لإلغاء الأصناف واعتماد المرتجعات</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl text-white/70 hover:text-white hover:bg-white/10 transition-all">
            <X size={20} />
          </button>
        </div>

        {/* Form Controls */}
        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto min-h-0 no-print">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-400 mb-1.5">اسم المشرف / الهيد كاشير</label>
              <input
                type="text"
                value={customName}
                onChange={e => setCustomName(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-bold outline-none focus:border-indigo-500"
                placeholder="مثال: أحمد محمود"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-400 mb-1.5">كود المشرف السري (PIN)</label>
              <input
                type="text"
                maxLength={6}
                value={customPin}
                onChange={e => setCustomPin(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm font-mono text-center text-amber-400 font-black tracking-widest outline-none focus:border-indigo-500"
                placeholder="4 أرقام على الأقل (مثال: 4829)"
              />
            </div>
          </div>

          {!hasValidPin && (
            <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-700 text-rose-200 text-xs font-bold">
              ⚠️ يجب تعيين رمز مشرف سري مخصص (4 أرقام على الأقل) في الإعدادات المالية أو إدخاله أعلاه؛ تم إلغاء الرمز الافتراضي 1234 أمنياً.
            </div>
          )}

          <div className="flex items-center gap-3">
            <label className="text-xs font-bold text-slate-400">شكل الطباعة:</label>
            <div className="flex bg-slate-950 p-1 rounded-xl border border-slate-800">
              <button
                type="button"
                onClick={() => setPrintFormat('CARD')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                  printFormat === 'CARD' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
                }`}
              >
                <CreditCard size={14} /> كارت بلاستيك / ID Badge
              </button>
              <button
                type="button"
                onClick={() => setPrintFormat('RECEIPT')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                  printFormat === 'RECEIPT' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Printer size={14} /> طابعة إيصالات حرارية (80mm)
              </button>
            </div>
          </div>

          {/* Badge Preview Area */}
          <div className="p-4 bg-slate-950/60 rounded-2xl border border-slate-800/80 flex flex-col items-center justify-center">
            <span className="text-xs text-slate-400 font-bold mb-3">معاينة الشارة المطبوعة:</span>

            {/* Visual Badge Card */}
            <div 
              id="supervisor-badge-card"
              className={`bg-white text-slate-900 border-2 border-indigo-600 rounded-2xl shadow-xl overflow-hidden ${
                printFormat === 'CARD' ? 'w-[320px] p-5' : 'w-[280px] p-4'
              }`}
            >
              {/* Card Header */}
              <div className="flex items-center justify-between border-b border-slate-200 pb-2 mb-3">
                <div>
                  <h4 className="font-black text-sm text-indigo-900">{orgName}</h4>
                  <span className="text-[10px] text-slate-500 font-bold">بطاقة اعتماد وصلاحيات كاشير</span>
                </div>
                <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-700">
                  <ShieldCheck size={18} />
                </div>
              </div>

              {/* Supervisor Info */}
              <div className="text-center space-y-1 mb-3">
                <div className="text-sm font-black text-slate-900">{customName}</div>
                <div className="inline-block bg-indigo-100 text-indigo-800 text-[10px] font-black px-2.5 py-0.5 rounded-full">
                  مشرف وردية معتمد (Head Cashier)
                </div>
              </div>

              {/* Barcode Rendered */}
              <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200 flex flex-col items-center justify-center my-2">
                {hasValidPin ? (
                  <>
                    <div dangerouslySetInnerHTML={{ __html: barcodeSvg }} className="max-w-full flex justify-center" />
                    <span className="text-[9px] text-slate-400 font-mono mt-1">كود التصريح السريع: {barcodeValue}</span>
                  </>
                ) : (
                  <span className="text-[11px] text-rose-600 font-bold py-3">أدخل رمز المشرف (4 أرقام على الأقل) لتوليد الباركود</span>
                )}
              </div>

              {/* Security Warning */}
              <div className="text-center text-[8px] text-slate-400 font-bold border-t border-dashed border-slate-200 pt-2 mt-2">
                سري ومخصص للاستخدام الإشرافي فقط • يمنع تداول الكارت
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="bg-slate-950 p-5 border-t border-slate-800 flex justify-between items-center no-print">
          <div className="text-xs text-slate-400">
            <span>💡 عند التمرير بمسدس الباركود: يفتح النظام شاشة المرتجع أو الحذف فوراً</span>
          </div>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 font-bold text-xs hover:bg-slate-800 transition-colors"
            >
              إلغاء
            </button>
            <button
              onClick={handlePrint}
              disabled={!hasValidPin}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 text-white font-black text-xs hover:from-indigo-500 hover:to-purple-500 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2 shadow-lg shadow-indigo-600/30 transition-all"
            >
              <Printer size={16} /> طباعة الشارة الآن
            </button>
          </div>
        </div>

      </div>
    </div>
  );
}
