import React from 'react';
import { FileCheck } from 'lucide-react';

export interface AnnualAccountItem {
  id: string;
  code: string;
  name: string;
  currentYear: number;
  priorYear: number;
}

export interface AnnualNotesAuditStatements {
  bs: {
    nonCurrentAssets: AnnualAccountItem[];
    totalNonCurrentAssets: { current: number; prior: number };
    totalEquity: { current: number; prior: number };
  };
  pnl: {
    netIncome: { current: number; prior: number };
  };
  cashFlow: {
    totalCashEnding: { current: number; prior: number };
  };
  notesData: {
    cashAccounts: AnnualAccountItem[];
    receivableAccounts: AnnualAccountItem[];
    inventoryAccounts: AnnualAccountItem[];
    payableAccounts: AnnualAccountItem[];
    capitalAccounts: AnnualAccountItem[];
    reserveAccounts: AnnualAccountItem[];
    retainedEarningsAccounts: AnnualAccountItem[];
    relatedPartyAccounts: AnnualAccountItem[];
    openingOrSuspenseAccounts: AnnualAccountItem[];
  };
}

interface AnnualFinancialNotesAndAuditTabProps {
  activeTab: string;
  reportYear: number;
  priorYear: number;
  organizationName?: string;
  commercialRegister?: string;
  taxNumber?: string;
  dbAssets: Record<string, unknown>[];
  financialStatements: AnnualNotesAuditStatements;
  formatMoney: (amount: number) => string;
}

