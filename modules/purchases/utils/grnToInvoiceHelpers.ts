import { supabase } from '../../../supabaseClient';
import { logger } from '../../../utils/logger';
import { Product } from '../../../types';

export interface GrnHeaderRecord {
  id: string;
  grn_number: string;
  purchase_order_id?: string | null;
  vendor_id: string;
  warehouse_id: string;
  vendor_invoice_number?: string | null;
  receipt_date: string;
  status: 'DRAFT' | 'IN_INSPECTION' | 'APPROVED' | 'REJECTED';
  notes?: string | null;
  purchase_invoice_id?: string | null;
  organization_id?: string;
}

export interface GrnItemRecord {
  id?: string;
  grn_id?: string;
  product_id: string;
  uom_id?: string | null;
  ordered_quantity?: number;
  received_quantity: number;
  rejected_quantity?: number;
  unit_cost: number;
  batch_number?: string | null;
  expiry_date?: string | null;
}

export interface LinkedInvoiceSummary {
  id: string;
  invoice_number: string;
  status: string;
}

export interface GrnInvoicePrefillResult {
  grnId: string;
  grnNumber: string;
  purchaseOrderId: string | null;
  formData: {
    supplierId: string;
    invoiceNumber: string;
    warehouseId: string;
    date: string;
    notes: string;
    status: 'draft';
    currency: string;
    exchangeRate: number;
    paidAmount: number;
    treasuryAccountId: string;
    discountType: 'fixed';
    discountValue: number;
  };
  items: Array<{
    id: string;
    productId: string;
    productName: string;
    productSku: string;
    quantity: number;
    unitPrice: number;
    discount: number;
    discountPercent: number;
    uomId: string;
    total: number;
    taxRate: number;
    batchNumber: string;
    expiryDate: string;
  }>;
}

const isMissingColumnError = (err: { code?: string; message?: string } | null | undefined): boolean => {
  if (!err) return false;
  return (
    err.code === '42703' ||
    err.code === 'PGRST204' ||
    Boolean(err.message && (err.message.includes('column') || err.message.includes('schema cache')))
  );
};

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

/**
 * يحول بيانات إذن الاستلام وبنوده المعتمدة إلى حمولة جاهزة لشاشة فاتورة المشتريات.
 * يستبعد الأصناف التي كميتها المستلمة المقبولة <= 0 (المرفوضة كلياً).
 */
export function buildPurchaseInvoiceFromGrn(
  grn: GrnHeaderRecord,
  grnItems: GrnItemRecord[],
  products: Product[],
  settings: { currency?: string; enableTax?: boolean; vatRate?: number | string } = {},
  invoiceDate: string = new Date().toISOString().split('T')[0]
): GrnInvoicePrefillResult {
  const acceptedItems = (grnItems || []).filter((it) => Number(it.received_quantity || 0) > 0);

  const mappedItems = acceptedItems.map((it, idx) => {
    const prod = products.find((p) => p.id === it.product_id);
    const pTax = (prod as any)?.tax_rate_override;
    const taxRate =
      pTax !== undefined && pTax !== null && pTax !== '' && Number(pTax) > 0
        ? Number(pTax)
        : settings.enableTax
          ? Number(settings.vatRate) || 0
          : 0;

    const qty = Number(it.received_quantity) || 0;
    const unitPrice = Number(it.unit_cost ?? prod?.purchase_price ?? 0);

    return {
      id: `grn-${it.id || idx}-${Date.now()}`,
      productId: it.product_id,
      productName: prod?.name || 'صنف',
      productSku: prod?.sku || '',
      quantity: qty,
      unitPrice,
      discount: 0,
      discountPercent: 0,
      uomId: it.uom_id || (prod as any)?.purchase_uom_id || (prod as any)?.base_uom_id || '',
      total: round2(qty * unitPrice),
      taxRate,
      batchNumber: it.batch_number || '',
      expiryDate: it.expiry_date || '',
    };
  });

  const baseNote = `محولة من إذن استلام مخزني رقم: ${grn.grn_number}`;
  const notes = grn.notes?.trim() ? `${baseNote} — ${grn.notes.trim()}` : baseNote;

  return {
    grnId: grn.id,
    grnNumber: grn.grn_number,
    purchaseOrderId: grn.purchase_order_id || null,
    formData: {
      supplierId: grn.vendor_id || '',
      invoiceNumber: grn.vendor_invoice_number?.trim() || '',
      warehouseId: grn.warehouse_id || '',
      date: invoiceDate,
      notes,
      status: 'draft',
      currency: settings.currency || 'EGP',
      exchangeRate: 1,
      paidAmount: 0,
      treasuryAccountId: '',
      discountType: 'fixed',
      discountValue: 0,
    },
    items: mappedItems,
  };
}

