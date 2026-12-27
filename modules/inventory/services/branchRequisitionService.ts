/**
 * ==============================================================================
 * TriPro ERP — Branch-to-Factory Internal Requisition Service
 * modules/inventory/services/branchRequisitionService.ts
 * ==============================================================================
 * إدارة طلبيات الفروع والمعارض الموجهة للمصنع (بدون خصم مخزون أو قيود مالية عند الطلب)
 * وربطها بأمر الإنتاج اليومي المجمّع ثم شحنة البضاعة بالطريق.
 * ==============================================================================
 */

import { supabase } from '../../../supabaseClient';
import { logger } from '../../../utils/logger';
import { getLocalDateString } from '../../../utils/formatters';
import type { InTransitTransferItem } from '../../../types';

export type BranchRequisitionStatus =
  | 'draft'
  | 'submitted'
  | 'in_production'
  | 'ready_to_ship'
  | 'dispatched'
  | 'received'
  | 'cancelled';

export type BranchRequisitionPriority = 'normal' | 'urgent';

export interface BranchRequisitionItem {
  id?: string;
  organization_id?: string;
  requisition_id?: string;
  product_id: string;
  uom_id?: string | null;
  requested_qty: number;
  produced_qty?: number;
  dispatched_qty?: number;
  notes?: string | null;
  products?: {
    id?: string;
    name?: string | null;
    sku?: string | null;
    unit?: string | null;
    product_type?: string | null;
    item_type?: string | null;
    mfg_type?: string | null;
  } | null;
}

export interface BranchRequisition {
  id: string;
  organization_id: string;
  requisition_number: string;
  requisition_date: string;
  needed_by_date?: string | null;
  branch_warehouse_id: string;
  factory_warehouse_id?: string | null;
  status: BranchRequisitionStatus;
  priority: BranchRequisitionPriority;
  requested_by?: string | null;
  requested_by_name?: string | null;
  production_batch_ref?: string | null;
  stock_transfer_id?: string | null;
  notes?: string | null;
  submitted_at?: string | null;
  production_started_at?: string | null;
  ready_at?: string | null;
  dispatched_at?: string | null;
  received_at?: string | null;
  created_at?: string;
  updated_at?: string;
  items: BranchRequisitionItem[];
}

export interface CreateBranchRequisitionInput {
  organizationId: string;
  branchWarehouseId: string;
  factoryWarehouseId?: string | null;
  requisitionDate?: string;
  neededByDate?: string | null;
  priority?: BranchRequisitionPriority;
  requestedBy?: string | null;
  requestedByName?: string | null;
  notes?: string | null;
  submitImmediately?: boolean;
  items: Array<{
    product_id: string;
    uom_id?: string | null;
    requested_qty: number;
    notes?: string | null;
  }>;
}

export interface DailyBatchRequisitionPrefill {
  requisitionIds: string[];
  requisitionNumbers: string[];
  factoryWarehouseId?: string | null;
  notes: string;
  items: Array<{
    productId: string;
    quantity: number;
    notes: string;
  }>;
}

export interface InTransitTransferRequisitionPrefill {
  branchRequisitionId: string;
  requisitionNumber: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  notes: string;
  items: InTransitTransferItem[];
}

export interface RequisitionStatusMeta {
  label: string;
  badgeClass: string;
  printBg: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeUuid(val?: string | null): string | null {
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed === '00000000-0000-0000-0000-000000000000') return null;
  return UUID_REGEX.test(trimmed) ? trimmed : null;
}

export function generateRequisitionNumber(dateStr?: string): string {
  const cleanDate = (dateStr || getLocalDateString()).replace(/-/g, '').slice(2, 8);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `REQ-${cleanDate}-${rand}`;
}

