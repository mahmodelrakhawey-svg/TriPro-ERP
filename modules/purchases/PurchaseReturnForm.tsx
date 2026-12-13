type DynamicParam = any;
import { logger } from '../../utils/logger';
import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../../supabaseClient';
import { useAccounting } from '../../context/AccountingContext';
import { useToast } from '../../context/ToastContext';
import { 
  RotateCw, Save, Loader2, Plus, Trash2, AlertCircle, 
  ChevronRight, ChevronLeft, ChevronsRight, ChevronsLeft, 
  Printer, List, RefreshCw, FileText, Search, Unlock
} from 'lucide-react';
import { createPurchaseReturnSchema } from '../../utils/validationSchemas';
import { useNavigate, useLocation } from 'react-router-dom';
import { PurchaseReturnPrint } from './PurchaseReturnPrint';
import ProductSearchSelect from '../../components/ProductSearchSelect';
import SupplierSearchSelect from '../../components/SupplierSearchSelect';
import { getActiveOrgIdSync, resolveActiveOrgId, isValidUUID, ensureDocumentJournalOrgSync } from '../../services/tenantContext';
import { invalidateBalanceCache } from '../../services/balanceService';

const PurchaseReturnForm = () => {
  const { 
    suppliers, 
    products, 
    warehouses, 
    settings, 
    purchaseInvoices, 
    currentUser,
    currentSelectedOrgId,
    can,
    unpostPurchaseReturn,
    deletePurchaseReturn,
    refreshData
  } = useAccounting();
  const currentUserRole = (currentUser as any)?.role || '';
  const canUnpost = can?.('accounting', 'unpost') || can?.('purchases', 'unpost') || can?.('purchases', 'delete') || ['admin', 'super_admin', 'owner', 'manager'].includes(currentUserRole);
  const navigate = useNavigate();
  const location = useLocation();
  const { showToast } = useToast();

  const [formData, setFormData] = useState({
    supplierId: '',
    originalInvoiceId: '',
    originalInvoiceOrgId: null as string | null,
    warehouseId: '',
    date: new Date().toISOString().split('T')[0],
    returnNumber: '',
    notes: '',
    status: 'draft'
  });
  const [items, setItems] = useState<any[]>([]);
  const [uoms, setUoms] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Navigation & Edit State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [returnIds, setReturnIds] = useState<string[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const [loadingReturn, setLoadingReturn] = useState(false);
  const [returnToPrint, setReturnToPrint] = useState<any>(null);
  const [companySettings, setCompanySettings] = useState<any>(null);

  useEffect(() => {
    supabase.rpc('get_current_company_settings').maybeSingle().then(({ data }) => {
      if (data) setCompanySettings(data);
    });
  }, []);

  // جلب كافة معرفات مرتجعات المشتريات للتنقل
  const fetchReturnIds = async () => {
    try {
      const explicitOrgId = currentSelectedOrgId || (currentUser as any)?.organization_id;
      const userOrgId = getActiveOrgIdSync(explicitOrgId) || await resolveActiveOrgId(explicitOrgId);
      if (!userOrgId) return;

      const { data, error } = await supabase
        .from('purchase_returns')
        .select('id')
        .eq('organization_id', userOrgId)
        .order('return_date', { ascending: true })
        .order('created_at', { ascending: true });

      if (error) throw error;
      const ids = (data || []).map(r => r.id);
      setReturnIds(ids);
    } catch (err) {
      logger.error('Error fetching purchase return IDs:', err);
    }
  };

  useEffect(() => {
    fetchReturnIds();
  }, [currentSelectedOrgId]);

  useEffect(() => {
    const fetchUoms = async () => {
      const explicitOrgId = currentSelectedOrgId || (currentUser as any)?.organization_id;
      const orgId = getActiveOrgIdSync(explicitOrgId) || await resolveActiveOrgId(explicitOrgId);
      if (!orgId) return;
      const { data } = await supabase.from('uoms').select('*').eq('organization_id', orgId);
      if (data) setUoms(data);
    };
    if (currentUser) fetchUoms();
  }, [currentUser, currentSelectedOrgId]);

  // تصفية فواتير المشتريات بناءً على المورد المختار
  const supplierInvoices = useMemo(() => {
    if (!formData.supplierId) return [];
    return purchaseInvoices.filter(inv => {
      const invSuppId = inv.supplier_id || inv.supplierId;
      return String(invSuppId) === String(formData.supplierId);
    });
  }, [formData.supplierId, purchaseInvoices]);

  // تحديث معرف المنظمة عند اختيار فاتورة
  useEffect(() => {
      if (formData.originalInvoiceId) {
          const inv = supplierInvoices.find(i => i.id === formData.originalInvoiceId);
          if (inv) {
              setFormData(prev => ({ ...prev, originalInvoiceOrgId: (inv as any).organization_id }));
          }
      }
  }, [formData.originalInvoiceId, supplierInvoices]);

  // معالجة اختيار فاتورة الشراء الأصلية واستيراد أصنافها تلقائياً
  const handleSelectInvoice = async (invoiceId: string) => {
    setFormData(prev => ({ ...prev, originalInvoiceId: invoiceId }));
    if (!invoiceId) return;

    try {
      const { data: invItems, error } = await supabase
        .from('purchase_invoice_items')
        .select(`
          id, product_id, quantity, unit_price, total, uom_id,
          products(name, sku, purchase_price, base_uom_id)
        `)
        .eq('purchase_invoice_id', invoiceId);

      if (error) throw error;

      if (invItems && invItems.length > 0) {
        const inv = { purchase_invoice_items: invItems };
        const mapped = (inv.purchase_invoice_items || []).map((item: Record<string, any>) => {
          const prod = products.find(p => p.id === item.product_id);
          const pTax = (prod as any)?.tax_rate_override;
          const itemTaxRate = (item.tax_rate !== undefined && item.tax_rate !== null)
            ? Number(item.tax_rate)
            : (pTax !== undefined && pTax !== null && pTax !== '' && Number(pTax) > 0)
              ? Number(pTax)
              : (settings.enableTax ? (Number(settings.vatRate) || 0) : 0);

          return {
            productId: item.product_id,
            name: item.products?.name || prod?.name || 'صنف',
            quantity: Number(item.quantity) || 1,
            price: Number(item.unit_price) || 0,
            uomId: item.uom_id || prod?.base_uom_id || '',
            taxRate: itemTaxRate,
            total: Number(item.total) || ((Number(item.quantity) || 1) * (Number(item.unit_price) || 0))
          };
        });
        setItems(mapped);
        showToast(`تم استيراد ${mapped.length} صنف من الفاتورة الأصلية بنجاح ✅`, 'info');
      }
    } catch (e) {
      logger.error('Failed to load invoice items:', e);
    }
  };

  useEffect(() => {
    if (warehouses.length === 1 && !formData.warehouseId && !editingId) {
      setFormData(prev => ({ ...prev, warehouseId: warehouses[0].id }));
    }
  }, [warehouses, formData.warehouseId, editingId]);

  // تحميل مرتجع مشتريات محدد للعرض والتعديل
  const loadReturnById = async (id: string) => {
    setLoadingReturn(true);
    try {
      const { data: ret, error: retError } = await supabase
        .from('purchase_returns')
        .select(`
          *,
          suppliers(id, name, phone),
          warehouses(id, name),
          purchase_invoices:original_invoice_id(id, invoice_number),
          purchase_return_items(id, product_id, quantity, unit_price, total, uom_id, products(name, sku, purchase_price, base_uom_id, tax_rate_override))
        `)
        .eq('id', id)
        .single();

      if (retError) throw retError;
      if (!ret) throw new Error('المرتجع غير موجود');

      setEditingId(ret.id);
      setFormData({
        supplierId: ret.supplier_id || '',
        originalInvoiceId: ret.original_invoice_id || '',
        originalInvoiceOrgId: ret.organization_id || null,
        warehouseId: ret.warehouse_id || '',
        date: ret.return_date || new Date().toISOString().split('T')[0],
        returnNumber: ret.return_number || '',
        notes: ret.notes || '',
        status: ret.status || 'draft'
      });

      const formattedItems = (ret.purchase_return_items || []).map((item: Record<string, any>) => {
        const prod = item.products || products.find(p => p.id === item.product_id);
        const pTax = prod?.tax_rate_override;
        const itemTaxRate = (item.tax_rate !== undefined && item.tax_rate !== null)
          ? Number(item.tax_rate)
          : (pTax !== undefined && pTax !== null && pTax !== '' && Number(pTax) > 0)
            ? Number(pTax)
            : (settings.enableTax ? (Number(settings.vatRate) || 0) : 0);

        return {
          id: item.id,
          productId: item.product_id,
          name: item.products?.name || prod?.name || 'صنف',
          quantity: Number(item.quantity) || 0,
          price: Number(item.unit_price) || 0,
          uomId: item.uom_id || item.products?.base_uom_id || '',
          taxRate: itemTaxRate,
          total: Number(item.total) || 0
        };
      });

      setItems(formattedItems);

      const idx = returnIds.indexOf(id);
      if (idx !== -1) setCurrentIndex(idx);

    } catch (err) {
      logger.error('Error loading purchase return:', err);
      showToast('فشل تحميل بيانات المرتجع: ' + err.message, 'error');
    } finally {
      setLoadingReturn(false);
    }
  };

  // استقبال المرتجع المحال من السجل
  useEffect(() => {
    if (location.state && (location.state as any).returnToEdit) {
      const passed = (location.state as any).returnToEdit;
      loadReturnById(passed.id);
    }
  }, [location.state]);

  // التنقل بين السجلات
  const handleNavigate = (direction: 'first' | 'prev' | 'next' | 'last') => {
    if (returnIds.length === 0) {
      showToast('لا توجد مرتجعات مشتريات للتنقل بينها', 'info');
      return;
    }

    let targetIdx = currentIndex;
    if (direction === 'first') {
      targetIdx = 0;
    } else if (direction === 'last') {
      targetIdx = returnIds.length - 1;
    } else if (direction === 'prev') {
      if (currentIndex <= 0) {
        targetIdx = 0;
        showToast('هذا هو أول مرتجع مسجل', 'info');
      } else {
        targetIdx = currentIndex - 1;
      }
    } else if (direction === 'next') {
      if (currentIndex >= returnIds.length - 1 || currentIndex === -1) {
        targetIdx = returnIds.length - 1;
        showToast('هذا هو آخر مرتجع مسجل', 'info');
      } else {
        targetIdx = currentIndex + 1;
      }
    }

    if (targetIdx >= 0 && targetIdx < returnIds.length) {
      loadReturnById(returnIds[targetIdx]);
    }
  };

  const handleNewReturn = () => {
    setEditingId(null);
    setCurrentIndex(-1);
    setItems([]);
    setFormData({
      supplierId: '',
      originalInvoiceId: '',
      originalInvoiceOrgId: null,
      warehouseId: warehouses.length === 1 ? warehouses[0].id : '',
      date: new Date().toISOString().split('T')[0],
      returnNumber: '',
      notes: '',
      status: 'draft'
    });
    showToast('تم فتح نموذج مرتجع مشتريات جديد ➕', 'info');
  };

  // 🛡️ إلغاء ترحيل مرتجع المشتريات للتعديل (خاص بالمحاسبين والمديرين)
  const handleUnpostReturn = async () => {
    if (!editingId) return;

    if (!canUnpost) {
      showToast('عفواً، لا تملك الصلاحية اللازمة لإلغاء ترحيل مرتجعات المشتريات. يرجى مراجعة الإدارة المالية.', 'error');
      return;
    }

    if (!window.confirm(`هل أنت متأكد من إلغاء ترحيل مرتجع المشتريات رقم (${formData.returnNumber})؟\n\nسيتم:\n1- عكس حركة المخزون وإعادة الكميات المرتجعة للمستودع.\n2- حذف القيد المحاسبي بالكامل وعكس أثره على حساب المورد ودفتر الأستاذ.\n3- تحويل المرتجع إلى مسودة (Draft) لتتمكن من تعديله بحرية.`)) {
      return;
    }

    setSaving(true);
    try {
      const success = await unpostPurchaseReturn(editingId, formData.originalInvoiceOrgId || undefined);
      if (success) {
        showToast('تم إلغاء ترحيل مرتجع المشتريات وتحويله لمسودة بنجاح ✅', 'success');
        setFormData(prev => ({ ...prev, status: 'draft' }));
        await refreshData?.();
        await loadReturnById(editingId);
      } else {
        throw new Error('فشلت عملية إلغاء الترحيل');
      }
    } catch (err: unknown) {
      logger.error('Error unposting purchase return:', err);
      const msg = err instanceof Error ? err.message : 'حدث خطأ غير متوقع';
      showToast('فشل إلغاء الترحيل: ' + msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleItemChange = (index: number, field: string, value: DynamicParam) => {
    const newItems = [...items];
    newItems[index][field] = value;

    if (field === 'uomId') {
        const selectedUom = uoms.find(u => u.id === value);
        const product = products.find(p => p.id === newItems[index].productId);
        if (selectedUom && product) {
            const basePrice = product.purchase_price || product.cost || 0;
            newItems[index].price = Number((basePrice * selectedUom.ratio).toFixed(4));
        }
    }

    if (field === 'quantity' || field === 'price') {
        newItems[index][field] = parseFloat(value) || 0;
    } else {
        newItems[index][field] = value;
    }

    if (field === 'productId') {
      const product = products.find(p => p.id === value);
      newItems[index].price = product?.purchase_price || product?.cost || 0;
      newItems[index].uomId = product?.purchase_uom_id || product?.base_uom_id || '';
      newItems[index].name = product?.name || '';
      const pTax = (product as any)?.tax_rate_override;
      newItems[index].taxRate = (pTax !== undefined && pTax !== null && pTax !== '' && Number(pTax) > 0)
        ? Number(pTax)
        : (settings.enableTax ? (Number(settings.vatRate) || 0) : 0);
    }

    if (field === 'taxRate') {
      newItems[index].taxRate = Math.max(0, Math.min(100, parseFloat(value) || 0));
    }

    newItems[index].total = (newItems[index].quantity || 0) * (newItems[index].price || 0);
    setItems(newItems);
  };

  const addItem = () => {
    setItems([...items, { productId: '', quantity: 1, price: 0, uomId: '', taxRate: 0, total: 0 }]);
  };

  const removeItem = (index: number) => {
    setItems(items.filter((_, i) => i !== index));
  };

  const subtotal = useMemo(() => items.reduce((sum, item) => sum + (Number(item.total) || 0), 0), [items]);
  const taxAmount = useMemo(() => {
    return items.reduce((sum, item) => {
      const lineSubtotal = Number(item.total) || ((Number(item.quantity) || 0) * (Number(item.price) || 0));
      const rate = Number(item.taxRate ?? (settings.enableTax ? (settings.vatRate || 0) : 0)) || 0;
      return sum + (lineSubtotal * (rate / 100));
    }, 0);
  }, [items, settings]);
  const totalAmount = useMemo(() => subtotal + taxAmount, [subtotal, taxAmount]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // 🛡️ صمام أمان عدم القابلية للتعديل المباشر للمرتجعات المرحلة
    if (editingId && formData.status === 'posted') {
      showToast('❌ لا يمكن تعديل مرتجع المشتريات المرحل مباشرة حفاظاً على سلامة المخزون والدفاتر المحاسبية. يرجى إلغاء الترحيل أولاً لتحويله إلى مسودة.', 'warning');
      return;
    }

    const validationResult = createPurchaseReturnSchema.safeParse({ ...formData, items });
    if (!validationResult.success) {
        showToast(validationResult.error.issues[0].message, 'warning');
        return;
    }

    setSaving(true);
    try {
      const explicitOrgId = formData.originalInvoiceOrgId || currentSelectedOrgId || (currentUser as any)?.organization_id;
      const resolvedOrgId = getActiveOrgIdSync(explicitOrgId) || await resolveActiveOrgId(explicitOrgId);
      const targetOrgId = isValidUUID(formData.originalInvoiceOrgId) ? formData.originalInvoiceOrgId : resolvedOrgId;

      if (!targetOrgId) {
          throw new Error("تعذر تحديد هوية الشركة.");
      }

      let finalWarehouseId = formData.warehouseId;
      if (!isValidUUID(finalWarehouseId) && warehouses[0]?.id && isValidUUID(warehouses[0].id)) {
        finalWarehouseId = warehouses[0].id;
      }

      const returnNumber = formData.returnNumber || `PRET-${Date.now().toString().slice(-6)}`;
      let returnIdToApprove = editingId;

      if (editingId) {
        // تحديث الرأس (المرتجع في حالة مسودة فقط بعد فك الترحيل)
        const { error: updateError } = await supabase.from('purchase_returns').update({
          organization_id: targetOrgId,
          supplier_id: formData.supplierId,
          original_invoice_id: formData.originalInvoiceId || null,
          warehouse_id: isValidUUID(finalWarehouseId) ? finalWarehouseId : null,
          return_date: formData.date,
          return_number: returnNumber,
          total_amount: totalAmount,
          tax_amount: taxAmount,
          notes: formData.notes,
          status: 'draft',
          related_journal_entry_id: null
        }).eq('id', editingId);

        if (updateError) throw updateError;

        // حذف البنود القديمة وإعادة إدخالها
        await supabase.from('purchase_return_items').delete().eq('purchase_return_id', editingId);

        const itemsToInsert = items.map(item => ({
          organization_id: targetOrgId,
          purchase_return_id: editingId,
          product_id: item.productId,
          quantity: item.quantity,
          uom_id: item.uomId || null,
          unit_price: item.price,
          total: item.total
        }));

        const { error: itemsError } = await supabase.from('purchase_return_items').insert(itemsToInsert);
        if (itemsError) throw itemsError;

      } else {
        // إنشاء جديد
        const { data: returnHeader, error: headerError } = await supabase.from('purchase_returns').insert({
          organization_id: targetOrgId,
          return_number: returnNumber,
          supplier_id: formData.supplierId,
          original_invoice_id: formData.originalInvoiceId || null,
          warehouse_id: isValidUUID(finalWarehouseId) ? finalWarehouseId : null,
          return_date: formData.date,
          total_amount: totalAmount,
          tax_amount: taxAmount,
          notes: formData.notes,
          status: 'draft',
          created_by: currentUser?.id
        }).select().single();

        if (headerError) throw headerError;

        returnIdToApprove = returnHeader.id;

        const itemsToInsert = items.map(item => ({
          organization_id: targetOrgId,
          purchase_return_id: returnHeader.id,
          product_id: item.productId,
          quantity: item.quantity,
          uom_id: item.uomId || null,
          unit_price: item.price,
          total: item.total
        }));

        const { error: itemsError } = await supabase.from('purchase_return_items').insert(itemsToInsert);
        if (itemsError) throw itemsError;
      }

      // اعتماد وترحيل عبر RPC
      if (returnIdToApprove) {
        const { error: rpcError } = await supabase.rpc('approve_purchase_return', { 
          p_return_id: returnIdToApprove 
        });
        if (rpcError) throw rpcError;
        await ensureDocumentJournalOrgSync('purchase_returns', returnIdToApprove, targetOrgId);
      }

      invalidateBalanceCache(targetOrgId);
      await refreshData?.();
      showToast(editingId ? 'تم تحديث واعتماد مرتجع المشتريات وتحديث الحسابات بنجاح ✅' : 'تم حفظ مرتجع المشتريات وتحديث المخزون بنجاح ✅', 'success');
      
      await fetchReturnIds();
      if (returnIdToApprove) {
        loadReturnById(returnIdToApprove);
      }

    } catch (error) {
      logger.error(error);
      showToast('فشل حفظ المرتجع: ' + error.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!editingId) return;

    // 🛡️ حظر حذف المرتجع المرحل مباشرة
    if (formData.status === 'posted') {
      showToast('❌ لا يمكن حذف مرتجع المشتريات المرحل مباشرة حفاظاً على توازن الحسابات والمخزون. يرجى إلغاء الترحيل أولاً لتحويله إلى مسودة ثم حذفه.', 'warning');
      return;
    }

    if (!window.confirm(`هل أنت متأكد من حذف مسودة مرتجع المشتريات رقم (${formData.returnNumber})؟`)) {
      return;
    }

    setDeleting(true);
    try {
      const success = await deletePurchaseReturn(editingId, formData.originalInvoiceOrgId || undefined);
      if (success) {
        showToast('تم حذف مسودة مرتجع المشتريات بنجاح ✅', 'success');

        const newIds = returnIds.filter(id => id !== editingId);
        setReturnIds(newIds);

        if (newIds.length > 0) {
          const nextId = newIds[Math.min(currentIndex, newIds.length - 1)];
          loadReturnById(nextId);
        } else {
          handleNewReturn();
        }
      } else {
        throw new Error('فشلت عملية الحذف');
      }
    } catch (err: unknown) {
      logger.error('Error deleting purchase return:', err);
      const msg = err instanceof Error ? err.message : 'حدث خطأ';
      showToast('فشل حذف المرتجع: ' + msg, 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handlePrintCurrent = () => {
    const returnData = {
      returnNumber: formData.returnNumber,
      date: formData.date,
      supplierName: suppliers.find(s => s.id === formData.supplierId)?.name || '-',
      warehouseName: warehouses.find(w => w.id === formData.warehouseId)?.name || '-',
      originalInvoiceNumber: supplierInvoices.find(i => i.id === formData.originalInvoiceId)?.invoice_number || supplierInvoices.find(i => i.id === formData.originalInvoiceId)?.invoiceNumber || '',
      notes: formData.notes,
      totalAmount: totalAmount,
      taxAmount: taxAmount,
      items: items.map(item => ({
        name: item.name || products.find(p => p.id === item.productId)?.name || 'صنف',
        uomName: uoms.find(u => u.id === item.uomId)?.name || '-',
        quantity: item.quantity,
        price: item.price,
        total: item.total
      }))
    };

    setReturnToPrint(returnData);
    setTimeout(() => {
      window.print();
      setReturnToPrint(null);
    }, 200);
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 animate-in fade-in">
      
      {/* تنبيه للمستودعات */}
      {warehouses.length === 0 && (
        <div className="bg-red-50 border-2 border-red-100 p-5 rounded-2xl mb-4 flex flex-col md:flex-row items-center justify-between gap-4 animate-in zoom-in shadow-sm">
          <div className="flex items-center gap-4">
            <div className="bg-red-100 p-2 rounded-xl">
              <AlertCircle className="text-red-600" size={24} />
            </div>
            <div>
              <h4 className="font-bold text-red-900">نظام المخازن غير مهيأ</h4>
              <p className="text-sm text-red-700">لا يمكنك رد بضاعة للمورد بدون وجود مستودع مسجل للخروج منه.</p>
            </div>
          </div>
          <button 
            onClick={() => navigate('/warehouses')} 
            className="bg-red-600 text-white px-5 py-2.5 rounded-xl font-bold hover:bg-red-700 transition-all shadow-sm flex items-center gap-2 whitespace-nowrap"
          >
            <Plus size={18} /> تهيئة المخازن
          </button>
        </div>
      )}

      {/* 🚀 Header & Navigation Bar */}
      <div className="bg-white p-4 rounded-2xl shadow-sm border border-slate-200 flex flex-col md:flex-row justify-between items-center gap-4">
        
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-orange-50 text-orange-600 rounded-xl">
            <RotateCw size={24} />
          </div>
          <div>
            <h2 className="text-xl font-black text-slate-800 flex items-center gap-2">
              {editingId ? `مرتجع مشتريات: ${formData.returnNumber}` : 'مرتجع مشتريات جديد'}
              {editingId && (
                <span className={`text-xs px-2.5 py-0.5 rounded-full font-bold ${
                  formData.status === 'posted' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
                }`}>
                  {formData.status === 'posted' ? 'مرحل ✅' : 'مسودة 📝'}
                </span>
              )}
            </h2>
            <p className="text-xs text-slate-400 font-bold">رد بضاعة إلى المورد وتخفيض حسابه وتحديث المخزون</p>
          </div>
        </div>

        {/* 🧭 أسهم التنقل بين المرتجعات */}
        <div className="flex items-center gap-1 bg-slate-50 p-1.5 rounded-xl border border-slate-200">
          <button 
            type="button" 
            onClick={() => handleNavigate('first')} 
            disabled={returnIds.length === 0 || currentIndex === 0} 
            title="أول مرتجع"
            className="p-2 text-slate-600 hover:bg-white hover:text-orange-600 rounded-lg transition-all disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronsRight size={18} />
          </button>
          
          <button 
            type="button" 
            onClick={() => handleNavigate('prev')} 
            disabled={returnIds.length === 0 || currentIndex <= 0} 
            title="المرتجع السابق"
            className="p-2 text-slate-600 hover:bg-white hover:text-orange-600 rounded-lg transition-all disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronRight size={18} />
          </button>

          {/* Record Counter */}
          <div className="px-3 py-1 bg-white border border-slate-200 rounded-lg text-xs font-mono font-black text-slate-700 select-none">
            {loadingReturn ? (
              <Loader2 size={14} className="animate-spin text-orange-600" />
            ) : editingId && currentIndex !== -1 ? (
              <span>{currentIndex + 1} / {returnIds.length}</span>
            ) : (
              <span className="text-emerald-600 font-bold">جديد ➕</span>
            )}
          </div>

          <button 
            type="button" 
            onClick={() => handleNavigate('next')} 
            disabled={returnIds.length === 0 || currentIndex >= returnIds.length - 1 || currentIndex === -1} 
            title="المرتجع التالي"
            className="p-2 text-slate-600 hover:bg-white hover:text-orange-600 rounded-lg transition-all disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronLeft size={18} />
          </button>

          <button 
            type="button" 
            onClick={() => handleNavigate('last')} 
            disabled={returnIds.length === 0 || currentIndex >= returnIds.length - 1 || currentIndex === -1} 
            title="آخر مرتجع"
            className="p-2 text-slate-600 hover:bg-white hover:text-orange-600 rounded-lg transition-all disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronsLeft size={18} />
          </button>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2">
          <button 
            type="button" 
            onClick={() => navigate('/purchase-returns-list')} 
            className="bg-slate-100 text-slate-700 hover:bg-slate-200 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors"
            title="عرض سجل المرتجعات"
          >
            <List size={16} /> سجل المرتجعات
          </button>

          <button 
            type="button" 
            onClick={handleNewReturn} 
            className="bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors"
            title="بدء مرتجع مشتريات جديد"
          >
            <Plus size={16} /> جديد
          </button>

          {editingId && (
            <>
              <button 
                type="button" 
                onClick={handlePrintCurrent} 
                className="bg-slate-800 text-white hover:bg-slate-700 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors"
                title="طباعة إشعار المرتجع"
              >
                <Printer size={16} /> طباعة
              </button>

              {formData.status !== 'posted' && (
                <button 
                  type="button" 
                  onClick={handleDeleteCurrent} 
                  disabled={deleting} 
                  className="bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  title="حذف هذا المرتجع"
                >
                  {deleting ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />} حذف
                </button>
              )}
            </>
          )}

          {formData.status === 'posted' ? (
            canUnpost && (
              <button
                type="button"
                onClick={handleUnpostReturn}
                disabled={saving}
                className="bg-amber-600 hover:bg-amber-700 text-white px-5 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors shadow-sm disabled:opacity-50"
                title="إلغاء الترحيل للتعديل"
              >
                {saving ? <Loader2 size={16} className="animate-spin" /> : <Unlock size={16} />}
                إلغاء الترحيل للتعديل
              </button>
            )
          ) : (
            <button 
              type="button" 
              onClick={handleSave} 
              disabled={saving} 
              className="bg-orange-600 text-white px-5 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 hover:bg-orange-700 transition-colors shadow-sm disabled:opacity-50"
            >
              {saving ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />} 
              {editingId ? 'حفظ التعديلات' : 'حفظ وترحيل'}
            </button>
          )}
        </div>
      </div>

      {/* 🛡️ صمام حماية المستندات المرحلة (Posted Document Shield Banner) */}
      {formData.status === 'posted' && (
        <div className="bg-gradient-to-r from-amber-50 via-orange-50 to-amber-50 border-2 border-amber-300 rounded-3xl p-5 shadow-sm mb-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 animate-in fade-in">
          <div className="flex items-start md:items-center gap-3.5">
            <div className="p-3 bg-amber-500 text-white rounded-2xl shadow-sm">
              <AlertCircle size={26} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h4 className="font-black text-slate-900 text-base">مرتجع مشتريات مرحل محاسبياً (Posted Return)</h4>
                <span className="text-xs px-2.5 py-0.5 rounded-full font-bold bg-amber-200 text-amber-900">
                  مرحل ومقفل
                </span>
              </div>
              <p className="text-xs text-amber-900 mt-1 leading-relaxed font-medium">
                هذا المرتجع معتمد ومرحل في حسابات الموردين ودفتر الأستاذ والمخزون. لا يمكن تعديله أو حذفه مباشرة حفاظاً على سلامة الحسابات. لإجراء تعديلات، يرجى إلغاء الترحيل أولاً لتحويله إلى مسودة (Draft) إذا كانت لديك الصلاحية.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 self-end md:self-center shrink-0">
            {canUnpost ? (
              <button
                type="button"
                onClick={handleUnpostReturn}
                disabled={saving}
                className="px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-black text-xs rounded-xl shadow-md shadow-amber-600/20 transition-all flex items-center gap-2"
                title="إلغاء الترحيل وتحويل المرتجع لمسودة قابلة للتعديل"
              >
                {saving ? <Loader2 size={16} className="animate-spin" /> : <Unlock size={16} />}
                إلغاء الترحيل للتعديل
              </button>
            ) : (
              <div className="text-xs text-slate-500 font-bold bg-white/70 px-3 py-2 rounded-xl border border-amber-200">
                🔒 يتطلب صلاحية محاسب أو مدير لإلغاء الترحيل
              </div>
            )}
          </div>
        </div>
      )}

      <form onSubmit={handleSave} className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200 space-y-6">
        <fieldset disabled={formData.status === 'posted'} className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-3">
            <SupplierSearchSelect
              value={formData.supplierId}
              onChange={(supplierId) => {
                setFormData(prev => ({
                  ...prev,
                  supplierId,
                  originalInvoiceId: ''
                }));
              }}
              suppliers={suppliers}
              required
              theme="slate"
              disabled={formData.status === 'posted'}
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              الفاتورة الأصلية (اختياري)
              {formData.supplierId && (
                <span className="text-[11px] font-normal text-slate-500 mr-2">
                  ({supplierInvoices.length} فاتورة متاحة)
                </span>
              )}
            </label>
            <select 
              value={formData.originalInvoiceId} 
              onChange={e => handleSelectInvoice(e.target.value)} 
              className="w-full border rounded-xl p-2.5 bg-slate-50 focus:bg-white text-sm outline-none focus:border-orange-500 font-medium" 
              disabled={!formData.supplierId}
            >
              <option value="">-- بدون ربط (مرتجع حر) --</option>
              {supplierInvoices.map(inv => {
                const invNum = inv.invoice_number || inv.invoiceNumber || inv.id?.substring(0, 8);
                const invDate = inv.invoice_date || inv.date || inv.created_at;
                const invTotal = inv.total || inv.grand_total || inv.net_total || 0;
                return (
                  <option key={inv.id} value={inv.id}>
                    فاتورة رقم {invNum} ({invDate ? new Date(invDate).toLocaleDateString('ar-EG') : ''}) - {Number(invTotal).toLocaleString()} ج.م
                  </option>
                );
              })}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">تاريخ المرتجع <span className="text-red-500">*</span></label>
            <input type="date" required value={formData.date} onChange={e => setFormData({ ...formData, date: e.target.value })} className="w-full border rounded-xl p-2.5 bg-slate-50 focus:bg-white text-sm font-bold outline-none focus:border-orange-500" />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">المستودع <span className="text-red-500">*</span></label>
            <select required value={formData.warehouseId} onChange={e => setFormData({ ...formData, warehouseId: e.target.value })} className="w-full border rounded-xl p-2.5 bg-slate-50 focus:bg-white text-sm font-bold outline-none focus:border-orange-500">
              <option value="">-- اختر المستودع --</option>
              {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">رقم المرتجع (اختياري)</label>
            <input type="text" value={formData.returnNumber} onChange={e => setFormData({ ...formData, returnNumber: e.target.value })} placeholder="تلقائي (مثال: PRET-123456)" className="w-full border rounded-xl p-2.5 bg-slate-50 focus:bg-white text-sm font-mono font-bold outline-none focus:border-orange-500" />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">ملاحظات</label>
            <input type="text" value={formData.notes} onChange={e => setFormData({ ...formData, notes: e.target.value })} placeholder="سبب إرجاع البضاعة..." className="w-full border rounded-xl p-2.5 bg-slate-50 focus:bg-white text-sm outline-none focus:border-orange-500" />
          </div>
        </div>

        <div className="space-y-2">
          <h3 className="font-bold text-sm text-slate-800">الأصناف المرتجعة</h3>
          
          <div className="grid grid-cols-12 gap-2 pb-2 border-b-2 border-slate-100 text-[10px] font-black text-slate-400 uppercase tracking-widest no-print">
            <div className="col-span-3 pr-2">بيان الصنف</div>
            <div className="col-span-2 text-center">الوحدة</div>
            <div className="col-span-2 text-center">الكمية المرتجعة</div>
            <div className="col-span-2 text-center">سعر المرتجع</div>
            <div className="col-span-1 text-center">ضريبة %</div>
            <div className="col-span-2 text-center">إجمالي القيمة</div>
          </div>

          {items.map((item, index) => (
            <div key={index} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-3">
                <ProductSearchSelect
                  products={products}
                  value={item.productId || ''}
                  onChange={(val) => handleItemChange(index, 'productId', val)}
                  warehouseId={formData.warehouseId}
                  placeholder="ابحث أو اختر الصنف المراد إرجاعه..."
                />
                {Number(item.taxRate) > 0 && (
                  <span className="inline-flex items-center px-1.5 py-0.5 mt-1 rounded text-[10px] font-bold bg-orange-50 text-orange-700 border border-orange-200">
                    ضريبة {item.taxRate}%
                  </span>
                )}
              </div>
              <div className="col-span-2">
                  <select 
                      value={item.uomId || ''} 
                      onChange={e => handleItemChange(index, 'uomId', e.target.value)}
                      className="w-full border rounded-lg p-2 text-xs bg-white font-bold"
                  >
                      {uoms.filter(u => {
                          const prod = products.find(p => p.id === item.productId);
                          const baseUom = uoms.find(ux => ux.id === prod?.base_uom_id);
                          return !baseUom || u.category_id === baseUom.category_id;
                      }).map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
              </div>
              <div className="col-span-2">
                <input type="number" step="any" min="0.01" value={item.quantity} onChange={e => handleItemChange(index, 'quantity', e.target.value)} className="w-full border rounded-lg p-2 text-center font-mono font-bold text-orange-600 bg-white" placeholder="الكمية" />
              </div>
              <div className="col-span-2">
                <input type="number" step="any" min="0" value={item.price} onChange={e => handleItemChange(index, 'price', e.target.value)} className="w-full border rounded-lg p-2 text-center font-mono font-bold text-slate-800 bg-white" placeholder="السعر" />
              </div>
              <div className="col-span-1">
                <input 
                  type="number" 
                  step="any" 
                  min="0" 
                  max="100" 
                  value={item.taxRate ?? 0} 
                  onChange={e => handleItemChange(index, 'taxRate', e.target.value)} 
                  className="w-full border rounded-lg p-2 text-center font-mono font-bold text-slate-800 bg-white focus:border-orange-500 outline-none" 
                  title="نسبة الضريبة %" 
                  placeholder="%" 
                />
              </div>
              <div className="col-span-2 flex items-center gap-1">
                <input type="text" readOnly value={(Number(item.total) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} className="w-full bg-slate-100 border rounded-lg p-2 text-center font-mono font-black" />
                <button type="button" onClick={() => removeItem(index)} className="text-red-500 hover:bg-red-50 p-2 rounded-lg transition-colors">
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}

          <button type="button" onClick={addItem} className="flex items-center gap-2 text-orange-600 font-bold text-xs mt-3 hover:bg-orange-50 px-3 py-1.5 rounded-lg border border-orange-200 transition-colors">
            <Plus size={14} /> إضافة صنف آخر
          </button>
        </div>

        <div className="border-t border-slate-200 pt-4 flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div className="text-xs text-slate-500 font-bold">
            عدد البنود: <span className="font-mono text-slate-800">{items.length}</span> صنف
          </div>

          <div className="w-full md:w-80 space-y-2 bg-slate-50 p-4 rounded-xl border border-slate-200">
            <div className="flex justify-between text-xs font-bold text-slate-600">
              <span>الإجمالي قبل الضريبة:</span>
              <span className="font-mono">{subtotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {settings.currency || 'ج.م'}</span>
            </div>
            {(taxAmount > 0 || settings.enableTax) && (
              <div className="flex justify-between text-xs font-bold text-slate-600">
                <span>
                  ضريبة القيمة المضافة
                  {settings.enableTax && !items.some(it => it.taxRate !== undefined && it.taxRate !== settings.vatRate) ? ` (${settings.vatRate || 14}%):` : ':'}
                </span>
                <span className="font-mono text-orange-700 font-bold">{taxAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {settings.currency || 'ج.م'}</span>
              </div>
            )}
            <div className="flex justify-between text-sm font-black text-orange-700 border-t border-slate-200 pt-2">
              <span>إجمالي المرتجع النهائي:</span>
              <span className="font-mono text-lg" dir="ltr">{totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {settings.currency || 'ج.م'}</span>
            </div>
          </div>
        </div>
        </fieldset>

        <div className="flex justify-end pt-2">
          {formData.status === 'posted' ? (
            canUnpost && (
              <button 
                type="button" 
                onClick={handleUnpostReturn} 
                disabled={saving} 
                className="bg-amber-600 hover:bg-amber-700 text-white px-8 py-3 rounded-xl font-bold flex items-center gap-2 shadow-md transition-colors disabled:opacity-50"
                title="إلغاء الترحيل للتعديل"
              >
                {saving ? <Loader2 className="animate-spin" size={18} /> : <Unlock size={18} />} 
                إلغاء الترحيل للتعديل
              </button>
            )
          ) : (
            <button type="submit" disabled={saving} className="bg-orange-600 text-white px-8 py-3 rounded-xl font-bold hover:bg-orange-700 flex items-center gap-2 shadow-md transition-colors disabled:opacity-50">
              {saving ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />} 
              {editingId ? 'حفظ وتحديث مرتجع المشتريات' : 'حفظ وترحيل مرتجع المشتريات'}
            </button>
          )}
        </div>
      </form>

      {/* Hidden printable component */}
      {returnToPrint && (
        <PurchaseReturnPrint returnData={returnToPrint} companySettings={companySettings} />
      )}
    </div>
  );
};

export default PurchaseReturnForm;