/**
 * يبحث عن أي فاتورة مشتريات قائمة مرتبطة بإذن استلام محدد لمنع تكرار الفوترة.
 */
export async function findExistingInvoiceForGrn(
  grnId: string,
  grnNumber: string,
  orgId?: string | null
): Promise<LinkedInvoiceSummary | null> {
  try {
    let query = supabase
      .from('purchase_invoices')
      .select('id, invoice_number, status')
      .eq('grn_id', grnId);

    if (orgId) {
      query = query.eq('organization_id', orgId);
    }

    const { data, error } = await query.limit(1).maybeSingle();
    if (!error && data) {
      return data as LinkedInvoiceSummary;
    }

    if (error && !isMissingColumnError(error)) {
      logger.warn('Error checking existing invoice by grn_id:', error);
    }
  } catch (err) {
    logger.warn('Exception checking existing invoice by grn_id:', err);
  }

  // Fallback إذا لم يُطبق عمود grn_id في قاعدة البيانات بعد: البحث برقم الإذن في الملاحظات
  if (grnNumber) {
    try {
      let noteQuery = supabase
        .from('purchase_invoices')
        .select('id, invoice_number, status')
        .ilike('notes', `%${grnNumber}%`);
      if (orgId) {
        noteQuery = noteQuery.eq('organization_id', orgId);
      }
      const { data: fallbackInv } = await noteQuery.limit(1).maybeSingle();
      if (fallbackInv) {
        return fallbackInv as LinkedInvoiceSummary;
      }
    } catch (err) {
      logger.warn('Fallback GRN invoice lookup failed:', err);
    }
  }

  return null;
}

/**
 * يجلب بيانات إذن الاستلام وبنوده من قاعدة البيانات.
 */
export async function fetchGrnWithItems(
  grnId: string,
  orgId?: string | null
): Promise<{ grn: GrnHeaderRecord; items: GrnItemRecord[] }> {
  let grnQuery = supabase
    .from('goods_receipt_notes')
    .select('*')
    .eq('id', grnId);

  if (orgId) {
    grnQuery = grnQuery.eq('organization_id', orgId);
  }

  const { data: grn, error: grnErr } = await grnQuery.single();
  if (grnErr || !grn) {
    throw new Error(grnErr?.message || 'تعذر العثور على إذن الاستلام المخزني');
  }

  const { data: items, error: itemsErr } = await supabase
    .from('goods_receipt_items')
    .select('id, grn_id, product_id, uom_id, ordered_quantity, received_quantity, rejected_quantity, unit_cost, batch_number, expiry_date')
    .eq('grn_id', grnId);

  if (itemsErr) {
    throw new Error(itemsErr.message || 'تعذر جلب بنود إذن الاستلام');
  }

  return {
    grn: grn as GrnHeaderRecord,
    items: (items || []) as GrnItemRecord[],
  };
}

/**
 * يجلب أذون الاستلام المعتمدة القابلة للتحويل لفاتورة شراء (مع ربط الفواتير الموجودة).
 */
export async function fetchConvertibleGrns(orgId: string): Promise<
  Array<
    GrnHeaderRecord & {
      linked_invoice?: LinkedInvoiceSummary | null;
    }
  >
> {
  const { data: grns, error } = await supabase
    .from('goods_receipt_notes')
    .select('*')
    .eq('organization_id', orgId)
    .eq('status', 'APPROVED')
    .order('created_at', { ascending: false })
    .limit(200);

  if (error) throw error;

  const grnList = (grns || []) as GrnHeaderRecord[];
  const invoiceMap = await fetchLinkedInvoicesByGrnIds(grnList, orgId);

  return grnList.map((g) => ({
    ...g,
    linked_invoice: invoiceMap[g.id] || null,
  }));
}

/**
 * يبني خريطة ربط بين معرف كل إذن استلام والفاتورة المرتبطة به (إن وجدت).
 */
