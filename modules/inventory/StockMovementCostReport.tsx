import { logger } from '../../utils/logger';
import React, { useState, useEffect } from 'react';
import { supabase } from '../../supabaseClient';
import { useAccounting } from '../../context/AccountingContext';
import { useToast } from '../../context/ToastContext';
import { Package, Search, Printer, Loader2, Filter, Download, X } from 'lucide-react';
import * as XLSX from 'xlsx';
import { fetchCompleteDataset } from '../../services/balanceService';
import {
  POS_COMPLETED_ORDER_STATUSES,
  POS_VALID_SALES_RETURN_STATUSES,
  shouldDeductBomRawMaterialForPosItem,
  shouldDeductFinishedPosItem,
} from './utils/posStockReportUtils';

interface Product {
  id: string;
  name: string;
  sku: string | null;
  sales_price: number;
  purchase_price: number;
  cost?: number;
  weighted_average_cost?: number;
  stock: number;
}

type Movement = {
  id: string;
  date: string;
  type: 'in' | 'out';
  quantity: number;
  unitCost: number;
  totalValue: number;
  documentType: string;
  documentNumber: string;
  balanceAfter: number;
};

const StockMovementCostReport = () => {
  const { currentUser, products, warehouses, selectedFiscalYear, fiscalYearRange } = useAccounting();
  const { showToast } = useToast();
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [productSearchTerm, setProductSearchTerm] = useState('');
  const [showProductDropdown, setShowProductDropdown] = useState(false);
  const [startDate, setStartDate] = useState(fiscalYearRange.startDate);
  const [endDate, setEndDate] = useState(`${selectedFiscalYear}-12-31`);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [loading, setLoading] = useState(false);
  const [openingBalance, setOpeningBalance] = useState(0);

  // مزامنة التواريخ تلقائياً عند تغيير السنة المالية المختارة من شريط النظام
  useEffect(() => {
    if (selectedFiscalYear) {
      setStartDate(`${selectedFiscalYear}-01-01`);
      setEndDate(`${selectedFiscalYear}-12-31`);
    }
  }, [selectedFiscalYear]);

  const fetchMovement = async () => {
    if (!selectedProductId) {
        showToast('الرجاء اختيار الصنف أولاً', 'warning');
        return;
    }
    setLoading(true);
    if (currentUser?.role === 'demo') {
        setMovements([
            { id: 'd1', date: new Date().toISOString().split('T')[0], type: 'in', quantity: 50, unitCost: 200, totalValue: 10000, documentType: 'فاتورة مشتريات', documentNumber: 'PINV-D-01', balanceAfter: 50 },
            { id: 'd2', date: new Date().toISOString().split('T')[0], type: 'out', quantity: 10, unitCost: 200, totalValue: 2000, documentType: 'فاتورة مبيعات', documentNumber: 'INV-D-01', balanceAfter: 40 },
        ]);
        setOpeningBalance(0);
        setLoading(false);
        return;
    }

    try {
      // 🛡️ جلب معرف المنظمة لضمان عزل البيانات (المستخدم العالمي)
      const { data: { session } } = await supabase.auth.getSession();
      const userOrgId = session?.user?.user_metadata?.org_id;
      if (!userOrgId) return;

      // 1. جلب حركات المبيعات (Sales Invoices) - صادر
      let querySales = supabase
        .from('invoice_items')
        .select('quantity, cost, invoice_id, invoices!inner(id, invoice_date, invoice_number, status)') // Removed organization_id from inner select
        .eq('product_id', selectedProductId)
        .neq('invoices.status', 'draft')
        .neq('invoices.status', 'cancelled')
        .eq('organization_id', userOrgId);

      // 2. جلب حركات المشتريات (Purchase Invoices) - وارد
      let queryPurchases = supabase
        .from('purchase_invoice_items')
        .select('quantity, unit_price, purchase_invoice_id, purchase_invoices!purchase_invoice_items_purchase_invoice_id_fkey!inner(id, invoice_date, invoice_number, status)')
        .eq('product_id', selectedProductId)
        .in('purchase_invoices.status', ['posted', 'paid'])
        .eq('organization_id', userOrgId);

      // 3. جلب التسويات المخزنية (Stock Adjustments)
      let queryAdjustments = supabase
        .from('stock_adjustment_items')
        .select('quantity, stock_adjustments!inner(id, adjustment_number, adjustment_date, status)') // Removed organization_id from inner select
        .eq('product_id', selectedProductId)
        .eq('stock_adjustments.status', 'posted')
        .eq('organization_id', userOrgId);

      // 4. مرتجعات مبيعات (Sales Returns) - وارد
      let querySalesReturns = supabase
        .from('sales_return_items')
        .select('quantity, sales_returns!inner(return_date, return_number, status)') // Removed organization_id from inner select
        .eq('product_id', selectedProductId)
        .in('sales_returns.status', POS_VALID_SALES_RETURN_STATUSES)
        .eq('organization_id', userOrgId);

      // 5. مرتجعات مشتريات (Purchase Returns) - صادر
      let queryPurchaseReturns = supabase
        .from('purchase_return_items')
        .select('quantity, unit_price, purchase_return_id, purchase_returns!purchase_return_items_purchase_return_id_fkey!inner(return_date, return_number, status)') // Removed organization_id from inner select
        .eq('product_id', selectedProductId)
        .eq('purchase_returns.status', 'posted')
        .eq('organization_id', userOrgId);

      // 6. استعلامات مديول التصنيع (SaaS MFG)
      let mfgInQuery = supabase
        .from('mfg_production_orders')
        .select('id, order_number, end_date, quantity_to_produce, status') // Removed organization_id from inner select
        .eq('product_id', selectedProductId)
        .eq('organization_id', userOrgId)
        .eq('status', 'completed');

      let mfgOutQuery = supabase
        .from('mfg_material_request_items')
        .select('quantity_issued, mfg_material_requests!inner(request_number, issue_date, status, created_at)') // Removed organization_id from inner select
        .eq('raw_material_id', selectedProductId)
        .eq('organization_id', userOrgId)
        .eq('mfg_material_requests.status', 'issued');

      let mfgScrapQuery = supabase
        .from('mfg_scrap_logs')
        .select('quantity, reason, created_at')
        .eq('organization_id', userOrgId)
        .eq('product_id', selectedProductId);

      // 7. رصيد أول المدة (Opening Inventory) - الإضافة الجديدة
      let queryOpening = supabase
        .from('opening_inventories')
        .select('quantity, cost, created_at, warehouse_id')
        .eq('organization_id', userOrgId)
        .eq('product_id', selectedProductId);

      // 8. التحويلات المخزنية (Stock Transfers)
      let queryTransfers = supabase
        .from('stock_transfer_items')
        .select('quantity, stock_transfers!inner(id, transfer_date, transfer_number, from_warehouse_id, to_warehouse_id, status)') // Removed organization_id from inner select
        .eq('product_id', selectedProductId)
        .eq('stock_transfers.status', 'posted')
        .eq('organization_id', userOrgId);

      // 9. مبيعات واستهلاك الكاشير والمطاعم (POS / Restaurant)
      type CostBomRow = { product_id: string; raw_material_id: string; quantity_required: number };
      const { data: bomRowsRaw } = await supabase
        .from('bill_of_materials')
        .select('product_id, raw_material_id, quantity_required')
        .or(`product_id.eq.${selectedProductId},raw_material_id.eq.${selectedProductId}`);
      const bomRows = (bomRowsRaw || []) as CostBomRow[];
      const targetProdMeta = products.find((p) => p.id === selectedProductId);
      const hasOwnBom = bomRows.some((b) => b.product_id === selectedProductId);
      const bomParentSet = hasOwnBom ? new Set<string>([selectedProductId]) : new Set<string>();
      const deductFinishedRestDirect = shouldDeductFinishedPosItem(
        targetProdMeta,
        bomParentSet,
        selectedProductId
      );

      let queryRestDirect = supabase
        .from('order_items')
        .select('quantity, unit_cost, orders!inner(id, created_at, order_number, status)') // Removed organization_id from inner select
        .eq('product_id', selectedProductId)
        .eq('organization_id', userOrgId)
        .in('orders.status', POS_COMPLETED_ORDER_STATUSES);

      const restBoms = bomRows.filter(
        (b) =>
          b.raw_material_id === selectedProductId &&
          shouldDeductBomRawMaterialForPosItem(products.find((p) => p.id === b.product_id))
      );
      
      let queryRestConsumption =
        restBoms.length > 0
          ? supabase
              .from('order_items') // 🛡️ إضافة id للجدول المرتبط
              .select('quantity, product_id, orders!inner(id, created_at, order_number, status)')
              .in('product_id', Array.from(new Set(restBoms.map(b => b.product_id))))
              .in('orders.status', POS_COMPLETED_ORDER_STATUSES)
              .eq('organization_id', userOrgId)
          : null;

      // 10. حركات المستشفيات (Pharmacy/Surgery) - صادر (out)
      let queryHims = supabase
        .from('hims_billing_items')
        .select(`
          id, quantity, product_id, warehouse_id, created_at,
          hims_billing!inner(id, created_at, visit_id, patient_id, organization_id, hims_patients(full_name))
        `)
        .eq('product_id', selectedProductId)
        .eq('hims_billing.organization_id', userOrgId);

      // 11. حركات صرف مواد المواقع والمقاولات (Construction Material Issues) - صادر (out)
      let queryConstruction = supabase
        .from('project_material_issue_items')
        .select(`
          id, quantity, unit_cost,
          project_material_issues!inner(id, issue_date, issue_number, status, warehouse_id, projects(name))
        `)
        .eq('product_id', selectedProductId)
        .eq('project_material_issues.status', 'approved')
        .eq('organization_id', userOrgId);

      // 12. وارد اعتمادات مستندية (Letters of Credit Receipts) - وارد (in)
      let queryLc = supabase
        .from('lc_receipt_items')
        .select('id, quantity, unit_price, final_unit_cost, warehouse_id, receipt_date, notes, created_at, letters_of_credit!inner(id, lc_number, status)')
        .eq('product_id', selectedProductId)
        .eq('organization_id', userOrgId);

      // تنفيذ الاستعلامات بالتوازي وجلب البيانات الفعلية متجاوزة سقف الـ 1000 بأمان
      const [
        salesData,
        purchasesData,
        adjustmentsData,
        sReturnsData,
        pReturnsData,
        mfgInData,
        mfgOutData,
        mfgScrapData,
        openingData,
        transfersData,
        restDirectData,
        restConsumptionData,
        himsData,
        constructionData,
        lcReceiptsData
      ] = await Promise.all([
        fetchCompleteDataset<any>(async (from, to) => querySales.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => queryPurchases.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => queryAdjustments.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => querySalesReturns.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => queryPurchaseReturns.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => mfgInQuery.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => mfgOutQuery.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => mfgScrapQuery.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => queryOpening.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => queryTransfers.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => queryRestDirect.range(from, to)),
        queryRestConsumption ? fetchCompleteDataset<any>(async (from, to) => queryRestConsumption!.range(from, to)) : Promise.resolve([]),
        fetchCompleteDataset<any>(async (from, to) => queryHims.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => queryConstruction.range(from, to)),
        fetchCompleteDataset<any>(async (from, to) => queryLc.range(from, to))
      ]);

      const sales = { data: salesData };
      const purchases = { data: purchasesData };
      const adjustments = { data: adjustmentsData };
      const sReturns = { data: sReturnsData };
      const pReturns = { data: pReturnsData };
      const mfgIn = { data: mfgInData };
      const mfgOut = { data: mfgOutData };
      const mfgScrap = { data: mfgScrapData };
      const opening = { data: openingData };
      const transfers = { data: transfersData };
      const restDirect = { data: restDirectData };
      const restConsumption = { data: restConsumptionData };
      const hims = { data: himsData };
      const construction = { data: constructionData };
      const lcReceipts = { data: lcReceiptsData };

      // تجميع الحركات
      let allMovements: any[] = [];
      const getWName = (id: string) => warehouses.find(w => w.id === id)?.name || 'غير محدد';

      // إضافة رصيد أول المدة
      opening.data?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.created_at ? item.created_at.split('T')[0] : new Date().toISOString().split('T')[0],
              type: 'in',
              quantity: Number(item.quantity),
              unitCost: Number(item.cost || 0),
              documentType: 'رصيد افتتاحي',
              documentNumber: '-',
              warehouseName: getWName(item.warehouse_id)
          });
      });

      sales.data?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.invoices.invoice_date,
              type: 'out',
              quantity: Number(item.quantity),
              unitCost: Number(item.cost || 0),
              documentType: 'فاتورة مبيعات',
              documentNumber: item.invoices.invoice_number
          });
      });

      purchases.data?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.purchase_invoices.invoice_date,
              type: 'in',
              quantity: Number(item.quantity),
              unitCost: Number(item.unit_price || 0),
              documentType: 'فاتورة مشتريات',
              documentNumber: item.purchase_invoices.invoice_number
          });
      });

      lcReceipts.data?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.receipt_date || (item.created_at ? item.created_at.split('T')[0] : new Date().toISOString().split('T')[0]),
              type: 'in',
              quantity: Number(item.quantity) || 0,
              unitCost: Number(item.final_unit_cost || item.unit_price || 0),
              documentType: 'توريد اعتماد مستندي',
              documentNumber: item.letters_of_credit?.lc_number || '-',
              warehouseName: getWName(item.warehouse_id)
          });
      });

      sReturns.data?.forEach((item: Record<string, any>) => {
          const product = products.find(p => p.id === selectedProductId) as Product | undefined;
          allMovements.push({
              date: item.sales_returns.return_date,
              type: 'in',
              quantity: Number(item.quantity),
              unitCost: Number(product?.purchase_price || product?.cost || 0),
              documentType: 'مرتجع مبيعات',
              documentNumber: item.sales_returns.return_number
          });
      });

      pReturns.data?.forEach((item: Record<string, any>) => {
          allMovements.push({
              date: item.purchase_returns.return_date,
              type: 'out',
              quantity: Number(item.quantity),
              unitCost: Number(item.unit_price || 0),
              documentType: 'مرتجع مشتريات',
              documentNumber: item.purchase_returns.return_number
          });
      });

      // معالجة التصنيع - منتج تام (وارد)
      mfgIn.data?.forEach((item: Record<string, any>) => {
        const product = products.find(p => p.id === selectedProductId) as Product | undefined;
        allMovements.push({
          date: item.end_date,
          type: 'in',
          quantity: Number(item.quantity_to_produce),
          unitCost: Number(product?.weighted_average_cost || product?.cost || product?.purchase_price || 0),
          documentType: 'تصنيع (منتج تام)',
          documentNumber: item.order_number
        });
      });

      // معالجة التصنيع - خامات منصرفة (صادر)
      mfgOut.data?.forEach((item: Record<string, any>) => {
        const product = products.find(p => p.id === selectedProductId) as Product | undefined;
        allMovements.push({
          date: item.mfg_material_requests.issue_date || item.mfg_material_requests.created_at.split('T')[0],
          type: 'out',
          quantity: Number(item.quantity_issued),
          unitCost: Number(product?.weighted_average_cost || product?.cost || product?.purchase_price || 0),
          documentType: 'تصنيع (صرف خامات)',
          documentNumber: item.mfg_material_requests.request_number
        });
      });

      // معالجة التصنيع - الهالك (صادر)
      mfgScrap.data?.forEach((item: Record<string, any>) => {
        const product = products.find(p => p.id === selectedProductId) as Product | undefined;
        allMovements.push({
          date: item.created_at.split('T')[0],
          type: 'out',
          quantity: Number(item.quantity),
          unitCost: Number(product?.weighted_average_cost || product?.cost || product?.purchase_price || 0),
          documentType: 'تصنيع (هالك)',
          documentNumber: '-',
          notes: item.reason
        });
      });

      // إضافة حركات المطعم والكاشير
      if (deductFinishedRestDirect) {
        restDirect.data?.forEach((item: Record<string, unknown>) => {
            const ord = (item.orders || {}) as { created_at?: string; order_number?: string };
            allMovements.push({
                date: String(ord.created_at || ''),
                type: 'out',
                quantity: Number(item.quantity),
                unitCost: Number(item.unit_cost || 0),
                documentType: 'مبيعات مطعم',
                documentNumber: String(ord.order_number || '')
            });
        });
      }

      restConsumption.data?.forEach((po: Record<string, unknown>) => {
          const ord = (po.orders || {}) as { created_at?: string; order_number?: string };
          const matchingBoms = restBoms.filter(b => b.product_id === po.product_id);
          matchingBoms.forEach((bom) => {
              const product = products.find(p => p.id === selectedProductId) as Product | undefined; // Raw material
              allMovements.push({
                  date: String(ord.created_at || ''),
                  type: 'out',
                  quantity: Number(po.quantity) * Number(bom.quantity_required),
                  unitCost: Number(product?.weighted_average_cost || product?.purchase_price || product?.cost || 0),
                  documentType: 'استهلاك مطعم',
                  documentNumber: String(ord.order_number || '')
              });
          });
      });

      hims.data?.forEach((item: Record<string, any>) => {
        const product = products.find(p => p.id === selectedProductId) as Product | undefined;
        allMovements.push({
          date: item.hims_billing?.created_at ? item.hims_billing.created_at.split('T')[0] : '',
          type: 'out',
          quantity: Number(item.quantity),
          unitCost: Number(product?.weighted_average_cost || product?.cost || product?.purchase_price || 0),
          documentType: 'صرف مستشفى/صيدلية',
          documentNumber: `HIMS-${item.hims_billing?.visit_id?.substring(0, 8) || ''}`,
          notes: `صرف للمريض: ${item.hims_billing?.hims_patients?.full_name || ''}`
        });
      });

      construction.data?.forEach((item: Record<string, any>) => {
        const product = products.find(p => p.id === selectedProductId) as Product | undefined;
        allMovements.push({
          date: item.project_material_issues?.issue_date,
          type: 'out',
          quantity: Number(item.quantity),
          unitCost: Number(item.unit_cost || product?.weighted_average_cost || product?.cost || product?.purchase_price || 0),
          documentType: 'إذن صرف موقع/مشروع',
          documentNumber: item.project_material_issues?.issue_number || '-',
          notes: `صرف لمشروع: ${item.project_material_issues?.projects?.name || ''}`
        });
      });

      // معالجة التحويلات المخزنية (إظهارها كحركة توثيقية لضمان اكتمال سجل المراجعة)
      transfers.data?.forEach((item: Record<string, any>) => {
          const t = item.stock_transfers;
          const product = products.find(p => p.id === selectedProductId) as Product | undefined;
          
          allMovements.push({
              date: t.transfer_date,
              type: 'in',
              quantity: 0, // تظهر بكمية 0 لأنها لا تغير إجمالي أرصدة الشركة في هذا التقرير العام
              unitCost: Number((product as any)?.weighted_average_cost || product?.purchase_price || product?.cost || 0),
              documentType: 'تحويل مخزني (داخلي)',
              documentNumber: t.transfer_number,
              warehouseName: `${getWName(t.from_warehouse_id)} ➔ ${getWName(t.to_warehouse_id)}`,
              notes: `نقل كمية (${item.quantity})`
          });
      });

      adjustments.data?.forEach((item: Record<string, any>) => {
          const qty = Number(item.quantity);
          const product = products.find(p => p.id === selectedProductId) as Product | undefined;
          allMovements.push({
              date: item.stock_adjustments.adjustment_date,
              type: qty >= 0 ? 'in' : 'out',
              quantity: Math.abs(qty),
              unitCost: Number(product?.purchase_price || 0),
              documentType: 'تسوية مخزنية',
              documentNumber: item.stock_adjustments.adjustment_number
          });
      });

      // ترتيب الحركات زمنياً
      allMovements.sort((a, b) => {
          const dateA = new Date(a.date).getTime();
          const dateB = new Date(b.date).getTime();
          if (dateA !== dateB) return dateA - dateB;
          // إعطاء الأولوية للرصيد الافتتاحي ليظهر أولاً في نفس اليوم
          if (a.documentType === 'رصيد افتتاحي') return -1;
          if (b.documentType === 'رصيد افتتاحي') return 1;
          
          // ترتيب الوارد قبل الصادر في نفس اليوم لتجنب الرصيد السالب الوهمي
          const typeOrder: Record<string, number> =  { 
            'رصيد افتتاحي': 0, 'فاتورة مشتريات': 1, 'مرتجع مبيعات': 2, 'تصنيع (منتج تام)': 3, 
            'تسوية مخزنية': 4, 'فاتورة مبيعات': 5, 'مرتجع مشتريات': 6, 'تصنيع (صرف خامات)': 7, 'تصنيع (هالك)': 8 
          };
          
          const orderA = typeOrder[a.documentType] ?? 99;
          const orderB = typeOrder[b.documentType] ?? 99;
          return orderA - orderB;
      });

      // حساب الرصيد الافتراضي (ما قبل الفترة)
      let openBal = 0;
      const periodMovements: Movement[] = [];
      
      allMovements.forEach(mov => {
          const movDateOnly = mov.date?.includes('T') ? mov.date.split('T')[0] : (mov.date || '');
          if (movDateOnly < startDate) {
              if (mov.type === 'in') openBal += mov.quantity;
              else openBal -= mov.quantity;
          } else if (movDateOnly <= endDate) {
              periodMovements.push(mov);
          }
      });

      setOpeningBalance(openBal);

      // حساب الرصيد التراكمي للفترة
      let runningBalance = openBal;
      const finalMovements = periodMovements.map((mov, index) => {
          if (mov.type === 'in') runningBalance += mov.quantity;
          else runningBalance -= mov.quantity;
          
          return {
              ...mov,
              id: mov.id || index.toString(),
              totalValue: mov.quantity * mov.unitCost,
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

  const handleExportExcel = () => {
    const productName = products.find(p => p.id === selectedProductId)?.name || 'Product';
    
    const data = [
        ['تقرير حركة وتكلفة المخزون'],
        ['الصنف:', productName],
        ['من تاريخ:', startDate, 'إلى تاريخ:', endDate],
        [],
        ['التاريخ', 'نوع المستند', 'رقم المستند', 'النوع', 'الكمية', 'تكلفة الوحدة', 'إجمالي القيمة', 'الرصيد'],
        ['-', 'الرصيد الافتراضي', '-', '-', '-', '-', '-', openingBalance],
        ...movements.map(m => [
            m.date,
            m.documentType,
            m.documentNumber,
            m.type === 'in' ? 'وارد' : 'صادر',
            m.quantity,
            m.unitCost,
            m.totalValue,
            m.balanceAfter
        ])
    ];
    
    const ws = XLSX.utils.aoa_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Stock Cost Movement");
    XLSX.writeFile(wb, `Stock_Cost_Movement_${productName}_${startDate}.xlsx`);
  };

  return (
    <div className="space-y-6 animate-in fade-in">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
            <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
                <Package className="text-purple-600" /> تقرير حركة وتكلفة المخزون
            </h2>
            <p className="text-slate-500">تتبع حركة الوارد والصادر مع التكلفة لكل حركة</p>
        </div>
        <div className="flex gap-2">
            <button onClick={handleExportExcel} disabled={movements.length === 0} className="flex items-center gap-2 bg-emerald-600 text-white px-4 py-2 rounded-lg hover:bg-emerald-700 font-bold text-sm shadow-sm disabled:opacity-50 transition-all">
                <Download size={16} /> تصدير Excel
            </button>
            <button onClick={() => window.print()} className="flex items-center gap-2 bg-slate-800 text-white px-4 py-2 rounded-lg hover:bg-slate-700 font-bold text-sm shadow-sm">
                <Printer size={16} /> طباعة
            </button>
        </div>
      </div>

      <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200 no-print">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
            <div className="md:col-span-2 relative z-50">
                <label className="block text-sm font-bold text-slate-700 mb-1">الصنف</label>
                <div className="relative">
                    <input type="text" value={productSearchTerm} onChange={(e) => { setProductSearchTerm(e.target.value); setShowProductDropdown(true); setSelectedProductId(''); }} onFocus={() => setShowProductDropdown(true)} onBlur={() => setTimeout(() => setShowProductDropdown(false), 200)} placeholder="ابحث باسم الصنف أو الكود..." className="w-full border border-slate-300 rounded-lg px-4 py-2.5 pl-10 focus:outline-none focus:border-purple-500" />
                    <Search className="absolute left-3 top-3 text-slate-400 pointer-events-none" size={18} />
                    {selectedProductId && (<button onClick={() => { setSelectedProductId(''); setProductSearchTerm(''); }} className="absolute right-3 top-3 text-slate-400 hover:text-red-500"><X size={18} /></button>)}
                    {showProductDropdown && (
                        <div className="absolute top-full left-0 w-full bg-white border border-slate-200 rounded-lg shadow-xl mt-1 max-h-60 overflow-y-auto">
                            {products.filter(p => (p.name || '').toLowerCase().includes(productSearchTerm.toLowerCase()) || (p.sku || '').toLowerCase().includes(productSearchTerm.toLowerCase())).map(p => (
                                <div key={p.id} onMouseDown={() => { setSelectedProductId(p.id); setProductSearchTerm(p.name); setShowProductDropdown(false); }} className="p-3 hover:bg-purple-50 cursor-pointer border-b border-slate-50 last:border-0">
                                    <div className="font-bold text-slate-800">{p.name}</div>
                                    <div className="text-xs text-slate-500 font-mono">{p.sku || 'No SKU'}</div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>
            <div><label className="block text-sm font-bold text-slate-700 mb-1">من تاريخ</label><input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2.5 focus:outline-none focus:border-purple-500" /></div>
            <div><label className="block text-sm font-bold text-slate-700 mb-1">إلى تاريخ</label><input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2.5 focus:outline-none focus:border-purple-500" /></div>
        </div>
        <div className="mt-4 flex justify-end">
            <button onClick={fetchMovement} disabled={loading || !selectedProductId} className="flex items-center gap-2 bg-purple-600 text-white px-8 py-2.5 rounded-lg hover:bg-purple-700 font-bold shadow-md disabled:opacity-50 transition-all">
                {loading ? <Loader2 className="animate-spin" /> : <Filter size={18} />} عرض التقرير
            </button>
        </div>
        <div className="mt-3 text-xs text-slate-500 font-medium border-t border-slate-100 pt-2">
            * ملاحظة: "رصيد ما قبل الفترة" يشمل جميع الحركات (فواتير، أرصدة افتتاحية، تسويات) التي تاريخها يسبق "من تاريخ" المحدد أعلاه.
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <table className="w-full text-right text-sm">
            <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                <tr>
                    <th className="p-4">التاريخ</th>
                    <th className="p-4">نوع المستند</th>
                    <th className="p-4">رقم المستند</th>
                    <th className="p-4 text-center">النوع</th>
                    <th className="p-4 text-center">الكمية</th>
                    <th className="p-4 text-center">تكلفة الوحدة</th>
                    <th className="p-4 text-center">إجمالي القيمة</th>
                    <th className="p-4 text-center">الرصيد</th>
                </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
                <tr className="bg-purple-50/50 font-bold text-slate-700">
                    <td className="p-4 text-center">-</td><td className="p-4 text-center">-</td><td className="p-4">رصيد ما قبل الفترة (افتتاحي)</td><td className="p-4 text-center">-</td><td className="p-4 text-center">-</td><td className="p-4 text-center">-</td><td className="p-4 text-center">-</td><td className="p-4 text-center font-mono" dir="ltr">{openingBalance}</td>
                </tr>
                {movements.map((mov) => (
                    <tr key={mov.id} className="hover:bg-slate-50 transition-colors">
                        <td className="p-4 whitespace-nowrap">{mov.date}</td>
                        <td className="p-4 font-bold text-slate-600">{mov.documentType}</td>
                        <td className="p-4 font-mono text-slate-500">{mov.documentNumber || '-'}</td>
                        <td className={`p-4 text-center font-bold ${mov.type === 'in' ? 'text-emerald-600' : 'text-red-600'}`}>{mov.type === 'in' ? 'وارد' : 'صادر'}</td>
                        <td className="p-4 text-center font-mono font-bold">{mov.quantity}</td>
                        <td className="p-4 text-center font-mono">{mov.unitCost.toLocaleString()}</td>
                        <td className="p-4 text-center font-mono font-bold text-slate-700">{mov.totalValue.toLocaleString()}</td>
                        <td className="p-4 text-center font-mono font-black text-slate-800" dir="ltr">{mov.balanceAfter}</td>
                    </tr>
                ))}
                {movements.length === 0 && !loading && (<tr><td colSpan={8} className="p-8 text-center text-slate-400">لا توجد حركات خلال هذه الفترة</td></tr>)}
            </tbody>
        </table>
      </div>
    </div>
  );
};

export default StockMovementCostReport;
