import { logger } from '../../../utils/logger';
import React, { useCallback, useEffect, useState, useRef } from 'react';
import { supabase } from '../../../supabaseClient';
import { useAccounting } from '../../../context/AccountingContext';
import { useToast } from '../../../context/ToastContext';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, 
  PieChart, Pie, Cell, LineChart, Line 
} from 'recharts';
import { 
  Factory, Activity, AlertOctagon, ClipboardCheck, CheckCircle2, RefreshCcw, Trash2,
  TrendingUp, Package, Users, Clock, Loader2, ArrowRight, List, CheckCircle, X, type LucideIcon
} from 'lucide-react';

const ManufacturingDashboard = () => {
  const { organization, finalizeProductionOrder } = useAccounting();
  const { showToast } = useToast();
  const orgId = organization?.id;
  const [orders, setOrders] = useState<Array<Record<string, any>>>([]);
  const [finishingId, setFinishingId] = useState<string | null>(null);
  const [stats, setStats] = useState({
    activeOrders: 0,
    avgEfficiency: 0,
    highVarianceCount: 0,
    pendingQC: 0
  });
  const [efficiencyData, setEfficiencyData] = useState<Array<{ work_center_name: string; efficiency_percentage: number }>>([]);
  const [qcSummary, setQcSummary] = useState<{ pass: number; fail: number; rework: number }>({
    pass: 0,
    fail: 0,
    rework: 0,
  });
  const [loading, setLoading] = useState(true);
  const [actionModal, setActionModal] = useState<{
    orderId: string;
    orderNumber: string;
    status: 'rework' | 'rejected';
    notes: string;
  } | null>(null);
  const isFinalizingRef = useRef(false);

  const COLORS = ['#10b981', '#ef4444', '#f59e0b', '#3b82f6'];

  const fetchDashboardData = useCallback(async () => {
      if (!orgId) return;

      const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

      const fetchHighVarianceAlerts = async () => {
        const res = await supabase
          .from('v_mfg_bom_variance')
          .select('variance_percentage')
          .gt('variance_percentage', 10)
          .eq('organization_id', orgId)
          .gte('created_at', thirtyDaysAgoIso);
        if (res.error && (res.error as { code?: string }).code === '42703') {
          return supabase
            .from('v_mfg_bom_variance')
            .select('variance_percentage')
            .gt('variance_percentage', 10)
            .eq('organization_id', orgId);
        }
        return res;
      };

      const [
        activeCountRes,
        effDataRes,
        ordersRes,
        varianceCountRes,
        pendingQcCountRes,
        qcInspectionsRes,
      ] = await Promise.all([
        supabase
          .from('mfg_production_orders')
          .select('*', { count: 'exact', head: true })
          .eq('status', 'in_progress')
          .eq('organization_id', orgId),
        supabase
          .from('v_mfg_work_center_efficiency')
          .select('*')
          .eq('organization_id', orgId),
        supabase
          .from('v_mfg_dashboard')
          .select('*')
          .eq('organization_id', orgId)
          .neq('status', 'completed')
          .order('created_at', { ascending: false }),
        fetchHighVarianceAlerts(),
        supabase
          .from('mfg_order_progress')
          .select('*', { count: 'exact', head: true })
          .eq('status', 'completed')
          .is('qc_verified', null)
          .eq('organization_id', orgId),
        supabase
          .from('mfg_qc_inspections')
          .select('status')
          .eq('organization_id', orgId),
      ]);

      if (ordersRes.error) {
        logger.error("خطأ في جلب بيانات الأوامر:", ordersRes.error.message, ordersRes.error.details);
        showToast('فشل تحميل قائمة أوامر الإنتاج: ' + ordersRes.error.message, 'error');
      }

      const effData = (effDataRes.data || []) as Array<{ work_center_name: string; efficiency_percentage: number }>;
      const avgEff = effData.length
        ? Math.round(effData.reduce((acc, curr) => acc + Number(curr.efficiency_percentage || 0), 0) / effData.length)
        : 0;

      const qcCounts = { pass: 0, fail: 0, rework: 0 };
      for (const row of (qcInspectionsRes.data || []) as Array<{ status?: string | null }>) {
        if (row.status === 'pass') qcCounts.pass += 1;
        else if (row.status === 'fail') qcCounts.fail += 1;
        else if (row.status === 'rework') qcCounts.rework += 1;
      }

      if (varianceCountRes.error) {
        logger.warn('تعذر تحميل إحصائيات انحراف المواد:', varianceCountRes.error.message);
      }

      setStats({
        activeOrders: activeCountRes.count || 0,
        avgEfficiency: avgEff,
        highVarianceCount: varianceCountRes.error ? 0 : (varianceCountRes.data || []).length,
        pendingQC: pendingQcCountRes.count || 0,
      });
      setEfficiencyData(effData);
      setQcSummary(qcCounts);
      setOrders(ordersRes.data || []);
      setLoading(false);
    }, [orgId, showToast]);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  // دالة الإغلاق الذكية الجديدة
  const executeFinalizeOrder = async (id: string, status: 'completed' | 'rework' | 'rejected', notes: string) => {
    if (isFinalizingRef.current) return;

    isFinalizingRef.current = true;
    setFinishingId(id);
    try {
      const { error } = await supabase.rpc('mfg_finalize_order', {
        p_order_id: id,
        p_final_status: status,
        p_qc_notes: notes,
        p_skip_recalc: false,
      });

      if (error) throw error;

      showToast(
        status === 'completed' ? 'تم إغلاق الأمر وترحيله للمخزن التام' :
        status === 'rework' ? 'تمت إعادة الأمر لخط الإنتاج للإصلاح' :
        'تم إغلاق الأمر وترحيل التكلفة كخسارة هالك',
        'success'
      );

      setActionModal(null);
      if (status === 'rework') {
        await fetchDashboardData();
      } else {
        setOrders(prev => prev.filter(o => o.order_id !== id));
      }
    } catch (error: unknown) {
      const errObj = error as { message?: string; details?: string; hint?: string } | null;
      const errMsg =
        error instanceof Error
          ? error.message
          : errObj?.message || errObj?.details || 'حدث خطأ أثناء إغلاق الأمر';
      showToast(errMsg, 'error');
    } finally {
      isFinalizingRef.current = false;
      setFinishingId(null);
    }
  };

  const handleFinalizeOrder = (order: Record<string, any>, status: 'completed' | 'rework' | 'rejected') => {
    if (status === 'completed') {
      executeFinalizeOrder(order.order_id, 'completed', 'مطابق للمواصفات');
      return;
    }
    setActionModal({
      orderId: order.order_id,
      orderNumber: order.order_number || '',
      status,
      notes: '',
    });
  };

  const StatCard = ({ title, value, icon: Icon, color, suffix = "" }: { title: string; value: number; icon: LucideIcon; color: string; suffix?: string }) => (
    <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100 flex items-center justify-between">
      <div>
        <p className="text-sm font-medium text-gray-500 mb-1">{title}</p>
        <h3 className="text-2xl font-bold text-gray-900">{value}{suffix}</h3>
      </div>
      <div className={`p-3 rounded-xl ${color}`}>
        <Icon className="text-white" size={24} />
      </div>
    </div>
  );

  if (loading) return <div className="p-10 text-center animate-pulse">جاري بناء لوحة القيادة...</div>;

  const totalQc = qcSummary.pass + qcSummary.fail + qcSummary.rework;
  const qcChartData = [
    { name: 'مقبول', value: qcSummary.pass, color: COLORS[0] },
    { name: 'مرفوض', value: qcSummary.fail, color: COLORS[1] },
    { name: 'تحتاج معالجة', value: qcSummary.rework, color: COLORS[2] },
  ].filter(item => item.value > 0);

  return (
    <div className="p-6 space-y-6 bg-gray-50 min-h-screen" dir="rtl">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <Activity className="text-blue-600" />
          لوحة المؤشرات الصناعية الموحدة
        </h1>
        <div className="flex items-center gap-2">
          <a
            href="#/mfg/gantt-schedule"
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-bold text-xs shadow-md shadow-indigo-600/20 transition-all flex items-center gap-1.5"
          >
            <Factory size={14} />
            مخطط جانت للجدولة (Gantt)
          </a>
          <div className="text-xs text-gray-500 bg-white px-3 py-2 rounded-xl border border-gray-200">
            تحديث: {new Date().toLocaleTimeString('ar-EG')}
          </div>
        </div>
      </div>

      {/* Cards Row */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <StatCard title="أوامر نشطة" value={stats.activeOrders} icon={Factory} color="bg-blue-500" />
        <StatCard title="متوسط الكفاءة" value={stats.avgEfficiency} suffix="%" icon={TrendingUp} color="bg-emerald-500" />
        <StatCard title="انحرافات حرجة" value={stats.highVarianceCount} icon={AlertOctagon} color="bg-red-500" />
        <StatCard title="بانتظار الجودة" value={stats.pendingQC} icon={ClipboardCheck} color="bg-purple-500" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart: Work Center Efficiency */}
        <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100">
          <h2 className="text-lg font-bold mb-6 text-gray-800">أداء مراكز العمل</h2>
          <div className="h-80">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={efficiencyData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="work_center_name" tick={{fontSize: 12}} />
                <YAxis unit="%" />
                <Tooltip />
                <Bar dataKey="efficiency_percentage" radius={[4, 4, 0, 0]} name="الكفاءة">
                  {efficiencyData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.efficiency_percentage < 70 ? '#ef4444' : '#3b82f6'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Chart: QC Performance */}
        <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100">
          <h2 className="text-lg font-bold mb-6 text-gray-800">معدلات نجاح الجودة</h2>
          {totalQc === 0 ? (
            <div className="h-80 flex flex-col items-center justify-center text-gray-400 text-sm">
              <ClipboardCheck size={40} className="mb-2 text-gray-300" />
              لا توجد فحوصات جودة مسجلة بعد
            </div>
          ) : (
            <div className="h-80">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={qcChartData}
                    innerRadius={60}
                    outerRadius={100}
                    paddingAngle={5}
                    dataKey="value"
                  >
                    {qcChartData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
              <div className="flex justify-center gap-4 text-xs font-medium">
                <div className="flex items-center gap-1"><div className="w-3 h-3 bg-emerald-500 rounded" /> مقبول ({qcSummary.pass})</div>
                <div className="flex items-center gap-1"><div className="w-3 h-3 bg-red-500 rounded" /> مرفوض ({qcSummary.fail})</div>
                <div className="flex items-center gap-1"><div className="w-3 h-3 bg-amber-500 rounded" /> معالجة ({qcSummary.rework})</div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* جدول إدارة الأوامر والترحيل المحاسبي */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="p-4 border-b bg-gray-50 flex justify-between items-center">
          <h2 className="font-bold text-gray-800 flex items-center gap-2">
            <Package size={20} className="text-blue-600" /> متابعة وإغلاق أوامر الإنتاج
          </h2>
        </div>
        <table className="w-full text-right text-sm">
          <thead>
            <tr className="bg-gray-50 text-gray-400 font-bold border-b">
              <th className="p-4">رقم الأمر</th>
              <th className="p-4">المنتج</th>
              <th className="p-4 text-center">الكمية</th>
              <th className="p-4 text-center">الإنجاز</th>
              <th className="p-4 text-center">الحالة</th>
              <th className="p-4 text-center">الإجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {orders.map((order) => {
              const isMerged = order.order_number?.startsWith('MFG-MERGED-');
              const isAuto = order.order_number?.startsWith('MFG-AUTO-');
              const isSalesLinked = isMerged || isAuto;

              return (
              <tr key={order.order_id} className={`hover:bg-gray-50 transition-colors ${isSalesLinked ? 'bg-indigo-50/30' : ''}`}>
                <td className="p-4">
                  <div className="flex flex-col">
                    <span className="font-mono font-bold text-blue-600">{order.order_number}</span>
                    {isMerged && <span className="text-[9px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded mt-1 w-fit font-bold">دفعة مجمعة</span>}
                    {isAuto && <span className="text-[9px] bg-sky-100 text-sky-700 px-1.5 py-0.5 rounded mt-1 w-fit font-bold">طلب مبيعات</span>}
                  </div>
                </td>
                <td className="p-4">
                  <div className="font-bold text-slate-800">{order.product_name}</div>
                  {order.batch_number && <div className="text-[10px] text-slate-400 mt-0.5">المرجع: {order.batch_number}</div>}
                </td>
                <td className="p-4 text-center">{order.quantity_to_produce}</td>
                <td className="p-4 text-center">
                  <div className="w-24 bg-gray-100 h-2 rounded-full mx-auto overflow-hidden">
                    <div className="bg-emerald-500 h-full transition-all" style={{ width: `${order.completion_percentage}%` }} />
                  </div>
                  <span className="text-[10px] text-gray-400">{order.completion_percentage}%</span>
                </td>
                <td className="p-4 text-center">
                  <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${order.status === 'in_progress' ? 'bg-blue-50 text-blue-600' : 'bg-amber-50 text-amber-600'}`}>
                    {order.status === 'in_progress' ? 'قيد التنفيذ' : 'مسودة'}
                  </span>
                </td>
                <td className="p-4 text-center">
                  <div className="flex items-center justify-center gap-2">
                    {order.status === 'completed' && (
                      <button
                        onClick={() => {
                          window.location.hash = `#/mfg/genealogy?search=${order.order_number}`;
                        }}
                        className="flex items-center gap-1 bg-blue-50 text-blue-600 px-2 py-1 rounded-lg font-bold hover:bg-blue-100 transition-all border border-blue-100"
                        title="عرض الأرقام التسلسلية المنتجة"
                      >
                        <List size={14} /> تتبع السيريالات
                      </button>
                    )}
                    {order.can_finalize || order.status === 'in_progress' ? (
                      <div className="flex items-center gap-1">
                        {order.can_finalize || Number(order.total_steps || 0) === 0 ? (
                          <button
                            onClick={() => handleFinalizeOrder(order, 'completed')}
                            disabled={finishingId === order.order_id}
                            className="flex items-center gap-1 bg-emerald-600 text-white px-2 py-1 rounded text-[10px] font-bold hover:bg-emerald-700 disabled:opacity-50"
                            title="اعتماد نهائي"
                          >
                            {finishingId === order.order_id ? <Loader2 size={10} className="animate-spin" /> : <CheckCircle size={10} />} اعتماد
                          </button>
                        ) : (
                          <span
                            className="text-[10px] text-amber-700 font-bold bg-amber-50 border border-amber-200 px-2 py-1 rounded"
                            title="يجب إكمال جميع المراحل واعتمادها من مركز مراقبة الجودة أولاً"
                          >
                            بانتظار الجودة
                          </span>
                        )}
                        <button
                          onClick={() => handleFinalizeOrder(order, 'rework')}
                          disabled={finishingId === order.order_id}
                          className="flex items-center gap-1 bg-amber-500 text-white px-2 py-1 rounded text-[10px] font-bold hover:bg-amber-600 disabled:opacity-50"
                          title="إعادة للإنتاج"
                        >
                          <RefreshCcw size={10} /> إصلاح
                        </button>
                        <button
                          onClick={() => handleFinalizeOrder(order, 'rejected')}
                          disabled={finishingId === order.order_id}
                          className="flex items-center gap-1 bg-red-600 text-white px-2 py-1 rounded text-[10px] font-bold hover:bg-red-700 disabled:opacity-50"
                          title="إغلاق كهالك"
                        >
                          <Trash2 size={10} /> هالك
                        </button>
                      </div>
                    ) : (
                      <span className="text-[10px] text-amber-600 font-bold bg-amber-50 px-2 py-1 rounded animate-pulse">
                        بانتظار العمل/QC
                      </span>
                    )}
                  </div>
                </td>
              </tr>
            )})}
          </tbody>
        </table>
      </div>

      {actionModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className={`p-4 flex justify-between items-center border-b ${
              actionModal.status === 'rework' ? 'bg-amber-50 border-amber-100' : 'bg-red-50 border-red-100'
            }`}>
              <h3 className={`font-bold ${actionModal.status === 'rework' ? 'text-amber-800' : 'text-red-800'}`}>
                {actionModal.status === 'rework'
                  ? `إعادة تشغيل وإصلاح (${actionModal.orderNumber})`
                  : `إغلاق الأمر كهالك (${actionModal.orderNumber})`}
              </h3>
              <button type="button" onClick={() => setActionModal(null)} className="text-gray-400 hover:text-gray-600">
                <X size={20} />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!actionModal.notes.trim()) {
                  showToast('يرجى إدخال السبب أولاً', 'warning');
                  return;
                }
                executeFinalizeOrder(actionModal.orderId, actionModal.status, actionModal.notes.trim());
              }}
              className="p-5 space-y-4"
            >
              <div>
                <label htmlFor="dash-qc-notes" className="block text-sm font-bold text-gray-700 mb-1">
                  {actionModal.status === 'rework' ? 'سبب إعادة التشغيل / الإصلاح' : 'سبب الرفض والهالك'}
                </label>
                <textarea
                  id="dash-qc-notes"
                  required
                  value={actionModal.notes}
                  onChange={(e) => setActionModal({ ...actionModal, notes: e.target.value })}
                  className="w-full border border-gray-200 rounded-lg p-2.5 text-sm h-24 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  placeholder="أدخل الملاحظات..."
                />
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setActionModal(null)} className="flex-1 bg-slate-100 text-slate-700 py-2 rounded-lg font-bold">
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={Boolean(finishingId)}
                  className={`flex-1 text-white py-2 rounded-lg font-bold disabled:opacity-50 ${
                    actionModal.status === 'rework' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  تأكيد
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default ManufacturingDashboard;
