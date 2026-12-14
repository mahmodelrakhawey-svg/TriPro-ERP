import { escapeHtml } from '../../../../utils/htmlSanitizer';
import {
  OrderRecord,
  ShiftDrawerTransaction,
  ShiftRecord,
  ShiftSoldItemSummary,
  getShiftPeriodType,
} from './shiftHistoryTypes';

export function buildZReportHtml(shift: ShiftRecord, currencySymbol: string): string {
  const openFloat = shift.opening_balance || 0;
  const grossSales = shift.total_gross_sales || 0;
  const cashSales = shift.total_cash_sales || 0;
  const cardSales = shift.total_card_sales || 0;
  const instapaySales = shift.total_instapay_sales || 0;
  const walletSales = shift.total_wallet_sales || 0;
  const redeemedDeposits = shift.total_redeemed_deposits || 0;
  const creditSales = shift.total_credit_sales || 0;

  const paidIns = shift.total_paid_ins || 0;
  const paidOuts = shift.total_paid_outs || 0;
  const safeDrops = shift.total_safe_drops || 0;
  const custodianAdvances = shift.total_custodian_advances || 0;
  const cashReturns = shift.total_cash_returns || 0;

  const cashDepositsIn = shift.total_cash_deposits_in || shift.cash_deposits_in || 0;
  const walletDepositsIn = shift.total_wallet_deposits_in || shift.wallet_deposits_in || 0;
  const instapayDepositsIn = shift.total_instapay_deposits_in || shift.instapay_deposits_in || 0;
  const cardDepositsIn = shift.total_card_deposits_in || shift.card_deposits_in || 0;
  const totalDepositsIn =
    shift.total_deposits_in || cashDepositsIn + walletDepositsIn + instapayDepositsIn + cardDepositsIn;

  const cashDepositsRefund = shift.total_cash_deposits_refund || shift.cash_deposits_refund || 0;
  const walletDepositsRefund = shift.total_wallet_deposits_refund || shift.wallet_deposits_refund || 0;
  const instapayDepositsRefund = shift.total_instapay_deposits_refund || shift.instapay_deposits_refund || 0;
  const totalDepositsRefund =
    shift.total_deposits_refund || cashDepositsRefund + walletDepositsRefund + instapayDepositsRefund;

  const expected =
    shift.expected_cash !== undefined
      ? shift.expected_cash
      : Math.max(
          0,
          openFloat + cashSales + paidIns + cashDepositsIn - (paidOuts + safeDrops + custodianAdvances + cashReturns + cashDepositsRefund)
        );

  const actual = shift.actual_cash ?? 0;
  const diff = shift.difference ?? actual - expected;
  const period = getShiftPeriodType(shift.start_time) === 'MORNING' ? 'وردية صباحية ☀️' : 'وردية مسائية 🌙';

  return `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>تقرير إغلاق الوردية (Z-Report) - ${shift.cashier_name}</title>
        <style>
          @page { size: 80mm auto; margin: 4mm; }
          body {
            font-family: 'Courier New', monospace, Tahoma, sans-serif;
            font-size: 12px;
            color: #000;
            background: #fff;
            padding: 5px;
            margin: 0;
            direction: rtl;
          }
          .text-center { text-align: center; }
          .font-bold { font-weight: bold; }
          .divider { border-top: 1px dashed #000; margin: 8px 0; }
          .double-divider { border-top: 2px solid #000; margin: 8px 0; }
          .flex { display: flex; justify-content: space-between; margin: 3px 0; }
          .title { font-size: 15px; font-weight: 900; }
          .signature-box { margin-top: 25px; display: flex; justify-content: space-between; font-size: 11px; }
        </style>
      </head>
      <body>
        <div class="text-center">
          <div class="title">تقرير إغلاق الوردية (Z-Report)</div>
          <div style="font-weight: bold; margin-top: 2px;">${shift.org_name || 'TriPro ERP'}</div>
          <div style="font-size: 11px; color: #444;">${shift.terminal_name || 'كاشير'} | ${period}</div>
        </div>
        <div class="divider"></div>
        <div class="flex"><span>الكاشير:</span><span class="font-bold">${shift.cashier_name}</span></div>
        <div class="flex"><span>رقم الوردية:</span><span>#${shift.id.substring(0, 8)}</span></div>
        <div class="flex"><span>وقت البدء:</span><span>${new Date(shift.start_time).toLocaleString('ar-EG')}</span></div>
        <div class="flex"><span>وقت الإغلاق:</span><span>${shift.end_time ? new Date(shift.end_time).toLocaleString('ar-EG') : 'قيد العمل'}</span></div>
        <div class="divider"></div>

        <div class="font-bold" style="margin-bottom: 4px;">📊 مبيعات القنوات (Sales Channels):</div>
        <div class="flex"><span>مبيعات نقدية (Cash):</span><span>${cashSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>بطاقات وشبكة (Card):</span><span>${cardSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>إنستاباي (InstaPay):</span><span>${instapaySales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>محافظ إلكترونية وفودافون كاش:</span><span>${walletSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>عربونات وحجوزات مستهلكة:</span><span>${redeemedDeposits.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>مبيعات آجلة (ذمم عملاء):</span><span>${creditSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="divider"></div>
        <div class="flex font-bold" style="font-size: 13px;"><span>إجمالي المبيعات الكلية:</span><span>${grossSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="double-divider"></div>

        <div class="font-bold" style="margin-bottom: 4px;">🎯 حركة عربونات وحجوزات الوردية (Bookings & Deposits):</div>
        <div class="flex"><span>(+) استلام عربون نقداً بالدرج:</span><span>${cashDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) استلام عربون محفظة (فودافون كاش):</span><span>${walletDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) استلام عربون تحويل إنستاباي:</span><span>${instapayDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) استلام عربون بطاقة وشبكة:</span><span>${cardDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex font-bold" style="background:#f1f5f9; padding:2px 4px; border-radius:4px;"><span>إجمالي العربونات المستلمة:</span><span>${totalDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex" style="margin-top: 3px;"><span>(-) رد عربون ملغي نقداً من الدرج:</span><span>${cashDepositsRefund.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) رد عربون ملغي إلكتروني:</span><span>${(walletDepositsRefund + instapayDepositsRefund).toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex font-bold" style="background:#f1f5f9; padding:2px 4px; border-radius:4px;"><span>إجمالي العربونات المردودة للعملاء:</span><span>${totalDepositsRefund.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex" style="margin-top: 3px;"><span>(~) تنفيذ حجز (عربونات مستهلكة):</span><span>${redeemedDeposits.toFixed(2)} ${currencySymbol}</span></div>
        <div class="double-divider"></div>

        <div class="font-bold" style="margin-bottom: 4px;">💵 حركة نقدية الدرج الفعلية (Drawer Cash Flow):</div>
        <div class="flex"><span>(+) الرصيد الافتتاحي (العهدة):</span><span>${openFloat.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) مبيعات نقدية مقبوضة:</span><span>${cashSales.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) عربونات حجز مستلمة نقداً:</span><span>${cashDepositsIn.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(+) تزويد نقدية فكة بالدرج:</span><span>${paidIns.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) مصروفات نثرية منصرفة:</span><span>${paidOuts.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) توريدات نقدية للخزينة:</span><span>${safeDrops.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) عهد نقدية مسحوبة من الدرج:</span><span>${custodianAdvances.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) رد عربونات حجز ملغاة نقداً:</span><span>${cashDepositsRefund.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex"><span>(-) مرتجعات مبيعات نقدية:</span><span>${cashReturns.toFixed(2)} ${currencySymbol}</span></div>
        <div class="divider"></div>
        <div class="flex font-bold"><span>النقدية المتوقعة بالدرج:</span><span>${expected.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex font-bold" style="font-size: 13px;"><span>النقدية الفعلية المحصورة:</span><span>${actual.toFixed(2)} ${currencySymbol}</span></div>
        <div class="flex font-bold" style="margin-top: 4px;">
          <span>الفارق (عجز / زيادة):</span>
          <span>${diff > 0 ? `+${diff.toFixed(2)} (فائض)` : diff < 0 ? `${diff.toFixed(2)} (عجز)` : '0.00 (متطابق ✔️)'} ${currencySymbol}</span>
        </div>
        ${shift.notes ? `<div class="divider"></div><div style="font-size: 11px;"><strong>ملاحظات:</strong> ${escapeHtml(shift.notes)}</div>` : ''}

        <div class="signature-box">
          <div class="text-center">
            <div>توقيع الكاشير (المسلّم)</div>
            <div style="margin-top: 25px;">...................</div>
          </div>
          <div class="text-center">
            <div>توقيع المشرف (المستلم)</div>
            <div style="margin-top: 25px;">...................</div>
          </div>
        </div>
        <div class="divider"></div>
        <div class="text-center" style="font-size: 10px; color: #555;">TriPro ERP Intelligent POS Audit System</div>
      </body>
      </html>
    `;
}

