import Dexie, { Table } from 'dexie';
import { logger } from '../utils/logger';
import { supabase } from '../supabaseClient';
import { fetchCompleteDataset } from './balanceService';
import { secureStorage } from '../utils/securityMiddleware';
import { getLocalDateString } from '../utils/formatters';

export const isValidUUID = (str: unknown): boolean => {
  if (typeof str !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str.trim());
};

export const isValidNonNilUUID = (str: unknown): boolean => {
  return typeof str === 'string' && isValidUUID(str) && str.trim() !== '00000000-0000-0000-0000-000000000000';
};

const POS_PRODUCT_CACHE_VERSION = 'v3-pastry-unit-cost-filter';

function mapRecordToCachedProduct(p: Record<string, any>): CachedProduct {
  const salesPrice = Number(p.sales_price ?? p.price ?? 0);
  const wac = Number(p.weighted_average_cost || 0);
  const directCost = Number(p.cost || 0);
  const purchasePrice = Number(p.purchase_price || 0);
  const mfgCost = Number(p.manufacturing_cost || 0);
  const resolvedCost = wac || directCost || purchasePrice || mfgCost || 0;
  return {
    id: String(p.id || ''),
    name: String(p.name || ''),
    barcode: (p.barcode as string | null) || null,
    sku: (p.sku as string | null) || null,
    sales_price: salesPrice,
    cost: resolvedCost,
    purchase_price: purchasePrice || resolvedCost,
    weighted_average_cost: wac || undefined,
    manufacturing_cost: mfgCost || undefined,
    category_id: (p.category_id as string | null) || null,
    stock: Number(p.stock ?? 0),
    image_url: (p.image_url as string | null) || null,
    is_scale_item: Boolean(p.is_scale_item),
    plu_number: p.plu_number ? Number(p.plu_number) : null,
    scale_prefix: String(p.scale_prefix || '22'),
    barcode2: (p.barcode2 as string | null) || null,
    age_restricted: Boolean(p.age_restricted),
    tax_rate_override: p.tax_rate_override ? Number(p.tax_rate_override) : null,
    unit_barcodes: Array.isArray(p.unit_barcodes) ? (p.unit_barcodes as Array<{ uom_id?: string; barcode: string; price?: number; uom_name?: string }>) : [],
    offer_price: p.offer_price !== null && p.offer_price !== undefined ? Number(p.offer_price) : null,
    offer_start_date: (p.offer_start_date as string | null) || null,
    offer_end_date: (p.offer_end_date as string | null) || null,
    min_sales_price: Number(p.min_sales_price || 0),
    max_stock_level: Number(p.max_stock_level || 0),
    wholesale_price: Number(p.wholesale_price || 0),
    half_wholesale_price: Number(p.half_wholesale_price || 0),
    warehouse_stock: (p.warehouse_stock as Record<string, number> | null) || null,
    product_type: (p.product_type as string | null) || null,
    item_type: (p.item_type as string | null) || null,
    mfg_type: (p.mfg_type as string | null) || null,
    is_active: p.is_active !== false,
    uom: (p.uom as string | null) || null,
    unit: (p.unit as string | null) || null,
    deleted_at: (p.deleted_at as string | null) || null,
  };
}

export interface QueuedOrder {
  id?: number; // Primary key for IndexedDB
  payload: any; // The data to be sent to Supabase RPC
  createdAt: Date;
  status: 'pending' | 'syncing' | 'synced' | 'failed';
  attempts: number;
  lastAttempt?: Date;
  error?: string;
}

export interface CachedProduct {
  id: string;
  name: string;
  barcode: string | null;
  sku: string | null;
  sales_price: number;
  cost: number;
  purchase_price?: number | null;
  weighted_average_cost?: number | null;
  manufacturing_cost?: number | null;
  category_id: string | null;
  stock: number;
  image_url?: string | null;
  is_scale_item?: boolean;
  plu_number?: number | null;
  scale_prefix?: string | null;
  barcode2?: string | null;
  age_restricted?: boolean;
  tax_rate_override?: number | null;
  unit_barcodes?: Array<{ uom_id?: string; barcode: string; price?: number; uom_name?: string }>;
  offer_price?: number | null;
  offer_start_date?: string | null;
  offer_end_date?: string | null;
  min_sales_price?: number;
  max_stock_level?: number;
  wholesale_price?: number;
  half_wholesale_price?: number;
  warehouse_stock?: Record<string, number> | null;
  product_type?: string | null;
  item_type?: string | null;
  mfg_type?: string | null;
  is_active?: boolean;
  uom?: string | null;
  unit?: string | null;
  deleted_at?: string | null;
}

export interface QueuedMedicalItem {
  id?: number;
  payload: Record<string, any>;
  createdAt: Date;
  status: 'pending' | 'syncing' | 'synced' | 'failed';
  attempts: number;
  lastAttempt?: Date;
  error?: string;
}

class OfflineDB extends Dexie {
  queuedOrders!: Table<QueuedOrder>;
  products!: Table<CachedProduct, string>;
  himsPatients!: Table<any, string>; // Cache for offline patient search
  queuedPatients!: Table<QueuedMedicalItem>;
  queuedVisits!: Table<QueuedMedicalItem>;
  queuedClinicalNotes!: Table<QueuedMedicalItem>;
  queuedPrescriptions!: Table<QueuedMedicalItem>;
  queuedLabOrders!: Table<QueuedMedicalItem>;
  queuedRadiologyOrders!: Table<QueuedMedicalItem>;

  constructor() {
    super('TriProOfflineDB');
    this.version(6).stores({
      queuedOrders: '++id, status, createdAt',
      products: 'id, barcode, sku, name, plu_number, is_scale_item, barcode2',
      himsPatients: 'id, national_id, full_name, phone',
      queuedPatients: '++id, status, createdAt',
      queuedVisits: '++id, status, createdAt',
      queuedClinicalNotes: '++id, status, createdAt',
      queuedPrescriptions: '++id, status, createdAt',
      queuedLabOrders: '++id, status, createdAt',
      queuedRadiologyOrders: '++id, status, createdAt',
    });
  }
}

let cachedServerTimeDelta: number = 0;
try {
  const storedDelta = secureStorage.getItem<number>('tripro_server_time_delta');
  if (typeof storedDelta === 'number' && !isNaN(storedDelta)) {
    cachedServerTimeDelta = storedDelta;
  }
} catch (_) {}

export const db = new OfflineDB();

const inFlightProductSyncs = new Map<string, Promise<void>>();

