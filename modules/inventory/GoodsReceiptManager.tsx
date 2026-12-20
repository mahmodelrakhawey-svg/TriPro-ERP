import { logger } from '../../utils/logger';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../supabaseClient';
import { useAccounting } from '../../context/AccountingContext';
import { useToast } from '../../context/ToastContext';
import { 
  PackageCheck, Plus, Search, Edit2, Trash2, X, Calendar, 
  Barcode, CheckCircle2, AlertTriangle, Printer, Layers, 
  TrendingUp, Clock, FileText, ArrowRight, ShieldAlert,
  Sliders, RefreshCw, Check, ArrowDownToLine, Scale, ArrowRightLeft, ExternalLink
} from 'lucide-react';
import ProductSearchSelect from '../../components/ProductSearchSelect';
import SupplierSearchSelect, { normalizeArabic } from '../../components/SupplierSearchSelect';
import { Product } from '../../types';
import { fetchUoms, UomItem } from '../../services/uomService';
import { fetchLinkedInvoicesByGrnIds, LinkedInvoiceSummary } from '../purchases/utils/grnToInvoiceHelpers';

const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const EASTERN_ARABIC_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export const roundGrnQty = (val: number): number => {
  if (!Number.isFinite(val)) return 0;
  return Math.round(val * 1_000_000) / 1_000_000;
};

export const normalizeDecimalInput = (raw: string): string => {
  if (!raw) return '';
  const ascii = raw
    .replace(/[٠-٩]/g, d => String(ARABIC_INDIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, d => String(EASTERN_ARABIC_DIGITS.indexOf(d)))
    .replace(/[٫,]/g, '.');
  let seenDot = false;
  let cleaned = '';
  for (const ch of ascii) {
    if (ch >= '0' && ch <= '9') {
      cleaned += ch;
    } else if (ch === '.' && !seenDot) {
      seenDot = true;
      cleaned += '.';
    }
  }
  return cleaned;
};

export const parseDecimalQuantity = (raw: string): number => {
  const normalized = normalizeDecimalInput(raw);
  if (!normalized || normalized === '.') return NaN;
  return roundGrnQty(parseFloat(normalized));
};

interface DecimalQuantityInputProps {
  value: number;
  onChange: (num: number) => void;
  min?: number;
  className?: string;
  ariaLabel?: string;
  placeholder?: string;
}

const DecimalQuantityInput: React.FC<DecimalQuantityInputProps> = ({
  value,
  onChange,
  min = 0,
  className = '',
  ariaLabel,
  placeholder = '0'
}) => {
  const [rawText, setRawText] = useState<string>(() => (Number.isFinite(value) ? String(value) : '0'));
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    if (isFocused) return;
    const parsedRaw = parseDecimalQuantity(rawText);
    const currentNormalized = Number.isFinite(value) ? roundGrnQty(value) : 0;
    if (!Number.isFinite(parsedRaw) || parsedRaw !== currentNormalized) {
      setRawText(String(currentNormalized));
    }
  }, [value, isFocused]);

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={rawText}
      onFocus={(e) => {
        setIsFocused(true);
        e.target.select();
      }}
      onChange={(e) => {
        const cleaned = normalizeDecimalInput(e.target.value);
        setRawText(cleaned);
        if (cleaned === '' || cleaned === '.') {
          onChange(min);
          return;
        }
        const parsed = parseFloat(cleaned);
        if (Number.isFinite(parsed)) {
          onChange(Math.max(min, roundGrnQty(parsed)));
        }
      }}
      onBlur={() => {
        setIsFocused(false);
        const parsed = parseDecimalQuantity(rawText);
        const finalVal = Number.isFinite(parsed) ? Math.max(min, parsed) : min;
        onChange(finalVal);
        setRawText(String(finalVal));
      }}
      className={className}
    />
  );
};

export interface GRNItem {
  id?: string;
  product_id: string;
  product_name: string;
  barcode: string;
  uom_id?: string;
  uom_name?: string;
  ordered_quantity: number;
  received_quantity: number;
  rejected_quantity: number;
  unit_cost: number;
  barcode_scanned?: string;
  batch_number?: string;
  expiry_date?: string;
  rejection_reason?: string;
}

export interface GoodsReceiptNote {
  id: string;
  grn_number: string;
  purchase_order_id?: string;
  vendor_id: string;
  vendor_name?: string;
  warehouse_id: string;
  warehouse_name?: string;
  vendor_invoice_number?: string;
  receipt_date: string;
  status: 'DRAFT' | 'IN_INSPECTION' | 'APPROVED' | 'REJECTED';
  received_by?: string;
  notes?: string;
  created_at: string;
  items?: GRNItem[];
}