export function getRequisitionStatusMeta(status: BranchRequisitionStatus): RequisitionStatusMeta {
  switch (status) {
    case 'draft':
      return {
        label: 'مسودة',
        badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
        printBg: '#f1f5f9; color:#334155;',
      };
    case 'submitted':
      return {
        label: 'مُرسلة للمصنع ⏳',
        badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
        printBg: '#fef3c7; color:#92400e;',
      };
    case 'in_production':
      return {
        label: 'قيد التصنيع 🏭',
        badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200',
        printBg: '#e0e7ff; color:#3730a3;',
      };
    case 'ready_to_ship':
      return {
        label: 'جاهزة للشحن 📦',
        badgeClass: 'bg-cyan-100 text-cyan-800 border-cyan-200',
        printBg: '#cffafe; color:#155e75;',
      };
    case 'dispatched':
      return {
        label: 'تم الشحن بالطريق 🚚',
        badgeClass: 'bg-blue-100 text-blue-800 border-blue-200',
        printBg: '#dbeafe; color:#1e40af;',
      };
    case 'received':
      return {
        label: 'مستلمة بالمعرض ✅',
        badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
        printBg: '#dcfce7; color:#166534;',
      };
    case 'cancelled':
      return {
        label: 'ملغاة',
        badgeClass: 'bg-rose-100 text-rose-800 border-rose-200',
        printBg: '#ffe4e6; color:#9f1239;',
      };
  }
}

/**
 * دمج طلبية فرع واحدة أو عدة طلبيات فروع في صفوف مهيأة لشاشة أمر الإنتاج اليومي المجمّع
 */
export function mergeRequisitionsIntoProductionRows(
  requisitions: BranchRequisition[],
  warehouseNameById?: Map<string, string>
): DailyBatchRequisitionPrefill {
  const validReqs = (requisitions || []).filter(
    (r) => r && (r.items || []).length > 0 && r.status !== 'cancelled'
  );

  const aggregated = new Map<
    string,
    { productId: string; quantity: number; noteParts: string[] }
  >();
  const requisitionIds: string[] = [];
  const requisitionNumbers: string[] = [];
  let factoryWarehouseId: string | null = null;

  for (const req of validReqs) {
    requisitionIds.push(req.id);
    requisitionNumbers.push(req.requisition_number);
    if (!factoryWarehouseId && req.factory_warehouse_id) {
      factoryWarehouseId = req.factory_warehouse_id;
    }

    const branchLabel =
      warehouseNameById?.get(req.branch_warehouse_id) ||
      req.requisition_number;

    for (const item of req.items || []) {
      const qty = Number(item.requested_qty || 0);
      if (!item.product_id || qty <= 0) continue;

      const existing = aggregated.get(item.product_id) || {
        productId: item.product_id,
        quantity: 0,
        noteParts: [],
      };
      existing.quantity = Number((existing.quantity + qty).toFixed(3));
      const itemNote = item.notes?.trim();
      const segment = itemNote
        ? `${branchLabel}: ${qty} (${itemNote})`
        : `${branchLabel}: ${qty}`;
      if (!existing.noteParts.includes(segment)) {
        existing.noteParts.push(segment);
      }
      aggregated.set(item.product_id, existing);
    }
  }

  return {
    requisitionIds,
    requisitionNumbers,
    factoryWarehouseId,
    notes:
      requisitionNumbers.length > 0
        ? `تنفيذ طلبيات الفروع: ${requisitionNumbers.join('، ')}`
        : '',
    items: Array.from(aggregated.values()).map((entry) => ({
      productId: entry.productId,
      quantity: entry.quantity,
      notes: entry.noteParts.join(' | '),
    })),
  };
}

/**
 * تجهيز بيانات شحنة بضاعة بالطريق انطلاقاً من طلبية فرع محددة
 */
export function buildTransferPrefillFromRequisition(
  requisition: BranchRequisition,
  fallbackFactoryWarehouseId?: string
): InTransitTransferRequisitionPrefill {
  const fromWarehouseId =
    requisition.factory_warehouse_id || fallbackFactoryWarehouseId || '';

  const transferItems: InTransitTransferItem[] = (requisition.items || [])
    .filter((it) => it.product_id && Number(it.requested_qty) > 0)
    .map((it) => ({
      product_id: it.product_id,
      product_name: it.products?.name || 'صنف',
      quantity: Number(it.requested_qty),
    }));

  const extraNotes = [
    `شحن طلبية فرع #${requisition.requisition_number}`,
    requisition.production_batch_ref ? `دفعة إنتاج: ${requisition.production_batch_ref}` : '',
    requisition.notes?.trim() || '',
  ]
    .filter(Boolean)
    .join(' | ');

  return {
    branchRequisitionId: requisition.id,
    requisitionNumber: requisition.requisition_number,
    fromWarehouseId,
    toWarehouseId: requisition.branch_warehouse_id,
    notes: extraNotes,
    items: transferItems,
  };
}