export function buildShiftOrdersStatementHtml(
  shift: ShiftRecord,
  orders: OrderRecord[],
  currencySymbol: string
): string {
  const totalOrdersAmount = orders.reduce((sum, o) => sum + o.grand_total, 0);

  return `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>كشف مبيعات الوردية - ${shift.cashier_name}</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          body {
            font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
            font-size: 13px;
            color: #1e293b;
            background: #fff;
            padding: 10px;
            direction: rtl;
          }
          .text-center { text-align: center; }
          .font-bold { font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin-top: 15px; }
          th { background: #f1f5f9; color: #0f172a; padding: 8px; border: 1px solid #cbd5e1; font-size: 12px; }
          td { padding: 7px 8px; border: 1px solid #cbd5e1; font-size: 12px; text-align: center; }
          .text-right { text-align: right; }
          .text-left { text-align: left; }
          .header-box { border-bottom: 2px solid #2563eb; padding-bottom: 12px; margin-bottom: 15px; }
          .meta-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; font-size: 12px; background: #f8fafc; padding: 10px; border-radius: 8px; margin-bottom: 15px; }
          .badge { padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: bold; }
        </style>
      </head>
      <body>
        <div class="header-box text-center">
          <h2 style="margin: 0; font-size: 20px; color: #0f172a;">كشف فواتير ومبيعات الوردية للمطابقة المحاسبية</h2>
          <div style="font-size: 13px; color: #64748b; margin-top: 4px;">${shift.org_name || 'TriPro ERP'} | ${shift.terminal_name || 'الكاشير'}</div>
        </div>

        <div class="meta-grid">
          <div><strong>الكاشير:</strong> ${shift.cashier_name}</div>
          <div><strong>رقم الوردية:</strong> #${shift.id.substring(0, 8)}</div>
          <div><strong>الفترة:</strong> ${getShiftPeriodType(shift.start_time) === 'MORNING' ? 'وردية صباحية ☀️' : 'وردية مسائية 🌙'}</div>
          <div><strong>وقت البدء:</strong> ${new Date(shift.start_time).toLocaleString('ar-EG')}</div>
          <div><strong>وقت الإغلاق:</strong> ${shift.end_time ? new Date(shift.end_time).toLocaleString('ar-EG') : 'قيد العمل'}</div>
          <div><strong>إجمالي الفواتير:</strong> ${orders.length} فاتورة</div>
        </div>

        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>رقم الفاتورة</th>
              <th>الوقت</th>
              <th>العميل</th>
              <th>الأصناف المباعة</th>
              <th>طريقة السداد</th>
              <th>الخصم</th>
              <th>الإجمالي الصافي</th>
              <th>الحالة</th>
            </tr>
          </thead>
          <tbody>
            ${orders
              .map((o, idx) => {
                const itemsText = (o.items || [])
                  .map(it => `${escapeHtml(it.productName)} (${it.quantity})`)
                  .join('، ');
                return `
              <tr>
                <td>${idx + 1}</td>
                <td class="font-bold">${escapeHtml(o.order_number)}</td>
                <td>${new Date(o.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</td>
                <td class="text-right">${escapeHtml(o.customer_name)}</td>
                <td class="text-right" style="font-size:11px;">${itemsText || '—'}</td>
                <td><span class="badge" style="background:#e0f2fe; color:#0369a1;">${escapeHtml(o.payment_method)}</span></td>
                <td>${o.total_discount ? o.total_discount.toFixed(2) : '0.00'}</td>
                <td class="font-bold text-left">${o.grand_total.toFixed(2)} ${escapeHtml(currencySymbol)}</td>
                <td>${o.status === 'PAID' || o.status === 'COMPLETED' ? 'مسدد ✔️' : escapeHtml(o.status)}</td>
              </tr>`;
              })
              .join('')}
          </tbody>
          <tfoot>
            <tr style="background:#f8fafc; font-weight:bold; font-size:13px;">
              <td colspan="7" class="text-right">إجمالي مبيعات الوردية المسجلة:</td>
              <td class="text-left" style="color:#2563eb;">${totalOrdersAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>

        <div style="margin-top: 30px; display:flex; justify-content:space-between; font-size: 12px; padding: 0 40px;">
          <div class="text-center">
            <div>توقيع الكاشير المسلّم</div>
            <div style="margin-top: 35px;">___________________</div>
          </div>
          <div class="text-center">
            <div>اعتماد المشرف والمحاسب</div>
            <div style="margin-top: 35px;">___________________</div>
          </div>
        </div>
      </body>
      </html>
    `;
}

export function buildShiftSoldItemsStatementHtml(
  shift: ShiftRecord,
  items: ShiftSoldItemSummary[],
  currencySymbol: string
): string {
  const totalAmount = items.reduce((sum, it) => sum + it.totalAmount, 0);
  const totalQty = items.reduce((sum, it) => sum + it.quantity, 0);

  return `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>ملخص الأصناف المباعة بالوردية - ${escapeHtml(shift.cashier_name)}</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; font-size: 13px; color: #1e293b; background: #fff; padding: 10px; direction: rtl; }
          .text-center { text-align: center; }
          .text-right { text-align: right; }
          .text-left { text-align: left; }
          .font-bold { font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin-top: 15px; }
          th { background: #f1f5f9; color: #0f172a; padding: 8px; border: 1px solid #cbd5e1; font-size: 12px; }
          td { padding: 7px 8px; border: 1px solid #cbd5e1; font-size: 12px; text-align: center; }
          .header-box { border-bottom: 2px solid #4f46e5; padding-bottom: 12px; margin-bottom: 15px; }
          .meta-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; font-size: 12px; background: #f8fafc; padding: 10px; border-radius: 8px; margin-bottom: 15px; }
        </style>
      </head>
      <body>
        <div class="header-box text-center">
          <h2 style="margin: 0; font-size: 20px;">ملخص الأصناف المباعة في وردية الكاشير</h2>
          <div style="font-size: 13px; color: #64748b; margin-top: 4px;">${escapeHtml(shift.org_name || 'TriPro ERP')} | ${escapeHtml(shift.terminal_name || 'الكاشير')}</div>
        </div>
        <div class="meta-grid">
          <div><strong>الكاشير:</strong> ${escapeHtml(shift.cashier_name)}</div>
          <div><strong>التاريخ:</strong> ${escapeHtml(new Date(shift.start_time).toLocaleDateString('ar-EG'))}</div>
          <div><strong>عدد الأصناف:</strong> ${items.length} صنف</div>
        </div>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>الصنف</th>
              <th>التصنيف</th>
              <th>الكمية المباعة</th>
              <th>الإجمالي (${escapeHtml(currencySymbol)})</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (it, idx) => `
              <tr>
                <td>${idx + 1}</td>
                <td class="text-right font-bold">${escapeHtml(it.productName)}</td>
                <td class="text-right">${escapeHtml(it.categoryName)}</td>
                <td>${it.quantity.toFixed(2)} ${escapeHtml(it.unitLabel)}</td>
                <td class="text-left font-bold">${it.totalAmount.toFixed(2)}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
          <tfoot>
            <tr style="background:#f8fafc; font-weight:bold;">
              <td colspan="3" class="text-right">الإجمالي:</td>
              <td>${totalQty.toFixed(2)}</td>
              <td class="text-left">${totalAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</td>
            </tr>
          </tfoot>
        </table>
      </body>
      </html>
    `;
}

export function buildShiftDrawerStatementHtml(
  shift: ShiftRecord,
  trans: ShiftDrawerTransaction[],
  currencySymbol: string
): string {
  return `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="utf-8" />
        <title>كشف حركات الدرج والعربونات - ${shift.cashier_name}</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          body {
            font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
            font-size: 13px;
            color: #1e293b;
            background: #fff;
            padding: 10px;
            direction: rtl;
          }
          .text-center { text-align: center; }
          .font-bold { font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin-top: 15px; }
          th { background: #f1f5f9; color: #0f172a; padding: 8px; border: 1px solid #cbd5e1; font-size: 12px; }
          td { padding: 7px 8px; border: 1px solid #cbd5e1; font-size: 12px; text-align: center; }
          .text-right { text-align: right; }
          .text-left { text-align: left; }
          .header-box { border-bottom: 2px solid #059669; padding-bottom: 12px; margin-bottom: 15px; }
          .meta-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; font-size: 12px; background: #f8fafc; padding: 10px; border-radius: 8px; margin-bottom: 15px; }
          .badge { padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: bold; }
        </style>
      </head>
      <body>
        <div class="header-box text-center">
          <h2 style="margin: 0; font-size: 20px; color: #0f172a;">كشف حركات النقدية والعربونات والمصروفات بالدرج</h2>
          <div style="font-size: 13px; color: #64748b; margin-top: 4px;">${shift.org_name || 'TriPro ERP'} | ${shift.terminal_name || 'الكاشير'}</div>
        </div>

        <div class="meta-grid">
          <div><strong>الكاشير:</strong> ${shift.cashier_name}</div>
          <div><strong>رقم الوردية:</strong> #${shift.id.substring(0, 8)}</div>
          <div><strong>الفترة:</strong> ${getShiftPeriodType(shift.start_time) === 'MORNING' ? 'صباحية ☀️' : 'مسائية 🌙'}</div>
          <div><strong>وقت البدء:</strong> ${new Date(shift.start_time).toLocaleString('ar-EG')}</div>
          <div><strong>وقت الإغلاق:</strong> ${shift.end_time ? new Date(shift.end_time).toLocaleString('ar-EG') : 'قيد العمل'}</div>
          <div><strong>إجمالي الحركات:</strong> ${trans.length} حركة</div>
        </div>

        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>الوقت</th>
              <th>نوع الحركة</th>
              <th>طريقة الدفع</th>
              <th>العميل / المستلم</th>
              <th>هاتف العميل</th>
              <th>تاريخ التسليم</th>
              <th>البيان والملاحظات</th>
              <th>المبلغ</th>
            </tr>
          </thead>
          <tbody>
            ${trans
              .map((t, idx) => {
                const isDepIn =
                  t.transaction_type.includes('ADVANCE_DEPOSIT') || t.transaction_type === 'PAID_IN';
                const isRefund = t.transaction_type.includes('REFUND_DEPOSIT');
                const typeName = t.transaction_type.includes('ADVANCE_DEPOSIT')
                  ? 'استلام عربون حجز'
                  : t.transaction_type.includes('REFUND_DEPOSIT')
                  ? 'رد عربون ملغي'
                  : t.transaction_type === 'PAID_IN'
                  ? 'تزويد فكة'
                  : t.transaction_type === 'PAID_OUT_EXPENSE'
                  ? 'مصروف نثري'
                  : t.transaction_type === 'CUSTODIAN_ADVANCE' || t.transaction_type === 'CUSTODIAN'
                  ? 'سحب عهدة نقدية'
                  : 'توريد للخزينة';
                const bg = isDepIn
                  ? '#dcfce7; color:#166534;'
                  : isRefund
                  ? '#ffedd5; color:#9a3412;'
                  : '#ffe4e6; color:#9f1239;';
                const method =
                  t.payment_method === 'WALLET'
                    ? 'فودافون كاش'
                    : t.payment_method === 'INSTAPAY'
                    ? 'إنستاباي'
                    : t.payment_method === 'CARD'
                    ? 'فيزا/شبكة'
                    : 'نقداً';
                return `
                <tr>
                  <td>${idx + 1}</td>
                  <td>${new Date(t.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</td>
                  <td><span class="badge" style="background:${bg}">${escapeHtml(typeName)}</span></td>
                  <td>${escapeHtml(method)}</td>
                  <td class="text-right font-bold">${escapeHtml(t.custodian_or_payer_name || t.reason || '—')}</td>
                  <td dir="ltr">${escapeHtml(t.customer_phone || '—')}</td>
                  <td>${t.delivery_date ? new Date(t.delivery_date).toLocaleDateString('ar-EG') : '—'}</td>
                  <td class="text-right">${escapeHtml(t.booking_notes || t.reason || '—')}</td>
                  <td class="font-bold text-left" style="color:${isDepIn ? '#16a34a' : isRefund ? '#ea580c' : '#dc2626'}">
                    ${isDepIn ? '+' : '-'}${Number(t.amount).toFixed(2)} ${currencySymbol}
                  </td>
                </tr>
              `;
              })
              .join('')}
          </tbody>
        </table>

        <div style="margin-top: 30px; display:flex; justify-content:space-between; font-size: 12px; padding: 0 40px;">
          <div class="text-center">
            <div>توقيع الكاشير المسلّم</div>
            <div style="margin-top: 35px;">___________________</div>
          </div>
          <div class="text-center">
            <div>اعتماد المشرف والمحاسب</div>
            <div style="margin-top: 35px;">___________________</div>
          </div>
        </div>
      </body>
      </html>
    `;
}