export default function GoodsReceiptManager() {
  const { currentUser, suppliers, warehouses, products, settings, recalculateStock, can } = useAccounting();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const currencySymbol = settings?.currency || 'ج.م';

  const normalizedRole = String(currentUser?.role || '').toLowerCase().trim();
  const isPrivilegedRole = ['super_admin', 'admin', 'owner', 'manager', 'demo'].includes(normalizedRole);

  const canApproveGrn = useMemo(() => {
    if (typeof can === 'function') {
      return can('inventory', 'approve');
    }
    return isPrivilegedRole;
  }, [can, isPrivilegedRole]);

  const canCreatePurchaseInvoice = useMemo(() => {
    if (typeof can === 'function') {
      return can('purchases', 'create');
    }
    return isPrivilegedRole;
  }, [can, isPrivilegedRole]);

  const [activeTab, setActiveTab] = useState<'list' | 'create'>('list');
  const [editingGrnId, setEditingGrnId] = useState<string | null>(null);
  const [grnList, setGrnList] = useState<GoodsReceiptNote[]>([]);
  const [grnInvoiceMap, setGrnInvoiceMap] = useState<Record<string, LinkedInvoiceSummary>>({});
  const [purchaseOrders, setPurchaseOrders] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  // Scanner & Live Input
  const [barcodeInput, setBarcodeInput] = useState('');
  const barcodeRef = useRef<HTMLInputElement>(null);
  const isSubmittingRef = useRef(false);

  // Search by name & item entry
  const [entryMode, setEntryMode] = useState<'search' | 'scanner'>('search');
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [selectedProductObj, setSelectedProductObj] = useState<Product | null>(null);
  const [entryQuantity, setEntryQuantity] = useState<string>('1');

  // New / Edit GRN State
  const [selectedPoId, setSelectedPoId] = useState<string>('');
  const [headerForm, setHeaderForm] = useState({
    grn_number: `GRN-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
    vendor_id: '',
    warehouse_id: '',
    vendor_invoice_number: '',
    receipt_date: new Date().toISOString().split('T')[0],
    notes: ''
  });

  const [items, setItems] = useState<GRNItem[]>([]);
  const [uoms, setUoms] = useState<UomItem[]>([]);
  const [selectedGrnForView, setSelectedGrnForView] = useState<GoodsReceiptNote | null>(null);
  const [isViewModalOpen, setIsViewModalOpen] = useState(false);

  const orgId = currentUser?.organization_id;

  useEffect(() => {
    let active = true;
    const loadUoms = async () => {
      const data = await fetchUoms(orgId);
      if (active && data) setUoms(data);
    };
    if (currentUser) loadUoms();
    return () => {
      active = false;
    };
  }, [currentUser, orgId]);

  const getCompatibleUoms = (productId: string): UomItem[] => {
    const prod = products.find(p => p.id === productId);
    const baseUom = uoms.find(u => u.id === prod?.base_uom_id);
    if (!baseUom || !baseUom.category_id) return uoms;
    return uoms.filter(u => u.category_id === baseUom.category_id);
  };

  const resolveUomName = (uomId?: string, prod?: Product | null, fallbackName?: string): string => {
    if (uomId) {
      const found = uoms.find(u => u.id === uomId);
      if (found?.name) return found.name;
    }
    return fallbackName || prod?.unit || 'قطعة';
  };

  const resolveUnitCostForUom = (prod: Product | undefined, uomId?: string, fallbackCost?: number): number => {
    const basePrice = Number(prod?.purchase_price || (prod as any)?.cost || fallbackCost || 0);
    if (!uomId) return basePrice;
    const selectedUom = uoms.find(u => u.id === uomId);
    return selectedUom ? Number((basePrice * (Number(selectedUom.ratio) || 1)).toFixed(4)) : basePrice;
  };

  // 🔊 Audio Beep on Scan
  const playBeep = () => {
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(1046.5, audioCtx.currentTime); // C6 Note
      gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.1);
    } catch (e) {}
  };

  // 📥 Fetch GRNs and Purchase Orders
  const fetchData = async () => {
    if (!orgId) return;
    setIsLoading(true);
    try {
      const [grnRes, poRes] = await Promise.all([
        supabase
          .from('goods_receipt_notes')
          .select('*')
          .eq('organization_id', orgId)
          .order('created_at', { ascending: false })
          .limit(200),
        supabase
          .from('purchase_orders')
          .select('id, po_number, supplier_id, warehouse_id, status, created_at')
          .eq('organization_id', orgId)
          .in('status', ['posted', 'sent', 'partial_received', 'approved', 'OPEN'])
          .order('created_at', { ascending: false })
          .limit(200)
      ]);

      if (grnRes.error) throw grnRes.error;

      const formattedGrns = (grnRes.data || []).map(g => ({
        ...g,
        vendor_name: suppliers.find(s => s.id === g.vendor_id)?.name || 'مورد غير معروف',
        warehouse_name: warehouses.find(w => w.id === g.warehouse_id)?.name || 'مستودع غير معروف'
      }));
      setGrnList(formattedGrns);
      setPurchaseOrders(poRes.data || []);

      const linkedMap = await fetchLinkedInvoicesByGrnIds(formattedGrns, orgId);
      setGrnInvoiceMap(linkedMap);
    } catch (err) {
      logger.error(err);
      showToast('خطأ أثناء جلب أذون الاستلام', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [orgId, suppliers, warehouses]);

  // Set default warehouse
  useEffect(() => {
    if (warehouses.length > 0 && !headerForm.warehouse_id) {
      setHeaderForm(prev => ({ ...prev, warehouse_id: warehouses[0].id }));
    }
  }, [warehouses]);

  // 📦 When PO is selected, auto-populate items
  const handlePoChange = async (poId: string) => {
    setSelectedPoId(poId);
    if (!poId) {
      setItems([]);
      return;
    }

    const po = purchaseOrders.find(p => p.id === poId);
    if (po) {
      setHeaderForm(prev => ({
        ...prev,
        vendor_id: po.supplier_id || prev.vendor_id,
        warehouse_id: po.warehouse_id || prev.warehouse_id
      }));

      // Fetch PO Items
      try {
        const { data: poItems, error } = await supabase
          .from('purchase_order_items')
          .select('id, product_id, uom_id, quantity, unit_price, total')
          .eq('purchase_order_id', poId);

        if (error) throw error;

        const mappedItems: GRNItem[] = (poItems || []).map(pi => {
          const prod = products.find(p => p.id === pi.product_id);
          const resolvedUomId = pi.uom_id || (prod as any)?.purchase_uom_id || prod?.base_uom_id || undefined;
          return {
            product_id: pi.product_id,
            product_name: prod?.name || 'صنف',
            barcode: prod?.barcode || prod?.sku || '',
            uom_id: resolvedUomId,
            uom_name: resolveUomName(resolvedUomId, prod),
            ordered_quantity: Number(pi.quantity || 0),
            received_quantity: Number(pi.quantity || 0), // Default to full matching
            rejected_quantity: 0,
            unit_cost: Number(pi.unit_price ?? resolveUnitCostForUom(prod, resolvedUomId)),
            batch_number: `BATCH-${Date.now().toString().slice(-4)}`,
            expiry_date: prod?.expiry_date || undefined
          };
        });

        setItems(mappedItems);
        showToast(`تم تحميل بنود أمر الشراء (${mappedItems.length} صنف)`, 'info');
      } catch (e) {
        logger.error(e);
      }
    }
  };

  // 🎯 Handle Barcode Scanning in Receiving Area
  const handleBarcodeScan = (e: React.FormEvent) => {
    e.preventDefault();
    if (!barcodeInput.trim()) return;

    const scannedCode = barcodeInput.trim().toLowerCase();
    playBeep();

    // Check if product matches in existing items
    const itemIndex = items.findIndex(it =>
      it.barcode.toLowerCase() === scannedCode ||
      (it.barcode_scanned && it.barcode_scanned.toLowerCase() === scannedCode) ||
      it.product_name.toLowerCase().includes(scannedCode)
    );

    if (itemIndex >= 0) {
      const updated = [...items];
      updated[itemIndex].received_quantity += 1;
      updated[itemIndex].barcode_scanned = scannedCode;
      setItems(updated);
      showToast(`+1 ${updated[itemIndex].product_name} (${updated[itemIndex].uom_name || 'وحدة'}) (المستلم: ${updated[itemIndex].received_quantity})`, 'success');
    } else {
      // Find product in catalog
      let matchedUomId: string | undefined;
      let matchedUomName: string | undefined;
      let matchedCustomCost: number | undefined;
      let matchedProd = products.find(p =>
        p.barcode?.toLowerCase() === scannedCode ||
        p.sku?.toLowerCase() === scannedCode ||
        (p as any).barcode2?.toLowerCase() === scannedCode
      );

      if (!matchedProd) {
        for (const p of products) {
          if (Array.isArray((p as any).unit_barcodes)) {
            const foundUom = (p as any).unit_barcodes.find((ub: Record<string, any>) => ub.barcode && ub.barcode.trim().toLowerCase() === scannedCode);
            if (foundUom) {
              matchedProd = p;
              matchedUomId = foundUom.uom_id || undefined;
              matchedUomName = foundUom.uom_name;
              if (foundUom.price && Number(foundUom.price) > 0) {
                matchedCustomCost = Number(foundUom.price);
              }
              break;
            }
          }
        }
      } else if (Array.isArray((matchedProd as any).unit_barcodes)) {
        const foundUom = (matchedProd as any).unit_barcodes.find((ub: Record<string, any>) => ub.barcode && ub.barcode.trim().toLowerCase() === scannedCode);
        if (foundUom) {
          matchedUomId = foundUom.uom_id || undefined;
          matchedUomName = foundUom.uom_name;
          if (foundUom.price && Number(foundUom.price) > 0) {
            matchedCustomCost = Number(foundUom.price);
          }
        }
      }

      if (matchedProd) {
        const targetUomId = matchedUomId || (matchedProd as any).purchase_uom_id || matchedProd.base_uom_id || undefined;
        const targetUomName = matchedUomName || resolveUomName(targetUomId, matchedProd);
        const unitCost = matchedCustomCost !== undefined
          ? matchedCustomCost
          : resolveUnitCostForUom(matchedProd, targetUomId);

        const existingSameUomIdx = items.findIndex(
          it => it.product_id === matchedProd!.id && (!targetUomId || it.uom_id === targetUomId)
        );

        if (existingSameUomIdx >= 0) {
          const updated = [...items];
          updated[existingSameUomIdx].received_quantity += 1;
          updated[existingSameUomIdx].barcode_scanned = scannedCode;
          setItems(updated);
          showToast(`+1 ${updated[existingSameUomIdx].product_name} (${targetUomName})`, 'success');
        } else {
          setItems(prev => [
            ...prev,
            {
              product_id: matchedProd.id,
              product_name: matchedProd.name,
              barcode: matchedProd.barcode || matchedProd.sku || '',
              uom_id: targetUomId,
              uom_name: targetUomName,
              ordered_quantity: 0, // Unlisted in PO
              received_quantity: 1,
              rejected_quantity: 0,
              unit_cost: unitCost,
              barcode_scanned: scannedCode,
              batch_number: `BATCH-${Date.now().toString().slice(-4)}`
            }
          ]);
          showToast(`تمت إضافة صنف جديد للاستلام: ${matchedProd.name} (${targetUomName})`, 'info');
        }
      } else {
        showToast(`باركود غير مسجل بالنظام: ${scannedCode}`, 'error');
      }
    }

    setBarcodeInput('');
    if (barcodeRef.current) barcodeRef.current.focus();
  };

  // 🔍 Handle Adding Product via Smart Search List
  const lastAddedRef = useRef<{ id: string; time: number } | null>(null);

  const handleAddProductToGrn = (productToUse?: Product) => {
    const prod = productToUse || selectedProductObj || products.find(p => p.id === selectedProductId);
    if (!prod) {
      showToast('يرجى اختيار صنف أولاً من القائمة', 'warning');
      return;
    }

    // صمام أمان لمنع أي استدعاء مزدوج في نفس اللحظة
    const now = Date.now();
    if (lastAddedRef.current && lastAddedRef.current.id === prod.id && now - lastAddedRef.current.time < 300) {
      return;
    }
    lastAddedRef.current = { id: prod.id, time: now };

    let qtyToAdd = 1;
    if (entryQuantity.trim() !== '') {
      const parsedQty = parseDecimalQuantity(entryQuantity);
      if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
        showToast('يرجى إدخال كمية صحيحة أكبر من صفر (مثال: 0.700 أو 0.942 أو 1)', 'warning');
        return;
      }
      qtyToAdd = parsedQty;
    }
    playBeep();

    const targetUomId = (prod as any).purchase_uom_id || prod.base_uom_id || undefined;
    const targetUomName = resolveUomName(targetUomId, prod);
    const existingIndex = items.findIndex(
      it => it.product_id === prod.id && (!targetUomId || it.uom_id === targetUomId)
    );

    if (existingIndex >= 0) {
      const updated = [...items];
      updated[existingIndex].received_quantity = roundGrnQty(updated[existingIndex].received_quantity + qtyToAdd);
      setItems(updated);
      showToast(`تمت زيادة كمية (${updated[existingIndex].product_name}) بمقدار +${qtyToAdd} ${updated[existingIndex].uom_name || targetUomName} (الإجمالي المستلم: ${updated[existingIndex].received_quantity}) ✅`, 'success');
    } else {
      setItems(prev => [
        ...prev,
        {
          product_id: prod.id,
          product_name: prod.name,
          barcode: prod.barcode || prod.sku || '',
          uom_id: targetUomId,
          uom_name: targetUomName,
          ordered_quantity: 0,
          received_quantity: qtyToAdd,
          rejected_quantity: 0,
          unit_cost: resolveUnitCostForUom(prod, targetUomId),
          batch_number: `BATCH-${Date.now().toString().slice(-4)}`,
          expiry_date: prod.expiry_date || undefined
        }
      ]);
      showToast(`تمت إضافة الصنف (${prod.name}) للاستلام بكمية ${qtyToAdd} ${targetUomName} ✅`, 'success');
    }

    setSelectedProductId('');
    setSelectedProductObj(null);
    setEntryQuantity('1');
  };

  const resetGrnForm = () => {
    setEditingGrnId(null);
    setItems([]);
    setSelectedPoId('');
    setHeaderForm({
      grn_number: `GRN-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
      vendor_id: '',
      warehouse_id: warehouses[0]?.id || '',
      vendor_invoice_number: '',
      receipt_date: new Date().toISOString().split('T')[0],
      notes: ''
    });
  };

  // 💾 Save & Approve GRN (Create or Edit Draft)
  const handleSaveGrn = async (status: 'APPROVED' | 'DRAFT') => {
    if (isSubmittingRef.current) return;
    if (status === 'APPROVED' && !canApproveGrn) {
      showToast('ليس لديك صلاحية اعتماد إذن الاستلام — يمكنك الحفظ كمسودة ليقوم المدير بالاعتماد', 'error');
      return;
    }
    if (!headerForm.warehouse_id) {
      showToast('يرجى اختيار المستودع', 'error');
      return;
    }
    if (!headerForm.vendor_id) {
      showToast('يرجى اختيار المورد', 'error');
      return;
    }
    if (items.length === 0) {
      showToast('يرجى إدراج أصناف الاستلام أولاً', 'error');
      return;
    }
    const hasInvalidQty = items.some(
      it =>
        !Number.isFinite(it.received_quantity) ||
        it.received_quantity < 0 ||
        !Number.isFinite(it.rejected_quantity) ||
        it.rejected_quantity < 0 ||
        (it.received_quantity <= 0 && it.rejected_quantity <= 0)
    );
    if (hasInvalidQty) {
      showToast('يرجى التأكد من إدخال كميات صحيحة أكبر من صفر لكل صنف', 'error');
      return;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    try {
      const headerPayload = {
        organization_id: orgId,
        grn_number: headerForm.grn_number,
        purchase_order_id: selectedPoId || null,
        vendor_id: headerForm.vendor_id,
        warehouse_id: headerForm.warehouse_id,
        vendor_invoice_number: headerForm.vendor_invoice_number || null,
        receipt_date: headerForm.receipt_date,
        status,
        received_by: currentUser?.id || null,
        notes: headerForm.notes || null,
        ...(editingGrnId ? { updated_at: new Date().toISOString() } : {}),
      };

      let savedGrnId = editingGrnId;

      if (editingGrnId) {
        const { data: updatedHeader, error: uErr } = await supabase
          .from('goods_receipt_notes')
          .update(headerPayload)
          .eq('id', editingGrnId)
          .eq('organization_id', orgId)
          .select()
          .single();

        if (uErr) throw uErr;
        savedGrnId = updatedHeader?.id || editingGrnId;

        const { error: delItemsErr } = await supabase
          .from('goods_receipt_items')
          .delete()
          .eq('grn_id', savedGrnId);

        if (delItemsErr) throw delItemsErr;
      } else {
        // 1. Insert GRN Header
        const { data: grnHeader, error: hErr } = await supabase
          .from('goods_receipt_notes')
          .insert([headerPayload])
          .select()
          .single();

        if (hErr) throw hErr;
        savedGrnId = grnHeader.id;
      }

      // 2. Insert GRN Items
      const itemsPayload = items.map(it => ({
        grn_id: savedGrnId,
        product_id: it.product_id,
        uom_id: it.uom_id || null,
        ordered_quantity: roundGrnQty(it.ordered_quantity),
        received_quantity: roundGrnQty(it.received_quantity),
        rejected_quantity: roundGrnQty(it.rejected_quantity),
        unit_cost: it.unit_cost,
        barcode_scanned: it.barcode_scanned || it.barcode || null,
        batch_number: it.batch_number || null,
        expiry_date: it.expiry_date || null,
        rejection_reason: it.rejection_reason || null
      }));

      const { error: itemsErr } = await supabase
        .from('goods_receipt_items')
        .insert(itemsPayload);

      if (itemsErr) throw itemsErr;

      // 3. If Approved, recalculate stock for received products
      if (status === 'APPROVED') {
        const uniqueProductIds = Array.from(new Set(items.map(it => it.product_id)));
        await Promise.all(
          uniqueProductIds.map(pid => Promise.resolve(recalculateStock(pid)).catch(() => {}))
        );

        // Update PO Status
        if (selectedPoId) {
          await supabase
            .from('purchase_orders')
            .update({ status: 'received' })
            .eq('id', selectedPoId)
            .eq('organization_id', orgId);
        }
        showToast(`تم حفظ واعتماد إذن الاستلام (${headerForm.grn_number}) وتحديث المخزون بنجاح ✅`, 'success');
      } else {
        showToast(`تم حفظ إذن الاستلام (${headerForm.grn_number}) كمسودة بانتظار اعتماد المدير 📝`, 'success');
      }

      // Reset
      setActiveTab('list');
      fetchData();
      resetGrnForm();

    } catch (err: unknown) {
      logger.error(err);
      const errMsg = err instanceof Error ? err.message : 'فشل حفظ إذن الاستلام';
      showToast(errMsg, 'error');
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  // ✏️ Edit Draft / In-Inspection GRN
  const handleEditGrn = async (grn: GoodsReceiptNote) => {
    if (grn.status !== 'DRAFT' && grn.status !== 'IN_INSPECTION') {
      showToast('يمكن تعديل أذون الاستلام التي بحالة مسودة أو قيد الفحص فقط', 'warning');
      return;
    }

    try {
      const { data: grnItems, error } = await supabase
        .from('goods_receipt_items')
        .select('id, grn_id, product_id, uom_id, ordered_quantity, received_quantity, rejected_quantity, unit_cost, barcode_scanned, batch_number, expiry_date, rejection_reason')
        .eq('grn_id', grn.id);

      if (error) throw error;

      const mapped: GRNItem[] = (grnItems || []).map(gi => {
        const prod = products.find(p => p.id === gi.product_id);
        return {
          id: gi.id,
          product_id: gi.product_id,
          product_name: prod?.name || 'صنف',
          barcode: prod?.barcode || prod?.sku || gi.barcode_scanned || '',
          uom_id: gi.uom_id || undefined,
          uom_name: resolveUomName(gi.uom_id, prod),
          ordered_quantity: Number(gi.ordered_quantity || 0),
          received_quantity: Number(gi.received_quantity || 0),
          rejected_quantity: Number(gi.rejected_quantity || 0),
          unit_cost: Number(gi.unit_cost || 0),
          barcode_scanned: gi.barcode_scanned || undefined,
          batch_number: gi.batch_number || undefined,
          expiry_date: gi.expiry_date || undefined,
          rejection_reason: gi.rejection_reason || undefined,
        };
      });

      setEditingGrnId(grn.id);
      setSelectedPoId(grn.purchase_order_id || '');
      setHeaderForm({
        grn_number: grn.grn_number,
        vendor_id: grn.vendor_id,
        warehouse_id: grn.warehouse_id,
        vendor_invoice_number: grn.vendor_invoice_number || '',
        receipt_date: grn.receipt_date,
        notes: grn.notes || ''
      });
      setItems(mapped);
      setIsViewModalOpen(false);
      setActiveTab('create');
    } catch (e: unknown) {
      logger.error('Failed loading GRN for editing:', e);
      const errMsg = e instanceof Error ? e.message : 'تعذر فتح مسودة إذن الاستلام للتعديل';
      showToast(errMsg, 'error');
    }
  };

  // ✅ Approve Draft / In-Inspection GRN directly
  const handleApproveGrn = async (grn: GoodsReceiptNote) => {
    if (!canApproveGrn) {
      showToast('ليس لديك صلاحية اعتماد أذون الاستلام', 'error');
      return;
    }
    if (grn.status === 'APPROVED') {
      showToast('إذن الاستلام معتمد بالفعل', 'info');
      return;
    }
    if (isSubmittingRef.current) return;

    isSubmittingRef.current = true;
    setIsLoading(true);
    try {
      const { data: grnItems, error: itemsErr } = await supabase
        .from('goods_receipt_items')
        .select('id, product_id, received_quantity, rejected_quantity')
        .eq('grn_id', grn.id);

      if (itemsErr) throw itemsErr;

      const validItems = (grnItems || []).filter(
        it => Number(it.received_quantity || 0) > 0 || Number(it.rejected_quantity || 0) > 0
      );
      if (validItems.length === 0) {
        showToast('لا توجد أصناف صالحة للاعتماد داخل هذا الإذن ⚠️', 'warning');
        return;
      }

      const { error: updateErr } = await supabase
        .from('goods_receipt_notes')
        .update({
          status: 'APPROVED',
          updated_at: new Date().toISOString()
        })
        .eq('id', grn.id)
        .eq('organization_id', orgId);

      if (updateErr) throw updateErr;

      const uniqueProductIds = Array.from(new Set(validItems.map(it => it.product_id)));
      await Promise.all(
        uniqueProductIds.map(pid => Promise.resolve(recalculateStock(pid)).catch(() => {}))
      );

      if (grn.purchase_order_id) {
        await supabase
          .from('purchase_orders')
          .update({ status: 'received' })
          .eq('id', grn.purchase_order_id)
          .eq('organization_id', orgId);
      }

      setGrnList(prev => prev.map(row => (row.id === grn.id ? { ...row, status: 'APPROVED' } : row)));
      setSelectedGrnForView(prev => (prev && prev.id === grn.id ? { ...prev, status: 'APPROVED' } : prev));
      showToast(`تم اعتماد إذن الاستلام (${grn.grn_number}) وتحديث المخزون ✅ ويمكن الآن تحويله لفاتورة شراء`, 'success');
      fetchData();
    } catch (e: unknown) {
      logger.error('Failed approving GRN:', e);
      const errMsg = e instanceof Error ? e.message : 'فشل اعتماد إذن الاستلام';
      showToast(errMsg, 'error');
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  // ❌ Reject Draft / In-Inspection GRN
  const handleRejectGrn = async (grn: GoodsReceiptNote) => {
    if (!canApproveGrn) {
      showToast('ليس لديك صلاحية رفض أذون الاستلام', 'error');
      return;
    }
    if (!window.confirm(`هل أنت متأكد من رفض إذن الاستلام (${grn.grn_number})؟`)) {
      return;
    }

    setIsLoading(true);
    try {
      const { error } = await supabase
        .from('goods_receipt_notes')
        .update({
          status: 'REJECTED',
          updated_at: new Date().toISOString()
        })
        .eq('id', grn.id)
        .eq('organization_id', orgId);

      if (error) throw error;

      setGrnList(prev => prev.map(row => (row.id === grn.id ? { ...row, status: 'REJECTED' } : row)));
      setSelectedGrnForView(prev => (prev && prev.id === grn.id ? { ...prev, status: 'REJECTED' } : prev));
      setIsViewModalOpen(false);
      showToast(`تم رفض إذن الاستلام (${grn.grn_number})`, 'info');
      fetchData();
    } catch (e: unknown) {
      logger.error('Failed rejecting GRN:', e);
      const errMsg = e instanceof Error ? e.message : 'تعذر رفض إذن الاستلام';
      showToast(errMsg, 'error');
    } finally {
      setIsLoading(false);
    }
  };

  // 🗑️ Delete Draft GRN
  const handleDeleteDraftGrn = async (grn: GoodsReceiptNote) => {
    if (grn.status !== 'DRAFT' || grnInvoiceMap[grn.id]) {
      showToast('يمكن حذف المسودات غير المفوترة فقط', 'warning');
      return;
    }
    if (!window.confirm(`هل تريد حذف مسودة إذن الاستلام (${grn.grn_number})؟`)) {
      return;
    }

    setIsLoading(true);
    try {
      const { error } = await supabase
        .from('goods_receipt_notes')
        .delete()
        .eq('id', grn.id)
        .eq('organization_id', orgId);

      if (error) throw error;

      setGrnList(prev => prev.filter(row => row.id !== grn.id));
      if (selectedGrnForView?.id === grn.id) {
        setIsViewModalOpen(false);
        setSelectedGrnForView(null);
      }
      showToast(`تم حذف مسودة إذن الاستلام (${grn.grn_number})`, 'success');
    } catch (e: unknown) {
      logger.error('Failed deleting draft GRN:', e);
      const errMsg = e instanceof Error ? e.message : 'تعذر حذف مسودة إذن الاستلام';
      showToast(errMsg, 'error');
    } finally {
      setIsLoading(false);
    }
  };

  // 🔍 View GRN Details
  const handleViewGrn = async (grn: GoodsReceiptNote) => {
    try {
      const { data: grnItems } = await supabase
        .from('goods_receipt_items')
        .select('id, grn_id, product_id, uom_id, ordered_quantity, received_quantity, rejected_quantity, unit_cost, barcode_scanned, batch_number, expiry_date, rejection_reason')
        .eq('grn_id', grn.id);

      const mapped: GRNItem[] = (grnItems || []).map(gi => {
        const prod = products.find(p => p.id === gi.product_id);
        return {
          ...gi,
          product_name: prod?.name || 'صنف',
          barcode: prod?.barcode || prod?.sku || '',
          uom_name: resolveUomName(gi.uom_id, prod)
        };
      });

      setSelectedGrnForView({ ...grn, items: mapped });
      setIsViewModalOpen(true);
    } catch (e) {
      showToast('فشل جلب تفاصيل الإذن', 'error');
    }
  };

  // 🧾 Convert Approved GRN to Purchase Invoice
  const handleConvertToInvoice = async (grn: GoodsReceiptNote) => {
    const existingInv = grnInvoiceMap[grn.id];
    if (existingInv) {
      navigate('/purchase-invoice', { state: { invoiceToEdit: { id: existingInv.id } } });
      return;
    }

    if (grn.status !== 'APPROVED') {
      showToast('يجب اعتماد إذن الاستلام أولاً قبل تحويله إلى فاتورة شراء ⚠️', 'warning');
      return;
    }

    try {
      const { data: grnItems, error } = await supabase
        .from('goods_receipt_items')
        .select('id, received_quantity')
        .eq('grn_id', grn.id);

      if (error) throw error;

      const hasAccepted = (grnItems || []).some(it => Number(it.received_quantity || 0) > 0);
      if (!hasAccepted) {
        showToast('لا توجد كميات مستلمة مقبولة في هذا الإذن لتحويلها إلى فاتورة شراء ⚠️', 'warning');
        return;
      }

      navigate('/purchase-invoice', { state: { fromGrnId: grn.id } });
    } catch (e: unknown) {
      logger.error('Failed preparing GRN for invoice conversion:', e);
      const errMsg = e instanceof Error ? e.message : 'تعذر تجهيز إذن الاستلام للتحويل إلى فاتورة شراء';
      showToast(errMsg, 'error');
    }
  };

  // Filtered List
  const filteredGrnList = useMemo(() => {
    const normQuery = normalizeArabic(searchTerm);
    return grnList.filter(g => {
      const matchSearch =
        !normQuery ||
        normalizeArabic(g.grn_number).includes(normQuery) ||
        (g.vendor_name && normalizeArabic(g.vendor_name).includes(normQuery)) ||
        (g.vendor_invoice_number && normalizeArabic(g.vendor_invoice_number).includes(normQuery));
      const matchStatus = statusFilter === 'ALL' || g.status === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [grnList, searchTerm, statusFilter]);

  return (
    <div className="p-6 bg-slate-900 min-h-screen text-slate-100 font-sans" dir="rtl">
      
      {/* 🏷️ Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-8">
        <div>
          <h1 className="text-2xl font-black text-white flex items-center gap-3">
            <PackageCheck className="text-purple-400" size={28} />
            أذون الاستلام المخزني ومطابقة الباركود (Goods Receipt Notes - GRN)
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            استلام البضائع وفحص المطابقة الثلاثية (3-Way Match) مع أوامر الشراء، مسح الباركود، توثيق تواريخ الصلاحية وعزل المرتجعات.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {activeTab === 'list' ? (
            <button
              onClick={() => {
                resetGrnForm();
                setActiveTab('create');
              }}
              className="bg-purple-600 hover:bg-purple-500 text-white text-xs font-black px-4 py-2.5 rounded-xl flex items-center gap-2 shadow-lg shadow-purple-600/20 transition-all"
            >
              <Plus size={16} /> إنشاء إذن استلام وفحص جديد
            </button>
          ) : (
            <button
              onClick={() => {
                resetGrnForm();
                setActiveTab('list');
              }}
              className="bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold px-4 py-2.5 rounded-xl flex items-center gap-2 transition-all"
            >
              <ArrowRight size={16} /> العودة لسجل أذون الاستلام
            </button>
          )}
        </div>
      </div>

      {/* 🧭 TAB 1: GRN List */}
      {activeTab === 'list' && (
        <div className="space-y-4">
          
          {/* Controls Bar */}
          <div className="flex flex-col sm:flex-row justify-between items-center gap-3 bg-slate-950 p-4 rounded-2xl border border-slate-800">
            <div className="relative w-full sm:w-80">
              <Search size={16} className="absolute right-3 top-3 text-slate-500" />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="بحث برقم الإذن، اسم المورد، فاتورة المورد..."
                className="w-full bg-slate-900 border border-slate-800 rounded-xl pr-9 pl-4 py-2 text-xs text-white placeholder:text-slate-600 focus:border-purple-500 outline-none"
              />
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <select
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                className="dark-select bg-slate-900 border border-slate-800 text-xs text-white font-bold rounded-xl px-3 py-2 outline-none"
              >
                <option value="ALL">جميع الحالات ({grnList.length})</option>
                <option value="DRAFT">مسودة بانتظار الاعتماد ({grnList.filter(g => g.status === 'DRAFT').length})</option>
                <option value="IN_INSPECTION">قيد الفحص ({grnList.filter(g => g.status === 'IN_INSPECTION').length})</option>
                <option value="APPROVED">معتمد ومستلم ({grnList.filter(g => g.status === 'APPROVED').length})</option>
                <option value="REJECTED">مرفوض ({grnList.filter(g => g.status === 'REJECTED').length})</option>
              </select>

              <button
                onClick={fetchData}
                className="p-2 bg-slate-900 hover:bg-slate-850 rounded-xl border border-slate-800 text-slate-400 hover:text-white transition-all"
                title="تحديث البيانات"
              >
                <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
              </button>
            </div>
          </div>

          {/* Table */}
          <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden">
            <table className="w-full text-right border-collapse text-xs">
              <thead>
                <tr className="bg-slate-900/60 border-b border-slate-800 font-black text-slate-400">
                  <th className="p-3.5">رقم إذن الاستلام</th>
                  <th className="p-3.5">المورد</th>
                  <th className="p-3.5">المستودع المستلم</th>
                  <th className="p-3.5">فاتورة المورد</th>
                  <th className="p-3.5">تاريخ الاستلام</th>
                  <th className="p-3.5 text-center">الحالة</th>
                  <th className="p-3.5 text-center">حالة الفوترة</th>
                  <th className="p-3.5 text-center">إجراءات</th>
                </tr>
              </thead>
              <tbody>
                {filteredGrnList.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-12 text-slate-500">
                      لا توجد أذون استلام مخزني مسجلة حتى الآن
                    </td>
                  </tr>
                ) : (
                  filteredGrnList.map(g => {
                    const linkedInvoice = grnInvoiceMap[g.id];
                    return (
                    <tr key={g.id} className="border-b border-slate-850 hover:bg-slate-900/40 transition-all">
                      <td className="p-3.5 font-mono font-black text-purple-400">{g.grn_number}</td>
                      <td className="p-3.5 font-bold text-white">{g.vendor_name}</td>
                      <td className="p-3.5 text-slate-300 font-bold">{g.warehouse_name}</td>
                      <td className="p-3.5 font-mono text-slate-400">{g.vendor_invoice_number || '---'}</td>
                      <td className="p-3.5 font-mono text-slate-400">{g.receipt_date}</td>
                      <td className="p-3.5 text-center">
                        <span className={`px-2.5 py-1 rounded-full text-[10px] font-black ${
                          g.status === 'APPROVED' ? 'bg-emerald-950 text-emerald-400 border border-emerald-900' :
                          g.status === 'IN_INSPECTION' ? 'bg-amber-950 text-amber-400 border border-amber-900' :
                          g.status === 'REJECTED' ? 'bg-rose-950 text-rose-400 border border-rose-900' :
                          'bg-sky-950 text-sky-300 border border-sky-800/80'
                        }`}>
                          {g.status === 'APPROVED'
                            ? 'معتمد ومستلم'
                            : g.status === 'IN_INSPECTION'
                            ? 'قيد الفحص'
                            : g.status === 'REJECTED'
                            ? 'مرفوض'
                            : 'مسودة بانتظار الاعتماد'}
                        </span>
                      </td>
                      <td className="p-3.5 text-center">
                        {linkedInvoice ? (
                          <span className="px-2.5 py-1 rounded-full text-[10px] font-black bg-indigo-950 text-indigo-300 border border-indigo-800 inline-flex items-center gap-1">
                            <CheckCircle2 size={11} /> مفوتر ({linkedInvoice.invoice_number})
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-900 text-slate-500 border border-slate-800">
                            غير مفوتر
                          </span>
                        )}
                      </td>
                      <td className="p-3.5 text-center">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          <button
                            onClick={() => handleViewGrn(g)}
                            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-purple-300 rounded-lg font-bold border border-slate-800 transition-all"
                          >
                            معاينة البنود
                          </button>
                          {(g.status === 'DRAFT' || g.status === 'IN_INSPECTION') && (
                            <>
                              <button
                                onClick={() => handleEditGrn(g)}
                                className="px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-sky-300 rounded-lg font-bold border border-slate-800 transition-all inline-flex items-center gap-1"
                                title="تعديل مسودة إذن الاستلام"
                              >
                                <Edit2 size={12} /> تعديل
                              </button>
                              {canApproveGrn && (
                                <button
                                  onClick={() => handleApproveGrn(g)}
                                  disabled={isLoading}
                                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg font-black transition-all inline-flex items-center gap-1 shadow-sm"
                                  title="اعتماد إذن الاستلام وتحديث المخزون تمهيداً للفوترة"
                                >
                                  <Check size={13} /> اعتماد الإذن
                                </button>
                              )}
                              {canApproveGrn && (
                                <button
                                  onClick={() => handleRejectGrn(g)}
                                  disabled={isLoading}
                                  className="px-2.5 py-1.5 bg-rose-950/70 hover:bg-rose-900 text-rose-300 rounded-lg font-bold border border-rose-800/70 transition-all inline-flex items-center gap-1"
                                  title="رفض إذن الاستلام"
                                >
                                  <X size={12} /> رفض
                                </button>
                              )}
                              {g.status === 'DRAFT' && !linkedInvoice && (
                                <button
                                  onClick={() => handleDeleteDraftGrn(g)}
                                  disabled={isLoading}
                                  className="p-1.5 bg-slate-900 hover:bg-rose-950 text-rose-400 rounded-lg border border-slate-800 transition-all"
                                  title="حذف المسودة"
                                >
                                  <Trash2 size={13} />
                                </button>
                              )}
                            </>
                          )}
                          {linkedInvoice ? (
                            <button
                              onClick={() => navigate('/purchase-invoice', { state: { invoiceToEdit: { id: linkedInvoice.id } } })}
                              className="px-3 py-1.5 bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 rounded-lg font-bold border border-indigo-700/60 transition-all inline-flex items-center gap-1"
                              title="فتح فاتورة المشتريات المرتبطة"
                            >
                              <ExternalLink size={13} /> عرض الفاتورة
                            </button>
                          ) : g.status === 'APPROVED' && canCreatePurchaseInvoice && (
                            <button
                              onClick={() => handleConvertToInvoice(g)}
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg font-black transition-all inline-flex items-center gap-1 shadow-sm"
                              title="إنشاء فاتورة شراء من هذا الإذن"
                            >
                              <ArrowRightLeft size={13} /> تحويل لفاتورة شراء
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );})
                )}
              </tbody>
            </table>
          </div>

        </div>
      )}

      {/* ➕ TAB 2: Create New GRN with Scanner */}
      {activeTab === 'create' && (
        <div className="space-y-6">
          
          {/* Header Info */}
          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-5 space-y-4">
            <h2 className="font-black text-sm text-purple-400 flex items-center gap-2">
              <FileText size={16} />
              <span>{editingGrnId ? 'تعديل مسودة إذن الاستلام والتوريد' : 'بيانات إذن الاستلام والتوريد'}</span>
              {editingGrnId && (
                <span className="px-2 py-0.5 rounded-full text-[10px] bg-sky-950 text-sky-300 border border-sky-800">
                  مسودة قيد التعديل
                </span>
              )}
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div>
                <label className="block text-slate-400 font-bold mb-1">رقم إذن الاستلام (GRN)</label>
                <input
                  type="text"
                  value={headerForm.grn_number}
                  onChange={e => setHeaderForm({ ...headerForm, grn_number: e.target.value })}
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 font-mono text-purple-300 font-bold outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-400 font-bold mb-1">ربط بأمر شراء (اختياري)</label>
                <select
                  value={selectedPoId}
                  onChange={e => handlePoChange(e.target.value)}
                  className="dark-select w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-bold outline-none focus:border-purple-500"
                >
                  <option value="">-- استلام حر مباشر (بدون أمر شراء) --</option>
                  {purchaseOrders.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.order_number || p.po_number} ({Number(p.total_amount || 0).toFixed(0)} {currencySymbol})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-slate-400 font-bold mb-1">المستودع المستلم *</label>
                <select
                  value={headerForm.warehouse_id}
                  onChange={e => setHeaderForm({ ...headerForm, warehouse_id: e.target.value })}
                  className="dark-select w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-bold outline-none focus:border-purple-500"
                >
                  {warehouses.map(w => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <SupplierSearchSelect
                value={headerForm.vendor_id}
                onChange={(vendorId) => setHeaderForm(prev => ({ ...prev, vendor_id: vendorId }))}
                suppliers={suppliers}
                label="المورد"
                required
                theme="purple"
                appearance="dark"
                placeholder="ابحث باسم المورد، الكود، الهاتف، الرقم الضريبي، أو العنوان..."
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div>
                <label className="block text-slate-400 font-bold mb-1">رقم فاتورة / بوليصة المورد</label>
                <input
                  type="text"
                  value={headerForm.vendor_invoice_number}
                  onChange={e => setHeaderForm({ ...headerForm, vendor_invoice_number: e.target.value })}
                  placeholder="مثال: INV-98421"
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-white outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-400 font-bold mb-1">تاريخ الاستلام الفعلي</label>
                <input
                  type="date"
                  value={headerForm.receipt_date}
                  onChange={e => setHeaderForm({ ...headerForm, receipt_date: e.target.value })}
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-white outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-400 font-bold mb-1">ملاحظات الاستلام</label>
                <input
                  type="text"
                  value={headerForm.notes}
                  onChange={e => setHeaderForm({ ...headerForm, notes: e.target.value })}
                  placeholder="مثال: تم فحص درجة الحرارة 4 درجات مئوية"
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-white outline-none"
                />
              </div>
            </div>
          </div>

          {/* 🎯 Receiving & Item Entry Hub (Smart Search & Barcode Scanner) */}
          <div className="bg-gradient-to-r from-purple-950/40 via-slate-950 to-indigo-950/40 border border-purple-900/40 rounded-2xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <div className="flex items-center gap-2">
                <span className="font-black text-sm text-purple-300 flex items-center gap-2">
                  <PackageCheck size={18} className="text-purple-400" />
                  إدراج واستلام الأصناف في المستودع
                </span>
                <span className="text-xs text-slate-400 font-bold bg-slate-900 px-2.5 py-0.5 rounded-full border border-slate-800">
                  الأصناف المدرجة: <span className="font-mono text-purple-400 font-black">{items.length}</span>
                </span>
              </div>

              {/* أزرار التبديل السريع بين البحث بالاسم وقائمة الأصناف وبين الماسح الضوئي */}
              <div className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-xl border border-purple-800/40 shadow-sm">
                <button
                  type="button"
                  onClick={() => setEntryMode('search')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                    entryMode === 'search'
                      ? 'bg-purple-600 text-white shadow-md shadow-purple-600/30'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <Search size={14} /> البحث بالاسم والقائمة الذكية
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEntryMode('scanner');
                    setTimeout(() => barcodeRef.current?.focus(), 50);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                    entryMode === 'scanner'
                      ? 'bg-purple-600 text-white shadow-md shadow-purple-600/30'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <Barcode size={14} /> ماسح الباركود
                </button>
              </div>
            </div>

            {/* وضع البحث الذكي بالاسم وقائمة الأصناف */}
            {entryMode === 'search' ? (
              <div className="space-y-2">
                <div className="flex flex-col md:flex-row gap-2.5 items-stretch md:items-center">
                  <div className="flex-1 relative">
                    <ProductSearchSelect
                      products={products}
                      value={selectedProductId}
                      onChange={(pId, prod) => {
                        setSelectedProductId(pId);
                        setSelectedProductObj(prod || null);
                        if (prod) {
                          handleAddProductToGrn(prod);
                        }
                      }}
                      warehouseId={headerForm.warehouse_id}
                      placeholder="ابحث باسم الصنف، الكود (SKU)، أو الباركود لإدراجه فوراً..."
                      theme="dark"
                      clearOnSelect={true}
                    />
                  </div>

                  {/* حقل تحديد الكمية المستلمة (يقبل الكسور العشرية مثل 0.700 و 0.942) */}
                  <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5">
                    <span className="text-xs font-bold text-slate-400 whitespace-nowrap">الكمية:</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label="كمية الصنف المراد إدراجها"
                      value={entryQuantity}
                      placeholder="1 أو 0.700"
                      onFocus={e => e.target.select()}
                      onChange={e => setEntryQuantity(normalizeDecimalInput(e.target.value))}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (selectedProductObj) {
                            handleAddProductToGrn(selectedProductObj);
                          }
                        }
                      }}
                      className="w-24 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-center font-mono font-bold text-white text-sm outline-none focus:border-purple-500"
                    />
                    <span className="text-xs font-bold text-slate-500">{selectedProductObj?.unit || 'وحدة'}</span>
                  </div>

                  {/* زر الإدراج */}
                  <button
                    type="button"
                    onClick={() => handleAddProductToGrn()}
                    disabled={!selectedProductObj}
                    className="bg-purple-600 hover:bg-purple-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-black px-5 py-2.5 rounded-xl text-xs flex items-center justify-center gap-1.5 shadow-lg shadow-purple-600/20 transition-all active:scale-95 whitespace-nowrap"
                  >
                    <Plus size={16} /> إدراج الصنف للاستلام
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between text-[11px] text-slate-400 px-1 font-medium gap-1">
                  <span>💡 يدعم إدخال الكميات الكسرية (مثل 0.700 أو 0.942)، واضغط على الحقل لعرض كافة الأصناف أو اكتب للبحث اللحظي الذكي.</span>
                  {selectedProductObj && (
                    <span className="text-purple-300 font-bold font-mono">
                      كود الصنف: [{selectedProductObj.sku || '-'}] | سعر الشراء: {Number(selectedProductObj.purchase_price || 0).toLocaleString()} {currencySymbol}
                    </span>
                  )}
                </div>
              </div>
            ) : (
              /* وضع ماسح الباركود الفوري */
              <form onSubmit={handleBarcodeScan} className="flex gap-2">
                <input
                  ref={barcodeRef}
                  type="text"
                  value={barcodeInput}
                  onChange={e => setBarcodeInput(e.target.value)}
                  placeholder="امسح باركود الصنف المستلم هنا لزيادة الكمية ومطابقتها مباشرة..."
                  className="flex-1 bg-slate-900 border border-purple-800/60 rounded-xl px-4 py-3 text-sm text-white font-mono font-bold placeholder:text-slate-600 focus:border-purple-400 outline-none shadow-inner"
                  autoFocus
                />
                <button
                  type="submit"
                  className="bg-purple-600 hover:bg-purple-500 text-white font-black px-6 py-3 rounded-xl text-xs flex items-center gap-1.5 shadow-lg shadow-purple-600/20 transition-all whitespace-nowrap"
                >
                  <ArrowDownToLine size={16} /> مسح
                </button>
              </form>
            )}
          </div>

          {/* 📋 Received Items Table (3-Way Matching) */}
          <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden">
            <table className="w-full text-right border-collapse text-xs">
              <thead>
                <tr className="bg-slate-900/70 border-b border-slate-800 font-black text-slate-400">
                  <th className="p-3.5">الصنف والباركود</th>
                  <th className="p-3.5 text-center">الوحدة</th>
                  <th className="p-3.5 text-center">المطلوب بأمر الشراء</th>
                  <th className="p-3.5 text-center">المستلم الفعلي</th>
                  <th className="p-3.5 text-center">المرفوض (تالف/خطأ)</th>
                  <th className="p-3.5">سعر التكلفة</th>
                  <th className="p-3.5">رقم التشغيلة والصلاحية</th>
                  <th className="p-3.5 text-center">حالة المطابقة</th>
                  <th className="p-3.5 text-center">حذف</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="text-center py-12 text-slate-500">
                      لم يتم إدراج أي أصناف بعد. اختر أمر شراء أو امسح الباركود لبدء الاستلام.
                    </td>
                  </tr>
                ) : (
                  items.map((it, idx) => {
                    const isMatched = it.ordered_quantity > 0 && Math.abs(it.received_quantity - it.ordered_quantity) < 1e-6 && it.rejected_quantity === 0;
                    const isPartial = it.ordered_quantity > 0 && it.received_quantity < it.ordered_quantity - 1e-6;
                    const isOver = it.ordered_quantity > 0 && it.received_quantity > it.ordered_quantity + 1e-6;
                    const hasRejection = it.rejected_quantity > 0;
                    const compatibleUoms = getCompatibleUoms(it.product_id);

                    return (
                      <tr key={idx} className="border-b border-slate-850 hover:bg-slate-900/40 transition-all">
                        <td className="p-3.5">
                          <div className="font-bold text-white">{it.product_name}</div>
                          <div className="font-mono text-[11px] text-slate-500">{it.barcode}</div>
                        </td>

                        {/* Unit of Measure (UOM) Selector */}
                        <td className="p-3.5 text-center">
                          <select
                            aria-label={`وحدة ${it.product_name}`}
                            value={it.uom_id || ''}
                            onChange={e => {
                              const newUomId = e.target.value;
                              const updated = [...items];
                              const prod = products.find(p => p.id === it.product_id);
                              const oldUom = uoms.find(u => u.id === it.uom_id);
                              const newUom = uoms.find(u => u.id === newUomId);
                              const basePrice = Number(prod?.purchase_price || (prod as any)?.cost || 0);

                              let nextCost = updated[idx].unit_cost;
                              if (newUom && basePrice > 0) {
                                nextCost = Number((basePrice * (Number(newUom.ratio) || 1)).toFixed(4));
                              } else if (newUom && oldUom && Number(oldUom.ratio) > 0) {
                                nextCost = Number((updated[idx].unit_cost * ((Number(newUom.ratio) || 1) / Number(oldUom.ratio))).toFixed(4));
                              }

                              updated[idx] = {
                                ...updated[idx],
                                uom_id: newUomId || undefined,
                                uom_name: resolveUomName(newUomId, prod),
                                unit_cost: nextCost
                              };
                              setItems(updated);
                            }}
                            className="dark-select min-w-[100px] bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-bold text-white outline-none focus:border-purple-500"
                          >
                            {compatibleUoms.length === 0 ? (
                              <option value={it.uom_id || ''}>{it.uom_name || 'وحدة'}</option>
                            ) : (
                              <>
                                {!it.uom_id && <option value="">{it.uom_name || '-- الوحدة --'}</option>}
                                {compatibleUoms.map(u => (
                                  <option key={u.id} value={u.id}>
                                    {u.name}
                                  </option>
                                ))}
                              </>
                            )}
                          </select>
                        </td>

                        <td className="p-3.5 text-center font-mono font-bold text-slate-400">
                          {it.ordered_quantity} {it.uom_name}
                        </td>

                        {/* Received Quantity Input */}
                        <td className="p-3.5 text-center">
                          <DecimalQuantityInput
                            ariaLabel={`الكمية المستلمة لـ ${it.product_name}`}
                            value={it.received_quantity}
                            min={0}
                            onChange={val => {
                              const updated = [...items];
                              updated[idx].received_quantity = val;
                              setItems(updated);
                            }}
                            className="w-24 bg-slate-900 border border-slate-700 text-center font-mono font-black text-emerald-400 rounded-lg p-1.5 outline-none focus:border-emerald-500"
                          />
                        </td>

                        {/* Rejected Quantity Input */}
                        <td className="p-3.5 text-center">
                          <DecimalQuantityInput
                            ariaLabel={`الكمية المرفوضة لـ ${it.product_name}`}
                            value={it.rejected_quantity}
                            min={0}
                            onChange={val => {
                              const updated = [...items];
                              updated[idx].rejected_quantity = val;
                              setItems(updated);
                            }}
                            className="w-24 bg-slate-900 border border-slate-700 text-center font-mono font-black text-red-400 rounded-lg p-1.5 outline-none focus:border-red-500"
                          />
                        </td>

                        <td className="p-3.5 font-mono text-slate-300">
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              aria-label={`تكلفة ${it.product_name}`}
                              value={it.unit_cost}
                              onChange={e => {
                                const updated = [...items];
                                updated[idx].unit_cost = Math.max(0, parseFloat(e.target.value) || 0);
                                setItems(updated);
                              }}
                              className="w-24 bg-slate-900 border border-slate-700 text-center font-mono font-bold text-slate-200 rounded-lg p-1.5 outline-none focus:border-purple-500"
                            />
                            <span className="text-[11px] text-slate-400">{currencySymbol}</span>
                          </div>
                        </td>

                        <td className="p-3.5 space-y-1">
                          <input
                            type="text"
                            value={it.batch_number || ''}
                            onChange={e => {
                              const updated = [...items];
                              updated[idx].batch_number = e.target.value;
                              setItems(updated);
                            }}
                            placeholder="رقم التشغيلة (Batch)"
                            className="w-full bg-slate-900 border border-slate-800 rounded p-1 text-[11px] font-mono text-slate-300"
                          />
                          <input
                            type="date"
                            value={it.expiry_date || ''}
                            onChange={e => {
                              const updated = [...items];
                              updated[idx].expiry_date = e.target.value;
                              setItems(updated);
                            }}
                            className="w-full bg-slate-900 border border-slate-800 rounded p-1 text-[11px] text-slate-300"
                          />
                        </td>

                        {/* Matching Badge */}
                        <td className="p-3.5 text-center">
                          {hasRejection ? (
                            <span className="bg-red-950 text-red-400 border border-red-900 px-2 py-0.5 rounded text-[10px] font-black">
                              ⚠️ مرفوض ({it.rejected_quantity})
                            </span>
                          ) : isMatched ? (
                            <span className="bg-emerald-950 text-emerald-400 border border-emerald-900 px-2 py-0.5 rounded text-[10px] font-black">
                              ✅ مطابق 100%
                            </span>
                          ) : isPartial ? (
                            <span className="bg-amber-950 text-amber-400 border border-amber-900 px-2 py-0.5 rounded text-[10px] font-black">
                              ⏳ استلام جزئي
                            </span>
                          ) : isOver ? (
                            <span className="bg-blue-950 text-blue-400 border border-blue-900 px-2 py-0.5 rounded text-[10px] font-black">
                              🔵 استلام زائد (+{Number((it.received_quantity - it.ordered_quantity).toFixed(4))})
                            </span>
                          ) : (
                            <span className="bg-slate-800 text-slate-400 px-2 py-0.5 rounded text-[10px] font-black">
                              استلام مباشر
                            </span>
                          )}
                        </td>

                        <td className="p-3.5 text-center">
                          <button
                            onClick={() => setItems(items.filter((_, i) => i !== idx))}
                            className="text-red-500 hover:text-red-400 p-1"
                            title="حذف البند"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Action Buttons */}
          <div className="flex justify-between items-center bg-slate-950 p-4 rounded-2xl border border-slate-800">
            <div className="text-xs text-slate-400">
              إجمالي القيمة التقديرية للبضاعة المستلمة:{' '}
              <span className="font-mono font-black text-emerald-400 text-sm">
                {items.reduce((sum, i) => sum + (i.received_quantity * i.unit_cost), 0).toFixed(2)} {currencySymbol}
              </span>
            </div>

            <div className="flex gap-2">
              <button
                disabled={isLoading || items.length === 0}
                onClick={() => handleSaveGrn('DRAFT')}
                className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-bold rounded-xl transition-all"
              >
                {editingGrnId ? 'حفظ التعديلات كمسودة' : 'حفظ كمسودة'}
              </button>
              {canApproveGrn && (
                <button
                  disabled={isLoading || items.length === 0}
                  onClick={() => handleSaveGrn('APPROVED')}
                  className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-black rounded-xl shadow-lg shadow-emerald-600/20 transition-all flex items-center gap-2"
                >
                  <Check size={16} /> اعتماد إذن الاستلام وتحديث المخزون
                </button>
              )}
            </div>
          </div>

        </div>
      )}

      {/* 🔍 View GRN Modal */}
      {isViewModalOpen && selectedGrnForView && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4" dir="rtl">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-3xl w-full p-6 space-y-5 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center pb-3 border-b border-slate-800">
              <div>
                <h2 className="font-black text-base text-white flex items-center gap-2">
                  <PackageCheck size={20} className="text-purple-400" />
                  إذن استلام مخزني: {selectedGrnForView.grn_number}
                </h2>
                <div className="text-xs text-slate-400 mt-1">
                  المورد: <span className="text-white font-bold">{selectedGrnForView.vendor_name}</span> | المستودع: <span className="text-white font-bold">{selectedGrnForView.warehouse_name}</span>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {(selectedGrnForView.status === 'DRAFT' || selectedGrnForView.status === 'IN_INSPECTION') && (
                  <>
                    <button
                      onClick={() => handleEditGrn(selectedGrnForView)}
                      className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-sky-300 text-xs font-bold rounded-xl flex items-center gap-1 border border-slate-700"
                    >
                      <Edit2 size={14} /> تعديل المسودة
                    </button>
                    {canApproveGrn && (
                      <button
                        onClick={() => handleApproveGrn(selectedGrnForView)}
                        disabled={isLoading}
                        className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-black rounded-xl flex items-center gap-1 shadow-lg shadow-emerald-600/20"
                      >
                        <Check size={14} /> اعتماد إذن الاستلام
                      </button>
                    )}
                    {canApproveGrn && (
                      <button
                        onClick={() => handleRejectGrn(selectedGrnForView)}
                        disabled={isLoading}
                        className="px-3 py-1.5 bg-rose-950 hover:bg-rose-900 text-rose-300 text-xs font-bold rounded-xl flex items-center gap-1 border border-rose-800"
                      >
                        <X size={14} /> رفض
                      </button>
                    )}
                  </>
                )}
                {grnInvoiceMap[selectedGrnForView.id] ? (
                  <button
                    onClick={() => {
                      const inv = grnInvoiceMap[selectedGrnForView.id];
                      setIsViewModalOpen(false);
                      navigate('/purchase-invoice', { state: { invoiceToEdit: { id: inv.id } } });
                    }}
                    className="px-3 py-1.5 bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-200 border border-indigo-500/40 text-xs font-bold rounded-xl flex items-center gap-1"
                  >
                    <ExternalLink size={14} /> عرض فاتورة الشراء ({grnInvoiceMap[selectedGrnForView.id].invoice_number})
                  </button>
                ) : selectedGrnForView.status === 'APPROVED' && canCreatePurchaseInvoice && (
                  <button
                    onClick={() => {
                      setIsViewModalOpen(false);
                      handleConvertToInvoice(selectedGrnForView);
                    }}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black rounded-xl flex items-center gap-1 shadow-lg shadow-emerald-600/20"
                  >
                    <ArrowRightLeft size={14} /> تحويل لفاتورة شراء
                  </button>
                )}
                <button
                  onClick={() => window.print()}
                  className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl flex items-center gap-1"
                >
                  <Printer size={14} /> طباعة
                </button>
                <button onClick={() => setIsViewModalOpen(false)} className="text-slate-400 hover:text-white">
                  <X size={20} />
                </button>
              </div>
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden">
              <table className="w-full text-right border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-900 border-b border-slate-800 font-bold text-slate-400">
                    <th className="p-3">الصنف</th>
                    <th className="p-3 text-center">الوحدة</th>
                    <th className="p-3 text-center">المطلوب</th>
                    <th className="p-3 text-center">المستلم الفعلي</th>
                    <th className="p-3 text-center">المرفوض</th>
                    <th className="p-3">التكلفة</th>
                    <th className="p-3">التشغيلة / الصلاحية</th>
                  </tr>
                </thead>
                <tbody>
                  {(selectedGrnForView.items || []).map((it, i) => (
                    <tr key={i} className="border-b border-slate-850">
                      <td className="p-3 font-bold text-white">{it.product_name}</td>
                      <td className="p-3 text-center font-bold text-purple-300">{it.uom_name || 'قطعة'}</td>
                      <td className="p-3 text-center font-mono">{it.ordered_quantity}</td>
                      <td className="p-3 text-center font-mono font-black text-emerald-400">{it.received_quantity}</td>
                      <td className="p-3 text-center font-mono text-red-400">{it.rejected_quantity}</td>
                      <td className="p-3 font-mono">{it.unit_cost.toFixed(2)} {currencySymbol}</td>
                      <td className="p-3 font-mono text-slate-400">
                        {it.batch_number || '---'} {it.expiry_date ? `| ${it.expiry_date}` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end pt-2">
              <button
                onClick={() => setIsViewModalOpen(false)}
                className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-bold"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
