import React from 'react';
import { generateCode128Svg } from '../../utils/barcodeSvg';

const escapeReceiptHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface RetailPosPrintReceiptProps {
  receiptOrder: any;
  printAreaRef: React.RefObject<HTMLDivElement>;
  organization: any;
  currentUser: any;
  selectedTerminal: any;
  currencySymbol: string;
  vatRate: number;
}

export function buildRetailPosReceiptHtml({
  receiptOrder,
  organization,
  currentUser,
  selectedTerminal,
  currencySymbol,
  vatRate,
}: Omit<RetailPosPrintReceiptProps, 'printAreaRef'>): string {
  if (!receiptOrder) return '';

  const cashierDisplayName =
    currentUser?.full_name || currentUser?.name || currentUser?.username || 'الكاشير';
  const branchLabel = selectedTerminal?.name || organization?.address || 'نقطة البيع';
  const cur = escapeReceiptHtml(currencySymbol || '');
  const barcodeSvg = generateCode128Svg(String(receiptOrder.orderNumber || ''), {
    height: 32,
    barWidth: 1.2,
    showText: false,
  });

  const itemsRowsHtml = (Array.isArray(receiptOrder.items) ? receiptOrder.items : [])
    .map((item: Record<string, any>) => {
      const qty = Number(item.quantity || 0);
      const price = Number(item.price || 0);
      const qtyText =
        item.unit === 'كجم'
          ? `${qty.toFixed(3)} كجم`
          : `${qty}${item.unit ? ` ${escapeReceiptHtml(item.unit)}` : ''}`;
      return `
        <tr style="border-bottom:1px dashed #ccc;vertical-align:top;">
          <td style="padding:3px 0 3px 4px;word-break:break-word;overflow-wrap:anywhere;white-space:normal;">
            <div style="font-weight:700;">${escapeReceiptHtml(item.name)}</div>
            ${item.note ? `<div style="font-size:9.5px;color:#333;">* ${escapeReceiptHtml(item.note)}</div>` : ''}
          </td>
          <td style="padding:3px 0;text-align:center;word-break:break-word;">${qtyText}</td>
          <td style="padding:3px 0;text-align:left;white-space:nowrap;">${price.toFixed(2)}</td>
          <td style="padding:3px 0;text-align:left;white-space:nowrap;font-weight:700;">${(qty * price).toFixed(2)}</td>
        </tr>
      `;
    })
    .join('');

  const appliedPromosHtml =
    Array.isArray(receiptOrder.appliedPromotions) && receiptOrder.appliedPromotions.length > 0
      ? `<div style="padding-right:8px;margin:2px 0;">
          ${receiptOrder.appliedPromotions
            .map(
              (p: Record<string, any>) => `
              <div class="row" style="font-size:10px;color:#333;font-weight:400;">
                <span>• ${escapeReceiptHtml(p.promoName || 'عرض خاص')}:</span>
                <span class="nowrap">-${Number(p.discountAmount || 0).toFixed(2)} ${cur}</span>
              </div>`
            )
            .join('')}
        </div>`
      : '';

  const splitHtml = receiptOrder.splitDetails
    ? `<div style="font-size:10.5px;">
        <div style="font-weight:700;margin-bottom:2px;">تفاصيل الدفع المجزأ:</div>
        ${Number(receiptOrder.splitDetails.cash || 0) > 0 ? `<div class="row"><span>- كاش:</span><span class="nowrap">${Number(receiptOrder.splitDetails.cash).toFixed(2)} ${cur}</span></div>` : ''}
        ${Number(receiptOrder.splitDetails.card || 0) > 0 ? `<div class="row"><span>- بطاقة فيزا:</span><span class="nowrap">${Number(receiptOrder.splitDetails.card).toFixed(2)} ${cur}</span></div>` : ''}
        ${Number(receiptOrder.splitDetails.instapay || 0) > 0 ? `<div class="row"><span>- إنستاباي (InstaPay):</span><span class="nowrap">${Number(receiptOrder.splitDetails.instapay).toFixed(2)} ${cur}</span></div>` : ''}
        ${Number(receiptOrder.splitDetails.wallet || 0) > 0 ? `<div class="row"><span>- محفظة إلكترونية:</span><span class="nowrap">${Number(receiptOrder.splitDetails.wallet).toFixed(2)} ${cur}</span></div>` : ''}
        ${Number(receiptOrder.splitDetails.deposit || 0) > 0 ? `<div class="row"><span>- عربون محجوز:</span><span class="nowrap">${Number(receiptOrder.splitDetails.deposit).toFixed(2)} ${cur}</span></div>` : ''}
        ${Number(receiptOrder.splitDetails.credit || 0) > 0 ? `<div class="row"><span>- آجل / ذمة:</span><span class="nowrap">${Number(receiptOrder.splitDetails.credit).toFixed(2)} ${cur}</span></div>` : ''}
        ${Number(receiptOrder.splitDetails.loyalty || 0) > 0 ? `<div class="row"><span>- نقاط ولاء:</span><span class="nowrap">${Number(receiptOrder.splitDetails.loyalty).toFixed(2)} ${cur}</span></div>` : ''}
      </div>`
    : `<div class="row" style="font-size:10.5px;"><span>المدفوع:</span><span class="nowrap">${Number(receiptOrder.amountPaid || 0).toFixed(2)} ${cur}</span></div>`;

  const totalSavings = Number(receiptOrder.totalSavings || 0);
  const taxVal = Number(receiptOrder.tax || 0);
  const subtotalVal = Number(receiptOrder.subtotal || 0);
  const promoDiscount = Number(receiptOrder.promoDiscount || 0);
  const couponDiscount = Number(receiptOrder.couponDiscount || 0);
  const cashierDiscountAmount = Number(receiptOrder.cashierDiscountAmount || 0);
  const deliveryFee = Number(receiptOrder.deliveryFee || 0);
  const totalVal = Number(receiptOrder.total || 0);
  const changeVal = Number(receiptOrder.change || 0);
  const loyaltyEarnedVal = Number(receiptOrder.loyaltyEarned || 0);
  const loyaltyRedeemedVal = Number(receiptOrder.loyaltyRedeemed || 0);
  const loyaltyBalanceVal =
    receiptOrder.loyaltyBalance !== undefined && receiptOrder.loyaltyBalance !== null
      ? Number(receiptOrder.loyaltyBalance)
      : null;

  const loyaltyHtml =
    loyaltyEarnedVal > 0 || loyaltyRedeemedVal > 0 || (receiptOrder.customerName && loyaltyBalanceVal !== null && loyaltyBalanceVal > 0)
      ? `<div style="margin:6px 0;padding:4px;border:1px dashed #000;border-radius:4px;font-size:10px;">
          <div class="black-font" style="font-size:10.5px;text-align:center;margin-bottom:2px;">⭐ برنامج نقاط الولاء</div>
          ${loyaltyEarnedVal > 0 ? `<div class="row"><span>النقاط المكتسبة:</span><span class="nowrap">+${loyaltyEarnedVal} نقطة</span></div>` : ''}
          ${loyaltyRedeemedVal > 0 ? `<div class="row"><span>النقاط المستبدلة:</span><span class="nowrap">-${loyaltyRedeemedVal} نقطة</span></div>` : ''}
          ${loyaltyBalanceVal !== null ? `<div class="row black-font"><span>رصيدك الحالي:</span><span class="nowrap">${loyaltyBalanceVal} نقطة</span></div>` : ''}
        </div>`
      : '';

  return `<!DOCTYPE html>
<html lang="ar" dir="ltr">
<head>
  <meta charset="utf-8" />
  <title>فاتورة ${escapeReceiptHtml(receiptOrder.orderNumber || '')}</title>
  <style>
    @page { size: 80mm auto; margin: 0; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: auto;
      background: #ffffff;
      color: #000000;
      font-family: 'Tajawal', 'Segoe UI', Tahoma, Arial, sans-serif;
      direction: ltr;
    }
    .receipt-host {
      width: 72mm;
      max-width: 72mm;
      margin: 0;
      padding: 1.5mm 2mm;
      direction: rtl;
      background: #ffffff;
      color: #000000;
      font-size: 11px;
      line-height: 1.35;
    }
    .center { text-align: center; }
    .hr-dashed { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
    .row { display: flex; justify-content: space-between; gap: 6px; margin: 2px 0; }
    .nowrap { white-space: nowrap; }
    .bold { font-weight: 700; }
    .black-font { font-weight: 900; }
    svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
    tr { break-inside: avoid; page-break-inside: avoid; }
  </style>
</head>
<body>
  <div class="receipt-host" dir="rtl">
    <div class="center">
      <div class="black-font" style="font-size:15px;line-height:1.2;">${escapeReceiptHtml(organization?.name || 'TriPro POS')}</div>
      <div class="bold" style="font-size:11px;margin-top:2px;">${escapeReceiptHtml(branchLabel)}</div>
      ${organization?.phone ? `<div style="font-size:10px;">تلفون: ${escapeReceiptHtml(organization.phone)}</div>` : ''}
    </div>
    <hr class="hr-dashed" />
    <div style="font-size:10.5px;word-break:break-word;overflow-wrap:anywhere;">
      <div class="bold" style="font-size:12px;">رقم الفاتورة: ${escapeReceiptHtml(receiptOrder.orderNumber)}</div>
      <div>التاريخ: ${escapeReceiptHtml(receiptOrder.date)} | الوقت: ${escapeReceiptHtml(receiptOrder.time)}</div>
      <div>الكاشير: ${escapeReceiptHtml(cashierDisplayName)}</div>
      ${selectedTerminal?.name ? `<div>الجهاز: ${escapeReceiptHtml(selectedTerminal.name)}</div>` : ''}
      ${receiptOrder.customerName ? `<div>العميل: ${escapeReceiptHtml(receiptOrder.customerName)}${receiptOrder.customerPhone ? ` (${escapeReceiptHtml(receiptOrder.customerPhone)})` : ''}</div>` : ''}
    </div>
    <div style="margin:4px 0;overflow:hidden;text-align:center;">${barcodeSvg}</div>
    <hr class="hr-dashed" />
    <table style="width:100%;text-align:right;font-size:10.5px;table-layout:fixed;border-collapse:collapse;">
      <colgroup>
        <col style="width:44%;" />
        <col style="width:18%;" />
        <col style="width:18%;" />
        <col style="width:20%;" />
      </colgroup>
      <thead>
        <tr style="border-bottom:1px solid #000;">
          <th style="padding-bottom:3px;font-weight:700;">الصنف</th>
          <th style="padding-bottom:3px;text-align:center;font-weight:700;">الكمية</th>
          <th style="padding-bottom:3px;text-align:left;font-weight:700;">السعر</th>
          <th style="padding-bottom:3px;text-align:left;font-weight:700;">الإجمالي</th>
        </tr>
      </thead>
      <tbody>${itemsRowsHtml}</tbody>
    </table>
    <hr class="hr-dashed" />
    <div style="font-size:11px;font-weight:700;">
      <div class="row"><span>المجموع الفرعي:</span><span class="nowrap">${subtotalVal.toFixed(2)} ${cur}</span></div>
      ${promoDiscount > 0 ? `<div class="row" style="font-size:10.5px;"><span>خصم العروض الترويجية:</span><span class="nowrap">-${promoDiscount.toFixed(2)} ${cur}</span></div>` : ''}
      ${appliedPromosHtml}
      ${couponDiscount > 0 ? `<div class="row" style="font-size:10.5px;"><span>خصم الكوبون (${escapeReceiptHtml(receiptOrder.appliedCoupon || 'كوبون')}):</span><span class="nowrap">-${couponDiscount.toFixed(2)} ${cur}</span></div>` : ''}
      ${cashierDiscountAmount > 0 ? `
        <div style="font-size:10.5px;">
          <div class="row"><span>خصم الكاشير (${Number(receiptOrder.cashierDiscountPercent || 0)}%):</span><span class="nowrap">-${cashierDiscountAmount.toFixed(2)} ${cur}</span></div>
          ${receiptOrder.discountApprovedBy ? `<div style="font-size:9.5px;color:#333;font-weight:400;">المسؤول عن الخصم: ${escapeReceiptHtml(receiptOrder.discountApprovedBy)}</div>` : ''}
        </div>` : ''}
      ${totalSavings > 0 ? `<div class="row black-font" style="font-size:10.5px;padding:3px 0;border-top:1px dashed #000;border-bottom:1px dashed #000;margin:3px 0;"><span>🎉 إجمالي ما وفرته:</span><span class="nowrap">${totalSavings.toFixed(2)} ${cur}</span></div>` : ''}
      ${taxVal > 0 ? `<div class="row"><span>الضريبة (${(Number(vatRate || 0) * 100).toFixed(0)}%):</span><span class="nowrap">${taxVal.toFixed(2)} ${cur}</span></div>` : ''}
      ${deliveryFee > 0 ? `<div class="row" style="font-size:10.5px;"><span>رسوم التوصيل (دليفري):</span><span class="nowrap">+${deliveryFee.toFixed(2)} ${cur}</span></div>` : ''}
      <div class="row" style="font-size:12.5px;border-top:1px solid #000;padding-top:4px;margin-top:4px;">
        <span>الإجمالي الكلي:</span>
        <span class="nowrap">${totalVal.toFixed(2)} ${cur}</span>
      </div>
      <hr class="hr-dashed" />
      ${splitHtml}
      <div class="row" style="font-size:10.5px;"><span>الفكة (المتبقي):</span><span class="nowrap">${changeVal.toFixed(2)} ${cur}</span></div>
    </div>
    ${totalSavings > 0 ? `
      <div class="center" style="margin:6px 0;padding:4px;border:1px dashed #000;border-radius:4px;font-size:10.5px;">
        <div class="black-font" style="font-size:11px;">🎉 لقد وفرت في هذه الفاتورة: ${totalSavings.toFixed(2)} ${cur} 🎉</div>
        <div style="font-size:10px;">شكراً لتسوقكم معنا واستفادتكم من عروضنا!</div>
      </div>` : ''}
    ${loyaltyHtml}
    <hr class="hr-dashed" />
    <div class="center" style="font-size:10.5px;padding-top:4px;">
      <div>شكراً لزيارتكم</div>
      <div>${taxVal > 0 ? 'الفاتورة خاضعة لضريبة القيمة المضافة' : 'فاتورة مبيعات مبسطة'}</div>
    </div>
  </div>
</body>
</html>`;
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

          {(Number(receiptOrder.loyaltyEarned || 0) > 0 || Number(receiptOrder.loyaltyRedeemed || 0) > 0) && (
            <div className="my-1.5 p-1 border border-dashed border-black rounded text-[10px] space-y-0.5">
              <p className="font-black text-[10.5px] text-center">⭐ برنامج نقاط الولاء</p>
              {Number(receiptOrder.loyaltyEarned || 0) > 0 && (
                <div className="flex justify-between gap-2"><span>النقاط المكتسبة:</span><span className="whitespace-nowrap">+{receiptOrder.loyaltyEarned} نقطة</span></div>
              )}
              {Number(receiptOrder.loyaltyRedeemed || 0) > 0 && (
                <div className="flex justify-between gap-2"><span>النقاط المستبدلة:</span><span className="whitespace-nowrap">-{receiptOrder.loyaltyRedeemed} نقطة</span></div>
              )}
              {receiptOrder.loyaltyBalance !== undefined && receiptOrder.loyaltyBalance !== null && (
                <div className="flex justify-between gap-2 font-black"><span>رصيدك الحالي:</span><span className="whitespace-nowrap">{receiptOrder.loyaltyBalance} نقطة</span></div>
              )}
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
