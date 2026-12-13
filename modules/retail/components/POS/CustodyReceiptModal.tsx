import React from 'react';
import { CheckCircle2, FileSignature, Landmark, Printer, X } from 'lucide-react';
import { escapeHtml } from '../../../../utils/htmlSanitizer';
import { printHtmlDocument } from '../../../../utils/printHtml';
import { useToast } from '../../../../context/ToastContext';

export interface CustodyReceiptData {
  referenceNumber: string;
  createdAt: string;
  orgName: string;
  terminalName?: string;
  cashierName: string;
  receiverName: string;
  accountLabel: string;
  amount: number;
  reason: string;
  currencySymbol?: string;
}

interface CustodyReceiptModalProps {
  isOpen: boolean;
  receipt: CustodyReceiptData | null;
  onClose: () => void;
}

export default function CustodyReceiptModal({
  isOpen,
  receipt,
  onClose,
}: CustodyReceiptModalProps) {
  const { showToast } = useToast();

  if (!isOpen || !receipt) return null;

  const currency = receipt.currencySymbol || 'ج.م';
  const dateObj = receipt.createdAt ? new Date(receipt.createdAt) : new Date();
  const dateText = dateObj.toLocaleDateString('ar-EG');
  const timeText = dateObj.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

  const handlePrint = (mode: 'A5' | 'THERMAL') => {
    const isThermal = mode === 'THERMAL';
    const html = `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>إيصال صرف واستلام عهدة نقدية - ${escapeHtml(receipt.referenceNumber)}</title>
        <style>
          @page { size: ${isThermal ? '80mm auto' : 'A5 landscape'}; margin: ${isThermal ? '4mm' : '10mm'}; }
          body {
            font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
            color: #0f172a;
            font-size: ${isThermal ? '12px' : '13px'};
            line-height: 1.5;
            direction: rtl;
            margin: 0;
            padding: ${isThermal ? '4px' : '8px'};
          }
          .card {
            border: 2px solid #1e293b;
            border-radius: 10px;
            padding: ${isThermal ? '8px' : '16px'};
          }
          .header {
            text-align: center;
            border-bottom: 2px dashed #475569;
            padding-bottom: 8px;
            margin-bottom: 12px;
          }
          .header h2 { margin: 0; font-size: ${isThermal ? '15px' : '19px'}; font-weight: 900; }
          .sub { font-size: 11px; color: #475569; margin-top: 2px; }
          .badge {
            display: inline-block;
            margin-top: 6px;
            padding: 3px 10px;
            background: #f3e8ff;
            color: #6b21a8;
            border: 1px solid #d8b4fe;
            border-radius: 6px;
            font-weight: 800;
            font-size: ${isThermal ? '12px' : '14px'};
          }
          .grid {
            display: ${isThermal ? 'block' : 'grid'};
            grid-template-columns: 1fr 1fr;
            gap: 8px 16px;
            margin-bottom: 10px;
          }
          .row {
            display: flex;
            justify-content: space-between;
            border-bottom: 1px dotted #cbd5e1;
            padding: 4px 0;
            gap: 8px;
          }
          .lbl { color: #475569; font-weight: 600; }
          .val { font-weight: 800; color: #0f172a; text-align: left; }
          .amount-box {
            text-align: center;
            border: 2px solid #0f172a;
            background: #f8fafc;
            border-radius: 8px;
            padding: 10px;
            margin: 12px 0;
            font-size: ${isThermal ? '17px' : '21px'};
            font-weight: 900;
          }
          .sigs {
            display: grid;
            grid-template-columns: ${isThermal ? '1fr' : 'repeat(3, 1fr)'};
            gap: ${isThermal ? '18px' : '16px'};
            margin-top: 24px;
            text-align: center;
            font-size: 12px;
          }
          .sig-box {
            border-top: 1px solid #64748b;
            padding-top: 6px;
            margin-top: 28px;
            font-weight: 700;
          }
          .legal {
            margin-top: 14px;
            padding-top: 8px;
            border-top: 1px dashed #94a3b8;
            text-align: center;
            font-size: 10px;
            color: #64748b;
          }
        </style>
      </head>
      <body>
        <div class="card">
          <div class="header">
            <h2>${escapeHtml(receipt.orgName)}</h2>
            <div class="sub">${escapeHtml(receipt.terminalName || 'الكاشير')} | التاريخ: ${escapeHtml(dateText)} | الساعة: ${escapeHtml(timeText)}</div>
            <div class="badge">إيصال صرف واستلام عهدة نقدية</div>
            <div class="sub" style="margin-top:4px; font-family:monospace;">رقم المرجع: ${escapeHtml(receipt.referenceNumber)}</div>
          </div>

          <div class="grid">
            <div class="row"><span class="lbl">مستلم العهدة:</span><span class="val">${escapeHtml(receipt.receiverName)}</span></div>
            <div class="row"><span class="lbl">حساب العهدة (أستاذ عام):</span><span class="val">${escapeHtml(receipt.accountLabel)}</span></div>
            <div class="row"><span class="lbl">الكاشير المُسلّم:</span><span class="val">${escapeHtml(receipt.cashierName)}</span></div>
            <div class="row"><span class="lbl">البيان / الغرض:</span><span class="val">${escapeHtml(receipt.reason || 'عهدة نقدية من الدرج')}</span></div>
          </div>

          <div class="amount-box">
            مبلغ العهدة المستلمة: ${receipt.amount.toFixed(2)} ${escapeHtml(currency)}
          </div>

          <div style="font-size:11px; text-align:center; color:#334155;">
            أقر أنا الموقع أدناه باستلام المبلغ الموضح أعلاه كعهدة نقدية من درج الكاشير وتحت مسؤوليتي لحين تسويتها أو ردها.
          </div>

          <div class="sigs">
            <div>
              <div style="font-weight:800;">توقيع المستلم (صاحب العهدة)</div>
              <div style="font-size:11px; color:#475569; margin-top:4px;">الاسم: ${escapeHtml(receipt.receiverName)}</div>
              <div class="sig-box">التوقيع / البطاقة</div>
            </div>
            <div>
              <div style="font-weight:800;">توقيع الكاشير المسلّم</div>
              <div style="font-size:11px; color:#475569; margin-top:4px;">${escapeHtml(receipt.cashierName)}</div>
              <div class="sig-box">التوقيع</div>
            </div>
            <div>
              <div style="font-weight:800;">اعتماد المشرف / المحاسب</div>
              <div style="font-size:11px; color:#475569; margin-top:4px;">مراجعة الخزينة والعهد</div>
              <div class="sig-box">التوقيع والختم</div>
            </div>
          </div>

          <div class="legal">TriPro ERP — نظام الرقابة المالية والعهد النقدية</div>
        </div>
      </body>
      </html>
    `;

    if (
      !printHtmlDocument(html, {
        windowFeatures: isThermal ? 'width=420,height=650' : 'width=850,height=620',
        delayMs: 250,
      })
    ) {
      showToast('يرجى السماح بالنوافذ المنبثقة لإتمام الطباعة', 'info');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[115] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
      dir="rtl"
    >
      <div className="bg-white text-slate-900 rounded-2xl shadow-2xl border border-slate-200 w-full max-w-xl overflow-hidden animate-in fade-in zoom-in duration-150">
        <div className="bg-gradient-to-r from-purple-700 to-indigo-700 text-white p-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <FileSignature size={22} className="text-purple-200" />
            <div>
              <h3 className="font-black text-base">إيصال صرف واستلام عهدة نقدية</h3>
              <p className="text-[11px] text-purple-100 font-mono">
                {receipt.referenceNumber} • مسجل في حساب: {receipt.accountLabel}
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

        <div className="p-5 space-y-4">
          <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-2 rounded-xl text-xs font-bold">
            <CheckCircle2 size={16} className="shrink-0 text-emerald-600" />
            <span>
              تم خصم العهدة من درج الكاشير وتوجيهها محاسبياً إلى حساب العهد ({receipt.accountLabel}).
            </span>
          </div>

          {/* Printable Preview Card */}
          <div className="border-2 border-slate-800 rounded-xl p-4 bg-slate-50/70 space-y-3">
            <div className="text-center border-b border-dashed border-slate-300 pb-2.5">
              <div className="font-black text-base text-slate-900">{receipt.orgName}</div>
              <div className="text-[11px] text-slate-500">
                {receipt.terminalName || 'الكاشير'} • {dateText} — {timeText}
              </div>
              <div className="inline-flex items-center gap-1 mt-1.5 px-2.5 py-0.5 rounded-full bg-purple-100 text-purple-800 font-bold text-xs">
                <Landmark size={13} />
                <span>إيصال استلام عهدة — {receipt.referenceNumber}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                <span className="text-slate-400 block text-[10px]">مستلم العهدة (صاحب العهدة)</span>
                <strong className="text-slate-900 text-sm">{receipt.receiverName}</strong>
              </div>
              <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                <span className="text-slate-400 block text-[10px]">حساب العهدة المحمّل</span>
                <strong className="text-purple-800 text-xs">{receipt.accountLabel}</strong>
              </div>
              <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                <span className="text-slate-400 block text-[10px]">الكاشير المسلّم</span>
                <strong className="text-slate-800">{receipt.cashierName}</strong>
              </div>
              <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                <span className="text-slate-400 block text-[10px]">الغرض / البيان</span>
                <strong className="text-slate-800">{receipt.reason || 'عهدة نقدية'}</strong>
              </div>
            </div>

            <div className="bg-white border-2 border-slate-900 rounded-xl py-3 px-4 text-center">
              <span className="text-xs text-slate-500 block">قيمة العهدة المستلمة</span>
              <span className="text-2xl font-black font-mono text-slate-900">
                {receipt.amount.toFixed(2)} {currency}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-3 pt-4 text-center text-[11px] font-bold text-slate-700">
              <div>
                <div>توقيع المستلم</div>
                <div className="text-[10px] text-slate-400 font-normal">{receipt.receiverName}</div>
                <div className="mt-6 border-t border-slate-400 pt-1 text-slate-400">...................</div>
              </div>
              <div>
                <div>توقيع الكاشير</div>
                <div className="text-[10px] text-slate-400 font-normal">{receipt.cashierName}</div>
                <div className="mt-6 border-t border-slate-400 pt-1 text-slate-400">...................</div>
              </div>
              <div>
                <div>اعتماد المشرف</div>
                <div className="text-[10px] text-slate-400 font-normal">الإدارة المالية</div>
                <div className="mt-6 border-t border-slate-400 pt-1 text-slate-400">...................</div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={() => handlePrint('A5')}
              className="flex-1 py-2.5 px-3 rounded-xl bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm"
            >
              <Printer size={15} />
              <span>طباعة إيصال توقيع (A5)</span>
            </button>
            <button
              type="button"
              onClick={() => handlePrint('THERMAL')}
              className="flex-1 py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm"
            >
              <Printer size={15} />
              <span>طباعة حرارية (80mm)</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="py-2.5 px-4 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 font-bold text-xs"
            >
              إغلاق
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
