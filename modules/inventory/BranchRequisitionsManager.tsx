import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CheckSquare,
  ClipboardList,
  Factory,
  Filter,
  Loader2,
  Package,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Send,
  Square,
  Trash2,
  Truck,
  X,
  Eye,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import ProductSearchSelect from '../../components/ProductSearchSelect';
import { Product, Warehouse } from '../../types';
import { getLocalDateString } from '../../utils/formatters';
import { escapeHtml } from '../../utils/htmlSanitizer';
import { printHtmlDocument } from '../../utils/printHtml';
import { getActiveOrgIdSync, resolveActiveOrgId } from '../../services/tenantContext';
import BranchRequisitionService, {
  BranchRequisition,
  BranchRequisitionPriority,
  BranchRequisitionStatus,
  buildTransferPrefillFromRequisition,
  getRequisitionStatusMeta,
  mergeRequisitionsIntoProductionRows,
} from './services/branchRequisitionService';

interface DraftRequisitionLine {
  lineKey: string;
  product_id: string;
  product_name: string;
  unit: string;
  requested_qty: number;
  notes: string;
}

const createLineKey = () => `req-line-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

export const BranchRequisitionsManager: React.FC = () => {
  const navigate = useNavigate();
  const { warehouses = [], products = [], currentSelectedOrgId, organization } = useAccounting();
  const { currentUser, can } = useAuth();
  const { showToast } = useToast();

  const typedWarehouses = (warehouses || []) as Warehouse[];
  const typedProducts = (products || []) as Product[];

  const activeOrgId =
    getActiveOrgIdSync(currentSelectedOrgId || organization?.id || currentUser?.organization_id) ||
    currentSelectedOrgId ||
    organization?.id ||
    currentUser?.organization_id ||
    '';

  const canSendToManufacturing =
    can('manufacturing', 'orders') ||
    ['admin', 'super_admin', 'manager', 'owner', 'demo'].includes(
      String(currentUser?.role || '').toLowerCase()
    );

  const canCreateTransfer =
    can('inventory', 'transfer') ||
    ['admin', 'super_admin', 'manager', 'owner', 'demo', 'bakery_branch_supervisor'].includes(
      String(currentUser?.role || '').toLowerCase()
    );

  const [requisitions, setRequisitions] = useState<BranchRequisition[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create Modal State
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [branchWarehouseId, setBranchWarehouseId] = useState('');
  const [factoryWarehouseId, setFactoryWarehouseId] = useState('');
  const [neededByDate, setNeededByDate] = useState(() => getLocalDateString());
  const [priority, setPriority] = useState<BranchRequisitionPriority>('normal');
  const [headerNotes, setHeaderNotes] = useState('');
  const [draftLines, setDraftLines] = useState<DraftRequisitionLine[]>([]);
  const [pickerProductId, setPickerProductId] = useState('');

  // Details & Cancel Confirm Modal State
  const [viewRequisition, setViewRequisition] = useState<BranchRequisition | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    message: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const warehouseNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of typedWarehouses) {
      if (w?.id) map.set(w.id, w.name);
    }
    return map;
  }, [typedWarehouses]);

  const defaultFactoryWarehouse = useMemo(() => {
    return (
      typedWarehouses.find((w) =>
        /مصنع|مركزي|رئيسي|انتاج|إنتاج|factory|central|main/i.test(w.name || '')
      ) || typedWarehouses[0]
    );
  }, [typedWarehouses]);

  const defaultBranchWarehouse = useMemo(() => {
    const factoryId = defaultFactoryWarehouse?.id;
    return (
      typedWarehouses.find((w) => w.id !== factoryId) ||
      typedWarehouses[0]
    );
  }, [typedWarehouses, defaultFactoryWarehouse]);

  // استبعاد المواد الخام من اختيار طلبية الفرع مع إبقاء المنتجات التامة والوسيطة والتجارية
  const orderableProducts = useMemo(() => {
    return typedProducts.filter((p) => {
      if (!p || p.is_active === false) return false;
      const pType = String(p.product_type || p.item_type || '').toUpperCase();
      const mType = String(p.mfg_type || '').toLowerCase();
      if (pType === 'RAW_MATERIAL' || mType === 'raw') return false;
      return true;
    });
  }, [typedProducts]);

  const loadRequisitions = useCallback(async () => {
    setLoading(true);
    try {
      const resolvedOrg =
        activeOrgId ||
        (await resolveActiveOrgId(currentSelectedOrgId || currentUser?.organization_id));
      if (!resolvedOrg) {
        setRequisitions([]);
        return;
      }
      const rows = await BranchRequisitionService.fetchRequisitions(resolvedOrg, {
        status: statusFilter,
        branchWarehouseId: branchFilter,
      });
      setRequisitions(rows);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تحميل طلبيات الفروع';
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [activeOrgId, currentSelectedOrgId, currentUser?.organization_id, statusFilter, branchFilter, showToast]);

  useEffect(() => {
    void loadRequisitions();
  }, [loadRequisitions]);

  const filteredRequisitions = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return requisitions;
    return requisitions.filter((r) => {
      const branchName = (warehouseNameById.get(r.branch_warehouse_id) || '').toLowerCase();
      const factoryName = (r.factory_warehouse_id ? warehouseNameById.get(r.factory_warehouse_id) || '' : '').toLowerCase();
      const itemNames = (r.items || []).map((it) => (it.products?.name || '').toLowerCase()).join(' ');
      return (
        r.requisition_number.toLowerCase().includes(q) ||
        branchName.includes(q) ||
        factoryName.includes(q) ||
        (r.requested_by_name || '').toLowerCase().includes(q) ||
        (r.notes || '').toLowerCase().includes(q) ||
        itemNames.includes(q)
      );
    });
  }, [requisitions, searchTerm, warehouseNameById]);

  const kpis = useMemo(() => {
    let submitted = 0;
    let inProduction = 0;
    let readyToShip = 0;
    let dispatched = 0;
    for (const r of requisitions) {
      if (r.status === 'submitted') submitted += 1;
      else if (r.status === 'in_production') inProduction += 1;
      else if (r.status === 'ready_to_ship') readyToShip += 1;
      else if (r.status === 'dispatched') dispatched += 1;
    }
    return { submitted, inProduction, readyToShip, dispatched };
  }, [requisitions]);

  const selectableSubmittedIds = useMemo(
    () =>
      filteredRequisitions
        .filter((r) => r.status === 'submitted')
        .map((r) => r.id),
    [filteredRequisitions]
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleSelectAllSubmitted = () => {
    if (selectableSubmittedIds.length === 0) return;
    const allSelected = selectableSubmittedIds.every((id) => selectedIds.includes(id));
    setSelectedIds(allSelected ? [] : selectableSubmittedIds);
  };

  const handleOpenCreateModal = () => {
    setBranchWarehouseId(defaultBranchWarehouse?.id || '');
    setFactoryWarehouseId(defaultFactoryWarehouse?.id || '');
    setNeededByDate(getLocalDateString());
    setPriority('normal');
    setHeaderNotes('');
    setDraftLines([]);
    setPickerProductId('');
    setIsCreateOpen(true);
  };

  const handleAddProductLine = (productId: string, product?: Product) => {
    if (!productId) return;
    const prod = product || orderableProducts.find((p) => p.id === productId);
    if (!prod) return;

    setDraftLines((prev) => {
      const existingIdx = prev.findIndex((line) => line.product_id === prod.id);
      if (existingIdx >= 0) {
        return prev.map((line, i) =>
          i === existingIdx
            ? { ...line, requested_qty: Number((line.requested_qty + 1).toFixed(3)) }
            : line
        );
      }
      return [
        ...prev,
        {
          lineKey: createLineKey(),
          product_id: prod.id,
          product_name: prod.name,
          unit: prod.unit || 'قطعة',
          requested_qty: 1,
          notes: '',
        },
      ];
    });
    setPickerProductId('');
  };

  const handleSaveRequisition = async (submitImmediately: boolean) => {
    if (!branchWarehouseId) {
      showToast('يرجى تحديد مستودع المعرض / الفرع الطالب', 'warning');
      return;
    }
    if (factoryWarehouseId && factoryWarehouseId === branchWarehouseId) {
      showToast('لا يمكن أن يكون مستودع الفرع هو نفسه مستودع المصنع', 'warning');
      return;
    }
    const validLines = draftLines.filter((l) => l.product_id && Number(l.requested_qty) > 0);
    if (validLines.length === 0) {
      showToast('يرجى إضافة صنف واحد على الأقل بكمية أكبر من صفر', 'warning');
      return;
    }

    setSaving(true);
    try {
      const resolvedOrg =
        activeOrgId ||
        (await resolveActiveOrgId(currentSelectedOrgId || currentUser?.organization_id));
      if (!resolvedOrg) {
        throw new Error('تعذر تحديد المنشأة النشطة');
      }

      const created = await BranchRequisitionService.createRequisition({
        organizationId: resolvedOrg,
        branchWarehouseId,
        factoryWarehouseId: factoryWarehouseId || null,
        neededByDate,
        priority,
        requestedBy: currentUser?.id || null,
        requestedByName:
          (currentUser as { full_name?: string; name?: string } | null)?.full_name ||
          currentUser?.name ||
          'مشرف المعرض',
        notes: headerNotes,
        submitImmediately,
        items: validLines.map((l) => ({
          product_id: l.product_id,
          requested_qty: Number(l.requested_qty),
          notes: l.notes,
        })),
      });

      showToast(
        submitImmediately
          ? `تم إرسال طلبية الفرع #${created.requisition_number} إلى المصنع بنجاح 🏭✅`
          : `تم حفظ الطلبية #${created.requisition_number} كمسودة`,
        'success'
      );
      setIsCreateOpen(false);
      await loadRequisitions();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل حفظ الطلبية';
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (req: BranchRequisition, nextStatus: BranchRequisitionStatus) => {
    setBusyId(req.id);
    try {
      const resolvedOrg =
        activeOrgId ||
        (await resolveActiveOrgId(currentSelectedOrgId || currentUser?.organization_id));
      await BranchRequisitionService.updateStatus(req.id, resolvedOrg || req.organization_id, nextStatus);
      showToast(`تم تحديث حالة الطلبية #${req.requisition_number} بنجاح ✅`, 'success');
      await loadRequisitions();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تحديث حالة الطلبية';
      showToast(msg, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSendToProduction = (targetRequisitions: BranchRequisition[]) => {
    if (targetRequisitions.length === 0) {
      showToast('اختر طلبية فرع واحدة على الأقل للتحويل للتصنيع', 'warning');
      return;
    }
    const prefill = mergeRequisitionsIntoProductionRows(targetRequisitions, warehouseNameById);
    if (prefill.items.length === 0) {
      showToast('الطلبيات المحددة لا تحتوي على أصناف صالحة للتصنيع', 'warning');
      return;
    }
    navigate('/mfg/daily-batch', {
      state: {
        branchRequisitionPrefill: prefill,
      },
    });
  };

  const handleSendToTransfer = (req: BranchRequisition) => {
    const prefill = buildTransferPrefillFromRequisition(req, defaultFactoryWarehouse?.id);
    if (prefill.items.length === 0) {
      showToast('الطلبية لا تحتوي على أصناف صالحة للشحن', 'warning');
      return;
    }
    navigate('/inventory/in-transit-transfers', {
      state: {
        branchRequisitionTransferPrefill: prefill,
      },
    });
  };

  const handlePrintRequisition = (req: BranchRequisition) => {
    const branchName = warehouseNameById.get(req.branch_warehouse_id) || 'الفرع';
    const factoryName = req.factory_warehouse_id
      ? warehouseNameById.get(req.factory_warehouse_id) || 'المصنع'
      : 'المصنع الرئيسي';
    const meta = getRequisitionStatusMeta(req.status);

    const rowsHtml = (req.items || [])
      .map(
        (it, idx) => `
        <tr>
          <td>${idx + 1}</td>
          <td><strong>${escapeHtml(it.products?.name || 'صنف')}</strong></td>
          <td>${escapeHtml(it.products?.sku || '-')}</td>
          <td><strong>${Number(it.requested_qty).toLocaleString()}</strong> ${escapeHtml(it.products?.unit || '')}</td>
          <td>${escapeHtml(it.notes || '-')}</td>
        </tr>`
      )
      .join('');

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ar">
      <head>
        <meta charset="UTF-8" />
        <title>طلبية فرع للمصنع - ${escapeHtml(req.requisition_number)}</title>
        <style>
          body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 24px; color: #0f172a; }
          .hdr { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px; }
          .title { font-size: 20px; font-weight: 900; margin: 0 0 4px 0; }
          .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 800; background: ${meta.printBg}; }
          .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 16px; margin-bottom: 16px; font-size: 13px; background: #f8fafc; padding: 12px; border-radius: 8px; border: 1px solid #e2e8f0; }
          table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 13px; }
          th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: right; }
          th { background: #f1f5f9; font-weight: 800; }
          .sign { display: flex; justify-content: space-between; margin-top: 36px; font-size: 13px; font-weight: 700; }
        </style>
      </head>
      <body>
        <div class="hdr">
          <div>
            <h1 class="title">إذن طلبية فرع للتصنيع والتوريد</h1>
            <div>رقم الطلبية: <strong>${escapeHtml(req.requisition_number)}</strong></div>
          </div>
          <span class="badge">${escapeHtml(meta.label)}</span>
        </div>
        <div class="grid">
          <div><strong>المعرض الطالب:</strong> ${escapeHtml(branchName)}</div>
          <div><strong>الجهة الموردة (المصنع):</strong> ${escapeHtml(factoryName)}</div>
          <div><strong>تاريخ الطلب:</strong> ${escapeHtml(req.requisition_date)}</div>
          <div><strong>مطلوب في تاريخ:</strong> ${escapeHtml(req.needed_by_date || req.requisition_date)}</div>
          <div><strong>مقدم الطلب:</strong> ${escapeHtml(req.requested_by_name || '-')}</div>
          <div><strong>دفعة التصنيع:</strong> ${escapeHtml(req.production_batch_ref || '-')}</div>
        </div>
        ${req.notes ? `<div style="margin-bottom:12px;font-size:13px;"><strong>ملاحظات عامة:</strong> ${escapeHtml(req.notes)}</div>` : ''}
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>الصنف</th>
              <th>الكود</th>
              <th>الكمية المطلوبة</th>
              <th>ملاحظات الصنف</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="sign">
          <div>توقيع مشرف الفرع: ........................</div>
          <div>توقيع مسؤول المصنع: ........................</div>
          <div>توقيع أمين المخزن: ........................</div>
        </div>
      </body>
      </html>
    `;

    if (!printHtmlDocument(html, { windowFeatures: 'width=900,height=700', delayMs: 250 })) {
      showToast('يرجى السماح بالنوافذ المنبثقة لطباعة الطلبية', 'warning');
    }
  };

  return (
    <div className="space-y-6 pb-12" dir="rtl">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white p-6 rounded-2xl shadow-sm border border-slate-100">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-amber-50 text-amber-600 rounded-xl">
            <ClipboardList className="w-7 h-7" />
          </div>
          <div>
            <h1 className="text-2xl font-black text-slate-800">طلبيات الفروع للمصنع</h1>
            <p className="text-sm text-slate-500 font-medium">
              إرسال احتياجات المعارض للمصنع دون خصم مخزون، ثم تحويلها بضغطة زر إلى أمر تصنيع ثم شحنة بضاعة بالطريق
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {canSendToManufacturing && selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() =>
                handleSendToProduction(
                  filteredRequisitions.filter((r) => selectedIds.includes(r.id))
                )
              }
              className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-black text-sm shadow-md transition-all"
            >
              <Factory className="w-4 h-4" />
              تحويل المحدد لأمر تصنيع مجمّع ({selectedIds.length})
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadRequisitions()}
            className="p-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl transition-all"
            title="تحديث القائمة"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-600' : ''}`} />
          </button>

          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="flex items-center gap-2 px-5 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-black text-sm shadow-md transition-all"
          >
            <Plus className="w-4 h-4" />
            طلبية فرع جديدة
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-500">طلبيات تنتظر التصنيع</p>
            <h3 className="text-2xl font-black text-amber-600 mt-1">{kpis.submitted}</h3>
          </div>
          <div className="p-3 bg-amber-50 text-amber-600 rounded-xl">
            <Send className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-500">قيد التصنيع بالمصنع</p>
            <h3 className="text-2xl font-black text-indigo-600 mt-1">{kpis.inProduction}</h3>
          </div>
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl">
            <Factory className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-500">جاهزة للشحن للفروع</p>
            <h3 className="text-2xl font-black text-cyan-600 mt-1">{kpis.readyToShip}</h3>
          </div>
          <div className="p-3 bg-cyan-50 text-cyan-600 rounded-xl">
            <Package className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-500">بضاعة بالطريق للمعارض</p>
            <h3 className="text-2xl font-black text-blue-600 mt-1">{kpis.dispatched}</h3>
          </div>
          <div className="p-3 bg-blue-50 text-blue-600 rounded-xl">
            <Truck className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm flex flex-col md:flex-row gap-3 items-center justify-between">
        <div className="relative w-full md:w-96">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="بحث برقم الطلبية، اسم الفرع، الصنف، أو الملاحظات..."
            className="w-full pr-9 pl-4 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500 font-medium"
          />
        </div>

        <div className="flex items-center gap-2.5 w-full md:w-auto flex-wrap">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-500">
            <Filter className="w-4 h-4" />
            <span>تصفية:</span>
          </div>

          <select
            aria-label="تصفية حسب الحالة"
            value={statusFilter}
            onChange={(e) => {
              setSelectedIds([]);
              setStatusFilter(e.target.value);
            }}
            className="px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
          >
            <option value="all">جميع الحالات</option>
            <option value="submitted">مُرسلة للمصنع</option>
            <option value="in_production">قيد التصنيع</option>
            <option value="ready_to_ship">جاهزة للشحن</option>
            <option value="dispatched">بالطريق للفرع</option>
            <option value="received">مستلمة بالمعرض</option>
            <option value="draft">مسودات</option>
            <option value="cancelled">ملغاة</option>
          </select>

          <select
            aria-label="تصفية حسب الفرع"
            value={branchFilter}
            onChange={(e) => {
              setSelectedIds([]);
              setBranchFilter(e.target.value);
            }}
            className="px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
          >
            <option value="all">جميع الفروع / المعارض</option>
            {typedWarehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Requisitions Table */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-16 text-center text-slate-400 font-bold">
            <Loader2 className="w-8 h-8 animate-spin text-amber-600 mx-auto mb-3" />
            جارِ تحميل طلبيات الفروع...
          </div>
        ) : filteredRequisitions.length === 0 ? (
          <div className="p-16 text-center">
            <ClipboardList className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <h3 className="text-base font-bold text-slate-700">لا توجد طلبيات فروع مطابقة</h3>
            <p className="text-xs text-slate-400 mt-1">
              ابدأ بإنشاء طلبية فرع جديدة لإرسالها إلى المصنع
            </p>
            <button
              type="button"
              onClick={handleOpenCreateModal}
              className="mt-4 px-4 py-2 bg-amber-600 text-white rounded-xl text-xs font-bold shadow-sm"
            >
              + طلبية فرع جديدة
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-100 text-xs font-black text-slate-500">
                  <th className="p-3.5 w-10 text-center">
                    <button
                      type="button"
                      onClick={toggleSelectAllSubmitted}
                      title="تحديد كل الطلبيات المرسلة للدمج في أمر تصنيع"
                      className="text-slate-500 hover:text-indigo-600"
                    >
                      {selectableSubmittedIds.length > 0 &&
                      selectableSubmittedIds.every((id) => selectedIds.includes(id)) ? (
                        <CheckSquare className="w-4 h-4 text-indigo-600" />
                      ) : (
                        <Square className="w-4 h-4" />
                      )}
                    </button>
                  </th>
                  <th className="p-3.5">رقم الطلبية والتاريخ</th>
                  <th className="p-3.5">الفرع الطالب ⬅️ المصنع</th>
                  <th className="p-3.5">الأصناف المطلوبة</th>
                  <th className="p-3.5">الحالة والمتابعة</th>
                  <th className="p-3.5 text-center">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredRequisitions.map((req) => {
                  const meta = getRequisitionStatusMeta(req.status);
                  const branchName = warehouseNameById.get(req.branch_warehouse_id) || 'معرض';
                  const factoryName = req.factory_warehouse_id
                    ? warehouseNameById.get(req.factory_warehouse_id) || 'المصنع'
                    : 'المصنع الرئيسي';
                  const isBusy = busyId === req.id;
                  const totalUnits = (req.items || []).reduce(
                    (sum, it) => sum + Number(it.requested_qty || 0),
                    0
                  );
                  const isSelected = selectedIds.includes(req.id);

                  return (
                    <tr key={req.id} className={isSelected ? 'bg-indigo-50/40' : 'hover:bg-slate-50/70'}>
                      <td className="p-3.5 text-center">
                        {req.status === 'submitted' ? (
                          <button
                            type="button"
                            onClick={() => toggleSelect(req.id)}
                            aria-label={`تحديد الطلبية ${req.requisition_number}`}
                            className="text-slate-400 hover:text-indigo-600"
                          >
                            {isSelected ? (
                              <CheckSquare className="w-4 h-4 text-indigo-600" />
                            ) : (
                              <Square className="w-4 h-4" />
                            )}
                          </button>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>

                      <td className="p-3.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-black text-slate-800">
                            {req.requisition_number}
                          </span>
                          {req.priority === 'urgent' && (
                            <span className="px-1.5 py-0.5 text-[10px] font-black rounded bg-rose-100 text-rose-700">
                              عاجل
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          الطلب: {req.requisition_date}
                          {req.needed_by_date ? ` • التسليم: ${req.needed_by_date}` : ''}
                        </div>
                        {req.requested_by_name && (
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            بواسطة: {req.requested_by_name}
                          </div>
                        )}
                      </td>

                      <td className="p-3.5">
                        <div className="font-bold text-slate-800">{branchName}</div>
                        <div className="text-xs text-slate-500 mt-0.5">⬅️ {factoryName}</div>
                        {req.notes && (
                          <div className="text-[11px] text-amber-700 bg-amber-50 px-2 py-0.5 rounded mt-1 inline-block">
                            {req.notes}
                          </div>
                        )}
                      </td>

                      <td className="p-3.5">
                        <div className="font-bold text-slate-800">
                          {req.items.length} صنف ({Number(totalUnits.toFixed(3)).toLocaleString()} وحدة)
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 line-clamp-2">
                          {req.items
                            .slice(0, 3)
                            .map((it) => `${it.products?.name || 'صنف'} (${it.requested_qty})`)
                            .join('، ')}
                          {req.items.length > 3 ? ` +${req.items.length - 3} أخرى` : ''}
                        </div>
                      </td>

                      <td className="p-3.5">
                        <span
                          className={`inline-flex items-center px-2.5 py-1 text-xs font-bold rounded-full border ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        {req.production_batch_ref && (
                          <div className="text-[11px] font-mono text-indigo-700 mt-1">
                            دفعة: {req.production_batch_ref}
                          </div>
                        )}
                      </td>

                      <td className="p-3.5">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setViewRequisition(req)}
                            className="p-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                            title="عرض التفاصيل"
                          >
                            <Eye className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handlePrintRequisition(req)}
                            className="p-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                            title="طباعة إذن الطلبية"
                          >
                            <Printer className="w-4 h-4" />
                          </button>

                          {req.status === 'draft' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleStatusChange(req, 'submitted')}
                                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center gap-1"
                              >
                                <Send className="w-3.5 h-3.5" /> إرسال للمصنع
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  setConfirmAction({
                                    title: 'حذف المسودة',
                                    message: `هل تريد حذف مسودة الطلبية ${req.requisition_number}؟`,
                                    onConfirm: async () => {
                                      await BranchRequisitionService.deleteRequisition(
                                        req.id,
                                        req.organization_id
                                      );
                                      showToast('تم حذف المسودة', 'info');
                                      await loadRequisitions();
                                    },
                                  })
                                }
                                className="p-2 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600"
                                title="حذف المسودة"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}

                          {req.status === 'submitted' && canSendToManufacturing && (
                            <button
                              type="button"
                              onClick={() => handleSendToProduction([req])}
                              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1"
                            >
                              <Factory className="w-3.5 h-3.5" /> تحويل لأمر تصنيع
                            </button>
                          )}

                          {req.status === 'in_production' && canSendToManufacturing && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleStatusChange(req, 'ready_to_ship')}
                              className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-bold flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" /> جاهزة للشحن
                            </button>
                          )}

                          {(req.status === 'ready_to_ship' || req.status === 'submitted') &&
                            canCreateTransfer && (
                              <button
                                type="button"
                                onClick={() => handleSendToTransfer(req)}
                                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1"
                              >
                                <Truck className="w-3.5 h-3.5" /> شحن للفرع
                              </button>
                            )}

                          {req.status === 'dispatched' && (
                            <button
                              type="button"
                              onClick={() => navigate('/inventory/in-transit-transfers')}
                              className="px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold flex items-center gap-1 border border-blue-200"
                            >
                              <Truck className="w-3.5 h-3.5" /> استلام في الفرع
                            </button>
                          )}

                          {(req.status === 'submitted' || req.status === 'in_production') && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                setConfirmAction({
                                  title: 'إلغاء الطلبية',
                                  message: `هل تريد إلغاء طلبية الفرع ${req.requisition_number}؟`,
                                  onConfirm: async () => {
                                    await handleStatusChange(req, 'cancelled');
                                  },
                                })
                              }
                              className="p-2 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600"
                              title="إلغاء الطلبية"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Requisition Modal */}
      {isCreateOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setIsCreateOpen(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92dvh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-gradient-to-r from-amber-600 to-orange-600 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5 font-black text-base">
                <ClipboardList className="w-5 h-5" />
                <span>إنشاء طلبية فرع للمصنع (بدون خصم مخزون)</span>
              </div>
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="p-1 rounded-lg hover:bg-white/15"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    مستودع الفرع / المعرض الطالب *
                  </label>
                  <select
                    aria-label="مستودع الفرع الطالب"
                    value={branchWarehouseId}
                    onChange={(e) => setBranchWarehouseId(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl font-bold"
                  >
                    <option value="">اختر الفرع...</option>
                    {typedWarehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    الجهة الموردة (مستودع المصنع)
                  </label>
                  <select
                    aria-label="مستودع المصنع"
                    value={factoryWarehouseId}
                    onChange={(e) => setFactoryWarehouseId(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl font-bold"
                  >
                    <option value="">المصنع الرئيسي</option>
                    {typedWarehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    مطلوب للتسليم في تاريخ
                  </label>
                  <input
                    type="date"
                    value={neededByDate}
                    onChange={(e) => setNeededByDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl font-bold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">الأولوية</label>
                  <select
                    aria-label="أولوية الطلبية"
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as BranchRequisitionPriority)}
                    className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl font-bold"
                  >
                    <option value="normal">عادي (تشغيل يومي)</option>
                    <option value="urgent">عاجل (أولوية قصوى)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  ملاحظات عامة للطلبية
                </label>
                <input
                  type="text"
                  value={headerNotes}
                  onChange={(e) => setHeaderNotes(e.target.value)}
                  placeholder="مثال: طلبية صباح غد - يرجى تغليف التورتات جيداً..."
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl"
                />
              </div>

              {/* Product Adder */}
              <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3 space-y-2">
                <label className="block text-xs font-black text-amber-900">
                  إضافة أصناف للطلبية (تورتات / جاتوهات / حلويات)
                </label>
                <ProductSearchSelect
                  products={orderableProducts}
                  value={pickerProductId}
                  onChange={handleAddProductLine}
                  clearOnSelect
                  placeholder="ابحث بالاسم أو الكود لإضافة صنف..."
                />
              </div>

              {/* Lines Table */}
              {draftLines.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
                  لم تتم إضافة أصناف بعد — استخدم خانة البحث أعلاه لإضافة الأصناف المطلوبة
                </div>
              ) : (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <table className="w-full text-right text-sm">
                    <thead className="bg-slate-50 text-xs font-black text-slate-600">
                      <tr>
                        <th className="p-2.5">الصنف</th>
                        <th className="p-2.5 w-32">الكمية المطلوبة</th>
                        <th className="p-2.5">ملاحظة الصنف</th>
                        <th className="p-2.5 w-12 text-center">حذف</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {draftLines.map((line) => (
                        <tr key={line.lineKey}>
                          <td className="p-2.5">
                            <div className="font-bold text-slate-800">{line.product_name}</div>
                            <div className="text-[11px] text-slate-400">{line.unit}</div>
                          </td>
                          <td className="p-2.5">
                            <input
                              type="number"
                              min="0.001"
                              step="any"
                              aria-label={`كمية ${line.product_name}`}
                              value={line.requested_qty}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0;
                                setDraftLines((prev) =>
                                  prev.map((l) =>
                                    l.lineKey === line.lineKey ? { ...l, requested_qty: val } : l
                                  )
                                );
                              }}
                              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-center font-mono font-bold"
                            />
                          </td>
                          <td className="p-2.5">
                            <input
                              type="text"
                              value={line.notes}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraftLines((prev) =>
                                  prev.map((l) =>
                                    l.lineKey === line.lineKey ? { ...l, notes: val } : l
                                  )
                                );
                              }}
                              placeholder="مثال: كتابة اسم / مقاس خاص..."
                              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                            />
                          </td>
                          <td className="p-2.5 text-center">
                            <button
                              type="button"
                              onClick={() =>
                                setDraftLines((prev) =>
                                  prev.filter((l) => l.lineKey !== line.lineKey)
                                )
                              }
                              className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs hover:bg-slate-100"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveRequisition(false)}
                className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-800 text-white font-bold text-xs disabled:opacity-50"
              >
                حفظ كمسودة
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveRequisition(true)}
                className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs flex items-center gap-1.5 shadow-md disabled:opacity-50"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                إرسال الطلبية للمصنع الآن
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Details Modal */}
      {viewRequisition && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setViewRequisition(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90dvh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div>
                <h3 className="font-black text-base">
                  تفاصيل الطلبية {viewRequisition.requisition_number}
                </h3>
                <p className="text-xs text-slate-300">
                  {warehouseNameById.get(viewRequisition.branch_warehouse_id) || 'الفرع'} ⬅️{' '}
                  {viewRequisition.factory_warehouse_id
                    ? warehouseNameById.get(viewRequisition.factory_warehouse_id) || 'المصنع'
                    : 'المصنع الرئيسي'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewRequisition(null)}
                className="p-1 rounded-lg hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs">
                <div>
                  <span className="text-slate-500">تاريخ الطلب:</span>{' '}
                  <strong className="text-slate-800">{viewRequisition.requisition_date}</strong>
                </div>
                <div>
                  <span className="text-slate-500">تاريخ التسليم المطلوب:</span>{' '}
                  <strong className="text-slate-800">
                    {viewRequisition.needed_by_date || viewRequisition.requisition_date}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">مقدم الطلب:</span>{' '}
                  <strong className="text-slate-800">
                    {viewRequisition.requested_by_name || '-'}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">مرجع دفعة التصنيع:</span>{' '}
                  <strong className="font-mono text-indigo-700">
                    {viewRequisition.production_batch_ref || '-'}
                  </strong>
                </div>
              </div>

              {viewRequisition.notes && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 font-bold">
                  ملاحظات: {viewRequisition.notes}
                </div>
              )}

              <table className="w-full text-right text-xs border border-slate-200 rounded-xl overflow-hidden">
                <thead className="bg-slate-100 text-slate-600 font-black">
                  <tr>
                    <th className="p-2.5">#</th>
                    <th className="p-2.5">الصنف</th>
                    <th className="p-2.5">الكمية المطلوبة</th>
                    <th className="p-2.5">ملاحظات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {viewRequisition.items.map((it, idx) => (
                    <tr key={it.id || idx}>
                      <td className="p-2.5">{idx + 1}</td>
                      <td className="p-2.5 font-bold text-slate-800">
                        {it.products?.name || 'صنف'}
                      </td>
                      <td className="p-2.5 font-mono font-bold">
                        {it.requested_qty} {it.products?.unit || ''}
                      </td>
                      <td className="p-2.5 text-slate-500">{it.notes || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => handlePrintRequisition(viewRequisition)}
                className="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4" /> طباعة
              </button>
              <button
                type="button"
                onClick={() => setViewRequisition(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-white text-xs font-bold"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In-App Confirm Dialog */}
      {confirmAction && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setConfirmAction(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 text-rose-600 font-black text-base">
              <AlertTriangle className="w-5 h-5" />
              <span>{confirmAction.title}</span>
            </div>
            <p className="text-sm text-slate-600">{confirmAction.message}</p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 text-xs font-bold"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={async () => {
                  const fn = confirmAction.onConfirm;
                  setConfirmAction(null);
                  await fn();
                }}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black"
              >
                تأكيد
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default BranchRequisitionsManager;