export async function fetchLinkedInvoicesByGrnIds(
  grns: GrnHeaderRecord[],
  orgId?: string | null
): Promise<Record<string, LinkedInvoiceSummary>> {
  const map: Record<string, LinkedInvoiceSummary> = {};
  if (!grns || grns.length === 0) return map;

  const grnIds = grns.map((g) => g.id);

  // 1. محاولة الجلب المباشر عبر عمود grn_id في purchase_invoices
  try {
    let invQuery = supabase
      .from('purchase_invoices')
      .select('id, invoice_number, status, grn_id')
      .in('grn_id', grnIds);

    if (orgId) {
      invQuery = invQuery.eq('organization_id', orgId);
    }

    const { data, error } = await invQuery;
    if (!error && data) {
      for (const row of data as Array<LinkedInvoiceSummary & { grn_id?: string }>) {
        if (row.grn_id) {
          map[row.grn_id] = {
            id: row.id,
            invoice_number: row.invoice_number,
            status: row.status,
          };
        }
      }
      return map;
    }

    if (error && !isMissingColumnError(error)) {
      logger.warn('Failed fetching purchase_invoices by grn_id:', error);
    }
  } catch (err) {
    logger.warn('Exception fetching purchase_invoices by grn_id:', err);
  }

  // 2. Fallback عبر purchase_invoice_id على جدول goods_receipt_notes
  const directInvoiceIds = grns
    .map((g) => g.purchase_invoice_id)
    .filter((id): id is string => Boolean(id));

  if (directInvoiceIds.length > 0) {
    try {
      const { data: invs } = await supabase
        .from('purchase_invoices')
        .select('id, invoice_number, status')
        .in('id', directInvoiceIds);

      if (invs) {
        const invById = new Map((invs as LinkedInvoiceSummary[]).map((inv) => [inv.id, inv]));
        for (const g of grns) {
          if (g.purchase_invoice_id && invById.has(g.purchase_invoice_id)) {
            map[g.id] = invById.get(g.purchase_invoice_id)!;
          }
        }
      }
    } catch (err) {
      logger.warn('Fallback purchase_invoice_id fetch failed:', err);
    }
  }

  // 3. Fallback أخير عبر الملاحظات إذا لم تُطبق التعديلات الهيكلية على قاعدة البيانات بعد
  const unmapped = grns.filter((g) => !map[g.id] && g.grn_number);
  if (unmapped.length > 0) {
    try {
      let noteQuery = supabase
        .from('purchase_invoices')
        .select('id, invoice_number, status, notes')
        .ilike('notes', '%GRN-%')
        .limit(200);
      if (orgId) {
        noteQuery = noteQuery.eq('organization_id', orgId);
      }
      const { data: noteInvs } = await noteQuery;
      if (noteInvs) {
        for (const g of unmapped) {
          const match = (noteInvs as Array<LinkedInvoiceSummary & { notes?: string }>).find(
            (inv) => inv.notes && inv.notes.includes(g.grn_number)
          );
          if (match) {
            map[g.id] = {
              id: match.id,
              invoice_number: match.invoice_number,
              status: match.status,
            };
          }
        }
      }
    } catch (err) {
      logger.warn('Notes fallback GRN link lookup failed:', err);
    }
  }

  return map;
}

/**
 * يربط فاتورة المشتريات بإذن الاستلام في كلا الجدولين بأمان (مع تجاهل أخطاء الأعمدة غير المهاجرة بعد).
 */
export async function linkPurchaseInvoiceToGrn(
  invoiceId: string,
  grnId: string,
  orgId?: string | null
): Promise<void> {
  try {
    let invUpdate = supabase
      .from('purchase_invoices')
      .update({ grn_id: grnId })
      .eq('id', invoiceId);
    if (orgId) invUpdate = invUpdate.eq('organization_id', orgId);
    const { error: invErr } = await invUpdate;
    if (invErr && !isMissingColumnError(invErr)) {
      logger.warn('Could not set grn_id on purchase_invoices:', invErr);
    }
  } catch (err) {
    logger.warn('Non-blocking grn_id update failed:', err);
  }

  try {
    let grnUpdate = supabase
      .from('goods_receipt_notes')
      .update({ purchase_invoice_id: invoiceId })
      .eq('id', grnId);
    if (orgId) grnUpdate = grnUpdate.eq('organization_id', orgId);
    const { error: grnErr } = await grnUpdate;
    if (grnErr && !isMissingColumnError(grnErr)) {
      logger.warn('Could not set purchase_invoice_id on goods_receipt_notes:', grnErr);
    }
  } catch (err) {
    logger.warn('Non-blocking purchase_invoice_id update failed:', err);
  }
}
