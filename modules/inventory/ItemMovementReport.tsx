import { logger } from '../../utils/logger';
import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../../supabaseClient';
import { useAccounting } from '../../context/AccountingContext';
import { useToast } from '../../context/ToastContext';
import { Package, Search, Printer, Loader2, ArrowUpRight, ArrowDownLeft, Filter, Download, X, User, ArrowRightLeft, Factory, ChevronLeft, ChevronRight } from 'lucide-react';
import * as XLSX from 'xlsx';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import ProductSearchSelect, { getProductWarehouseStock } from '../../components/ProductSearchSelect';
import { fetchCompleteDataset } from '../../services/balanceService';
import {
  POS_COMPLETED_ORDER_STATUSES,
  POS_VALID_SALES_RETURN_STATUSES,
  shouldDeductBomRawMaterialForPosItem,
  shouldDeductFinishedPosItem,
} from './utils/posStockReportUtils';

type Movement = {
  id: string;
  date: string;
  type: 'in' | 'out';
  quantity: number;
  uomId?: string | null;
  qtyInBase?: number;
  displayQty?: number;
  displayUnitName?: string;
  documentType: string;
  documentNumber: string;
  description: string;
  balanceAfter: number;
  userName?: string;
};

const ItemMovementReport = () => {
  const { currentUser, products, warehouses, users, selectedFiscalYear, fiscalYearRange } = useAccounting();
  const { showToast } = useToast();
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [productSearchTerm, setProductSearchTerm] = useState('');
  const [selectedWarehouseId, setSelectedWarehouseId] = useState('');
  const [showProductDropdown, setShowProductDropdown] = useState(false);
  const [startDate, setStartDate] = useState(fiscalYearRange.startDate);
  const [endDate, setEndDate] = useState(`${selectedFiscalYear}-12-31`);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [loading, setLoading] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [openingBalance, setOpeningBalance] = useState(0);
  const [currentStock, setCurrentStock] = useState(0);
  const [uoms, setUoms] = useState<any[]>([]);
  const [displayUnit, setDisplayUnit] = useState<'base' | 'original'>('base');

  // جلب وحدات القياس للتحويل بين الوحدات الأساسية وحركات الأصناف
  useEffect(() => {
    const fetchUoms = async () => {
      const { data } = await supabase.from('uoms').select('id, name, ratio, uom_type, category_id, organization_id');
      if (data) setUoms(data);
    };
    fetchUoms();
  }, []);

  const convertQty = (qty: number, fromUomId: string | null | undefined, toUomId: string | null | undefined) => {
    if (!fromUomId || !toUomId || fromUomId === toUomId) return qty;
    const fromUom = uoms.find(u => u.id === fromUomId);
    const toUom = uoms.find(u => u.id === toUomId);
    if (!fromUom || !toUom) return qty;
    
    let fromRatio = Number(fromUom.ratio) || 1;
    let toRatio = Number(toUom.ratio) || 1;
    
    if (fromUom.uom_type === 'smaller') fromRatio = 1.0 / fromRatio;
    if (toUom.uom_type === 'smaller') toRatio = 1.0 / toRatio;
    
    return (qty * fromRatio) / toRatio;
  };

  // مزامنة التواريخ تلقائياً عند تغيير السنة المالية المختارة من شريط النظام
  useEffect(() => {
    if (selectedFiscalYear) {
      setStartDate(`${selectedFiscalYear}-01-01`);
      setEndDate(`${selectedFiscalYear}-12-31`);
    }
  }, [selectedFiscalYear]);

  // تحديث الرصيد وجلب الحركات تلقائياً وتفاعلياً عند تغيير الصنف أو المستودع
  useEffect(() => {
    if (selectedProductId) {
      const product = products.find(p => p.id === selectedProductId);
      if (product) {
        if (selectedWarehouseId) {
          setCurrentStock(getProductWarehouseStock(product, selectedWarehouseId));
        } else {
          setCurrentStock(Number(product.stock || 0));
        }
      }
      fetchMovement();
    }
  }, [selectedProductId, selectedWarehouseId, startDate, endDate, products]);

  const fetchMovement = async () => {
    if (!selectedProductId) {
        showToast('الرجاء اختيار الصنف أولاً', 'warning');
        return;
    }
    setLoading(true);
    if (currentUser?.role === 'demo') {
        setMovements([
            { id: 'd1', date: new Date().toISOString().split('T')[0], type: 'in', quantity: 10, documentType: 'فاتورة مشتريات', documentNumber: 'PINV-D-01', description: 'توريد بضاعة', balanceAfter: 10, userName: 'المدير العام' },
            { id: 'd2', date: new Date().toISOString().split('T')[0], type: 'out', quantity: 2, documentType: 'فاتورة مبيعات', documentNumber: 'INV-D-01', description: 'بيع للعميل', balanceAfter: 8, userName: 'أحمد محمد' },
        ]);
        setOpeningBalance(0);
        const product = products.find(p => p.id === selectedProductId);
        if (product) {
          if (selectedWarehouseId) {
            setCurrentStock(getProductWarehouseStock(product, selectedWarehouseId));
          } else {
            setCurrentStock(Number(product.stock || 0));
          }
        }
        setLoading(false);
        return;
    }

    try {
      // 🛡️ جلب معرف المنظمة لضمان عزل البيانات للمستخدم العالمي
      const { data: { session } } = await supabase.auth.getSession();
      const userOrgId = session?.user?.user_metadata?.org_id;
      if (!userOrgId) return;

      const product = products.find(p => p.id === selectedProductId);
      if (product) {
        if (selectedWarehouseId) {
          setCurrentStock(getProductWarehouseStock(product, selectedWarehouseId));
        } else {
          setCurrentStock(Number(product.stock || 0));
        }
      }

      const getUserName = (id: string) => users.find(u => u.id === id)?.name || 'غير معروف';

      // 1. جلب حركات المبيعات (Sales Invoices) - صادر
      let salesQuery = supabase
        .from('invoice_items')
        .select('quantity, uom_id, invoice_id, invoices!inner(id, invoice_date, invoice_number, status, warehouse_id, created_by)')
        .eq('product_id', selectedProductId)
        .neq('invoices.status', 'draft')
        .neq('invoices.status', 'cancelled')
        .eq('organization_id', userOrgId); 
      
      if (selectedWarehouseId) salesQuery = salesQuery.eq('invoices.warehouse_id', selectedWarehouseId);
      const salesItems = await fetchCompleteDataset<any>((from, to) => salesQuery.range(from, to));

      // 2. جلب حركات المشتريات (Purchase Invoices) - وارد
      let purchaseQuery = supabase
        .from('purchase_invoice_items')
        .select('quantity, uom_id, purchase_invoice_id, purchase_invoices!inner(id, invoice_date, invoice_number, status, warehouse_id, created_by)')
        .eq('product_id', selectedProductId)
        .in('purchase_invoices.status', ['posted', 'paid'])
        .eq('organization_id', userOrgId);

      if (selectedWarehouseId) purchaseQuery = purchaseQuery.eq('purchase_invoices.warehouse_id', selectedWarehouseId);
      const purchaseItems = await fetchCompleteDataset<any>((from, to) => purchaseQuery.range(from, to));

      // 2.1 جلب حركات توريد الاعتمادات المستندية (LC Receipts) - وارد
      let lcQuery = supabase
        .from('lc_receipt_items')
        .select('quantity, receipt_date, notes, created_at, warehouse_id, letters_of_credit!inner(id, lc_number, status)')
        .eq('product_id', selectedProductId)
        .eq('organization_id', userOrgId);

      if (selectedWarehouseId) lcQuery = lcQuery.eq('warehouse_id', selectedWarehouseId);
      const lcReceipts = await fetchCompleteDataset<any>((from, to) => lcQuery.range(from, to));

      // 3. جلب مرتجعات المبيعات (Sales Returns) - وارد
      let salesReturnsQuery = supabase
        .from('sales_return_items')
        .select('quantity, uom_id, sales_returns!inner(id, return_date, return_number, status, warehouse_id)')
        .eq('product_id', selectedProductId)
        .in('sales_returns.status', POS_VALID_SALES_RETURN_STATUSES)
        .eq('organization_id', userOrgId);

      if (selectedWarehouseId) salesReturnsQuery = salesReturnsQuery.eq('sales_returns.warehouse_id', selectedWarehouseId);
      const salesReturns = await fetchCompleteDataset<any>((from, to) => salesReturnsQuery.range(from, to));

      // 4. جلب مرتجعات المشتريات (Purchase Returns) - صادر
      let purchaseReturnsQuery = supabase
        .from('purchase_return_items')
        .select('quantity, uom_id, purchase_returns!inner(id, return_date, return_number, status, warehouse_id)')
        .eq('product_id', selectedProductId)
        .eq('purchase_returns.status', 'posted')
        .eq('organization_id', userOrgId);

      if (selectedWarehouseId) purchaseReturnsQuery = purchaseReturnsQuery.eq('purchase_returns.warehouse_id', selectedWarehouseId);
      const purchaseReturns = await fetchCompleteDataset<any>((from, to) => purchaseReturnsQuery.range(from, to));

      // 5. جلب التسويات المخزنية (Stock Adjustments)
      let adjustmentsQuery = supabase
        .from('stock_adjustment_items')
        .select('quantity, uom_id, stock_adjustments!inner(id, adjustment_date, adjustment_number, status, warehouse_id, created_by)')
        .eq('product_id', selectedProductId)
        .eq('stock_adjustments.status', 'posted')
        .eq('organization_id', userOrgId);

      if (selectedWarehouseId) adjustmentsQuery = adjustmentsQuery.eq('stock_adjustments.warehouse_id', selectedWarehouseId);
      const adjustments = await fetchCompleteDataset<any>((from, to) => adjustmentsQuery.range(from, to));

      // 6. جلب رصيد أول المدة (Opening Inventory)
      let openingQuery = supabase
        .from('opening_inventories')
        .select('quantity, uom_id, created_at, warehouse_id, created_by')
        .eq('product_id', selectedProductId)
        .eq('organization_id', userOrgId);
      
      if (selectedWarehouseId) openingQuery = openingQuery.eq('warehouse_id', selectedWarehouseId);
      const openingInventory = await fetchCompleteDataset<any>((from, to) => openingQuery.range(from, to));

      // 7. جلب التحويلات المخزنية (Stock Transfers) - الإصلاح النهائي للـ 400 Bad Request
      let transfersQuery = supabase
        .from('stock_transfer_items')
        .select('quantity, uom_id, stock_transfers!inner(id, transfer_date, transfer_number, from_warehouse_id, to_warehouse_id, status)')
        .eq('product_id', selectedProductId)
        .eq('stock_transfers.status', 'posted')
        .eq('organization_id', userOrgId);
      
      const transfers = await fetchCompleteDataset<any>((from, to) => transfersQuery.range(from, to));

      // 8. جلب حركات التصنيع (Manufacturing)
      // أ. المنتج التام (زيادة)
      let mfgFinishedQuery = supabase
        .from('mfg_production_orders')
        .select('id, order_number, end_date, quantity_to_produce, product_id, warehouse_id, status')
        .eq('product_id', selectedProductId)
        .eq('status', 'completed')
        .eq('organization_id', userOrgId);
      if (selectedWarehouseId) mfgFinishedQuery = mfgFinishedQuery.eq('warehouse_id', selectedWarehouseId);
      const mfgFinished = await fetchCompleteDataset<any>((from, to) => mfgFinishedQuery.range(from, to));

      // ب. المواد الخام المستهلكة فعلياً (نقصان)
      let mfgActualQuery = supabase
        .from('mfg_actual_material_usage')
        .select(`
          id,
          actual_quantity,
          uom_id,
          created_at,
          raw_material_id,
          mfg_order_progress!inner(
            id,
            production_order_id,
            mfg_production_orders!inner(
              id,
              order_number,
              warehouse_id
            )
          )
        `)
        .eq('raw_material_id', selectedProductId)
        .eq('organization_id', userOrgId);
      if (selectedWarehouseId) mfgActualQuery = mfgActualQuery.eq('mfg_order_progress.mfg_production_orders.warehouse_id', selectedWarehouseId);
      const mfgActuals = await fetchCompleteDataset<any>((from, to) => mfgActualQuery.range(from, to));
      
      const ordersWithActualUsage = new Set<string>();
      mfgActuals?.forEach((item: Record<string, any>) => {
        const po = item.mfg_order_progress?.mfg_production_orders;
        if (po) ordersWithActualUsage.add(po.id);
      });

      // ج. صرف خامات بطلب صرف (نقصان) - فقط إذا لم يكن هناك استهلاك فعلي لنفس الأمر
      let mfgRawQuery = supabase
        .from('mfg_material_request_items')
        .select(`
          quantity_issued,
          uom_id,
          raw_material_id,
          mfg_material_requests!inner(
            request_number,
            issue_date,
            created_at,
            status,
            production_order_id,
            mfg_production_orders!inner(
              id,
              warehouse_id
            )
          )
        `)
        .eq('raw_material_id', selectedProductId)
        .eq('organization_id', userOrgId)
        .eq('mfg_material_requests.status', 'issued');
      if (selectedWarehouseId) mfgRawQuery = mfgRawQuery.eq('mfg_material_requests.mfg_production_orders.warehouse_id', selectedWarehouseId);
      const mfgRaws = await fetchCompleteDataset<any>((from, to) => mfgRawQuery.range(from, to));

      // د. الهالك الصناعي (نقصان)
      let mfgScrapQuery = supabase
        .from('mfg_scrap_logs')
        .select(`
          id,
          quantity,
          reason,
          created_at,
          product_id,
          mfg_order_progress!inner(
            id,
            production_order_id,
            mfg_production_orders!inner(
              id,
              warehouse_id
            )
          )
        `)
        .eq('product_id', selectedProductId)
        .eq('organization_id', userOrgId);
      if (selectedWarehouseId) mfgScrapQuery = mfgScrapQuery.eq('mfg_order_progress.mfg_production_orders.warehouse_id', selectedWarehouseId);
      const mfgScraps = await fetchCompleteDataset<any>((from, to) => mfgScrapQuery.range(from, to));

      // 9. جلب مبيعات واستهلاك الكاشير والمطاعم (POS / Restaurant Module)
      type PosBomRow = { product_id: string; raw_material_id: string; quantity_required: number; uom_id?: string | null };
      type PosOrderItemRow = {
        quantity: number;
        uom_id?: string | null;
        product_id?: string;
        order_id: string;
        orders: { created_at: string; order_number: string; status: string; user_id?: string | null; warehouse_id?: string | null };
      };

      const { data: bomRowsRaw } = await supabase
        .from('bill_of_materials')
        .select('product_id, raw_material_id, quantity_required, uom_id')
        .or(`product_id.eq.${selectedProductId},raw_material_id.eq.${selectedProductId}`);
      const bomRows = (bomRowsRaw || []) as PosBomRow[];
      const hasOwnBom = bomRows.some((b) => b.product_id === selectedProductId);
      const bomParentSet = hasOwnBom ? new Set<string>([selectedProductId]) : new Set<string>();

      // أ. البيع المباشر للصنف (تُخصم الكمية التامة إذا كان الصنف مُصنّعاً مسبقاً أو بدون وصفة BOM)
      let restaurantDirectSales: PosOrderItemRow[] = [];
      if (shouldDeductFinishedPosItem(product, bomParentSet, selectedProductId)) {
        let restDirectQuery = supabase
          .from('order_items')
          .select('quantity, uom_id, order_id, orders!inner(created_at, order_number, status, user_id, warehouse_id, organization_id)')
          .eq('product_id', selectedProductId)
          .eq('orders.organization_id', userOrgId)
          .in('orders.status', POS_COMPLETED_ORDER_STATUSES);
        if (selectedWarehouseId) {
          restDirectQuery = restDirectQuery.eq('orders.warehouse_id', selectedWarehouseId);
        }
        restaurantDirectSales = await fetchCompleteDataset<PosOrderItemRow>((from, to) =>
          restDirectQuery.range(from, to)
        );
      }

      // ب. استهلاك المواد الخام (فقط إذا كان الصنف مادة خام لوجبة فورية وليست تامة التصنيع مسبقاً)
      const restaurantBoms = bomRows.filter(
        (b) =>
          b.raw_material_id === selectedProductId &&
          shouldDeductBomRawMaterialForPosItem(products.find((p) => p.id === b.product_id))
      );

      let restaurantConsumption: PosOrderItemRow[] = [];
      if (restaurantBoms.length > 0) {
          const parentIds = Array.from(new Set(restaurantBoms.map(b => b.product_id)));
          let parentOrdersQuery = supabase
            .from('order_items')
            .select('quantity, product_id, order_id, orders!inner(created_at, order_number, status, user_id, warehouse_id, organization_id)')
            .in('product_id', parentIds)
            .eq('orders.organization_id', userOrgId)
            .in('orders.status', POS_COMPLETED_ORDER_STATUSES);
          if (selectedWarehouseId) {
            parentOrdersQuery = parentOrdersQuery.eq('orders.warehouse_id', selectedWarehouseId);
          }
          const parentOrders = await fetchCompleteDataset<PosOrderItemRow>((from, to) =>
            parentOrdersQuery.range(from, to)
          );
          if (parentOrders) restaurantConsumption = parentOrders;
      }

      // جلب حركات المستشفيات (Pharmacy/Surgery) - صادر (out)
      let himsQuery = supabase
        .from('hims_billing_items')
        .select(`
          id, quantity, warehouse_id,
          hims_billing!inner(id, created_at, visit_id, patient_id, organization_id, hims_patients(full_name))
        `)
        .eq('product_id', selectedProductId)
        .eq('hims_billing.organization_id', userOrgId);

      if (selectedWarehouseId) himsQuery = himsQuery.eq('warehouse_id', selectedWarehouseId);
      const himsItems = await fetchCompleteDataset<any>((from, to) => himsQuery.range(from, to));

      // 10. جلب حركات صرف المواد لمشاريع المقاولات (Construction Material Issues) - صادر
      let constructionQuery = supabase
        .from('project_material_issue_items')
        .select(`
          id, quantity, unit_cost, uom_id,
          project_material_issues!inner(id, issue_date, issue_number, status, warehouse_id, projects(name))
        `)
        .eq('product_id', selectedProductId)
        .eq('project_material_issues.status', 'approved')
        .eq('organization_id', userOrgId);

      if (selectedWarehouseId) constructionQuery = constructionQuery.eq('project_material_issues.warehouse_id', selectedWarehouseId);
      const constructionIssues = await fetchCompleteDataset<any>((from, to) => constructionQuery.range(from, to));

      // تجميع الحركات
      let allMovements: any[] = [];
      const getWName = (id: string) => warehouses.find(w => w.id === id)?.name || 'غير محدد';

      openingInventory?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.created_at ? item.created_at.split('T')[0] : new Date().toISOString().split('T')[0],
              type: 'in',
              quantity: Number(item.quantity),
              uomId: item.uom_id || null,
              documentType: 'رصيد افتتاحي',
              documentNumber: '-',
              description: `بضاعة أول المدة - ${getWName(item.warehouse_id)}`,
              userName: getUserName(item.created_by)
          });
      });

      salesItems?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.invoices.invoice_date,
              type: 'out',
              quantity: item.quantity,
              uomId: item.uom_id || null,
              documentType: 'فاتورة مبيعات',
              documentNumber: item.invoices.invoice_number,
              userName: getUserName(item.invoices.created_by)
          });
      });

      purchaseItems?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.purchase_invoices.invoice_date,
              type: 'in',
              quantity: item.quantity,
              uomId: item.uom_id || null,
              documentType: 'فاتورة مشتريات',
              documentNumber: item.purchase_invoices.invoice_number,
              userName: getUserName(item.purchase_invoices.created_by)
          });
      });

      lcReceipts?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.receipt_date || (item.created_at ? item.created_at.split('T')[0] : new Date().toISOString().split('T')[0]),
              type: 'in',
              quantity: Number(item.quantity) || 0,
              uomId: item.uom_id || null,
              documentType: 'توريد اعتماد مستندي',
              documentNumber: item.letters_of_credit?.lc_number || '-',
              description: item.notes || `استلام بضاعة شحنة اعتماد مستندي رقم ${item.letters_of_credit?.lc_number || ''}`,
              userName: 'النظام المحاسبي'
          });
      });

      salesReturns?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.sales_returns.return_date,
              type: 'in',
              quantity: item.quantity,
              uomId: item.uom_id || null,
              documentType: 'مرتجع مبيعات',
              documentNumber: item.sales_returns.return_number,
              userName: getUserName(item.sales_returns.created_by)
          });
      });

      purchaseReturns?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.purchase_returns.return_date,
              type: 'out',
              quantity: item.quantity,
              uomId: item.uom_id || null,
              documentType: 'مرتجع مشتريات',
              documentNumber: item.purchase_returns.return_number,
              userName: getUserName(item.purchase_returns.created_by)
          });
      });

      adjustments?.forEach((item: Record<string, any>) => {
          const qty = Number(item.quantity);
          allMovements.push({
              date: item.stock_adjustments.adjustment_date,
              type: qty >= 0 ? 'in' : 'out',
              quantity: Math.abs(qty),
              uomId: item.uom_id || null,
              documentType: 'تسوية مخزنية',
              documentNumber: item.stock_adjustments.adjustment_number,
              userName: getUserName(item.stock_adjustments.created_by)
          });
      });

      // إضافة حركات المطعم / الكاشير
      restaurantDirectSales?.forEach((item: PosOrderItemRow) => {
          allMovements.push({
              date: item.orders.created_at,
              type: 'out',
              quantity: Number(item.quantity),
              uomId: item.uom_id || null,
              documentType: 'مبيعات مطعم',
              documentNumber: item.orders.order_number,
              description: 'مبيعات نقاط البيع / الكاشير',
              userName: getUserName(item.orders.user_id || '')
          });
      });

      restaurantConsumption?.forEach((po: PosOrderItemRow) => {
          const matchingBoms = restaurantBoms.filter(b => b.product_id === po.product_id);
          matchingBoms.forEach((bom) => {
              allMovements.push({
                  date: po.orders.created_at,
                  type: 'out',
                  quantity: Number(po.quantity) * Number(bom.quantity_required),
                  uomId: bom.uom_id || null,
                  documentType: 'استهلاك مطعم',
                  documentNumber: po.orders.order_number,
                  description: 'استهلاك خامات في وجبة',
                  userName: getUserName(po.orders.user_id || '')
              });
          });
      });

      himsItems?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.hims_billing?.created_at ? item.hims_billing.created_at.split('T')[0] : '',
              type: 'out',
              quantity: Number(item.quantity),
              uomId: item.uom_id || null,
              documentType: 'صرف مستشفى/صيدلية',
              documentNumber: `HIMS-${item.hims_billing?.visit_id?.substring(0, 8) || ''}`,
              description: `صرف للمريض: ${item.hims_billing?.hims_patients?.full_name || ''}`,
              userName: 'النظام الطبي'
          });
      });

      constructionIssues?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.project_material_issues?.issue_date,
              type: 'out',
              quantity: Number(item.quantity),
              uomId: item.uom_id || null,
              documentType: 'إذن صرف موقع/مشروع',
              documentNumber: item.project_material_issues?.issue_number || '-',
              description: `صرف لمشروع: ${item.project_material_issues?.projects?.name || ''}`,
              userName: 'إدارة المشروعات'
          });
      });

      // معالجة التحويلات المخزنية
      transfers?.forEach((item: Record<string, any>) => {
          const t = item.stock_transfers;
          // إذا تم اختيار مستودع محدد
          if (selectedWarehouseId) {
              if (t.from_warehouse_id === selectedWarehouseId) {
                  // تحويل صادر (نقصان)
                  allMovements.push({
                      date: t.transfer_date,
                      type: 'out',
                      quantity: item.quantity,
                      uomId: item.uom_id || null,
                      documentType: 'تحويل صادر',
                      documentNumber: t.transfer_number,
                      description: `إلى: ${getWName(t.to_warehouse_id)}`,
                      userName: getUserName(t.created_by)
                  });
              } else if (t.to_warehouse_id === selectedWarehouseId) {
                  // تحويل وارد (زيادة)
                  allMovements.push({
                      date: t.transfer_date,
                      type: 'in',
                      quantity: item.quantity,
                      uomId: item.uom_id || null,
                      documentType: 'تحويل وارد',
                      documentNumber: t.transfer_number,
                      description: `من: ${getWName(t.from_warehouse_id)}`,
                      userName: getUserName(t.created_by)
                  });
              }
          } else {
              // عرض عام: إضافة حركة توثيقية لضمان اكتمال السجل التاريخي
              allMovements.push({
                  date: t.transfer_date,
                  type: 'in',
                  quantity: 0,
                  uomId: item.uom_id || null,
                  documentType: 'تحويل مخزني (داخلي)',
                  documentNumber: t.transfer_number,
                  description: `${getWName(t.from_warehouse_id)} ➔ ${getWName(t.to_warehouse_id)} (كمية: ${item.quantity})`,
                  userName: getUserName(t.created_by)
              });
          }
      });

      // معالجة التصنيع
      // 1. المنتج التام (زيادة)
      mfgFinished?.forEach((wo: Record<string, any>) => {
          allMovements.push({
              date: wo.end_date || wo.created_at?.split('T')[0],
              type: 'in',
              quantity: Number(wo.quantity_to_produce),
              uomId: null,
              documentType: 'تصنيع (منتج تام)',
              documentNumber: wo.order_number,
              description: `إنتاج تام - مستودع ${getWName(wo.warehouse_id)}`,
              userName: 'النظام الآلي'
          });
      });

      // 2. المواد الخام المستهلكة فعلياً (نقصان)
      mfgActuals?.forEach((item: Record<string, any>) => {
          const po = item.mfg_order_progress?.mfg_production_orders;
          if (!po) return;
          allMovements.push({
              date: item.created_at?.split('T')[0],
              type: 'out',
              quantity: Number(item.actual_quantity),
              uomId: item.uom_id || null,
              documentType: 'استهلاك خامات (إنتاج)',
              documentNumber: po.order_number,
              description: 'استهلاك فعلي للمواد بالمرحلة',
              userName: 'النظام الآلي'
          });
      });

      // 3. صرف خامات بطلبات صرف (نقصان)
      mfgRaws?.forEach((item: Record<string, any>) => {
          const po = item.mfg_material_requests?.mfg_production_orders;
          const poId = item.mfg_material_requests?.production_order_id;
          if (poId && ordersWithActualUsage.has(poId)) {
              return; // تخطي طلب الصرف لتجنب الازدواجية
          }
          allMovements.push({
              date: item.mfg_material_requests.issue_date || item.mfg_material_requests.created_at?.split('T')[0],
              type: 'out',
              quantity: Number(item.quantity_issued),
              uomId: item.uom_id || null,
              documentType: 'صرف خامات (إنتاج)',
              documentNumber: item.mfg_material_requests.request_number,
              description: 'استهلاك مواد أولية (طلب صرف)',
              userName: 'النظام الآلي'
          });
      });

      // 4. الهالك الصناعي (نقصان)
      mfgScraps?.forEach((item: Record<string, any>) => {
          const po = item.mfg_order_progress?.mfg_production_orders;
          allMovements.push({
              date: item.created_at?.split('T')[0],
              type: 'out',
              quantity: Number(item.quantity),
              uomId: null,
              documentType: 'تصنيع (هالك)',
              documentNumber: '-',
              description: `هالك صناعي: ${item.reason}`,
              userName: 'النظام الآلي'
          });
      });

      // ترتيب الحركات زمنياً
      allMovements.sort((a, b) => {
          const dateA = new Date(a.date).getTime();
          const dateB = new Date(b.date).getTime();
          if (dateA !== dateB) return dateA - dateB;
          
          if (a.documentType === 'رصيد افتتاحي') return -1;
          if (b.documentType === 'رصيد افتتاحي') return 1;
          
          const typeOrder: Record<string, number> =  { 'رصيد افتتاحي': 0, 'فاتورة مشتريات': 1, 'مرتجع مبيعات': 2, 'تصنيع (منتج تام)': 3, 'تسوية مخزنية': 4, 'فاتورة مبيعات': 5, 'مرتجع مشتريات': 6 };
          return (typeOrder[a.documentType] ?? 99) - (typeOrder[b.documentType] ?? 99);
      });

      // حساب الرصيد الافتراضي (ما قبل الفترة) بالوحدة الأساسية
      let openBal = 0;
      const periodMovements: any[] = [];
      
      allMovements.forEach(mov => {
          // معالجة التاريخ للمقارنة (خاصة للمطاعم التي تحتوي على توقيت)
          const movDateOnly = mov.date?.includes('T') ? mov.date.split('T')[0] : (mov.date || '');
          const qtyInBase = convertQty(mov.quantity, mov.uomId, product?.base_uom_id);
          if (movDateOnly < startDate) {
              if (mov.type === 'in') openBal += qtyInBase;
              else openBal -= qtyInBase;
          } else if (movDateOnly <= endDate) {
              periodMovements.push({ ...mov, qtyInBase });
          }
      });

      setOpeningBalance(openBal);

      // حساب الرصيد التراكمي للفترة بالوحدة الأساسية
      let runningBalance = openBal;
      const finalMovements = periodMovements.map((mov, index) => {
          const qtyInBase = mov.qtyInBase ?? convertQty(mov.quantity, mov.uomId, product?.base_uom_id);
          if (mov.type === 'in') runningBalance += qtyInBase;
          else runningBalance -= qtyInBase;
          
          return {
              id: index.toString(),
              ...mov,
              qtyInBase,
              balanceAfter: runningBalance
          };
      });

      setMovements(finalMovements);

    } catch (error) {
      logger.error(error);
      showToast('حدث خطأ أثناء جلب البيانات: ' + error.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const selectedProduct = useMemo(() => {
    return products.find(p => p.id === selectedProductId);
  }, [products, selectedProductId]);

  const processedMovements = useMemo(() => {
    return movements.map(m => {
      const displayQty = displayUnit === 'base' ? (m.qtyInBase ?? m.quantity) : m.quantity;
      const displayUnitName = displayUnit === 'base' 
        ? (selectedProduct?.unit || 'قطعة') 
        : (uoms.find(u => u.id === m.uomId)?.name || selectedProduct?.unit || 'قطعة');
      return {
        ...m,
        displayQty,
        displayUnitName
      };
    });
  }, [movements, displayUnit, uoms, selectedProduct]);

  // إعادة ضبط الصفحة إلى 1 عند تغيير الصنف أو المستودع أو التواريخ
  useEffect(() => {
    setCurrentPage(1);
  }, [selectedProductId, selectedWarehouseId, startDate, endDate]);

  const totalPages = Math.ceil(processedMovements.length / pageSize) || 1;
  const paginatedMovements = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return processedMovements.slice(start, start + pageSize);
  }, [processedMovements, currentPage, pageSize]);

  const handleExportExcel = () => {
    const productName = selectedProduct?.name || 'Product';
    
    const data = [
        ['تقرير حركة صنف تفصيلي'],
        ['الصنف:', productName],
        ['وحدة العرض:', displayUnit === 'base' ? `الوحدة الأصغر (${selectedProduct?.unit || 'قطعة'})` : 'الوحدة الأصلية للحركة'],
        ['من تاريخ:', startDate, 'إلى تاريخ:', endDate],
        [],
        ['التاريخ', 'نوع المستند', 'رقم المستند', 'وارد', 'صادر', 'الرصيد', 'المستخدم'],
        ['-', 'الرصيد الافتراضي', '-', '-', '-', `${openingBalance} ${selectedProduct?.unit || ''}`, '-'],
        ...processedMovements.map(m => [
            m.date,
            m.documentType,
            m.documentNumber,
            m.type === 'in' ? `${m.displayQty} ${m.displayUnitName}` : 0,
            m.type === 'out' ? `${m.displayQty} ${m.displayUnitName}` : 0,
            `${m.balanceAfter} ${selectedProduct?.unit || ''}`,
            m.userName || '-'
        ])
    ];
    
    const ws = XLSX.utils.aoa_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Item Movement");
    XLSX.writeFile(wb, `Item_Movement_${productName}_${startDate}.xlsx`);
  };

  const totalIn = useMemo(() => processedMovements.filter(m => m.type === 'in').reduce((sum, m) => sum + Number(m.displayQty || 0), 0), [processedMovements]);
  const totalOut = useMemo(() => processedMovements.filter(m => m.type === 'out').reduce((sum, m) => sum + Number(m.displayQty || 0), 0), [processedMovements]);

  // تجهيز بيانات الرسم البياني (إضافة نقطة البداية)
  const chartData = useMemo(() => {
    if (processedMovements.length === 0) return [];
    // إضافة الرصيد الافتتاحي كنقطة بداية في الرسم
    return [{ date: startDate, balanceAfter: openingBalance }, ...processedMovements];
  }, [processedMovements, openingBalance, startDate]);

  return (
    <div className="space-y-6 animate-in fade-in">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
            <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
                <Package className="text-blue-600" /> تقرير حركة صنف تفصيلي
            </h2>
            <p className="text-slate-500">تتبع حركة الوارد والصادر والرصيد لكل صنف</p>
        </div>
        <div className="flex gap-2">
            <button onClick={handleExportExcel} disabled={processedMovements.length === 0} className="flex items-center gap-2 bg-emerald-600 text-white px-4 py-2 rounded-lg hover:bg-emerald-700 font-bold text-sm shadow-sm disabled:opacity-50">
                <Download size={16} /> تصدير Excel
            </button>
            <button onClick={() => window.print()} className="flex items-center gap-2 bg-slate-800 text-white px-4 py-2 rounded-lg hover:bg-slate-700 font-bold text-sm shadow-sm">
                <Printer size={16} /> طباعة
            </button>
        </div>
      </div>

      <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200 no-print">
        <div className="grid grid-cols-1 md:grid-cols-6 gap-4 items-end">
            <div className="md:col-span-2 relative z-50">
                <label className="block text-sm font-bold text-slate-700 mb-1">الصنف</label>
                <ProductSearchSelect
                    products={products}
                    value={selectedProductId}
                    onChange={(id) => setSelectedProductId(id)}
                    warehouseId={selectedWarehouseId}
                    placeholder="ابحث باسم الصنف، الكود SKU، أو الباركود لعرض حركته..."
                />
            </div>
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">المستودع</label>
                <select 
                    value={selectedWarehouseId} 
                    onChange={(e) => setSelectedWarehouseId(e.target.value)} 
                    className="w-full border border-slate-300 rounded-lg px-3 py-2.5 focus:outline-none focus:border-purple-500 bg-white"
                >
                    <option value="">كل المستودعات</option>
                    {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
            </div>
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">وحدة عرض الكميات</label>
                <select 
                    value={displayUnit} 
                    onChange={(e) => setDisplayUnit(e.target.value as 'base' | 'original')} 
                    className="w-full border border-slate-300 rounded-lg px-3 py-2.5 focus:outline-none focus:border-blue-500 bg-white font-bold text-slate-700"
                >
                    <option value="base">الوحدة الأصغر (مثل: قطعة / زجاجة)</option>
                    <option value="original">الوحدة الأصلية للحركة (كرتونة / علبة / قطعة)</option>
                </select>
            </div>
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">من تاريخ</label>
                <input 
                    type="date" 
                    value={startDate} 
                    onChange={(e) => setStartDate(e.target.value)} 
                    className="w-full border border-slate-300 rounded-lg px-3 py-2.5 focus:outline-none focus:border-blue-500" 
                />
            </div>
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">إلى تاريخ</label>
                <input 
                    type="date" 
                    value={endDate} 
                    onChange={(e) => setEndDate(e.target.value)} 
                    className="w-full border border-slate-300 rounded-lg px-3 py-2.5 focus:outline-none focus:border-blue-500" 
                />
            </div>
        </div>
        <div className="mt-4 flex justify-end">
            <button 
                onClick={fetchMovement}
                disabled={loading || !selectedProductId}
                className="flex items-center gap-2 bg-blue-600 text-white px-8 py-2.5 rounded-lg hover:bg-blue-700 font-bold shadow-md disabled:opacity-50 transition-all"
            >
                {loading ? <Loader2 className="animate-spin" /> : <Filter size={18} />}
                عرض التقرير
            </button>
        </div>
      </div>

      {/* الرسم البياني لتطور الرصيد */}
      {!loading && processedMovements.length > 0 && (
        <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200 print:hidden">
            <h3 className="text-lg font-bold text-slate-800 mb-4">تطور رصيد الصنف خلال الفترة</h3>
            <div className="h-80 w-full" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                        <defs>
                            <linearGradient id="colorBalance" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.8}/>
                                <stop offset="95%" stopColor="#3b82f6" stopOpacity={0}/>
                            </linearGradient>
                        </defs>
                        <XAxis dataKey="date" tick={{fontSize: 12}} />
                        <YAxis tick={{fontSize: 12}} />
                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                        <Tooltip 
                            contentStyle={{borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)'}}
                            formatter={(value: unknown) => [`${Number(value || 0).toLocaleString()} ${selectedProduct?.unit || ''}`, 'الرصيد']}
                            labelFormatter={(label) => `التاريخ: ${label}`}
                        />
                        <Area type="monotone" dataKey="balanceAfter" stroke="#3b82f6" fillOpacity={1} fill="url(#colorBalance)" />
                    </AreaChart>
                </ResponsiveContainer>
            </div>
        </div>
      )}

      {/* ترويسة الطباعة */}
      <div className="hidden print:block text-center mb-8 border-b-2 border-slate-800 pb-4">
          <h1 className="text-3xl font-bold mb-2">كشف حركة صنف</h1>
          <h2 className="text-xl text-slate-600">{selectedProduct?.name}</h2>
          <p className="text-sm text-slate-500 mt-2">عن الفترة من {startDate} إلى {endDate}</p>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <table className="w-full text-right text-sm">
            <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                <tr>
                    <th className="p-4">التاريخ</th>
                    <th className="p-4">نوع المستند</th>
                    <th className="p-4">رقم المستند</th>
                    <th className="p-4 text-center text-emerald-600">وارد</th>
                    <th className="p-4 text-center text-red-600">صادر</th>
                    <th className="p-4 text-center">الرصيد</th>
                    <th className="p-4 text-center">المستخدم</th>
                </tr>
            </thead>
                <tbody className="divide-y divide-slate-100">
                {/* الرصيد الافتراضي */}
                <tr className="bg-blue-50/50 font-bold text-slate-700">
                    <td className="p-4 text-center">-</td>
                    <td className="p-4 text-center">-</td>
                    <td className="p-4">الرصيد الافتراضي (ما قبل الفترة)</td>
                    <td className="p-4 text-center">-</td>
                    <td className="p-4 text-center">-</td>
                    <td className="p-4 text-center font-mono" dir="ltr">{openingBalance.toLocaleString()} {selectedProduct?.unit || ''}</td>
                    <td className="p-4 text-center">-</td>
                </tr>

                {paginatedMovements.map((mov) => (
                    <tr key={mov.id} className="hover:bg-slate-50 transition-colors">
                        <td className="p-4 whitespace-nowrap">{mov.date}</td>
                        <td className="p-4 font-bold text-slate-600">{mov.documentType}</td>
                        <td className="p-4 font-mono text-slate-500">{mov.documentNumber || '-'}</td>
                        <td className="p-4 text-center font-mono font-bold text-emerald-600 bg-emerald-50/30">
                            {mov.type === 'in' ? (
                                <span className="flex items-center justify-center gap-1 font-mono">
                                    <ArrowDownLeft size={14} /> 
                                    {mov.displayQty?.toLocaleString()} 
                                    <span className="text-xs font-normal text-emerald-700 font-sans mr-0.5">{mov.displayUnitName}</span>
                                </span>
                            ) : '-'}
                        </td>
                        <td className="p-4 text-center font-mono font-bold text-red-600 bg-red-50/30">
                            {mov.type === 'out' ? (
                                <span className="flex items-center justify-center gap-1 font-mono">
                                    <ArrowUpRight size={14} /> 
                                    {mov.displayQty?.toLocaleString()} 
                                    <span className="text-xs font-normal text-red-700 font-sans mr-0.5">{mov.displayUnitName}</span>
                                </span>
                            ) : '-'}
                        </td>
                        <td className="p-4 text-center font-mono font-black text-slate-800" dir="ltr">
                            {mov.balanceAfter?.toLocaleString()} <span className="text-xs font-normal text-slate-500 font-sans">{selectedProduct?.unit || ''}</span>
                        </td>
                        <td className="p-4 text-center text-xs text-slate-500 flex items-center justify-center gap-1">
                            <User size={12} /> {mov.userName || 'غير معروف'}
                        </td>
                    </tr>
                ))}

                {processedMovements.length === 0 && !loading && (
                    <tr><td colSpan={7} className="p-8 text-center text-slate-400">لا توجد حركات خلال هذه الفترة</td></tr>
                )}
            </tbody>
            <tfoot className="bg-slate-100 font-bold text-slate-800 border-t-2 border-slate-300">
                <tr>
                    <td colSpan={3} className="p-4 text-left">الإجمالي خلال الفترة:</td>
                    <td className="p-4 text-center text-emerald-700 font-mono">
                        {totalIn.toLocaleString()} {displayUnit === 'base' ? (selectedProduct?.unit || '') : ''}
                    </td>
                    <td className="p-4 text-center text-red-700 font-mono">
                        {totalOut.toLocaleString()} {displayUnit === 'base' ? (selectedProduct?.unit || '') : ''}
                    </td>
                    <td className="p-4 text-center bg-slate-200 text-lg font-mono" dir="ltr">
                        {(processedMovements.length > 0 ? processedMovements[processedMovements.length - 1].balanceAfter : openingBalance).toLocaleString()} {selectedProduct?.unit || ''}
                    </td>
                    <td className="p-4 text-center">-</td>
                </tr>
            </tfoot>
        </table>

        {/* شريط التحكم في الصفحات (Pagination Controls) */}
        {processedMovements.length > pageSize && (
          <div className="flex flex-wrap items-center justify-between p-4 bg-slate-50 border-t border-slate-200 print:hidden text-sm gap-3">
            <div className="text-slate-600 font-medium">
              عرض {((currentPage - 1) * pageSize) + 1} إلى {Math.min(currentPage * pageSize, processedMovements.length)} من إجمالي {processedMovements.length} حركة
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}
                disabled={currentPage === 1}
                className="flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded-lg hover:bg-white disabled:opacity-50 disabled:cursor-not-allowed font-medium text-slate-700 transition-colors"
              >
                <ChevronRight size={16} />
                السابق
              </button>
              <span className="font-bold text-slate-700 px-2">
                صفحة {currentPage} من {totalPages}
              </span>
              <button
                onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}
                disabled={currentPage >= totalPages}
                className="flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded-lg hover:bg-white disabled:opacity-50 disabled:cursor-not-allowed font-medium text-slate-700 transition-colors"
              >
                التالي
                <ChevronLeft size={16} />
              </button>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="border border-slate-300 rounded-lg px-2 py-1 text-slate-700 bg-white ml-2 text-xs"
              >
                <option value={25}>25 حركة / صفحة</option>
                <option value={50}>50 حركة / صفحة</option>
                <option value={100}>100 حركة / صفحة</option>
                <option value={200}>200 حركة / صفحة</option>
              </select>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ItemMovementReport;
