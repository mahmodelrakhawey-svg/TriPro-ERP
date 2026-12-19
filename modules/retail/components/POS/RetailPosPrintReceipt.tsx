import React from 'react';
import { generateCode128Svg } from '../../utils/barcodeSvg';

export interface RetailPosPrintReceiptProps {
  receiptOrder: any;
  printAreaRef: React.RefObject<HTMLDivElement>;
  organization: any;
  currentUser: any;
  selectedTerminal: any;
  currencySymbol: string;
  vatRate: number;
}

export const RetailPosPrintReceipt: React.FC<RetailPosPrintReceiptProps> = ({
  receiptOrder,
  printAreaRef,
  organization,
  currentUser,
  selectedTerminal,
  currencySymbol,
  vatRate
}) => {
  if (!receiptOrder) return null;

  const cashierDisplayName = currentUser?.full_name || currentUser?.name || currentUser?.username || 'الكاشير';
  const branchLabel = selectedTerminal?.name || organization?.address || 'نقطة البيع';

  return (
    <div className="hidden print:block retail-pos-receipt-host">
      <div
        ref={printAreaRef}
        className="print-area text-black bg-white"
        dir="rtl"
        style={{
          fontFamily: "'Tajawal', 'Tahoma', 'Arial', sans-serif",
          fontSize: '11px',
          lineHeight: 1.35,
          width: '100%',
          maxWidth: '70mm',
          margin: '0 auto',
          padding: '1.5mm 2mm',
          boxSizing: 'border-box',
          backgroundColor: '#ffffff',
          color: '#000000',
        }}
      >
        <div className="space-y-2">
          <div className="text-center space-y-0.5">
            <h2 className="font-black text-base leading-tight">{organization?.name || 'TriPro POS'}</h2>
            <p className="text-[11px] font-bold">{branchLabel}</p>
            {organization?.phone && <p className="text-[10px]">تلفون: {organization.phone}</p>}
          </div>
          <hr style={{ borderTop: '1px dashed black' }} />
          <div className="space-y-0.5 text-[10.5px]" style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            <p className="font-bold text-xs">رقم الفاتورة: {receiptOrder.orderNumber}</p>
            <p>التاريخ: {receiptOrder.date} | الوقت: {receiptOrder.time}</p>
            <p>الكاشير: {cashierDisplayName}</p>
            {selectedTerminal?.name && <p>الجهاز: {selectedTerminal.name}</p>}
            {receiptOrder.customerName && (
              <p>العميل: {receiptOrder.customerName}{receiptOrder.customerPhone ? ` (${receiptOrder.customerPhone})` : ''}</p>
            )}
          </div>
          <div 
            className="my-1 flex justify-center overflow-hidden"
            style={{ maxWidth: '100%' }}
            dangerouslySetInnerHTML={{ 
              __html: generateCode128Svg(receiptOrder.orderNumber, { height: 32, barWidth: 1.2, showText: false }) 
            }} 
          />
          <hr style={{ borderTop: '1px dashed black' }} />
          <table className="w-full text-right" style={{ fontSize: '10.5px', tableLayout: 'fixed', width: '100%', borderCollapse: 'collapse' }}>
            <colgroup>
              <col style={{ width: '44%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '20%' }} />
            </colgroup>
            <thead>
              <tr style={{ borderBottom: '1px solid black' }}>
                <th className="pb-1 font-bold">الصنف</th>
                <th className="pb-1 text-center font-bold">الكمية</th>
                <th className="pb-1 text-left font-bold">السعر</th>
                <th className="pb-1 text-left font-bold">الإجمالي</th>
              </tr>
            </thead>
            <tbody>
              {receiptOrder.items.map((item: Record<string, any>, idx: number) => {
                const qtyText =
                  item.unit === 'كجم'
                    ? `${Number(item.quantity).toFixed(3)} كجم`
                    : `${item.quantity}${item.unit ? ` ${item.unit}` : ''}`;
                return (
                  <tr key={idx} style={{ borderBottom: '1px dashed #ccc', verticalAlign: 'top' }}>
                    <td className="py-1 pl-1" style={{ wordBreak: 'break-word', overflowWrap: 'anywhere', whiteSpace: 'normal' }}>
                      <div className="font-bold">{item.name}</div>
                      {item.note && (
                        <div style={{ fontSize: '9.5px', color: '#333' }}>* {item.note}</div>
                      )}
                    </td>
                    <td className="py-1 text-center" style={{ wordBreak: 'break-word' }}>{qtyText}</td>
                    <td className="py-1 text-left whitespace-nowrap">{Number(item.price || 0).toFixed(2)}</td>
                    <td className="py-1 text-left whitespace-nowrap font-bold">{(Number(item.quantity || 0) * Number(item.price || 0)).toFixed(2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <hr style={{ borderTop: '1px dashed black' }} />
          <div className="space-y-1 text-right" style={{ fontSize: '11px', fontWeight: 'bold' }}>
            <div className="flex justify-between gap-2">
              <span>المجموع الفرعي:</span>
              <span className="whitespace-nowrap">{receiptOrder.subtotal.toFixed(2)} {currencySymbol}</span>
            </div>

            {receiptOrder.promoDiscount > 0 && (
              <div className="flex justify-between gap-2 text-[10.5px]" style={{ color: '#000' }}>
                <span>خصم العروض الترويجية:</span>
                <span className="whitespace-nowrap">-{receiptOrder.promoDiscount.toFixed(2)} {currencySymbol}</span>
              </div>
            )}

            {receiptOrder.appliedPromotions && receiptOrder.appliedPromotions.length > 0 && (
              <div className="space-y-0.5 pr-2 my-0.5">
                {receiptOrder.appliedPromotions.map((p: Record<string, any>, idx: number) => (
                  <div key={idx} className="flex justify-between gap-2 text-[10px]" style={{ color: '#333' }}>
                    <span>• {p.promoName || 'عرض خاص'}:</span>
                    <span className="whitespace-nowrap">-{Number(p.discountAmount).toFixed(2)} {currencySymbol}</span>
                  </div>
                ))}
              </div>
            )}

            {receiptOrder.couponDiscount > 0 && (
              <div className="flex justify-between gap-2 text-[10.5px]" style={{ color: '#000' }}>
                <span>خصم الكوبون ({receiptOrder.appliedCoupon || 'كوبون'}):</span>
                <span className="whitespace-nowrap">-{receiptOrder.couponDiscount.toFixed(2)} {currencySymbol}</span>
              </div>
            )}

            {receiptOrder.cashierDiscountAmount > 0 && (
              <div className="text-[10.5px]" style={{ color: '#000' }}>
                <div className="flex justify-between gap-2">
                  <span>خصم الكاشير ({receiptOrder.cashierDiscountPercent || 0}%):</span>
                  <span className="whitespace-nowrap">-{Number(receiptOrder.cashierDiscountAmount).toFixed(2)} {currencySymbol}</span>
                </div>
                {receiptOrder.discountApprovedBy && (
                  <div style={{ fontSize: '9.5px', color: '#333' }}>
                    المسؤول عن الخصم: {receiptOrder.discountApprovedBy}
                  </div>
                )}
              </div>
            )}

            {receiptOrder.totalSavings > 0 && (
              <div className="flex justify-between gap-2 text-[10.5px] font-black py-1 border-y border-dashed border-black my-1">
                <span>🎉 إجمالي ما وفرته:</span>
                <span className="whitespace-nowrap">{receiptOrder.totalSavings.toFixed(2)} {currencySymbol}</span>
              </div>
            )}

            {receiptOrder.tax > 0 && (
              <div className="flex justify-between gap-2">
                <span>الضريبة ({(vatRate * 100).toFixed(0)}%):</span>
                <span className="whitespace-nowrap">{receiptOrder.tax.toFixed(2)} {currencySymbol}</span>
              </div>
            )}

            {receiptOrder.deliveryFee > 0 && (
              <div className="flex justify-between gap-2 text-[10.5px]" style={{ color: '#000' }}>
                <span>رسوم التوصيل (دليفري):</span>
                <span className="whitespace-nowrap">+{Number(receiptOrder.deliveryFee).toFixed(2)} {currencySymbol}</span>
              </div>
            )}

            <div className="flex justify-between gap-2" style={{ fontSize: '12.5px', borderTop: '1px solid black', paddingTop: '4px' }}>
              <span>الإجمالي الكلي:</span>
              <span className="whitespace-nowrap">{receiptOrder.total.toFixed(2)} {currencySymbol}</span>
            </div>
            <hr style={{ borderTop: '1px dashed black' }} />
            
            {receiptOrder.splitDetails ? (
              <div className="space-y-0.5 text-[10.5px]">
                <p style={{ fontWeight: 'bold' }}>تفاصيل الدفع المجزأ:</p>
                {receiptOrder.splitDetails.cash > 0 && (
                  <div className="flex justify-between gap-2"><span>- كاش:</span><span className="whitespace-nowrap">{receiptOrder.splitDetails.cash.toFixed(2)} {currencySymbol}</span></div>
                )}
                {receiptOrder.splitDetails.card > 0 && (
                  <div className="flex justify-between gap-2"><span>- بطاقة فيزا:</span><span className="whitespace-nowrap">{receiptOrder.splitDetails.card.toFixed(2)} {currencySymbol}</span></div>
                )}
                {receiptOrder.splitDetails.instapay > 0 && (
                  <div className="flex justify-between gap-2"><span>- إنستاباي (InstaPay):</span><span className="whitespace-nowrap">{receiptOrder.splitDetails.instapay.toFixed(2)} {currencySymbol}</span></div>
                )}
                {receiptOrder.splitDetails.wallet > 0 && (
                  <div className="flex justify-between gap-2"><span>- محفظة إلكترونية:</span><span className="whitespace-nowrap">{receiptOrder.splitDetails.wallet.toFixed(2)} {currencySymbol}</span></div>
                )}
                {receiptOrder.splitDetails.deposit > 0 && (
                  <div className="flex justify-between gap-2"><span>- عربون محجوز:</span><span className="whitespace-nowrap">{receiptOrder.splitDetails.deposit.toFixed(2)} {currencySymbol}</span></div>
                )}
                {receiptOrder.splitDetails.credit > 0 && (
                  <div className="flex justify-between gap-2"><span>- آجل / ذمة:</span><span className="whitespace-nowrap">{receiptOrder.splitDetails.credit.toFixed(2)} {currencySymbol}</span></div>
                )}
                {receiptOrder.splitDetails.loyalty > 0 && (
                  <div className="flex justify-between gap-2"><span>- نقاط ولاء:</span><span className="whitespace-nowrap">{receiptOrder.splitDetails.loyalty.toFixed(2)} {currencySymbol}</span></div>
                )}
              </div>
            ) : (
              <div className="flex justify-between gap-2 text-[10.5px]"><span>المدفوع:</span><span className="whitespace-nowrap">{receiptOrder.amountPaid.toFixed(2)} {currencySymbol}</span></div>
            )}

            <div className="flex justify-between gap-2 text-[10.5px]"><span>الفكة (المتبقي):</span><span className="whitespace-nowrap">{receiptOrder.change.toFixed(2)} {currencySymbol}</span></div>
          </div>

          {receiptOrder.totalSavings > 0 && (
            <div className="text-center my-1.5 p-1 border border-dashed border-black rounded" style={{ fontSize: '10.5px' }}>
              <p className="font-black text-[11px]">
                🎉 لقد وفرت في هذه الفاتورة: {receiptOrder.totalSavings.toFixed(2)} {currencySymbol} 🎉
              </p>
              <p className="text-[10px]">شكراً لتسوقكم معنا واستفادتكم من عروضنا!</p>
            </div>
          )}

          <hr style={{ borderTop: '1px dashed black' }} />
          <div className="text-center text-[10.5px] space-y-0.5 pt-2">
            <p>شكراً لزيارتكم</p>
            {receiptOrder.tax > 0 ? (
              <p>الفاتورة خاضعة لضريبة القيمة المضافة</p>
            ) : (
              <p>فاتورة مبيعات مبسطة</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default RetailPosPrintReceipt;