export class BranchRequisitionService {
  static async fetchRequisitions(
    orgId: string,
    filters?: {
      status?: string;
      branchWarehouseId?: string;
    }
  ): Promise<BranchRequisition[]> {
    const validOrg = sanitizeUuid(orgId);
    if (!validOrg) return [];

    let query = supabase
      .from('branch_requisitions')
      .select(
        `
        *,
        items:branch_requisition_items(
          *,
          products(id, name, sku, unit, product_type, item_type, mfg_type)
        )
      `
      )
      .eq('organization_id', validOrg)
      .order('requisition_date', { ascending: false })
      .order('created_at', { ascending: false });

    if (filters?.status && filters.status !== 'all') {
      query = query.eq('status', filters.status);
    }
    if (filters?.branchWarehouseId && filters.branchWarehouseId !== 'all') {
      query = query.eq('branch_warehouse_id', filters.branchWarehouseId);
    }

    const { data, error } = await query;
    if (error) {
      logger.error('Failed to fetch branch requisitions:', error);
      throw error;
    }

    return ((data || []) as BranchRequisition[]).map((r) => ({
      ...r,
      items: Array.isArray(r.items) ? r.items : [],
    }));
  }

  static async createRequisition(
    input: CreateBranchRequisitionInput
  ): Promise<BranchRequisition> {
    const validOrg = sanitizeUuid(input.organizationId);
    const validBranchWh = sanitizeUuid(input.branchWarehouseId);
    if (!validOrg || !validBranchWh) {
      throw new Error('بيانات المنشأة ومستودع الفرع مطلوبة لإنشاء الطلبية');
    }

    const cleanItems = (input.items || []).filter(
      (it) => sanitizeUuid(it.product_id) && Number(it.requested_qty) > 0
    );
    if (cleanItems.length === 0) {
      throw new Error('يرجى إضافة صنف واحد على الأقل بكمية أكبر من صفر');
    }

    const validFactoryWh = sanitizeUuid(input.factoryWarehouseId);
    if (validFactoryWh && validFactoryWh === validBranchWh) {
      throw new Error('لا يمكن أن يكون مستودع الفرع هو نفسه مستودع المصنع');
    }

    const reqDate = input.requisitionDate || getLocalDateString();
    const reqNumber = generateRequisitionNumber(reqDate);
    const status: BranchRequisitionStatus = input.submitImmediately ? 'submitted' : 'draft';
    const nowIso = new Date().toISOString();

    const headerPayload = {
      organization_id: validOrg,
      requisition_number: reqNumber,
      requisition_date: reqDate,
      needed_by_date: input.neededByDate || reqDate,
      branch_warehouse_id: validBranchWh,
      factory_warehouse_id: validFactoryWh,
      status,
      priority: input.priority || 'normal',
      requested_by: sanitizeUuid(input.requestedBy),
      requested_by_name: input.requestedByName?.trim() || null,
      notes: input.notes?.trim() || null,
      submitted_at: input.submitImmediately ? nowIso : null,
    };

    const { data: header, error: headErr } = await supabase
      .from('branch_requisitions')
      .insert(headerPayload)
      .select('*')
      .single();

    if (headErr || !header) {
      throw headErr || new Error('تعذر إنشاء رأس طلبية الفرع');
    }

    const itemsPayload = cleanItems.map((it) => ({
      organization_id: validOrg,
      requisition_id: header.id,
      product_id: it.product_id,
      uom_id: sanitizeUuid(it.uom_id),
      requested_qty: Number(it.requested_qty),
      notes: it.notes?.trim() || null,
    }));

    const { data: insertedItems, error: itemsErr } = await supabase
      .from('branch_requisition_items')
      .insert(itemsPayload)
      .select('*, products(id, name, sku, unit, product_type, item_type, mfg_type)');

    if (itemsErr) {
      // تنظيف الرأس عند فشل حفظ البنود لمنع السجلات اليتيمة
      await supabase
        .from('branch_requisitions')
        .delete()
        .eq('id', header.id)
        .eq('organization_id', validOrg);
      throw itemsErr;
    }

    return {
      ...(header as BranchRequisition),
      items: (insertedItems || []) as BranchRequisitionItem[],
    };
  }