export const AnnualFinancialNotesAndAuditTab: React.FC<AnnualFinancialNotesAndAuditTabProps> = ({
  activeTab,
  reportYear,
  priorYear,
  organizationName,
  commercialRegister,
  taxNumber,
  dbAssets,
  financialStatements,
  formatMoney,
}) => {
  return (
    <>
      {/* 6. الإيضاحات المتممة للقوائم المالية (Notes to Financial Statements) */}
      {(activeTab === 'ALL' || activeTab === 'NOTES') && (
        <div className="page-break-before space-y-8">
          <div className="border-b-2 border-slate-900 pb-3">
            <span className="text-xs font-bold text-indigo-600">الجزء التفصيلي الإلزامي</span>
            <h3 className="text-xl sm:text-2xl font-black text-slate-900">
              الإيضاحات المتممة للقوائم المالية (Notes & Disclosures)
            </h3>
            <p className="text-xs text-slate-500">تشكل الإيضاحات جزءاً لا يتجزأ من هذه القوائم المالية وتقرأ معها</p>
          </div>

          {/* إيضاح 1: معلومات المنشأة */}
          <div className="space-y-2">
            <h4 className="text-base font-black text-slate-900 flex items-center gap-2">
              <span className="bg-slate-900 text-white w-6 h-6 rounded-full inline-flex items-center justify-center text-xs">1</span>
              نبذة عن المنشأة ونشاطها الرئيسي (General Information)
            </h4>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              {organizationName || 'الشركة'} هي شركة مساهمة مقيدة بالسجل التجاري رقم ({commercialRegister || '1029384756'}) والبطاقة الضريبية رقم ({taxNumber || '987-654-321'}).
              الغرض الرئيسي للمنشأة هو التجارة والصناعة وتوريد الحلويات والمواد الغذائية والمقاولات العامة.
              تبدأ السنة المالية للمنشأة في أول يناير وتنتهي في 31 ديسمبر من كل عام ميلادي. عملة العرض والقياس هي الجنيه المصري (EGP).
            </p>
          </div>

          {/* إيضاح 2: السياسات المحاسبية */}
          <div className="space-y-3">
            <h4 className="text-base font-black text-slate-900 flex items-center gap-2">
              <span className="bg-slate-900 text-white w-6 h-6 rounded-full inline-flex items-center justify-center text-xs">2</span>
              أهم السياسات المحاسبية المتبعة (Summary of Accounting Policies)
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <p className="font-bold text-slate-800 mb-1">أ. أساس إعداد القوائم المالية:</p>
                <p className="text-slate-600 leading-relaxed">
                  تم إعداد القوائم المالية وفقاً لمعايير المحاسبة الدولية (IFRS / IAS) وتعديلاتها الأخيرة ووفق أساس الاستحقاق المحاسبي ومبدأ الاستمرارية.
                </p>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <p className="font-bold text-slate-800 mb-1">ب. الاعتراف بالإيراد (IFRS 15):</p>
                <p className="text-slate-600 leading-relaxed">
                  يتم الاعتراف بالإيرادات عند انتقال السيطرة على البضائع أو تسليم الخدمات للعملاء بمبلغ يعكس المقابل المتوقع استحقاقه.
                </p>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <p className="font-bold text-slate-800 mb-1">ج. الأصول الثابتة والإهلاك (IAS 16):</p>
                <p className="text-slate-600 leading-relaxed">
                  تثبت الأصول الثابتة بالتكلفة التاريخية مطروحاً منها مجمع الإهلاك وأي خسائر انخفاض في القيمة. يحتسب الإهلاك بطريقة القسط الثابت على مدار العمر الإنتاجي المقدر للأصل.
                </p>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <p className="font-bold text-slate-800 mb-1">د. المخزون (IAS 2):</p>
                <p className="text-slate-600 leading-relaxed">
                  يقوم المخزون بالتكلفة أو صافي القيمة القابلة للتحقق أيهما أقل، وتحدد التكلفة باستخدام طريقة المتوسط المرجح متضمنة كافة تكاليف الشراء والتحويل.
                </p>
              </div>
            </div>
          </div>

          {/* إيضاح 3: جدول حركة الأصول الثابتة */}
          <div className="space-y-3">
            <h4 className="text-base font-black text-slate-900 flex items-center gap-2">
              <span className="bg-slate-900 text-white w-6 h-6 rounded-full inline-flex items-center justify-center text-xs">3</span>
              الأصول الثابتة ومجمع الإهلاك (Fixed Assets Movement Schedule)
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-800 text-white font-bold">
                    <th className="p-2.5">اسم الأصل / الحساب</th>
                    <th className="p-2.5 text-center w-24">كود الحساب</th>
                    <th className="p-2.5 text-left w-36">الرصيد الدفتري ({reportYear})</th>
                    <th className="p-2.5 text-left w-36">السنة السابقة ({priorYear})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {dbAssets.length > 0 ? (
                    dbAssets.map((asset) => {
                      const cost = Number(asset.purchase_cost || asset.purchaseCost || 0);
                      const dep = Number(asset.accumulated_depreciation || asset.total_depreciation || asset.totalDepreciation || 0);
                      const nbv = cost - dep;
                      return (
                        <tr key={String(asset.id || asset.name)}>
                          <td className="p-2 font-medium">{String(asset.name || '')}</td>
                          <td className="p-2 text-center font-mono text-slate-500">-</td>
                          <td className="p-2 text-left font-mono font-bold bg-slate-50">{formatMoney(nbv)}</td>
                          <td className="p-2 text-left font-mono text-slate-500">0.00</td>
                        </tr>
                      );
                    })
                  ) : financialStatements.bs.nonCurrentAssets.length > 0 ? (
                    financialStatements.bs.nonCurrentAssets.map(a => (
                      <tr key={a.id}>
                        <td className="p-2 font-medium">{a.name}</td>
                        <td className="p-2 text-center font-mono text-slate-500">{a.code}</td>
                        <td className={`p-2 text-left font-mono font-bold ${a.currentYear < 0 ? 'text-red-600' : 'text-slate-800'}`}>
                          {a.currentYear < 0 ? `(${formatMoney(Math.abs(a.currentYear))})` : formatMoney(a.currentYear)}
                        </td>
                        <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={4} className="p-4 text-center text-slate-400">لا توجد حسابات أصول غير متداولة مسجلة</td>
                    </tr>
                  )}
                  <tr className="bg-indigo-50 font-black text-indigo-900">
                    <td className="p-2.5" colSpan={2}>الإجمالي المطابق للمركز المالي</td>
                    <td className="p-2.5 text-left font-mono font-black">{formatMoney(financialStatements.bs.totalNonCurrentAssets.current)}</td>
                    <td className="p-2.5 text-left font-mono text-slate-500">{formatMoney(financialStatements.bs.totalNonCurrentAssets.prior)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* إيضاح 4 و 5: النقدية والعملاء */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <span className="bg-slate-900 text-white w-5 h-5 rounded-full inline-flex items-center justify-center text-xs">4</span>
                النقدية وما في حكمها (Cash & Cash Equivalents)
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs border border-slate-200">
                  <thead className="bg-slate-100 font-bold">
                    <tr>
                      <th className="p-2">الحساب</th>
                      <th className="p-2 text-left">{reportYear}</th>
                      <th className="p-2 text-left">{priorYear}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {financialStatements.notesData.cashAccounts.map(a => (
                      <tr key={a.id}>
                        <td className="p-2">{a.name} ({a.code})</td>
                        <td className={`p-2 text-left font-mono font-bold ${a.currentYear < 0 ? 'text-red-600' : 'text-slate-800'}`}>
                          {a.currentYear < 0 ? `(${formatMoney(Math.abs(a.currentYear))})` : formatMoney(a.currentYear)}
                        </td>
                        <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                      </tr>
                    ))}
                    <tr className="bg-slate-100 font-black">
                      <td className="p-2">الإجمالي</td>
                      <td className="p-2 text-left font-mono">{formatMoney(financialStatements.cashFlow.totalCashEnding.current)}</td>
                      <td className="p-2 text-left font-mono">{formatMoney(financialStatements.cashFlow.totalCashEnding.prior)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-2">
              <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <span className="bg-slate-900 text-white w-5 h-5 rounded-full inline-flex items-center justify-center text-xs">5</span>
                العملاء وأوراق القبض (Trade Receivables)
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs border border-slate-200">
                  <thead className="bg-slate-100 font-bold">
                    <tr>
                      <th className="p-2">الحساب</th>
                      <th className="p-2 text-left">{reportYear}</th>
                      <th className="p-2 text-left">{priorYear}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {financialStatements.notesData.receivableAccounts.map(a => (
                      <tr key={a.id}>
                        <td className="p-2">{a.name} ({a.code})</td>
                        <td className="p-2 text-left font-mono font-bold">{formatMoney(a.currentYear)}</td>
                        <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                      </tr>
                    ))}
                    <tr className="bg-slate-100 font-black">
                      <td className="p-2">صافي العملاء</td>
                      <td className="p-2 text-left font-mono">{formatMoney(financialStatements.notesData.receivableAccounts.reduce((s, a) => s + a.currentYear, 0))}</td>
                      <td className="p-2 text-left font-mono">{formatMoney(financialStatements.notesData.receivableAccounts.reduce((s, a) => s + a.priorYear, 0))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* إيضاح 6 و 7: المخزون والموردين */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <span className="bg-slate-900 text-white w-5 h-5 rounded-full inline-flex items-center justify-center text-xs">6</span>
                المخزون السلعي (Inventories)
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs border border-slate-200">
                  <thead className="bg-slate-100 font-bold">
                    <tr>
                      <th className="p-2">التصنيف</th>
                      <th className="p-2 text-left">{reportYear}</th>
                      <th className="p-2 text-left">{priorYear}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {financialStatements.notesData.inventoryAccounts.map(a => (
                      <tr key={a.id}>
                        <td className="p-2">{a.name} ({a.code})</td>
                        <td className={`p-2 text-left font-mono font-bold ${a.currentYear < 0 ? 'text-red-600' : 'text-slate-800'}`}>
                          {a.currentYear < 0 ? `(${formatMoney(Math.abs(a.currentYear))})` : formatMoney(a.currentYear)}
                        </td>
                        <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                      </tr>
                    ))}
                    <tr className="bg-slate-100 font-black">
                      <td className="p-2">إجمالي المخزون</td>
                      <td className="p-2 text-left font-mono">{formatMoney(financialStatements.notesData.inventoryAccounts.reduce((s, a) => s + a.currentYear, 0))}</td>
                      <td className="p-2 text-left font-mono">{formatMoney(financialStatements.notesData.inventoryAccounts.reduce((s, a) => s + a.priorYear, 0))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-2">
              <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <span className="bg-slate-900 text-white w-5 h-5 rounded-full inline-flex items-center justify-center text-xs">7</span>
                الموردون والدائنون التجاريون (Trade Payables)
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs border border-slate-200">
                  <thead className="bg-slate-100 font-bold">
                    <tr>
                      <th className="p-2">الحساب</th>
                      <th className="p-2 text-left">{reportYear}</th>
                      <th className="p-2 text-left">{priorYear}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {financialStatements.notesData.payableAccounts.map(a => (
                      <tr key={a.id}>
                        <td className="p-2">{a.name} ({a.code})</td>
                        <td className="p-2 text-left font-mono font-bold text-red-600">({formatMoney(Math.abs(a.currentYear))})</td>
                        <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                      </tr>
                    ))}
                    <tr className="bg-slate-100 font-black">
                      <td className="p-2">إجمالي الموردين</td>
                      <td className="p-2 text-left font-mono text-red-600">({formatMoney(financialStatements.notesData.payableAccounts.reduce((s, a) => s + a.currentYear, 0))})</td>
                      <td className="p-2 text-left font-mono">{formatMoney(financialStatements.notesData.payableAccounts.reduce((s, a) => s + a.priorYear, 0))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* إيضاح 8: تفاصيل حقوق الملكية والوسيط */}
          <div className="space-y-3 pt-4 border-t border-slate-200">
            <h4 className="text-base font-black text-slate-900 flex items-center gap-2">
              <span className="bg-slate-900 text-white w-6 h-6 rounded-full inline-flex items-center justify-center text-xs">8</span>
              تفاصيل حقوق الملكية والوسيط الافتتاحي (Equity & Suspense Details)
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs border border-slate-200">
                <thead className="bg-slate-800 text-white font-bold">
                  <tr>
                    <th className="p-2.5">بند حقوق الملكية</th>
                    <th className="p-2.5 text-center w-24">كود الحساب</th>
                    <th className="p-2.5 text-left w-36">رصيد {reportYear}</th>
                    <th className="p-2.5 text-left w-36">رصيد {priorYear}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {financialStatements.notesData.capitalAccounts.map(a => (
                    <tr key={a.id}>
                      <td className="p-2 font-medium">{a.name}</td>
                      <td className="p-2 text-center font-mono text-slate-500">{a.code}</td>
                      <td className="p-2 text-left font-mono font-bold">{formatMoney(a.currentYear)}</td>
                      <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                    </tr>
                  ))}
                  {financialStatements.notesData.reserveAccounts.map(a => (
                    <tr key={a.id}>
                      <td className="p-2 font-medium">{a.name}</td>
                      <td className="p-2 text-center font-mono text-slate-500">{a.code}</td>
                      <td className="p-2 text-left font-mono font-bold">{formatMoney(a.currentYear)}</td>
                      <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                    </tr>
                  ))}
                  {financialStatements.notesData.retainedEarningsAccounts.map(a => (
                    <tr key={a.id}>
                      <td className="p-2 font-medium">{a.name}</td>
                      <td className="p-2 text-center font-mono text-slate-500">{a.code}</td>
                      <td className="p-2 text-left font-mono font-bold">{formatMoney(a.currentYear)}</td>
                      <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                    </tr>
                  ))}
                  {financialStatements.notesData.relatedPartyAccounts.map(a => (
                    <tr key={a.id}>
                      <td className="p-2 font-medium">{a.name}</td>
                      <td className="p-2 text-center font-mono text-slate-500">{a.code}</td>
                      <td className="p-2 text-left font-mono font-bold">{formatMoney(a.currentYear)}</td>
                      <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                    </tr>
                  ))}
                  {financialStatements.notesData.openingOrSuspenseAccounts.map(a => (
                    <tr key={a.id} className="bg-amber-50/50">
                      <td className="p-2 font-medium text-amber-900">{a.name} (حساب وسيط تسوية)</td>
                      <td className="p-2 text-center font-mono text-amber-700">{a.code}</td>
                      <td className="p-2 text-left font-mono font-bold text-amber-900">{formatMoney(a.currentYear)}</td>
                      <td className="p-2 text-left font-mono text-slate-500">{formatMoney(a.priorYear)}</td>
                    </tr>
                  ))}
                  <tr className="bg-emerald-50 font-bold text-emerald-950">
                    <td className="p-2.5" colSpan={2}>يضاف: صافي ربح العام الحالي (من قائمة الدخل)</td>
                    <td className="p-2.5 text-left font-mono font-bold text-emerald-700">{formatMoney(financialStatements.pnl.netIncome.current)}</td>
                    <td className="p-2.5 text-left font-mono text-slate-500">{formatMoney(financialStatements.pnl.netIncome.prior)}</td>
                  </tr>
                  <tr className="bg-indigo-900 text-white font-black text-sm">
                    <td className="p-3" colSpan={2}>إجمالي حقوق الملكية المطابق للمركز المالي</td>
                    <td className="p-3 text-left font-mono font-black">{formatMoney(financialStatements.bs.totalEquity.current)}</td>
                    <td className="p-3 text-left font-mono">{formatMoney(financialStatements.bs.totalEquity.prior)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 7. تقرير الإدارة وتوقيعات المراجعة */}
      {(activeTab === 'ALL' || activeTab === 'AUDIT') && (
        <div className="page-break-before space-y-6 pt-6 border-t-2 border-slate-900">
          <h3 className="text-xl sm:text-2xl font-black text-slate-900">
            تقرير مراقب الحسابات المستقل واعتماد مجلس الإدارة
          </h3>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed bg-slate-50 p-4 rounded-2xl border border-slate-200">
            إلى السادة مساهمي المنشأة: لقد قمنا بمراجعة القوائم المالية المرفقة المكونة من قائمة المركز المالي كما في 31 ديسمبر {reportYear}، وقائمة الأرباح أو الخسائر والدخل الشامل، وقائمة التغير في حقوق الملكية، وقائمة التدفقات النقدية للسنة المنتهية في ذلك التاريخ، وملخص لأهم السياسات المحاسبية وغيرها من الإيضاحات التفسيرية. وفي رأينا، فإن القوائم المالية تعبر بعدالة ووضوح، من كافة النواحي الجوهرية، عن المركز المالي للمنشأة وأدائها المالي وتدفقاتها النقدية وفقاً لمعايير التقارير المالية الدولية (IFRS).
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-8">
            <div className="border border-slate-200 p-5 rounded-2xl text-center space-y-3">
              <p className="font-bold text-slate-800 text-sm">المدير المالي (CFO)</p>
              <p className="text-xs text-slate-500">تم الفحص والمطابقة</p>
              <div className="pt-8">
                <div className="w-36 h-0.5 bg-slate-300 mx-auto"></div>
                <p className="text-xs text-slate-400 mt-2">التوقيع والتاريخ</p>
              </div>
            </div>

            <div className="border border-slate-200 p-5 rounded-2xl text-center space-y-3">
              <p className="font-bold text-slate-800 text-sm">العضو المنتدب ورئيس مجلس الإدارة</p>
              <p className="text-xs text-slate-500">معتمد للعرض على الجمعية العامة</p>
              <div className="pt-8">
                <div className="w-36 h-0.5 bg-slate-300 mx-auto"></div>
                <p className="text-xs text-slate-400 mt-2">التوقيع والختم</p>
              </div>
            </div>

            <div className="border border-slate-200 p-5 rounded-2xl text-center space-y-3">
              <p className="font-bold text-slate-800 text-sm">مراقب الحسابات (محاسب قانوني مقيد)</p>
              <p className="text-xs text-emerald-600 font-bold flex items-center justify-center gap-1">
                <FileCheck size={14} /> رأي نظيف وغير متحفظ
              </p>
              <div className="pt-8">
                <div className="w-36 h-0.5 bg-slate-300 mx-auto"></div>
                <p className="text-xs text-slate-400 mt-2">رقم القيد والتوقيع</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
