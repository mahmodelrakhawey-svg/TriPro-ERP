import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/supabaseClient';
import { useAccounting as useOrg } from '@/context/AccountingContext';
import { useToast } from '@/context/ToastContext';
import { ShieldCheck, XCircle, CheckCircle, Loader2, RefreshCcw, RefreshCw, X, AlertTriangle } from 'lucide-react';

interface CompletedTask {
  progress_id: string;
  order_number: string;
  product_name: string;
  operation_name: string;
  produced_qty: number;
}

interface InspectionModalState {
  task: CompletedTask;
  status: 'fail' | 'rework';
  defectType: string;
  notes: string;
}

const DEFECT_TYPES = [
  'عيب تصنيعي / تشغيل',
  'خامات غير مطابقة',
  'مقاسات / أبعاد / وزن',
  'جودة تغليف / مظهر',
  'أخرى',
];

const QualityControlManager = () => {
  const { organization, currentSelectedOrgId } = useOrg();
  const orgId = currentSelectedOrgId || organization?.id;
  const { showToast } = useToast();
  const [tasks, setTasks] = useState<CompletedTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [inspectionModal, setInspectionModal] = useState<InspectionModalState | null>(null);

  const fetchCompletedTasks = useCallback(async () => {
    if (!orgId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      // جلب المهام التي اكتملت لأوامر نشطة ولم يتم فحص جودتها بعد
      const { data, error } = await supabase
        .from('mfg_order_progress')
        .select(`
          id,
          produced_qty,
          mfg_production_orders(order_number, status, products(name)),
          mfg_routing_steps(operation_name)
        `)
        .eq('status', 'completed')
        .is('qc_verified', null)
        .eq('organization_id', orgId);

      if (error) {
        showToast('خطأ في جلب بيانات الجودة: ' + error.message, 'error');
      } else {
        const formatted = (data || [])
          .filter((d: Record<string, any>) => {
            const po = d.mfg_production_orders;
            return po && d.mfg_routing_steps && po.status !== 'cancelled' && po.status !== 'completed';
          })
          .map((d: Record<string, any>) => ({
            progress_id: d.id,
            order_number: d.mfg_production_orders?.order_number || 'N/A',
            product_name: d.mfg_production_orders?.products?.name || 'منتج غير معروف',
            operation_name: d.mfg_routing_steps?.operation_name || 'مرحلة غير محددة',
            produced_qty: Number(d.produced_qty || 0),
          }));
        setTasks(formatted);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'تعذر تحميل بيانات الجودة';
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [orgId, showToast]);

  useEffect(() => {
    fetchCompletedTasks();
  }, [fetchCompletedTasks]);

  const submitInspection = async (
    progressId: string,
    status: 'pass' | 'fail' | 'rework',
    notes: string,
    defectType: string | null = null
  ) => {
    if (submittingId) return;
    setSubmittingId(progressId);
    try {
      const { error } = await supabase.rpc('mfg_record_qc_inspection', {
        p_progress_id: progressId,
        p_status: status,
        p_notes: notes,
        p_defect_type: defectType,
      });

      if (error) {
        showToast(error.message, 'error');
        return;
      }

      if (status === 'pass') {
        showToast('تم اعتماد الجودة للمرحلة بنجاح ✅', 'success');
      } else if (status === 'rework') {
        showToast('تمت إعادة المرحلة إلى أرضية المصنع للإصلاح بنجاح 🔄', 'info');
      } else {
        showToast('تم تسجيل رفض الجودة للمرحلة ❌', 'warning');
      }

      setInspectionModal(null);
      await fetchCompletedTasks();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'حدث خطأ أثناء تسجيل نتيجة الفحص';
      showToast(msg, 'error');
    } finally {
      setSubmittingId(null);
    }
  };

  const handleActionClick = (task: CompletedTask, status: 'pass' | 'fail' | 'rework') => {
    if (status === 'pass') {
      submitInspection(task.progress_id, 'pass', 'مطابق للمواصفات', null);
      return;
    }
    setInspectionModal({
      task,
      status,
      defectType: DEFECT_TYPES[0],
      notes: '',
    });
  };

  const handleModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectionModal) return;
    const trimmedNotes = inspectionModal.notes.trim();
    if (!trimmedNotes) {
      showToast('يرجى إدخال ملاحظات أو سبب الفحص أولاً.', 'warning');
      return;
    }
    await submitInspection(
      inspectionModal.task.progress_id,
      inspectionModal.status,
      trimmedNotes,
      inspectionModal.defectType || null
    );
  };

  return (
    <div className="p-6 bg-gray-50 min-h-screen" dir="rtl">
      <div className="max-w-4xl mx-auto">
        <div className="mb-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
              <ShieldCheck className="text-emerald-600" size={32} />
              مركز مراقبة الجودة (Quality Control)
            </h1>
            <p className="text-gray-500">مراجعة واعتماد المخرجات الصناعية قبل التخزين النهائي</p>
          </div>
          <button
            type="button"
            onClick={fetchCompletedTasks}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-200 rounded-xl text-sm font-bold text-gray-700 hover:bg-gray-100 transition-colors self-start sm:self-auto"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            تحديث القائمة
          </button>
        </div>

        {loading ? (
          <div className="text-center py-20"><Loader2 className="animate-spin mx-auto text-emerald-600" size={40} /></div>
        ) : tasks.length === 0 ? (
          <div className="bg-white p-12 text-center rounded-2xl border-2 border-dashed border-gray-200">
            <CheckCircle className="mx-auto text-gray-300 mb-4" size={48} />
            <p className="text-gray-500 font-medium">لا توجد دفعات بانتظار فحص الجودة حالياً</p>
          </div>
        ) : (
          <div className="grid gap-4">
            {tasks.map((task) => {
              const isBusy = submittingId === task.progress_id;
              return (
                <div key={task.progress_id} className="bg-white p-5 rounded-xl shadow-sm border border-gray-200 flex flex-col md:flex-row justify-between items-center gap-4">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-xs font-mono bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded italic">#{task.order_number}</span>
                      <h3 className="font-bold text-gray-900">{task.product_name}</h3>
                    </div>
                    <p className="text-sm text-gray-500">{task.operation_name} • الكمية: {task.produced_qty}</p>
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      disabled={Boolean(submittingId)}
                      onClick={() => handleActionClick(task, 'fail')}
                      className="flex items-center gap-2 px-3 py-2 text-red-600 hover:bg-red-50 rounded-lg font-bold text-sm disabled:opacity-50"
                    >
                      <XCircle size={20} />
                      رفض
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(submittingId)}
                      onClick={() => handleActionClick(task, 'rework')}
                      className="flex items-center gap-2 px-3 py-2 text-amber-600 hover:bg-amber-50 rounded-lg font-bold text-sm disabled:opacity-50"
                    >
                      <RefreshCcw size={18} />
                      إصلاح
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(submittingId)}
                      onClick={() => handleActionClick(task, 'pass')}
                      className="flex items-center gap-2 bg-emerald-600 text-white px-5 py-2 rounded-lg font-bold hover:bg-emerald-700 transition-shadow disabled:opacity-50"
                    >
                      {isBusy ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle size={20} />}
                      اعتماد الجودة
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* نافذة ملاحظات الرفض أو الإصلاح (بديل آمن لـ window.prompt في الويب وسطح المكتب) */}
      {inspectionModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
            <div className={`p-4 flex justify-between items-center border-b ${
              inspectionModal.status === 'rework' ? 'bg-amber-50 border-amber-100' : 'bg-red-50 border-red-100'
            }`}>
              <h2 className={`font-bold flex items-center gap-2 ${
                inspectionModal.status === 'rework' ? 'text-amber-800' : 'text-red-800'
              }`}>
                {inspectionModal.status === 'rework' ? <RefreshCcw size={20} /> : <AlertTriangle size={20} />}
                {inspectionModal.status === 'rework' ? 'إرجاع المرحلة للإصلاح (Rework)' : 'تسجيل رفض الجودة (Fail)'}
              </h2>
              <button
                type="button"
                onClick={() => setInspectionModal(null)}
                aria-label="إغلاق نافذة الفحص"
                className="text-gray-400 hover:text-gray-600"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleModalSubmit} className="p-6 space-y-4">
              <div className="bg-slate-50 p-3 rounded-lg border border-slate-200 text-xs space-y-1">
                <p><span className="font-bold text-slate-600">رقم الأمر:</span> <span className="font-mono">{inspectionModal.task.order_number}</span></p>
                <p><span className="font-bold text-slate-600">المنتج:</span> {inspectionModal.task.product_name}</p>
                <p><span className="font-bold text-slate-600">المرحلة:</span> {inspectionModal.task.operation_name}</p>
              </div>

              <div>
                <label htmlFor="qc-defect-type" className="block text-sm font-bold text-gray-700 mb-1">تصنيف الملاحظة / العيب</label>
                <select
                  id="qc-defect-type"
                  value={inspectionModal.defectType}
                  onChange={(e) => setInspectionModal({ ...inspectionModal, defectType: e.target.value })}
                  className="w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                >
                  {DEFECT_TYPES.map((dt) => (
                    <option key={dt} value={dt}>{dt}</option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="qc-notes" className="block text-sm font-bold text-gray-700 mb-1">
                  ملاحظات الجودة <span className="text-red-500">*</span>
                </label>
                <textarea
                  id="qc-notes"
                  required
                  value={inspectionModal.notes}
                  onChange={(e) => setInspectionModal({ ...inspectionModal, notes: e.target.value })}
                  placeholder={inspectionModal.status === 'rework' ? 'اذكر المطلوب إصلاحه قبل إعادتها لأرضية المصنع...' : 'اذكر سبب الرفض...'}
                  className="w-full border border-gray-200 rounded-lg p-2.5 text-sm h-24 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setInspectionModal(null)}
                  className="flex-1 bg-slate-100 text-slate-700 py-2.5 rounded-lg font-bold hover:bg-slate-200"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={Boolean(submittingId)}
                  className={`flex-1 text-white py-2.5 rounded-lg font-bold disabled:opacity-50 ${
                    inspectionModal.status === 'rework' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  {submittingId ? 'جاري الحفظ...' : inspectionModal.status === 'rework' ? 'إرجاع للإصلاح' : 'تأكيد الرفض'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default QualityControlManager;