  static async updateStatus(
    requisitionId: string,
    orgId: string,
    status: BranchRequisitionStatus,
    extra?: {
      productionBatchRef?: string | null;
      stockTransferId?: string | null;
    }
  ): Promise<void> {
    const validId = sanitizeUuid(requisitionId);
    const validOrg = sanitizeUuid(orgId);
    if (!validId || !validOrg) {
      throw new Error('معرّف الطلبية والمنشأة مطلوبان');
    }

    const nowIso = new Date().toISOString();
    const patch: Record<string, string | null> = {
      status,
      updated_at: nowIso,
    };

    if (status === 'submitted') patch.submitted_at = nowIso;
    if (status === 'in_production') patch.production_started_at = nowIso;
    if (status === 'ready_to_ship') patch.ready_at = nowIso;
    if (status === 'dispatched') patch.dispatched_at = nowIso;
    if (status === 'received') patch.received_at = nowIso;

    if (extra?.productionBatchRef !== undefined) {
      patch.production_batch_ref = extra.productionBatchRef;
    }
    if (extra?.stockTransferId !== undefined) {
      patch.stock_transfer_id = sanitizeUuid(extra.stockTransferId);
    }

    const { error } = await supabase
      .from('branch_requisitions')
      .update(patch)
      .eq('id', validId)
      .eq('organization_id', validOrg);

    if (error) throw error;
  }

  static async markRequisitionsBatchProduced(
    requisitionIds: string[],
    orgId: string,
    batchRef: string
  ): Promise<void> {
    const validIds = (requisitionIds || []).map(sanitizeUuid).filter((id): id is string => Boolean(id));
    const validOrg = sanitizeUuid(orgId);
    if (validIds.length === 0 || !validOrg) return;

    const nowIso = new Date().toISOString();
    const { error } = await supabase
      .from('branch_requisitions')
      .update({
        status: 'ready_to_ship',
        production_batch_ref: batchRef,
        production_started_at: nowIso,
        ready_at: nowIso,
        updated_at: nowIso,
      })
      .in('id', validIds)
      .eq('organization_id', validOrg);

    if (error) {
      logger.warn('Could not update branch requisitions after batch production:', error);
    }
  }

  static async linkRequisitionToTransfer(
    requisitionId: string,
    orgId: string,
    transferId: string
  ): Promise<void> {
    const validId = sanitizeUuid(requisitionId);
    const validOrg = sanitizeUuid(orgId);
    const validTransfer = sanitizeUuid(transferId);
    if (!validId || !validOrg || !validTransfer) return;

    const nowIso = new Date().toISOString();
    const { error } = await supabase
      .from('branch_requisitions')
      .update({
        status: 'dispatched',
        stock_transfer_id: validTransfer,
        dispatched_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', validId)
      .eq('organization_id', validOrg);

    if (error) {
      logger.warn('Could not link branch requisition to stock transfer:', error);
    }
  }

  static async markReceivedByTransferId(transferId: string): Promise<void> {
    const validTransfer = sanitizeUuid(transferId);
    if (!validTransfer) return;

    try {
      const nowIso = new Date().toISOString();
      await supabase
        .from('branch_requisitions')
        .update({
          status: 'received',
          received_at: nowIso,
          updated_at: nowIso,
        })
        .eq('stock_transfer_id', validTransfer)
        .in('status', ['ready_to_ship', 'dispatched']);
    } catch (err) {
      logger.warn('Non-fatal sync of branch requisition on transfer receipt:', err);
    }
  }

  static async deleteRequisition(requisitionId: string, orgId: string): Promise<void> {
    const validId = sanitizeUuid(requisitionId);
    const validOrg = sanitizeUuid(orgId);
    if (!validId || !validOrg) return;

    const { error } = await supabase
      .from('branch_requisitions')
      .delete()
      .eq('id', validId)
      .eq('organization_id', validOrg)
      .in('status', ['draft', 'cancelled']);

    if (error) throw error;
  }
}

export default BranchRequisitionService;