export const offlineService = {
  /**
   * Retrieves the current calibrated server-time delta (in milliseconds).
   */
  getServerTimeDelta(): number {
    return cachedServerTimeDelta;
  },

  /**
   * Updates and persists the server-time calibration delta (in milliseconds).
   */
  setServerTimeDelta(deltaMs: number) {
    if (typeof deltaMs === 'number' && !isNaN(deltaMs)) {
      cachedServerTimeDelta = Math.round(deltaMs);
      try {
        secureStorage.setItem('tripro_server_time_delta', cachedServerTimeDelta);
      } catch (_) {}
    }
  },

  /**
   * Returns a calibrated Date adjusted for any clock skew between client and server.
   */
  getCalibratedDate(): Date {
    return new Date(Date.now() + cachedServerTimeDelta);
  },

  /**
   * Calibrates client clock against server time when online.
   * Calculates round-trip latency and stores the offset.
   */
  async calibrateServerTime(): Promise<number> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return cachedServerTimeDelta;
    }

    try {
      const clientStart = Date.now();
      let serverMs: number | null = null;

      try {
        const { data, error } = await supabase.rpc('get_server_time');
        if (!error && data) {
          serverMs = new Date(data).getTime();
        }
      } catch (_) {}

      if (serverMs && !isNaN(serverMs)) {
        const clientEnd = Date.now();
        const roundTripLatency = (clientEnd - clientStart) / 2;
        const delta = Math.round(serverMs - (clientStart + roundTripLatency));
        this.setServerTimeDelta(delta);
        logger.log(`Server time calibrated. Clock skew offset: ${delta}ms`);
        return delta;
      }
    } catch (e) {
      logger.warn('Failed to calibrate server time:', e);
    }
    return cachedServerTimeDelta;
  },

  /**
   * Returns clock skew in minutes for diagnostic monitoring.
   */
  getServerTimeSkewMinutes(): number {
    return Math.round(cachedServerTimeDelta / 60000);
  },
  /**
   * Resolves the real, valid organization UUID for syncing offline records.
   */
  async resolveActiveOrganizationId(candidate?: string | null): Promise<string | null> {
    if (isValidNonNilUUID(candidate) && candidate !== 'org-default-offline') {
      this.setLastValidOrgId(candidate!);
      return candidate!;
    }

    // 1. Try secureStorage / localStorage cached valid org ID
    const cachedLastOrg = secureStorage.getItem<string>('tripro_last_valid_org_id');
    if (isValidNonNilUUID(cachedLastOrg)) return cachedLastOrg!;

    const localLastOrg = typeof window !== 'undefined' ? window.localStorage?.getItem('tripro_last_valid_org_id') : null;
    if (isValidNonNilUUID(localLastOrg)) return localLastOrg!;

    const cachedActiveOrg = secureStorage.getItem<string>('tripro_active_org_id');
    if (isValidNonNilUUID(cachedActiveOrg) && cachedActiveOrg !== 'org-default-offline') return cachedActiveOrg!;

    const cachedProfile = secureStorage.getItem<any>('tripro_cached_user_profile');
    if (isValidNonNilUUID(cachedProfile?.organization_id)) return cachedProfile.organization_id;

    // 2. If online, fetch from Supabase
    if (navigator.onLine) {
      try {
        const { data: authData } = await supabase.auth.getUser();
        if (authData?.user) {
          if (isValidNonNilUUID(authData.user.user_metadata?.org_id)) {
            const orgId = authData.user.user_metadata.org_id;
            this.setLastValidOrgId(orgId);
            return orgId;
          }
          const { data: prof } = await supabase.from('profiles').select('organization_id').eq('id', authData.user.id).maybeSingle();
          if (prof && isValidNonNilUUID(prof.organization_id)) {
            this.setLastValidOrgId(prof.organization_id);
            return prof.organization_id;
          }
        }
        // 🛡️ صمام أمان عزل المنشآت: يُحظر نهائياً الربط التلقائي بأول منشأة في قاعدة البيانات لمنع اختلاط بيانات الشركات
        logger.warn('[offlineService] Could not resolve user organization ID. Halting fallback to prevent cross-tenant data corruption.');
      } catch (e) {
        logger.warn('Failed to resolve online organization UUID:', e);
      }
    }
    return null;
  },

  setLastValidOrgId(orgId: string) {
    if (isValidNonNilUUID(orgId)) {
      try {
        secureStorage.setItem('tripro_last_valid_org_id', orgId);
        window.localStorage?.setItem('tripro_last_valid_org_id', JSON.stringify(orgId));
      } catch (e) {}
    }
  },

  /**
   * Sanitizes order payload to prevent UUID syntax errors (like 'org-default-offline')
   */
  async sanitizeOrderPayload(payload: Record<string, any>, resolvedOrgId: string | null): Promise<Record<string, any>> {
    const sanitized = { ...payload };

    // 1. Organization ID
    const currentOrg = sanitized.orgId || sanitized.organization_id || sanitized.p_org_id;
    if (!isValidNonNilUUID(currentOrg) || currentOrg === 'org-default-offline') {
      if (resolvedOrgId) {
        sanitized.orgId = resolvedOrgId;
        sanitized.organization_id = resolvedOrgId;
        if (sanitized.p_org_id !== undefined) sanitized.p_org_id = resolvedOrgId;
      }
    }

    // 2. User ID
    const currentUserId = sanitized.userId || sanitized.user_id || sanitized.p_user_id;
    if (!isValidNonNilUUID(currentUserId)) {
      let validUserId: string | null = null;
      try {
        const { data: authData } = await supabase.auth.getUser();
        if (authData?.user && isValidNonNilUUID(authData.user.id)) {
          validUserId = authData.user.id;
        }
      } catch (e) {}
      if (!validUserId) {
        const cachedUser = secureStorage.getItem<any>('tripro_cached_user_profile');
        if (isValidNonNilUUID(cachedUser?.id)) validUserId = cachedUser.id;
      }
      sanitized.userId = validUserId;
      sanitized.user_id = validUserId;
      if (sanitized.p_user_id !== undefined) sanitized.p_user_id = validUserId;
    }

    // 3. Warehouse ID
    const whId = sanitized.warehouseId || sanitized.warehouse_id || sanitized.p_warehouse_id;
    if (!isValidNonNilUUID(whId)) {
      let validWhId: string | null = null;
      const targetOrg = sanitized.orgId || resolvedOrgId;
      if (targetOrg && isValidNonNilUUID(targetOrg)) {
        try {
          const { data: wh } = await supabase.from('warehouses').select('id').eq('organization_id', targetOrg).limit(1).maybeSingle();
          if (wh?.id && isValidNonNilUUID(wh.id)) validWhId = wh.id;
        } catch (e) {}
      }
      sanitized.warehouseId = validWhId;
      sanitized.warehouse_id = validWhId;
      if (sanitized.p_warehouse_id !== undefined) sanitized.p_warehouse_id = validWhId;
    }

    // 4. Customer ID
    const custId = sanitized.customerId || sanitized.customer_id || sanitized.p_customer_id;
    if (!isValidNonNilUUID(custId)) {
      sanitized.customerId = null;
      sanitized.customer_id = null;
      if (sanitized.p_customer_id !== undefined) sanitized.p_customer_id = null;
    }

    // 5. Shift ID & Terminal ID
    const shiftId = sanitized.shift_id || sanitized.shiftId || sanitized.p_shift_id;
    if (!isValidNonNilUUID(shiftId)) {
      sanitized.shift_id = null;
      sanitized.shiftId = null;
      if (sanitized.p_shift_id !== undefined) sanitized.p_shift_id = null;
    }
    const termId = sanitized.terminal_id || sanitized.terminalId || sanitized.p_terminal_id;
    if (!isValidNonNilUUID(termId)) {
      sanitized.terminal_id = null;
      sanitized.terminalId = null;
      if (sanitized.p_terminal_id !== undefined) sanitized.p_terminal_id = null;
    }

    // 6. Items
    const rawItems = sanitized.items || sanitized.p_items || [];
    if (Array.isArray(rawItems)) {
      const sanitizedItems: Array<Record<string, unknown>> = [];
      const targetOrg = sanitized.orgId || resolvedOrgId;
      for (const item of rawItems) {
        let pId = item.product_id;
        if (!isValidNonNilUUID(pId)) {
          if (targetOrg && (item.barcode || item.name)) {
            try {
              const { data: foundProd } = await supabase
                .from('products')
                .select('id')
                .eq('organization_id', targetOrg)
                .or(`barcode.eq.${item.barcode || item.product_id},name.eq.${item.name || ''}`)
                .limit(1)
                .maybeSingle();
              if (foundProd?.id && isValidNonNilUUID(foundProd.id)) {
                pId = foundProd.id;
              }
            } catch (e) {}
          }
        }
        sanitizedItems.push({
          ...item,
          product_id: isValidNonNilUUID(pId) ? pId : null,
          uom_id: isValidNonNilUUID(item.uom_id) ? item.uom_id : null
        });
      }
      sanitized.items = sanitizedItems.filter(i => i.product_id !== null);
      if (sanitized.p_items) sanitized.p_items = sanitized.items;
    }

    return sanitized;
  },

  /**
   * Resilient fallback to sync a POS order using complete_pos_sale_atomic or direct table insertion
   * (bypasses any legacy schema dependency like public.terminals)
   */
  async syncViaCompletePosSaleAtomic(sanitizedPayload: Record<string, any>): Promise<{ success: boolean; order_number?: string; error?: string }> {
    try {
      const rawItems = sanitizedPayload.items || sanitizedPayload.p_items || [];
      const items = rawItems.map((i: Record<string, any>) => ({
        product_id: i.product_id,
        quantity: Number(i.quantity || 1),
        unit_price: Number(i.unit_price || i.price || 0),
        unit_cost: Number(i.unit_cost || 0),
        uom_id: i.uom_id || null,
        notes: i.notes || null
      })).filter((i: Record<string, any>) => i.product_id);

      if (items.length === 0) {
        return { success: false, error: 'لا توجد أصناف صالحة في الطلب' };
      }

      const totalPaid = Number(sanitizedPayload.paymentAmount || sanitizedPayload.total || sanitizedPayload.grand_total || 0);
      const targetOrg = sanitizedPayload.orgId || sanitizedPayload.organization_id;

      // 1. Try complete_pos_sale_atomic first
      const rawPayments = Array.isArray(sanitizedPayload.payments) && sanitizedPayload.payments.length > 0
        ? sanitizedPayload.payments
        : null;
      const validCashAccountId = isValidNonNilUUID(sanitizedPayload.cash_account_id) ? sanitizedPayload.cash_account_id : null;

      try {
        const { data: atomicData, error: atomicErr } = await supabase.rpc('complete_pos_sale_atomic', {
          p_items: items,
          p_org_id: targetOrg,
          p_user_id: sanitizedPayload.userId || sanitizedPayload.user_id,
          p_warehouse_id: (sanitizedPayload.warehouseId && sanitizedPayload.warehouseId !== '00000000-0000-0000-0000-000000000000') ? sanitizedPayload.warehouseId : null,
          p_customer_id: sanitizedPayload.customerId || sanitizedPayload.customer_id || null,
          p_payment_method: sanitizedPayload.paymentMethod || sanitizedPayload.payment_method || 'CASH',
          p_payment_amount: totalPaid,
          p_shift_id: sanitizedPayload.shift_id || null,
          p_terminal_id: sanitizedPayload.terminal_id || null,
          p_total_discount: Number(sanitizedPayload.totalDiscount || sanitizedPayload.total_discount || 0),
          p_notes: sanitizedPayload.notes || 'مبيعات كاشير أوفلاين تمت مزامنتها تلقائياً',
          p_cash_account_id: validCashAccountId,
          p_tax: Number(sanitizedPayload.tax || sanitizedPayload.total_tax || 0),
          p_payments: rawPayments,
          p_delivery_fee: Number(sanitizedPayload.deliveryFee || sanitizedPayload.delivery_fee || 0),
          p_discount_approved_by: sanitizedPayload.discountApprovedBy || sanitizedPayload.discount_approved_by || null,
          p_discount_percent: Number(sanitizedPayload.discountPercent || sanitizedPayload.discount_percent || 0),
        });

        if (!atomicErr && atomicData?.success) {
          return { success: true, order_number: atomicData.order_number };
        }
        if (atomicErr) {
          logger.warn('complete_pos_sale_atomic error in offline fallback:', atomicErr.message);
        }
      } catch (atomicException) {
        logger.warn('complete_pos_sale_atomic exception in offline fallback:', atomicException);
      }

      // 2. Direct Table Insertion Fallback (Absolute Safety Net)
      const orderNum = `ORD-${Date.now().toString().slice(-6)}`;
      const { data: ord, error: ordErr } = await supabase.from('orders').insert({
        order_number: orderNum,
        order_type: Number(sanitizedPayload.deliveryFee || sanitizedPayload.delivery_fee || 0) > 0 ? 'DELIVERY' : 'TAKEAWAY',
        status: 'PAID',
        subtotal: Number(sanitizedPayload.subtotal || totalPaid),
        total_tax: Number(sanitizedPayload.tax || sanitizedPayload.total_tax || 0),
        grand_total: totalPaid,
        total_discount: Number(sanitizedPayload.totalDiscount || sanitizedPayload.total_discount || 0),
        delivery_fee: Number(sanitizedPayload.deliveryFee || sanitizedPayload.delivery_fee || 0),
        discount_approved_by: sanitizedPayload.discountApprovedBy || sanitizedPayload.discount_approved_by || null,
        discount_percent: Number(sanitizedPayload.discountPercent || sanitizedPayload.discount_percent || 0),
        user_id: sanitizedPayload.userId || sanitizedPayload.user_id || null,
        organization_id: targetOrg,
        customer_id: sanitizedPayload.customerId || sanitizedPayload.customer_id || null,
        warehouse_id: (sanitizedPayload.warehouseId && sanitizedPayload.warehouseId !== '00000000-0000-0000-0000-000000000000') ? sanitizedPayload.warehouseId : null,
        notes: sanitizedPayload.notes || 'مبيعات كاشير أوفلاين تمت مزامنتها تلقائياً',
        is_offline: true
      }).select('id, order_number').single();

      if (ordErr || !ord) {
        throw ordErr || new Error('فشل إدراج رأس الطلب في قاعدة البيانات');
      }

      const orderItems: Array<Record<string, any>> = [];
      let totalFallbackCogs = 0;
      let resolvedProductInvAcc: string | null = null;
      let resolvedProductCogsAcc: string | null = null;

      for (const i of items) {
        let unitCost = Number(i.unit_cost || 0);
        try {
          const { data: prodCostRow } = await supabase
            .from('products')
            .select('cost, purchase_price, weighted_average_cost, manufacturing_cost, inventory_account_id, cogs_account_id')
            .eq('id', i.product_id)
            .maybeSingle();
          if (prodCostRow) {
            if (unitCost <= 0) {
              unitCost =
                Number(prodCostRow.weighted_average_cost || 0) ||
                Number(prodCostRow.cost || 0) ||
                Number(prodCostRow.purchase_price || 0) ||
                Number(prodCostRow.manufacturing_cost || 0);
            }
            if (!resolvedProductInvAcc && prodCostRow.inventory_account_id) {
              resolvedProductInvAcc = prodCostRow.inventory_account_id;
            }
            if (!resolvedProductCogsAcc && prodCostRow.cogs_account_id) {
              resolvedProductCogsAcc = prodCostRow.cogs_account_id;
            }
          }
        } catch {}

        const qtyNum = Number(i.quantity || 1);
        const unitPriceNum = Number(i.unit_price || 0);
        totalFallbackCogs += qtyNum * unitCost;
        orderItems.push({
          order_id: ord.id,
          product_id: i.product_id,
          quantity: qtyNum,
          unit_price: unitPriceNum,
          total_price: Number((qtyNum * unitPriceNum).toFixed(2)),
          unit_cost: unitCost,
          uom_id: i.uom_id || null,
          notes: i.notes || null,
          organization_id: targetOrg
        });
      }
      await supabase.from('order_items').insert(orderItems);

      try {
        if (rawPayments) {
          const paymentRows = rawPayments
            .filter((p: Record<string, any>) => Number(p.amount || 0) > 0)
            .map((p: Record<string, any>) => ({
              order_id: ord.id,
              amount: Number(p.amount),
              payment_method: p.method || sanitizedPayload.paymentMethod || 'CASH',
              sub_method: p.sub_method || p.method || null,
              status: 'COMPLETED',
              organization_id: targetOrg,
              cash_account_id: validCashAccountId,
              shift_id: sanitizedPayload.shift_id || null,
            }));
          if (paymentRows.length > 0) {
            await supabase.from('payments').insert(paymentRows);
          }
        } else {
          await supabase.from('payments').insert({
            order_id: ord.id,
            amount: totalPaid,
            payment_method: sanitizedPayload.paymentMethod || sanitizedPayload.payment_method || 'CASH',
            status: 'COMPLETED',
            organization_id: targetOrg,
            cash_account_id: validCashAccountId,
            shift_id: sanitizedPayload.shift_id || null,
          });
        }
      } catch (pErr) {
        logger.warn('Payment insert warning:', pErr);
      }

      // 📦 خصم أرصدة المخزون (الرصيد العام + warehouse_stock للفرع) للأصناف المباعة في المسار الاحتياطي
      const targetWhId = sanitizedPayload.warehouse_id ? String(sanitizedPayload.warehouse_id) : null;
      for (const item of orderItems) {
        try {
          const { data: prod } = await supabase
            .from('products')
            .select('stock, warehouse_stock')
            .eq('id', item.product_id)
            .eq('organization_id', targetOrg)
            .maybeSingle();

          if (prod && typeof prod.stock === 'number') {
            const updatePayload: Record<string, unknown> = {
              stock: prod.stock - item.quantity,
            };
            if (targetWhId) {
              const currentWStock =
                prod.warehouse_stock && typeof prod.warehouse_stock === 'object' && !Array.isArray(prod.warehouse_stock)
                  ? { ...(prod.warehouse_stock as Record<string, number>) }
                  : {};
              currentWStock[targetWhId] = Number(currentWStock[targetWhId] || 0) - Number(item.quantity || 0);
              updatePayload.warehouse_stock = currentWStock;
            }
            const { error: stkUpdErr } = await supabase
              .from('products')
              .update(updatePayload)
              .eq('id', item.product_id)
              .eq('organization_id', targetOrg);
            if (stkUpdErr) {
              logger.warn('[offlineService] Stock update failed:', stkUpdErr);
            }
          }
        } catch (stkErr) {
          logger.warn('[offlineService] Warning updating fallback stock:', stkErr);
        }
      }

      // 📑 إنشاء قيد اليومية المحاسبي لضمان ظهور مبيعات الكاشير الأوفلاين في ميزان المراجعة
      try {
        const { data: companySettings } = await supabase
          .from('company_settings')
          .select('default_treasury_id, account_mappings')
          .eq('organization_id', targetOrg)
          .maybeSingle();

        const defaultCashAccId = sanitizedPayload.cash_account_id || 
          companySettings?.account_mappings?.cash_account_id || 
          companySettings?.default_treasury_id;

        let cashAccId = defaultCashAccId;
        if (!cashAccId) {
          const { data: cashAcc } = await supabase
            .from('accounts')
            .select('id')
            .eq('organization_id', targetOrg)
            .or('code.eq.1111,code.like.111%,name.ilike.%صندوق%,name.ilike.%خزينة%')
            .limit(1)
            .maybeSingle();
          cashAccId = cashAcc?.id;
        }

        let salesRevenueAccId = companySettings?.account_mappings?.sales_revenue_account_id;
        if (!salesRevenueAccId) {
          const { data: revAcc } = await supabase
            .from('accounts')
            .select('id')
            .eq('organization_id', targetOrg)
            .or('code.eq.4111,code.like.41%,name.ilike.%مبيعات%')
            .limit(1)
            .maybeSingle();
          salesRevenueAccId = revAcc?.id;
        }

        const taxAmount = Number(sanitizedPayload.tax || sanitizedPayload.total_tax || 0);
        let vatAccId = companySettings?.account_mappings?.vat_output_account_id;
        if (taxAmount > 0 && !vatAccId) {
          const { data: vatAcc } = await supabase
            .from('accounts')
            .select('id')
            .eq('organization_id', targetOrg)
            .or('code.eq.2231,name.ilike.%ضريبة%,name.ilike.%قيمة مضافة%')
            .limit(1)
            .maybeSingle();
          vatAccId = vatAcc?.id;
        }

        if (cashAccId && salesRevenueAccId && totalPaid > 0) {
          const { data: je, error: jeErr } = await supabase
            .from('journal_entries')
            .insert({
              transaction_date: getLocalDateString(),
              description: `مبيعات كاشير أوفلاين مزامنة - طلب رقم ${ord.order_number}`,
              status: 'posted',
              is_posted: true,
              organization_id: targetOrg,
              related_document_id: ord.id,
              related_document_type: 'pos_order'
            })
            .select('id')
            .single();

          if (!jeErr && je?.id) {
            const lines: Array<Record<string, any>> = [
              {
                organization_id: targetOrg,
                journal_entry_id: je.id,
                account_id: cashAccId,
                debit: totalPaid,
                credit: 0,
                description: `تحصيل نقدي - طلب ${ord.order_number}`
              }
            ];

            const netRevenue = totalPaid - taxAmount;
            if (taxAmount > 0 && vatAccId) {
              lines.push({
                organization_id: targetOrg,
                journal_entry_id: je.id,
                account_id: salesRevenueAccId,
                debit: 0,
                credit: netRevenue,
                description: `إيراد مبيعات - طلب ${ord.order_number}`
              });
              lines.push({
                organization_id: targetOrg,
                journal_entry_id: je.id,
                account_id: vatAccId,
                debit: 0,
                credit: taxAmount,
                description: `ضريبة القيمة المضافة - طلب ${ord.order_number}`
              });
            } else {
              lines.push({
                organization_id: targetOrg,
                journal_entry_id: je.id,
                account_id: salesRevenueAccId,
                debit: 0,
                credit: totalPaid,
                description: `إيراد مبيعات - طلب ${ord.order_number}`
              });
            }

            // إضافة سطري تكلفة البضاعة المباعة والمخزون (COGS) عند توفر التكلفة
            if (totalFallbackCogs > 0) {
              let cogsAccId = resolvedProductCogsAcc || companySettings?.account_mappings?.COGS;
              if (!cogsAccId) {
                const { data: cogsAcc } = await supabase
                  .from('accounts')
                  .select('id')
                  .eq('organization_id', targetOrg)
                  .not('is_group', 'is', true)
                  .or('code.eq.511,code.eq.5101,code.eq.501,name.ilike.%تكلفة المبيعات%,name.ilike.%تكلفة البضاعة%')
                  .limit(1)
                  .maybeSingle();
                cogsAccId = cogsAcc?.id;
              }
              let invAccId = resolvedProductInvAcc || companySettings?.account_mappings?.INVENTORY_FINISHED_GOODS || companySettings?.account_mappings?.INVENTORY;
              if (!invAccId) {
                const { data: invAcc } = await supabase
                  .from('accounts')
                  .select('id')
                  .eq('organization_id', targetOrg)
                  .not('is_group', 'is', true)
                  .or('code.eq.10302,code.eq.1213,code.eq.10301,code.eq.103,name.ilike.%مخزون%')
                  .limit(1)
                  .maybeSingle();
                invAccId = invAcc?.id;
              }
              if (cogsAccId && invAccId) {
                const roundedCogs = Number(totalFallbackCogs.toFixed(2));
                lines.push({
                  organization_id: targetOrg,
                  journal_entry_id: je.id,
                  account_id: cogsAccId,
                  debit: roundedCogs,
                  credit: 0,
                  description: `تكلفة البضاعة المباعة - طلب ${ord.order_number}`
                });
                lines.push({
                  organization_id: targetOrg,
                  journal_entry_id: je.id,
                  account_id: invAccId,
                  debit: 0,
                  credit: roundedCogs,
                  description: `صرف مخزون مبيعات - طلب ${ord.order_number}`
                });
              }
            }

            const { error: jLinesErr } = await supabase.from('journal_lines').insert(lines);
            if (jLinesErr) {
              logger.warn('[offlineService] journal_lines insert warning:', jLinesErr);
            }
          }
        }
      } catch (jeEx) {
        logger.warn('[offlineService] Fallback journal entry generation warning:', jeEx);
      }

      return { success: true, order_number: ord.order_number };
    } catch (err) {
      return { success: false, error: err?.message || 'فشلت المزامنة عبر كافة المسارات البديلة' };
    }
  },


  /**
   * Adds a new order to the offline queue.
   */
  async queueOrder(orderPayload: Record<string, any>): Promise<void> {
    try {
      // Auto-attach last valid org ID if current orgId is missing or mock offline string
      const lastValidOrg = secureStorage.getItem<string>('tripro_last_valid_org_id') || 
        (typeof window !== 'undefined' ? window.localStorage?.getItem('tripro_last_valid_org_id') : null);
      if (lastValidOrg && (!isValidNonNilUUID(orderPayload.orgId) || orderPayload.orgId === 'org-default-offline')) {
        orderPayload.orgId = lastValidOrg;
      }
      if (lastValidOrg && (!isValidNonNilUUID(orderPayload.organization_id) || orderPayload.organization_id === 'org-default-offline')) {
        orderPayload.organization_id = lastValidOrg;
      }

      // 🕒 Calibrate order timestamp to eliminate local clock skew errors
      const calibratedDate = this.getCalibratedDate();
      if (!orderPayload.created_at) {
        orderPayload.created_at = calibratedDate.toISOString();
      }
      if (!orderPayload.date) {
        orderPayload.date = calibratedDate.toISOString().split('T')[0];
      }

      await db.queuedOrders.add({
        payload: orderPayload,
        createdAt: calibratedDate,
        status: 'pending',
        attempts: 0,
      });
      logger.log('Order queued for offline sync.');
    } catch (error) {
      logger.error('Failed to queue order:', error);
      throw new Error('Failed to save order locally.');
    }
  },

  /**
   * Re-attempts syncing of all failed items after sanitizing them.
   */
  async retryFailedOrders(): Promise<void> {
    const failedOrders = await db.queuedOrders.where('status').equals('failed').toArray();
    for (const order of failedOrders) {
      if (order.id) {
        await db.queuedOrders.update(order.id, { status: 'pending', error: undefined });
      }
    }
    await this.processQueue();
  },

  /**
   * Invalidates the local POS products sync TTL so the next POS open pulls fresh products & categories.
   */
  invalidateProductsCache(orgId?: string | null): void {
    if (!orgId) return;
    secureStorage.removeItem(`tripro_products_last_synced_${orgId}`);
  },

  /**
   * Syncs products from Supabase and stores them locally in IndexedDB.
   * مزامنة الأصناف محلياً مع ترشيد استهلاك الباندويث (Smart TTL & Selective Columns)
   */
  async syncProductsLocally(orgId: string, force: boolean = false): Promise<void> {
    if (!navigator.onLine || !orgId) return;

    const existingSync = inFlightProductSyncs.get(orgId);
    if (existingSync) {
      if (!force) {
        return existingSync;
      }
      try {
        await existingSync;
      } catch {
        // Proceed with forced sync after previous run settles
      }
    }

    const syncPromise = (async () => {
      const SYNC_CACHE_KEY = `tripro_products_last_synced_${orgId}`;
      const SYNC_VER_KEY = `tripro_products_cache_version_${orgId}`;
      const SYNC_TTL_MS = 15 * 60 * 1000; // 15 دقيقة كاش محلي لضمان سرعة رصد التحويلات المخزنية في نقطة البيع
      const lastSyncTimeStr = secureStorage.getItem<string>(SYNC_CACHE_KEY);
      const cachedVersion = secureStorage.getItem<string>(SYNC_VER_KEY);
      const lastSyncTime = lastSyncTimeStr ? parseInt(lastSyncTimeStr, 10) : 0;
      const isFresh =
        cachedVersion === POS_PRODUCT_CACHE_VERSION &&
        lastSyncTime > 0 &&
        (Date.now() - lastSyncTime < SYNC_TTL_MS);

      if (!force && isFresh) {
        try {
          const localCount = await db.products.count();
          if (localCount > 0) {
            logger.log(`[offlineService] كاش المنتجات المحلي سليم ومحدث (${localCount} صنف، تم التحديث قبل ${Math.round((Date.now() - lastSyncTime) / 60000)} دقيقة). تم تخطي إعادة السحب عبر الشبكة.`);
            return;
          }
        } catch {
          // إذا فشل فحص قاعدة البيانات المحلية يتم المتابعة
        }
      }

      try {
        let data: Array<Record<string, unknown>> | null = null;
        const POS_CORE_COLUMNS = 'id, organization_id, name, barcode, sku, sales_price, cost, purchase_price, weighted_average_cost, manufacturing_cost, category_id, stock, image_url, is_scale_item, plu_number, scale_prefix, barcode2, age_restricted, tax_rate_override, unit_barcodes, offer_price, offer_start_date, offer_end_date, min_sales_price, max_stock_level, wholesale_price, half_wholesale_price, warehouse_stock, is_produced, is_active, track_inventory, uom, unit, product_type, item_type, mfg_type';
        
        // 1. مزامنة أعمدة البيع الأساسية المحددة لترشيد حزمة الشبكة Egress
        try {
          const allData = await fetchCompleteDataset<Record<string, unknown>>(async (from, to) =>
            supabase
              .from('products')
              .select(POS_CORE_COLUMNS)
              .eq('organization_id', orgId)
              .is('deleted_at', null)
              .range(from, to)
          );
          if (allData && allData.length > 0) {
            data = allData;
          }
        } catch (e) {
          logger.warn('Offline product sync selective columns notice, attempting fallback columns:', e);
        }

        if (!data || data.length === 0) {
          // Fallback: fetch with safe core columns while still preserving type/unit/cost filtering fields
          const fallbackData = await fetchCompleteDataset<Record<string, unknown>>(async (from, to) =>
            supabase
              .from('products')
              .select('id, name, barcode, sku, sales_price, cost, purchase_price, weighted_average_cost, manufacturing_cost, category_id, stock, image_url, is_active, product_type, item_type, mfg_type, is_scale_item, unit, uom')
              .eq('organization_id', orgId)
              .is('deleted_at', null)
              .range(from, to)
          );
          data = fallbackData || [];
        }
        
        if (data && data.length > 0) {
          const uniqueMap = new Map<string, CachedProduct>();
          for (const rec of data) {
            const mapped = mapRecordToCachedProduct(rec);
            if (mapped.id) {
              uniqueMap.set(mapped.id, mapped);
            }
          }
          const productsToCache = Array.from(uniqueMap.values());
          await db.transaction('rw', db.products, async () => {
            await db.products.clear();
            await db.products.bulkPut(productsToCache);
          });
          secureStorage.setItem(SYNC_CACHE_KEY, Date.now().toString());
          secureStorage.setItem(SYNC_VER_KEY, POS_PRODUCT_CACHE_VERSION);
          logger.log(`Synced ${productsToCache.length} products locally.`);
        }
      } catch (error) {
        logger.error('Failed to sync products locally:', error);
      }
    })();

    inFlightProductSyncs.set(orgId, syncPromise);
    try {
      await syncPromise;
    } finally {
      if (inFlightProductSyncs.get(orgId) === syncPromise) {
        inFlightProductSyncs.delete(orgId);
      }
    }
  },

  /**
   * تعديل رصيد الأصناف في IndexedDB المحلي (الإجمالي + مستودع الفرع المرتبط بالكاشير)
   * مباشرة بعد البيع أو المرتجع دون انتظار دورة المزامنة الكاملة.
   */
  async adjustLocalProductStock(
    deltas: Array<{ productId: string; quantityDelta: number }>,
    warehouseId?: string | null
  ): Promise<void> {
    if (!Array.isArray(deltas) || deltas.length === 0) return;

    const mergedDeltas = new Map<string, number>();
    for (const entry of deltas) {
      if (!entry?.productId) continue;
      const delta = Number(entry.quantityDelta);
      if (!Number.isFinite(delta) || delta === 0) continue;
      mergedDeltas.set(entry.productId, (mergedDeltas.get(entry.productId) ?? 0) + delta);
    }
    if (mergedDeltas.size === 0) return;

    try {
      const productIds = Array.from(mergedDeltas.keys());
      await db.transaction('rw', db.products, async () => {
        const existing = await db.products.bulkGet(productIds);
        const updatedProducts: CachedProduct[] = [];

        for (const item of existing) {
          if (!item) continue;
          const delta = mergedDeltas.get(item.id) ?? 0;
          if (delta === 0) continue;

          const nextStock = Number((Number(item.stock ?? 0) + delta).toFixed(4));
          const nextWhStock: Record<string, number> =
            item.warehouse_stock && typeof item.warehouse_stock === 'object'
              ? { ...item.warehouse_stock }
              : {};

          if (warehouseId) {
            const currentWhStock = Number(nextWhStock[warehouseId] ?? 0);
            nextWhStock[warehouseId] = Number((currentWhStock + delta).toFixed(4));
          }

          updatedProducts.push({
            ...item,
            stock: nextStock,
            warehouse_stock: nextWhStock,
          });
        }

        if (updatedProducts.length > 0) {
          await db.products.bulkPut(updatedProducts);
        }
      });
    } catch (err) {
      logger.warn('Failed to adjust local Dexie product stock:', err);
    }
  },

  /**
   * Syncs patients from Supabase to IndexedDB for offline HIMS visits check-in.
   */
  async syncPatientsLocally(orgId: string): Promise<void> {
    if (!navigator.onLine) return;
    try {
      const { data, error } = await supabase
        .from('hims_patients')
        .select('id, national_id, full_name, phone, dob, gender, blood_type')
        .eq('organization_id', orgId);

      if (error) throw error;

      if (data) {
        await db.himsPatients.clear();
        await db.himsPatients.bulkAdd(data);
        logger.log(`Synced ${data.length} patients locally for HIMS.`);
      }
    } catch (error) {
      logger.error('Failed to sync HIMS patients locally:', error);
    }
  },

  /**
   * Queues an offline HIMS patient registration.
   */
  async queuePatient(patientPayload: Record<string, any>): Promise<void> {
    try {
      await db.queuedPatients.add({
        payload: patientPayload,
        createdAt: new Date(),
        status: 'pending',
        attempts: 0,
      });
      logger.log('Patient registration queued for offline sync.');
    } catch (error) {
      logger.error('Failed to queue patient:', error);
      throw new Error('Failed to save patient locally.');
    }
  },

  /**
   * Queues an offline HIMS clinical visit.
   */
  async queueVisit(visitPayload: Record<string, any>): Promise<void> {
    try {
      await db.queuedVisits.add({
        payload: visitPayload,
        createdAt: new Date(),
        status: 'pending',
        attempts: 0,
      });
      logger.log('HIMS Visit queued for offline sync.');
    } catch (error) {
      logger.error('Failed to queue HIMS visit:', error);
      throw new Error('Failed to save visit locally.');
    }
  },

  /**
   * Queues an offline HIMS clinical note (SOAP note).
   */
  async queueClinicalNote(notePayload: Record<string, any>): Promise<void> {
    try {
      await db.queuedClinicalNotes.add({
        payload: notePayload,
        createdAt: new Date(),
        status: 'pending',
        attempts: 0,
      });
      logger.log('Clinical SOAP note queued for offline sync.');
    } catch (error) {
      logger.error('Failed to queue HIMS clinical note:', error);
      throw new Error('Failed to save clinical note locally.');
    }
  },

  /**
   * Queues an offline HIMS prescription.
   */
  async queuePrescription(prescriptionPayload: Record<string, any>): Promise<void> {
    try {
      await db.queuedPrescriptions.add({
        payload: prescriptionPayload,
        createdAt: new Date(),
        status: 'pending',
        attempts: 0,
      });
      logger.log('HIMS Prescription queued for offline sync.');
    } catch (error) {
      logger.error('Failed to queue HIMS prescription:', error);
      throw new Error('Failed to save prescription locally.');
    }
  },

  /**
   * Queues offline HIMS lab orders.
   */
  async queueLabOrders(ordersPayload: Record<string, any>): Promise<void> {
    try {
      await db.queuedLabOrders.add({
        payload: ordersPayload,
        createdAt: new Date(),
        status: 'pending',
        attempts: 0,
      });
      logger.log('HIMS Lab orders queued for offline sync.');
    } catch (error) {
      logger.error('Failed to queue HIMS lab orders:', error);
      throw new Error('Failed to save lab orders locally.');
    }
  },

  /**
   * Queues offline HIMS radiology orders.
   */
  async queueRadiologyOrders(ordersPayload: Record<string, any>): Promise<void> {
    try {
      await db.queuedRadiologyOrders.add({
        payload: ordersPayload,
        createdAt: new Date(),
        status: 'pending',
        attempts: 0,
      });
      logger.log('HIMS Radiology orders queued for offline sync.');
    } catch (error) {
      logger.error('Failed to queue HIMS radiology orders:', error);
      throw new Error('Failed to save radiology orders locally.');
    }
  },

  /**
   * Processes all queues (POS and HIMS) when connectivity is restored.
   */
  _isProcessingQueue: false,

  async processQueue(): Promise<void> {
    if (!navigator.onLine || this._isProcessingQueue) {
      return;
    }

    this._isProcessingQueue = true;
    try {
    // 1. Sync POS Orders (Atomic Offline Batch Sync with Conflict Resolution)
    const pendingOrders = await db.queuedOrders.where('status').anyOf('pending', 'failed').limit(20).toArray();
    if (pendingOrders.length > 0) {
      logger.log(`Processing ${pendingOrders.length} queued POS orders via conflict-resilient sync...`);

      // Resolve real organization UUID before sync
      const resolvedOrgId = await this.resolveActiveOrganizationId(
        pendingOrders[0]?.payload?.orgId || pendingOrders[0]?.payload?.organization_id
      );

      // Sanitize and heal each queued order payload
      const sanitizedOrdersList: Array<{ orderRecord: QueuedOrder; sanitizedPayload: Record<string, any> }> = [];
      for (const order of pendingOrders) {
        if (!order.id) continue;
        const sanitizedPayload = await this.sanitizeOrderPayload(order.payload, resolvedOrgId);
        // Persist sanitized payload back to IndexedDB so local store is immediately healed
        await db.queuedOrders.update(order.id, {
          payload: sanitizedPayload,
          status: 'syncing',
          lastAttempt: new Date()
        });
        sanitizedOrdersList.push({ orderRecord: order, sanitizedPayload });
      }

      // Prepare batch payload with offline_ref_id for each order
      const ordersPayload = sanitizedOrdersList.map(({ orderRecord, sanitizedPayload }) => ({
        ...sanitizedPayload,
        offline_ref_id: `OFFLINE-QUEUE-${orderRecord.id}`,
        id: orderRecord.id
      }));

      try {
        // Attempt high-speed batch sync RPC first
        const { data: batchResult, error: batchErr } = await supabase.rpc('sync_offline_pos_orders_batch', {
          p_orders: ordersPayload
        });

        if (!batchErr && batchResult?.results) {
          for (const res of batchResult.results) {
            const matchedItem = sanitizedOrdersList.find(({ orderRecord }) =>
              `OFFLINE-QUEUE-${orderRecord.id}` === res.offline_ref_id || String(orderRecord.id) === String(res.offline_ref_id)
            );
            if (matchedItem && matchedItem.orderRecord.id) {
              if (res.success) {
                await db.queuedOrders.delete(matchedItem.orderRecord.id);
                logger.log(`Order ${matchedItem.orderRecord.id} synced successfully (DB: ${res.order_number}).`);
              } else {
                logger.warn(`Order ${matchedItem.orderRecord.id} failed in batch (${res.error}), attempting resilient fallback sync...`);
                const fallbackRes = await this.syncViaCompletePosSaleAtomic(matchedItem.sanitizedPayload);
                if (fallbackRes.success) {
                  await db.queuedOrders.delete(matchedItem.orderRecord.id);
                  logger.log(`Order ${matchedItem.orderRecord.id} synced successfully via resilient fallback (DB: ${fallbackRes.order_number}).`);
                } else {
                  logger.error(`Order ${matchedItem.orderRecord.id} failed in batch and fallback:`, fallbackRes.error || res.error);
                  await db.queuedOrders.update(matchedItem.orderRecord.id, {
                    status: 'failed',
                    error: fallbackRes.error || res.error,
                    lastAttempt: new Date()
                  });
                }
              }
            }
          }
        } else {
          // Fallback to one-by-one atomic sync using resilient complete_pos_sale_atomic
          for (const { orderRecord, sanitizedPayload } of sanitizedOrdersList) {
            if (!orderRecord.id) continue;
            const fallbackRes = await this.syncViaCompletePosSaleAtomic(sanitizedPayload);
            if (fallbackRes.success) {
              await db.queuedOrders.delete(orderRecord.id);
              logger.log(`Order ${orderRecord.id} synced individually via resilient fallback (DB: ${fallbackRes.order_number}).`);
            } else {
              logger.error(`Failed to sync order ${orderRecord.id}:`, fallbackRes.error);
              await db.queuedOrders.update(orderRecord.id, { status: 'failed', error: fallbackRes.error || 'فشلت المزامنة' });
            }
          }
        }
      } catch (globalErr) {
        logger.warn('Notice in POS offline sync batch, executing resilient fallback for pending orders:', globalErr);
        for (const { orderRecord, sanitizedPayload } of sanitizedOrdersList) {
          if (!orderRecord.id) continue;
          try {
            const fallbackRes = await this.syncViaCompletePosSaleAtomic(sanitizedPayload);
            if (fallbackRes.success) {
              await db.queuedOrders.delete(orderRecord.id);
              logger.log(`Order ${orderRecord.id} recovered and synced successfully.`);
            }
          } catch (recoveryErr) {
            logger.error(`Recovery failed for order ${orderRecord.id}:`, recoveryErr);
          }
        }
      }
    }

    // 2. Sync HIMS Patients
    const pendingPatients = await db.queuedPatients.where('status').anyOf('pending', 'failed').limit(10).toArray();
    if (pendingPatients.length > 0) {
      logger.log(`Processing ${pendingPatients.length} queued medical patients...`);
      for (const patient of pendingPatients) {
        if (!patient.id) continue;
        await db.queuedPatients.update(patient.id, { status: 'syncing', attempts: patient.attempts + 1, lastAttempt: new Date() });
        try {
          const { data, error } = await supabase
            .from('hims_patients')
            .insert(patient.payload)
            .select('id')
            .single();

          if (error) throw error;
          
          const realPatientId = data.id;
          const tempPatientId = `queued-${patient.id}`;

          // Update any queued visits that reference this temporary patient ID
          const visits = await db.queuedVisits.toArray();
          for (const visit of visits) {
            if (visit.payload.patient_id === tempPatientId) {
              visit.payload.patient_id = realPatientId;
              await db.queuedVisits.put(visit);
            }
          }

          await db.queuedPatients.delete(patient.id);
          logger.log(`Patient ${patient.id} synced successfully. Mapped to ${realPatientId}`);
        } catch (error) {
          logger.error(`Failed to sync patient ${patient.id}:`, error);
          await db.queuedPatients.update(patient.id, { status: 'failed', error: error.message });
        }
      }
    }

    // 3. Sync HIMS Visits
    const pendingVisits = await db.queuedVisits.where('status').anyOf('pending', 'failed').limit(10).toArray();
    if (pendingVisits.length > 0) {
      logger.log(`Processing ${pendingVisits.length} queued medical visits...`);
      for (const visit of pendingVisits) {
        if (!visit.id) continue;
        await db.queuedVisits.update(visit.id, { status: 'syncing', attempts: visit.attempts + 1, lastAttempt: new Date() });
        try {
          // Check if doctor_id is a mock offline ID and resolve to a real UUID
          let realDoctorId = visit.payload.doctor_id;
          if (realDoctorId?.startsWith('offline-doc-')) {
            const { data: docData } = await supabase
              .from('hims_doctors')
              .select('id')
              .eq('organization_id', visit.payload.organization_id)
              .eq('is_active', true)
              .limit(1);
            
            if (docData && docData.length > 0) {
              realDoctorId = docData[0].id;
            } else {
              const { data: fallbackDocs } = await supabase
                .from('hims_doctors')
                .select('id')
                .limit(1);
              if (fallbackDocs && fallbackDocs.length > 0) {
                realDoctorId = fallbackDocs[0].id;
              }
            }
            visit.payload.doctor_id = realDoctorId;
          }

          const { data, error } = await supabase
            .from('hims_visits')
            .insert(visit.payload)
            .select('id')
            .single();

          if (error) throw error;

          const realVisitId = data.id;
          const tempVisitId = `queued-visit-${visit.id}`;

          // Update any queued clinical notes, prescriptions, and lab/rad orders referencing this temporary visit ID
          const notes = await db.queuedClinicalNotes.toArray();
          for (const note of notes) {
            if (note.payload.visit_id === tempVisitId) {
              note.payload.visit_id = realVisitId;
              await db.queuedClinicalNotes.put(note);
            }
          }

          const prescriptions = await db.queuedPrescriptions.toArray();
          for (const pres of prescriptions) {
            if (pres.payload.visit_id === tempVisitId) {
              pres.payload.visit_id = realVisitId;
              await db.queuedPrescriptions.put(pres);
            }
          }

          const labOrders = await db.queuedLabOrders.toArray();
          for (const order of labOrders) {
            let modified = false;
            if (Array.isArray(order.payload)) {
              for (const singleOrder of order.payload) {
                if (singleOrder.visit_id === tempVisitId) {
                  singleOrder.visit_id = realVisitId;
                  modified = true;
                }
              }
            } else if (order.payload && order.payload.visit_id === tempVisitId) {
              order.payload.visit_id = realVisitId;
              modified = true;
            }
            if (modified) {
              await db.queuedLabOrders.put(order);
            }
          }

          const radOrders = await db.queuedRadiologyOrders.toArray();
          for (const order of radOrders) {
            let modified = false;
            if (Array.isArray(order.payload)) {
              for (const singleOrder of order.payload) {
                if (singleOrder.visit_id === tempVisitId) {
                  singleOrder.visit_id = realVisitId;
                  modified = true;
                }
              }
            } else if (order.payload && order.payload.visit_id === tempVisitId) {
              order.payload.visit_id = realVisitId;
              modified = true;
            }
            if (modified) {
              await db.queuedRadiologyOrders.put(order);
            }
          }

          await db.queuedVisits.delete(visit.id);
          logger.log(`Visit ${visit.id} synced successfully. Mapped to ${realVisitId}`);
        } catch (error) {
          logger.error(`Failed to sync visit ${visit.id}:`, error);
          await db.queuedVisits.update(visit.id, { status: 'failed', error: error.message });
        }
      }
    }

    // 4. Sync HIMS Clinical Notes
    const pendingNotes = await db.queuedClinicalNotes.where('status').anyOf('pending', 'failed').limit(10).toArray();
    if (pendingNotes.length > 0) {
      logger.log(`Processing ${pendingNotes.length} queued clinical notes...`);
      for (const note of pendingNotes) {
        if (!note.id) continue;
        await db.queuedClinicalNotes.update(note.id, { status: 'syncing', attempts: note.attempts + 1, lastAttempt: new Date() });
        try {
          // Resolve correct doctor_id from the online visit to avoid foreign key errors
          const { data: visitData } = await supabase
            .from('hims_visits')
            .select('doctor_id')
            .eq('id', note.payload.visit_id)
            .single();
          if (visitData) {
            note.payload.doctor_id = visitData.doctor_id;
          }

          const { error } = await supabase.from('hims_clinical_notes').insert(note.payload);
          if (error) throw error;
          await db.queuedClinicalNotes.delete(note.id);
          logger.log(`Clinical note ${note.id} synced successfully.`);
        } catch (error) {
          logger.error(`Failed to sync clinical note ${note.id}:`, error);
          await db.queuedClinicalNotes.update(note.id, { status: 'failed', error: error.message });
        }
      }
    }

    // 5. Sync HIMS Prescriptions
    const pendingPrescriptions = await db.queuedPrescriptions.where('status').anyOf('pending', 'failed').limit(10).toArray();
    if (pendingPrescriptions.length > 0) {
      logger.log(`Processing ${pendingPrescriptions.length} queued medical prescriptions...`);
      for (const pres of pendingPrescriptions) {
        if (!pres.id) continue;
        await db.queuedPrescriptions.update(pres.id, { status: 'syncing', attempts: pres.attempts + 1, lastAttempt: new Date() });
        try {
          // Resolve correct doctor_id from the online visit to avoid foreign key errors
          const { data: visitData } = await supabase
            .from('hims_visits')
            .select('doctor_id')
            .eq('id', pres.payload.visit_id)
            .single();
          if (visitData) {
            pres.payload.doctor_id = visitData.doctor_id;
          }

          const { error } = await supabase.from('hims_prescriptions').insert(pres.payload);
          if (error) throw error;
          await db.queuedPrescriptions.delete(pres.id);
          logger.log(`Prescription ${pres.id} synced successfully.`);
        } catch (error) {
          logger.error(`Failed to sync prescription ${pres.id}:`, error);
          await db.queuedPrescriptions.update(pres.id, { status: 'failed', error: error.message });
        }
      }
    }

    // 6. Sync HIMS Lab Orders
    const pendingLabOrders = await db.queuedLabOrders.where('status').anyOf('pending', 'failed').limit(10).toArray();
    if (pendingLabOrders.length > 0) {
      logger.log(`Processing ${pendingLabOrders.length} queued medical lab orders...`);
      for (const order of pendingLabOrders) {
        if (!order.id) continue;
        await db.queuedLabOrders.update(order.id, { status: 'syncing', attempts: order.attempts + 1, lastAttempt: new Date() });
        try {
          // Map offline mock test_ids to real online database UUIDs before inserting
          if (Array.isArray(order.payload)) {
            for (const singleOrder of order.payload) {
              let testId = singleOrder.test_id;
              if (testId?.startsWith('offline-lab-')) {
                let name = 'صورة دم كاملة (CBC)';
                let category = 'hematology';
                if (testId === 'offline-lab-2') { name = 'وظائف كلى (Creatinine/Urea)'; category = 'biochemistry'; }
                else if (testId === 'offline-lab-3') { name = 'وظائف كبد (ALT/AST)'; category = 'biochemistry'; }
                else if (testId === 'offline-lab-4') { name = 'تحليل سكر تراكمي (HbA1c)'; category = 'diabetology'; }

                const { data: onlineTest } = await supabase
                  .from('hims_lab_tests')
                  .select('id')
                  .eq('organization_id', singleOrder.organization_id)
                  .eq('test_name', name)
                  .limit(1);

                if (onlineTest && onlineTest.length > 0) {
                  singleOrder.test_id = onlineTest[0].id;
                } else {
                  const { data: newTest, error: insertErr } = await supabase
                    .from('hims_lab_tests')
                    .insert({
                      test_name: name,
                      category: category,
                      price: 150,
                      organization_id: singleOrder.organization_id,
                      normal_range: '3.5 - 5.0',
                      unit: 'g/dL'
                    })
                    .select('id')
                    .single();
                  if (!insertErr && newTest) {
                    singleOrder.test_id = newTest.id;
                  } else {
                    const { data: fallbackTests } = await supabase
                      .from('hims_lab_tests')
                      .select('id')
                      .limit(1);
                    if (fallbackTests && fallbackTests.length > 0) {
                      singleOrder.test_id = fallbackTests[0].id;
                    }
                  }
                }
              }
            }
          }

          const { error } = await supabase.from('hims_lab_orders').insert(order.payload);
          if (error) throw error;
          await db.queuedLabOrders.delete(order.id);
          logger.log(`Lab order batch ${order.id} synced successfully.`);
        } catch (error) {
          logger.error(`Failed to sync lab order batch ${order.id}:`, error);
          await db.queuedLabOrders.update(order.id, { status: 'failed', error: error.message });
        }
      }
    }

    // 7. Sync HIMS Radiology Orders
    const pendingRadOrders = await db.queuedRadiologyOrders.where('status').anyOf('pending', 'failed').limit(10).toArray();
    if (pendingRadOrders.length > 0) {
      logger.log(`Processing ${pendingRadOrders.length} queued medical radiology orders...`);
      for (const order of pendingRadOrders) {
        if (!order.id) continue;
        await db.queuedRadiologyOrders.update(order.id, { status: 'syncing', attempts: order.attempts + 1, lastAttempt: new Date() });
        try {
          const { error } = await supabase.from('hims_radiology_orders').insert(order.payload);
          if (error) throw error;
          await db.queuedRadiologyOrders.delete(order.id);
          logger.log(`Radiology order batch ${order.id} synced successfully.`);
        } catch (error) {
          logger.error(`Failed to sync radiology order batch ${order.id}:`, error);
          await db.queuedRadiologyOrders.update(order.id, { status: 'failed', error: error.message });
        }
      }
    }
    } finally {
      this._isProcessingQueue = false;
    }
  },

  /**
   * Seeds offline fallback products into IndexedDB if empty.
   */
  async seedFallbackProducts(productsList: Array<Partial<CachedProduct> & { id: string; name: string }>): Promise<void> {
    if (inFlightProductSyncs.size > 0) return;
    try {
      await db.transaction('rw', db.products, async () => {
        const count = await db.products.count();
        if (count === 0 && productsList && productsList.length > 0) {
          const toCache: CachedProduct[] = productsList
            .filter(p => !p.deleted_at)
            .map(mapRecordToCachedProduct);
          if (toCache.length > 0) {
            await db.products.bulkPut(toCache);
            logger.log(`Seeded ${toCache.length} fallback products into IndexedDB for offline POS.`);
          }
        }
      });
    } catch (e) {
      logger.warn('Failed to seed fallback products:', e);
    }
  }
};