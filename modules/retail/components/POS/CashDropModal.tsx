import { logger } from '../../../../utils/logger';
import React, { useState, useEffect } from 'react';
import { 
  Banknote, Printer, X, AlertCircle, Building2, Landmark, 
  Receipt, PlusCircle, CalendarCheck, RotateCcw, Smartphone, 
  Zap, CreditCard, Phone, Calendar, CheckCircle2, Calculator, Keyboard,
  Search, PackagePlus, Trash2, Plus, Minus, LayoutGrid, Truck
} from 'lucide-react';
import { TouchNumpadModal, TouchKeyboardModal } from './TouchInputModals';
import PastryTouchCatalog from './PastryTouchCatalog';
import { DELIVERY_FEE_OPTIONS } from './RetailPosPaymentPanel';
import { useToast } from '../../../../context/ToastContext';
import { supabase } from '../../../../supabaseClient';
import { escapeHtml } from '../../../../utils/htmlSanitizer';
import { printHtmlDocument } from '../../../../utils/printHtml';
import { fetchPosBookings, type PosBookingRecord, type PosBookingReservedItem } from '../../services/posBookingsService';
import { db, type CachedProduct } from '../../../../services/offlineService';
import { isWeightProduct, type PosCategoryLike } from '../../utils/posProductFilter';
import type { PricingTier } from '../../hooks/usePosCart';

export function mergeProductIntoReservedItems(
  prev: PosBookingReservedItem[],
  product: CachedProduct,
  options?: { weight?: number; unitPrice?: number }
): PosBookingReservedItem[] {
  const isWeight = isWeightProduct(product);
  const price =
    options?.unitPrice !== undefined
      ? options.unitPrice
      : Number(product.offer_price || 0) > 0
      ? Number(product.offer_price)
      : Number(product.sales_price || 0);
  const addedWeight = options?.weight;

  const idx = prev.findIndex((it) => it.productId === product.id && !it.note);
  if (idx >= 0) {
    return prev.map((it, i) => {
      if (i !== idx) return it;
      if (isWeight) {
        const delta = addedWeight !== undefined && addedWeight > 0 ? addedWeight : 0.5;
        return { ...it, weight: Number(((it.weight || 0) + delta).toFixed(3)) };
      }
      return { ...it, quantity: it.quantity + 1 };
    });
  }

  return [
    ...prev,
    {
      productId: product.id,
      productName: product.name,
      quantity: 1,
      weight: isWeight ? Number((addedWeight && addedWeight > 0 ? addedWeight : 1).toFixed(3)) : undefined,
      unitPrice: price,
      uomName: isWeight ? 'كجم' : (product.uom || product.unit || 'قطعة'),
      note: undefined,
    },
  ];
}

export function calcReservedItemsTotal(items: PosBookingReservedItem[]): number {
  return items.reduce(
    (sum, it) => sum + Number(it.unitPrice || 0) * Number(it.weight !== undefined ? it.weight : it.quantity || 1),
    0
  );
}

export function buildSelectedLabelsByProductId(items: PosBookingReservedItem[]): Record<string, string> {
  const totals = new Map<string, { qty: number; weight: number; isWeight: boolean }>();
  for (const it of items) {
    if (!it.productId) continue;
    const prev = totals.get(it.productId) || { qty: 0, weight: 0, isWeight: it.weight !== undefined };
    if (it.weight !== undefined) {
      prev.isWeight = true;
      prev.weight += Number(it.weight || 0);
    } else {
      prev.qty += Number(it.quantity || 1);
    }
    totals.set(it.productId, prev);
  }
  const labels: Record<string, string> = {};
  totals.forEach((v, id) => {
    labels[id] = v.isWeight ? `${v.weight.toFixed(2)} كجم` : `× ${v.qty}`;
  });
  return labels;
}

export type CashDropPayoutType = 
  | 'EXPENSE' 
  | 'CUSTODIAN' 
  | 'VAULT_TRANSFER' 
  | 'PAID_IN' 
  | 'ADVANCE_DEPOSIT_IN'
  | 'REFUND_DEPOSIT_OUT';

export type DepositPaymentMethod = 'CASH' | 'WALLET' | 'INSTAPAY' | 'CARD';

interface AccountOption {
  id: string;
  name: string;
  code: string;
}

export interface DepositDetailsPayload {
  paymentMethod: DepositPaymentMethod;
  customerPhone?: string;
  deliveryDate?: string;
  bookingNotes?: string;
  reservedItems?: PosBookingReservedItem[];
  deliveryFee?: number;
}

export interface CashDropMetaPayload {
  relatedBookingId?: string;
  accountLabel?: string;
}

interface CashDropModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (
    amount: number,
    reason: string,
    receiverName: string,
    payoutType: CashDropPayoutType,
    expenseAccountId?: string,
    targetAccountId?: string,
    depositDetails?: DepositDetailsPayload,
    meta?: CashDropMetaPayload
  ) => void;
  currentDrawerTotal: number;
  cashierName: string;
  organizationId?: string;
  orgName?: string;
  initialPayoutType?: CashDropPayoutType;
  prefillBooking?: PosBookingRecord | null;
  catalogProducts?: CachedProduct[];
  categories?: PosCategoryLike[];
  pricingTier?: PricingTier;
  warehouseId?: string | null;
  isPosPickingMode?: boolean;
  onStartPosPicking?: () => void;
  reservedItems?: PosBookingReservedItem[];
  onReservedItemsChange?: (items: PosBookingReservedItem[]) => void;
  currencySymbol?: string;
}

const PAYOUT_TYPES: { value: CashDropPayoutType; label: string; icon: React.ReactNode; color: string; desc: string }[] = [
  {
    value: 'EXPENSE',
    label: 'دفع مصروف',
    icon: <Receipt size={17} />,
    color: 'border-red-400 bg-red-50 text-red-700',
    desc: 'دفع مصاريف تشغيلية مباشرة من نقدية الدرج (نظافة، كهرباء، بضاعة)'
  },
  {
    value: 'VAULT_TRANSFER',
    label: 'تحويل لخزينة',
    icon: <Building2 size={17} />,
    color: 'border-blue-400 bg-blue-50 text-blue-700',
    desc: 'توريد نقدية فائضة من الدرج إلى خزينة الإدارة أو خزينة أخرى'
  },
  {
    value: 'CUSTODIAN',
    label: 'سحب عهدة',
    icon: <Landmark size={17} />,
    color: 'border-purple-400 bg-purple-50 text-purple-700',
    desc: 'سحب نقدية كعهدة مؤقتة مع المشرف أو المدير'
  },
  {
    value: 'PAID_IN',
    label: 'تزويد فكة بالدرج',
    icon: <PlusCircle size={17} />,
    color: 'border-emerald-400 bg-emerald-50 text-emerald-700',
    desc: 'إيداع نقدية إضافية بالدرج كفكة ترفع الرصيد الفعلي'
  },
  {
    value: 'ADVANCE_DEPOSIT_IN',
    label: 'استلام عربون حجز',
    icon: <CalendarCheck size={17} />,
    color: 'border-teal-400 bg-teal-50 text-teal-700',
    desc: 'استلام عربون حجز تورتة/أوردر (نقداً، فودافون كاش، إنستاباي، فيزا)'
  },
  {
    value: 'REFUND_DEPOSIT_OUT',
    label: 'رد عربون ملغي',
    icon: <RotateCcw size={17} />,
    color: 'border-rose-400 bg-rose-50 text-rose-700',
    desc: 'رد عربون حجز ملغي للعميل (نقداً من الدرج، أو تحويل محفظة/إنستاباي)'
  }
];

export default function CashDropModal({
  isOpen,
  onClose,
  onConfirm,
  currentDrawerTotal,
  cashierName,
  organizationId,
  orgName,
  initialPayoutType,
  prefillBooking,
  catalogProducts = [],
  categories = [],
  pricingTier = 'retail',
  warehouseId = null,
  isPosPickingMode = false,
  onStartPosPicking,
  reservedItems: controlledReservedItems,
  onReservedItemsChange,
  currencySymbol = 'ج.م'
}: CashDropModalProps) {
  const { showToast } = useToast();

  const [amount, setAmount] = useState<string>('');
  const [reason, setReason] = useState<string>('');
  const [receiverName, setReceiverName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [deliveryDate, setDeliveryDate] = useState<string>('');
  const [depositPaymentMethod, setDepositPaymentMethod] = useState<DepositPaymentMethod>('CASH');
  const [payoutType, setPayoutType] = useState<CashDropPayoutType>('VAULT_TRANSFER');
  const [selectedExpenseAccount, setSelectedExpenseAccount] = useState<string>('');
  const [selectedTargetAccount, setSelectedTargetAccount] = useState<string>('');
  const [selectedCustodyAccount, setSelectedCustodyAccount] = useState<string>('');

  const [expenseAccounts, setExpenseAccounts] = useState<AccountOption[]>([]);
  const [vaultAccounts, setVaultAccounts] = useState<AccountOption[]>([]);
  const [custodyAccounts, setCustodyAccounts] = useState<AccountOption[]>([]);
  const [pendingBookings, setPendingBookings] = useState<PosBookingRecord[]>([]);
  const [selectedRefundBookingId, setSelectedRefundBookingId] = useState<string>('');
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [confirmOverdraft, setConfirmOverdraft] = useState(false);
  const [touchNumpadTarget, setTouchNumpadTarget] = useState<'amount' | 'customerPhone' | null>(null);
  const [touchKeyboardTarget, setTouchKeyboardTarget] = useState<'receiverName' | 'reason' | 'itemSearch' | null>(null);
  const [internalReservedItems, setInternalReservedItems] = useState<PosBookingReservedItem[]>([]);
  const [itemSearchQuery, setItemSearchQuery] = useState<string>('');
  const [fallbackCatalog, setFallbackCatalog] = useState<CachedProduct[]>([]);
  const [showEmbeddedCatalog, setShowEmbeddedCatalog] = useState(false);
  const [bookingDeliveryFee, setBookingDeliveryFee] = useState<number>(0);
  const [showBookingDeliveryPicker, setShowBookingDeliveryPicker] = useState(false);

  const reservedItems = controlledReservedItems ?? internalReservedItems;
  const setReservedItems = React.useCallback(
    (updater: PosBookingReservedItem[] | ((prev: PosBookingReservedItem[]) => PosBookingReservedItem[])) => {
      if (onReservedItemsChange) {
        const next = typeof updater === 'function' ? updater(controlledReservedItems ?? []) : updater;
        onReservedItemsChange(next);
      } else {
        setInternalReservedItems(updater);
      }
    },
    [controlledReservedItems, onReservedItemsChange]
  );

  useEffect(() => {
    setConfirmOverdraft(false);
  }, [amount, payoutType, isOpen]);

  useEffect(() => {
    if (!isOpen || catalogProducts.length > 0) return;
    db.products
      .toArray()
      .then((rows) => setFallbackCatalog(rows || []))
      .catch(() => setFallbackCatalog([]));
  }, [isOpen, catalogProducts.length]);

  const availableProducts = catalogProducts.length > 0 ? catalogProducts : fallbackCatalog;
  const filteredReservedCandidates = React.useMemo(() => {
    const q = itemSearchQuery.trim().toLowerCase();
    if (!q) return [];
    return availableProducts
      .filter((p) =>
        p.name?.toLowerCase().includes(q) ||
        (p.sku && p.sku.toLowerCase().includes(q)) ||
        (p.barcode && p.barcode.toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [availableProducts, itemSearchQuery]);

  const reservedItemsEstimatedTotal = React.useMemo(
    () => calcReservedItemsTotal(reservedItems),
    [reservedItems]
  );

  const selectedLabelsByProductId = React.useMemo(
    () => buildSelectedLabelsByProductId(reservedItems),
    [reservedItems]
  );

  const handleAddReservedProduct = (product: CachedProduct) => {
    setReservedItems((prev) => mergeProductIntoReservedItems(prev, product));
    setItemSearchQuery('');
  };

  // تطبيق القيم المبدئية عند الفتح من تقرير الحجوزات أو من اختصار محدد
  useEffect(() => {
    if (!isOpen) return;
    if (prefillBooking) {
      setPayoutType('REFUND_DEPOSIT_OUT');
      setSelectedRefundBookingId(prefillBooking.id);
      setReceiverName(prefillBooking.customerName || '');
      setCustomerPhone(prefillBooking.customerPhone || '');
      setAmount(String(prefillBooking.amount || ''));
      const methodUpper = String(prefillBooking.paymentMethod || 'CASH').toUpperCase();
      setDepositPaymentMethod(
        methodUpper === 'WALLET' || methodUpper === 'INSTAPAY' ? (methodUpper as DepositPaymentMethod) : 'CASH'
      );
      setReason(`إلغاء حجز (${prefillBooking.referenceNumber}) — ${prefillBooking.bookingNotes || ''}`);
    } else if (initialPayoutType) {
      setPayoutType(initialPayoutType);
      setSelectedRefundBookingId('');
    } else {
      setSelectedRefundBookingId('');
    }
  }, [isOpen, initialPayoutType, prefillBooking]);

  // جلب الحسابات والحجوزات المفتوحة عند فتح النافذة
  useEffect(() => {
    if (!isOpen || !organizationId) return;
    const fetchAccounts = async () => {
      setLoadingAccounts(true);
      try {
        const [{ data: expData }, { data: vaultData }, { data: custodyData }, bookingsList] = await Promise.all([
          supabase
            .from('accounts')
            .select('id, name, code')
            .or(`organization_id.eq.${organizationId},organization_id.is.null`)
            .eq('is_active', true)
            .or('is_group.eq.false,is_group.is.null')
            .like('code', '5%')
            .order('code'),
          supabase
            .from('accounts')
            .select('id, name, code')
            .or(`organization_id.eq.${organizationId},organization_id.is.null`)
            .eq('is_active', true)
            .or('is_group.eq.false,is_group.is.null')
            .or('code.like.12%,code.like.11%,code.like.101%')
            .order('code'),
          supabase
            .from('accounts')
            .select('id, name, code')
            .or(`organization_id.eq.${organizationId},organization_id.is.null`)
            .eq('is_active', true)
            .or('is_group.eq.false,is_group.is.null')
            .or('code.in.(1224,122401,1222,1104),name.ilike.%عهد%,name.ilike.%سلف%')
            .order('code'),
          fetchPosBookings({ orgId: organizationId }).catch(() => [] as PosBookingRecord[]),
        ]);

        const vaults = (Array.isArray(vaultData) ? vaultData : []) as AccountOption[];
        const custs = (Array.isArray(custodyData) && custodyData.length > 0 ? custodyData : vaults) as AccountOption[];
        setExpenseAccounts((Array.isArray(expData) ? expData : []) as AccountOption[]);
        setVaultAccounts(vaults);
        setCustodyAccounts(custs);
        setPendingBookings((Array.isArray(bookingsList) ? bookingsList : []).filter((b) => b.status === 'PENDING'));

        if (custs.length > 0) {
          const preferred =
            custs.find((a) => a.code === '1224') ||
            custs.find((a) => a.name.includes('عهد')) ||
            custs[0];
          setSelectedCustodyAccount((prev) => prev || preferred.id);
        }
      } catch (err) {
        logger.warn('Could not load accounts for CashDropModal:', err);
      } finally {
        setLoadingAccounts(false);
      }
    };
    fetchAccounts();
  }, [isOpen, organizationId]);

  // إعادة ضبط الحقول التلقائية عند تغيير نوع الحركة
  useEffect(() => {
    setSelectedExpenseAccount('');
    setSelectedTargetAccount('');
    if (!prefillBooking) {
      setReason(
        payoutType === 'VAULT_TRANSFER'     ? 'توريد نقدية فائضة لخزينة الإدارة' :
        payoutType === 'CUSTODIAN'          ? 'سحب عهدة نقدية' :
        payoutType === 'PAID_IN'            ? 'تزويد نقدية فكة بالدرج' :
        payoutType === 'ADVANCE_DEPOSIT_IN' ? 'استلام عربون حجز مسبق' :
        payoutType === 'REFUND_DEPOSIT_OUT' ? 'رد عربون حجز ملغي للعميل' :
        ''
      );
    }
  }, [payoutType, prefillBooking]);

  if (!isOpen || isPosPickingMode) return null;

  const selectedType = PAYOUT_TYPES.find(t => t.value === payoutType)!;
  const isDepositAction = payoutType === 'ADVANCE_DEPOSIT_IN' || payoutType === 'REFUND_DEPOSIT_OUT';
  const affectsDrawerCash = 
    payoutType === 'PAID_IN' || 
    payoutType === 'EXPENSE' || 
    payoutType === 'VAULT_TRANSFER' || 
    payoutType === 'CUSTODIAN' ||
    (isDepositAction && depositPaymentMethod === 'CASH');

  // طباعة إيصال حراري رسمي للحركة
  const printThermalVoucher = (
    actionTitle: string,
    amt: number,
    methodName: string,
    client: string,
    phone: string,
    dateStr: string,
    desc: string,
    itemsList: PosBookingReservedItem[] = [],
    delivFee = 0
  ) => {
    try {
      const itemsHtml = itemsList.length > 0 || delivFee > 0
        ? `
          <div style="margin:8px 0; border:1px dashed #666; border-radius:6px; padding:6px;">
            ${itemsList.length > 0 ? `<div style="font-weight:800; font-size:12px; margin-bottom:4px;">الأصناف المحجوزة (${itemsList.length}):</div>` : ''}
            ${itemsList
              .map((it) => {
                const qtyLabel = it.weight !== undefined ? `${Number(it.weight).toFixed(3)} كجم` : `${it.quantity} ${it.uomName || 'قطعة'}`;
                const lineVal = Number(it.unitPrice || 0) * Number(it.weight !== undefined ? it.weight : it.quantity || 1);
                return `<div style="display:flex; justify-content:space-between; font-size:11px; border-bottom:1px dotted #ddd; padding:2px 0;">
                  <span>${escapeHtml(it.productName)} (${escapeHtml(qtyLabel)})${it.note ? ` — ${escapeHtml(it.note)}` : ''}</span>
                  <strong>${lineVal.toFixed(2)}</strong>
                </div>`;
              })
              .join('')}
            ${delivFee > 0 ? `<div style="display:flex; justify-content:space-between; font-size:11px; padding:3px 0; color:#0369a1; font-weight:700;">
              <span>رسوم التوصيل (دليفري)</span>
              <strong>+${delivFee.toFixed(2)}</strong>
            </div>` : ''}
          </div>
        `
        : '';

      const html = `
        <!DOCTYPE html>
        <html dir="rtl">
        <head>
          <meta charset="utf-8">
          <title>${escapeHtml(actionTitle)}</title>
          <style>
            body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; font-size: 13px; margin: 12px; color: #111; line-height: 1.4; }
            .header { text-align: center; border-bottom: 2px dashed #333; padding-bottom: 8px; margin-bottom: 10px; }
            .header h3 { margin: 2px 0; font-size: 16px; font-weight: 900; }
            .badge { display: inline-block; background: #eee; padding: 3px 8px; border-radius: 6px; font-weight: bold; font-size: 13px; margin: 4px 0; }
            .row { display: flex; justify-content: space-between; margin: 4px 0; border-bottom: 1px dotted #ccc; padding-bottom: 2px; }
            .row span:first-child { color: #555; }
            .amount-card { text-align: center; border: 2px solid #000; border-radius: 8px; padding: 8px; margin: 10px 0; font-size: 18px; font-weight: 900; }
            .footer { text-align: center; border-top: 1px dashed #333; padding-top: 8px; margin-top: 10px; font-size: 11px; color: #666; }
            .signature { display: flex; justify-content: space-between; margin-top: 25px; padding: 0 10px; font-size: 11px; font-weight: bold; }
          </style>
        </head>
        <body>
          <div class="header">
            <h3>${escapeHtml(orgName || 'حلواني لينزا • TriPro POS')}</h3>
            <div class="badge">${escapeHtml(actionTitle)}</div>
            <div style="font-size: 11px; color: #555;">التاريخ: ${new Date().toLocaleDateString('ar-EG')} | الوقت: ${new Date().toLocaleTimeString('ar-EG')}</div>
          </div>
          <div class="row"><span>طريقة الدفع/التحصيل:</span><strong>${escapeHtml(methodName)}</strong></div>
          ${client ? `<div class="row"><span>الاسم / العميل:</span><strong>${escapeHtml(client)}</strong></div>` : ''}
          ${phone ? `<div class="row"><span>رقم الهاتف:</span><strong>${escapeHtml(phone)}</strong></div>` : ''}
          ${dateStr ? `<div class="row"><span>موعد استلام الأوردر:</span><strong>${escapeHtml(dateStr)}</strong></div>` : ''}
          ${itemsHtml}
          ${desc ? `<div class="row"><span>البيان / الملاحظات:</span><span>${escapeHtml(desc)}</span></div>` : ''}
          <div class="amount-card">المبلغ: ${amt.toFixed(2)} ${escapeHtml(currencySymbol)}</div>
          <div class="row"><span>الكاشير المسؤول:</span><span>${escapeHtml(cashierName)}</span></div>
          <div class="signature">
            <span>توقيع المستلم: .....................</span>
            <span>توقيع الكاشير: .....................</span>
          </div>
          <div class="footer">
            <p>يرجى إبراز هذا الإيصال عند استلام الأوردر أو الاستفسار</p>
          </div>
        </body>
        </html>
      `;
      if (!printHtmlDocument(html, { windowFeatures: 'width=380,height=520', delayMs: 250 })) {
        showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'info');
      }
    } catch (e) {
      logger.warn('Failed to open print voucher window:', e);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = parseFloat(amount);

    if (isNaN(numAmount) || numAmount <= 0) {
      showToast('يرجى إدخال مبلغ صحيح', 'error');
      return;
    }

    // فحص رصيد الدرج في حال كانت الحركة سحب نقدي يخرج من الدرج الفعلي بدون الاعتماد على نوافذ المتصفح
    if (affectsDrawerCash && payoutType !== 'PAID_IN' && payoutType !== 'ADVANCE_DEPOSIT_IN' && numAmount > currentDrawerTotal) {
      if (!confirmOverdraft) {
        setConfirmOverdraft(true);
        return;
      }
    }

    if (payoutType === 'EXPENSE' && !selectedExpenseAccount) {
      showToast('يرجى اختيار حساب المصروف', 'error');
      return;
    }
    if (payoutType === 'VAULT_TRANSFER' && !selectedTargetAccount) {
      showToast('يرجى اختيار الخزينة المستهدفة', 'error');
      return;
    }
    if (payoutType === 'CUSTODIAN' && !selectedCustodyAccount) {
      showToast('يرجى اختيار حساب العهدة المحمّل', 'error');
      return;
    }
    if (payoutType === 'CUSTODIAN' && !receiverName.trim()) {
      showToast('يرجى إدخال اسم المستلم (صاحب العهدة)', 'error');
      return;
    }
    if (isDepositAction && !receiverName.trim()) {
      showToast('يرجى كتابة اسم العميل صاحب الحجز', 'warning');
      return;
    }

    const methodLabels: Record<DepositPaymentMethod, string> = {
      CASH: 'نقداً بالدرج',
      WALLET: 'محفظة إلكترونية (فودافون كاش)',
      INSTAPAY: 'إنستاباي (InstaPay)',
      CARD: 'فيزا / شبكة (POS Card)'
    };

    const reservedItemsSummary = payoutType === 'ADVANCE_DEPOSIT_IN' && reservedItems.length > 0
      ? reservedItems
          .map((it) => `${it.productName} × ${it.weight !== undefined ? `${Number(it.weight).toFixed(3)} كجم` : it.quantity}`)
          .join('، ')
      : '';

    const safeBookingDeliveryFee = payoutType === 'ADVANCE_DEPOSIT_IN' && bookingDeliveryFee > 0 ? bookingDeliveryFee : 0;

    const combinedBookingNotes = [
      reason.trim(),
      reservedItemsSummary ? `الأصناف: ${reservedItemsSummary}` : '',
      safeBookingDeliveryFee > 0 ? `دليفري: +${safeBookingDeliveryFee.toFixed(2)}` : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const finalReason = isDepositAction
      ? `${selectedType.label} - [${methodLabels[depositPaymentMethod]}] ${receiverName ? 'للعميل: ' + receiverName : ''} ${customerPhone ? '(' + customerPhone + ')' : ''} ${combinedBookingNotes ? ' | ' + combinedBookingNotes : ''}`
      : (reason || selectedType.label);

    const chosenCustodyAcc = custodyAccounts.find((a) => a.id === selectedCustodyAccount);
    const custodyAccountLabel = chosenCustodyAcc
      ? `${chosenCustodyAcc.code} — ${chosenCustodyAcc.name}`
      : 'حساب العهد (1224)';

    onConfirm(
      numAmount,
      finalReason,
      receiverName,
      payoutType,
      payoutType === 'EXPENSE' ? selectedExpenseAccount : undefined,
      payoutType === 'VAULT_TRANSFER' ? selectedTargetAccount :
      payoutType === 'CUSTODIAN'      ? selectedCustodyAccount || undefined : undefined,
      isDepositAction ? {
        paymentMethod: depositPaymentMethod,
        customerPhone: customerPhone || undefined,
        deliveryDate: deliveryDate || undefined,
        bookingNotes: combinedBookingNotes || undefined,
        reservedItems: payoutType === 'ADVANCE_DEPOSIT_IN' && reservedItems.length > 0 ? reservedItems : undefined,
        deliveryFee: safeBookingDeliveryFee > 0 ? safeBookingDeliveryFee : undefined,
      } : undefined,
      {
        relatedBookingId: payoutType === 'REFUND_DEPOSIT_OUT' && selectedRefundBookingId ? selectedRefundBookingId : undefined,
        accountLabel: payoutType === 'CUSTODIAN' ? custodyAccountLabel : undefined,
      }
    );

    // طباعة الإيصال الحراري الفوري للحركات غير العهدة (العهدة تفتح إيصال التوقيع الكامل مباشرة)
    if (isDepositAction || payoutType === 'VAULT_TRANSFER') {
      printThermalVoucher(
        selectedType.label,
        numAmount,
        isDepositAction ? methodLabels[depositPaymentMethod] : 'نقداً من الدرج',
        receiverName,
        customerPhone,
        deliveryDate,
        reason,
        payoutType === 'ADVANCE_DEPOSIT_IN' ? reservedItems : [],
        safeBookingDeliveryFee
      );
    }

    showToast(`✅ تم تسجيل ${selectedType.label} بمبلغ ${numAmount.toFixed(2)} ${currencySymbol} بنجاح`, 'success');

    // إعادة ضبط الحقول
    setAmount('');
    setReason('');
    setReceiverName('');
    setCustomerPhone('');
    setDeliveryDate('');
    setReservedItems([]);
    setBookingDeliveryFee(0);
    setShowBookingDeliveryPicker(false);
    setItemSearchQuery('');
    setShowEmbeddedCatalog(false);
    setSelectedExpenseAccount('');
    setSelectedTargetAccount('');
    setSelectedRefundBookingId('');
    setDepositPaymentMethod('CASH');
    setPayoutType('VAULT_TRANSFER');
    onClose();
  };

  const handleCancelAndClose = () => {
    setShowEmbeddedCatalog(false);
    setShowBookingDeliveryPicker(false);
    setBookingDeliveryFee(0);
    setReservedItems([]);
    setItemSearchQuery('');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[100] bg-slate-900/80 backdrop-blur-sm flex items-center justify-center p-4" dir="rtl">
      <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full border border-slate-200 overflow-hidden animate-in fade-in zoom-in duration-150 max-h-[92vh] overflow-y-auto text-slate-900">

        {/* الترويسة الرئيسية */}
        <div className="bg-gradient-to-r from-amber-600 via-orange-600 to-amber-700 text-white p-4 flex items-center justify-between sticky top-0 z-10 shadow-sm">
          <div className="flex items-center gap-2 font-bold text-lg">
            <Banknote size={22} className="text-amber-200" />
            <span>حركات الدرج النقدية والعربونات</span>
          </div>
          <button type="button" onClick={handleCancelAndClose} className="text-white/80 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer">
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">

          {/* شريط معلومات الوردية والرصيد المقدر */}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
              <span className="text-slate-500 block mb-0.5">الكاشير الحالي:</span>
              <span className="font-bold text-slate-800">{cashierName}</span>
            </div>
            <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
              <span className="text-slate-500 block mb-0.5">نقدية الدرج الفعلي المقدرة:</span>
              <span className="font-black text-emerald-600 text-sm">{currentDrawerTotal.toFixed(2)} ج.م</span>
            </div>
          </div>

          {/* ── أزرار اختيار نوع الحركة (Grid) ── */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">نوع الحركة المطلوبة *</label>
            <div className="grid grid-cols-3 gap-2">
              {PAYOUT_TYPES.map(type => (
                <button
                  key={type.value}
                  type="button"
                  onClick={() => setPayoutType(type.value)}
                  className={`flex flex-col items-center justify-center gap-1.5 p-2.5 rounded-xl border-2 text-center transition-all text-xs font-bold cursor-pointer ${
                    payoutType === type.value
                      ? type.color + ' shadow-sm scale-102 ring-2 ring-offset-1 ring-orange-300'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                  }`}
                >
                  {type.icon}
                  <span className="leading-tight">{type.label}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-500 mt-2 pr-1">{selectedType.desc}</p>
          </div>

          {/* ── خيار طريقة الدفع/التحصيل عند اختيار عربون (استلام أو رد) ── */}
          {isDepositAction && (
            <div className="p-3.5 bg-teal-50/70 border border-teal-200 rounded-2xl space-y-2 animate-in fade-in">
              <label className="block text-xs font-bold text-teal-900">
                {payoutType === 'ADVANCE_DEPOSIT_IN' ? 'طريقة استلام العربون من العميل *' : 'طريقة رد العربون للعميل *'}
              </label>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {/* 1. نقداً بالدرج */}
                <button
                  type="button"
                  onClick={() => setDepositPaymentMethod('CASH')}
                  className={`p-2 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition-all cursor-pointer ${
                    depositPaymentMethod === 'CASH'
                      ? 'bg-teal-600 text-white border-teal-700 shadow-xs'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Banknote size={15} />
                  <span>نقداً بالدرج</span>
                </button>

                {/* 2. فودافون كاش / محفظة */}
                <button
                  type="button"
                  onClick={() => setDepositPaymentMethod('WALLET')}
                  className={`p-2 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition-all cursor-pointer ${
                    depositPaymentMethod === 'WALLET'
                      ? 'bg-red-600 text-white border-red-700 shadow-xs'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Smartphone size={15} />
                  <span>فودافون كاش</span>
                </button>

                {/* 3. إنستاباي */}
                <button
                  type="button"
                  onClick={() => setDepositPaymentMethod('INSTAPAY')}
                  className={`p-2 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition-all cursor-pointer ${
                    depositPaymentMethod === 'INSTAPAY'
                      ? 'bg-purple-600 text-white border-purple-700 shadow-xs'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Zap size={15} />
                  <span>إنستاباي (InstaPay)</span>
                </button>

                {/* 4. فيزا / شبكة (متاحة في الاستلام) */}
                {payoutType === 'ADVANCE_DEPOSIT_IN' ? (
                  <button
                    type="button"
                    onClick={() => setDepositPaymentMethod('CARD')}
                    className={`p-2 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition-all cursor-pointer ${
                      depositPaymentMethod === 'CARD'
                        ? 'bg-blue-600 text-white border-blue-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <CreditCard size={15} />
                    <span>فيزا / شبكة</span>
                  </button>
                ) : (
                  <div className="flex items-center justify-center text-[11px] text-slate-400 font-medium bg-slate-100 rounded-xl p-2">
                    الرد الإلكتروني عبر المحافظ وإنستاباي
                  </div>
                )}
              </div>

              {/* تنبيه رقابي لدرج النقدية */}
              <div className="text-[11px] text-teal-800 flex items-center gap-1 mt-1 font-medium">
                <CheckCircle2 size={13} className="text-teal-600 shrink-0" />
                <span>
                  {depositPaymentMethod === 'CASH'
                    ? (payoutType === 'ADVANCE_DEPOSIT_IN' ? 'سيزيد نقدية الدرج الفعلي ويُطلب من الكاشير تسليمه بالجرد.' : 'سيخرج المبلغ من نقدية الدرج الفعلي ويقل رصيد الدرج بالجرد.')
                    : 'عملية إلكترونية لا تمس نقدية الدرج الورقية، وتُرحل تلقائياً لحسابها البنكي/المحفظة.'}
                </span>
              </div>
            </div>
          )}

          {/* ── اختيار حجز قائم عند رد العربون الملغي ── */}
          {payoutType === 'REFUND_DEPOSIT_OUT' && pendingBookings.length > 0 && (
            <div className="p-3 bg-rose-50/70 border border-rose-200 rounded-xl space-y-1.5">
              <label className="block text-xs font-bold text-rose-900">
                ربط بحجز قائم (غير منفذ) لتحديث حالته تلقائياً إلى ملغي (اختياري):
              </label>
              <select
                value={selectedRefundBookingId}
                onChange={(e) => {
                  const bid = e.target.value;
                  setSelectedRefundBookingId(bid);
                  const found = pendingBookings.find((b) => b.id === bid);
                  if (found) {
                    setReceiverName(found.customerName);
                    setCustomerPhone(found.customerPhone || '');
                    setAmount(String(found.amount));
                    const m = String(found.paymentMethod || 'CASH').toUpperCase();
                    setDepositPaymentMethod(m === 'WALLET' || m === 'INSTAPAY' ? m : 'CASH');
                    setReason(`إلغاء حجز (${found.referenceNumber}) — ${found.bookingNotes}`);
                  }
                }}
                className="w-full px-3 py-2 border border-rose-300 rounded-xl text-xs bg-white text-slate-900 font-bold outline-none"
              >
                <option value="">— اختر من الحجوزات غير المنفذة —</option>
                {pendingBookings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.customerName} ({b.amount.toFixed(2)} ج.م){b.deliveryDate ? ` — تسليم ${b.deliveryDate}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* ── حقول بيانات العميل والحجز (في العربون) ── */}
          {isDepositAction && (
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">اسم العميل صاحب الحجز *</label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    required
                    value={receiverName}
                    onChange={e => setReceiverName(e.target.value)}
                    placeholder="الاسم ثلاثي"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold text-slate-800 focus:ring-2 focus:ring-teal-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setTouchKeyboardTarget('receiverName')}
                    className="px-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-700 shrink-0"
                    title="إدخال الاسم بكيبورد التاتش"
                  >
                    <Keyboard size={15} />
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1 flex items-center gap-1">
                  <Phone size={12} className="text-slate-400" /> رقم الهاتف
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="tel"
                    value={customerPhone}
                    onChange={e => setCustomerPhone(e.target.value)}
                    placeholder="01xxxxxxxxx"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold text-slate-800 focus:ring-2 focus:ring-teal-500 outline-none text-left"
                  />
                  <button
                    type="button"
                    onClick={() => setTouchNumpadTarget('customerPhone')}
                    className="px-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-700 shrink-0"
                    title="إدخال الهاتف بلوحة الأرقام"
                  >
                    <Calculator size={15} />
                  </button>
                </div>
              </div>
              {payoutType === 'ADVANCE_DEPOSIT_IN' && (
                <div className="col-span-2">
                  <label className="block text-xs font-bold text-slate-700 mb-1 flex items-center gap-1">
                    <Calendar size={12} className="text-slate-400" /> موعد استلام الأوردر / المناسبة (اختياري)
                  </label>
                  <input
                    type="date"
                    value={deliveryDate}
                    onChange={e => setDeliveryDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold text-slate-800 focus:ring-2 focus:ring-teal-500 outline-none"
                  />
                </div>
              )}
            </div>
          )}

          {/* ── تحديد الأصناف المحجوزة (أكثر من صنف) عند استلام عربون حجز ── */}
          {payoutType === 'ADVANCE_DEPOSIT_IN' && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-2xl space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                  <PackagePlus size={15} className="text-teal-600" />
                  <span>الأصناف المحجوزة (يمكن إضافة أكثر من صنف)</span>
                </label>
                {(reservedItems.length > 0 || bookingDeliveryFee > 0) && (
                  <span className="text-[11px] font-bold text-teal-700 bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-lg">
                    {reservedItems.length} صنف
                    {bookingDeliveryFee > 0 ? ` + دليفري ${bookingDeliveryFee.toFixed(0)}` : ''}
                    {' '}• الإجمالي التقديري: {(reservedItemsEstimatedTotal + bookingDeliveryFee).toFixed(2)} {currencySymbol}
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  if (onStartPosPicking) {
                    onStartPosPicking();
                  } else {
                    setShowEmbeddedCatalog(true);
                  }
                }}
                className="w-full py-2.5 px-3 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-700 hover:to-emerald-700 text-white font-black text-xs shadow-sm flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                <LayoutGrid size={16} />
                <span>اختيار من أزرار الكاشير (بدون كتابة)</span>
              </button>

              <div className="relative flex gap-1.5">
                <div className="relative flex-1">
                  <Search size={14} className="absolute right-3 top-2.5 text-slate-400" />
                  <input
                    type="text"
                    value={itemSearchQuery}
                    onChange={(e) => setItemSearchQuery(e.target.value)}
                    placeholder="ابحث باسم الصنف أو الباركود لإضافته للحجز..."
                    className="w-full pr-8 pl-3 py-2 border border-slate-300 rounded-xl text-xs font-bold text-slate-800 bg-white focus:ring-2 focus:ring-teal-500 outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setTouchKeyboardTarget('itemSearch')}
                  className="px-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-700 shrink-0"
                  title="بحث عن صنف بكيبورد التاتش"
                >
                  <Keyboard size={15} />
                </button>

                {filteredReservedCandidates.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-300 rounded-xl shadow-xl z-30 max-h-44 overflow-y-auto divide-y divide-slate-100">
                    {filteredReservedCandidates.map((prod) => {
                      const prodPrice = Number(prod.offer_price || 0) > 0 ? Number(prod.offer_price) : Number(prod.sales_price || 0);
                      return (
                        <button
                          key={prod.id}
                          type="button"
                          onClick={() => handleAddReservedProduct(prod)}
                          className="w-full px-3 py-2 text-right hover:bg-teal-50 flex items-center justify-between gap-2 text-xs transition-colors"
                        >
                          <span className="font-bold text-slate-800 truncate">{prod.name}</span>
                          <span className="font-mono font-black text-teal-700 shrink-0">
                            {prodPrice.toFixed(2)} {currencySymbol}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {reservedItems.length > 0 && (
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
                  {reservedItems.map((it, idx) => {
                    const isWeight = it.weight !== undefined;
                    const lineVal = Number(it.unitPrice || 0) * Number(isWeight ? it.weight : it.quantity);
                    return (
                      <div key={`${it.productId}-${idx}`} className="bg-white border border-slate-200 rounded-xl p-2 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-slate-900 truncate">{it.productName}</div>
                            <div className="text-[10px] text-slate-500 font-mono">
                              {it.unitPrice.toFixed(2)} {currencySymbol} × {isWeight ? `${Number(it.weight).toFixed(3)} كجم` : `${it.quantity} ${it.uomName || 'قطعة'}`} = <strong className="text-teal-700">{lineVal.toFixed(2)} {currencySymbol}</strong>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setReservedItems((prev) =>
                                  prev.map((row, rIdx) =>
                                    rIdx !== idx
                                      ? row
                                      : isWeight
                                      ? { ...row, weight: Math.max(0.1, Number(((row.weight || 1) - 0.25).toFixed(3))) }
                                      : { ...row, quantity: Math.max(1, row.quantity - 1) }
                                  )
                                )
                              }
                              className="p-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                              title="إنقاص"
                            >
                              <Minus size={12} />
                            </button>
                            <input
                              type="number"
                              step={isWeight ? '0.05' : '1'}
                              min={isWeight ? '0.05' : '1'}
                              value={isWeight ? it.weight : it.quantity}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                if (isNaN(val) || val <= 0) return;
                                setReservedItems((prev) =>
                                  prev.map((row, rIdx) =>
                                    rIdx !== idx
                                      ? row
                                      : isWeight
                                      ? { ...row, weight: Number(val.toFixed(3)) }
                                      : { ...row, quantity: Math.max(1, Math.round(val)) }
                                  )
                                );
                              }}
                              className="w-14 text-center text-xs font-mono font-bold border border-slate-300 rounded-lg py-0.5 text-slate-900"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setReservedItems((prev) =>
                                  prev.map((row, rIdx) =>
                                    rIdx !== idx
                                      ? row
                                      : isWeight
                                      ? { ...row, weight: Number(((row.weight || 1) + 0.25).toFixed(3)) }
                                      : { ...row, quantity: row.quantity + 1 }
                                  )
                                )
                              }
                              className="p-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                              title="زيادة"
                            >
                              <Plus size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setReservedItems((prev) => prev.filter((_, rIdx) => rIdx !== idx))}
                              className="p-1 rounded-lg text-rose-500 hover:bg-rose-50"
                              title="حذف الصنف المحجوز"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>

                        <input
                          type="text"
                          value={it.note || ''}
                          onChange={(e) =>
                            setReservedItems((prev) =>
                              prev.map((row, rIdx) => (rIdx === idx ? { ...row, note: e.target.value } : row))
                            )
                          }
                          placeholder="ملاحظة خاصة بالصنف (مثال: كتابة الاسم على التورتة)..."
                          className="w-full px-2.5 py-1 border border-slate-200 rounded-lg text-[11px] text-slate-700 bg-slate-50 focus:bg-white focus:border-teal-400 outline-none"
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ── رسوم الدليفري للحجز (اختياري) ── */}
          {payoutType === 'ADVANCE_DEPOSIT_IN' && (
            <div className="p-3 bg-sky-50/70 border border-sky-200 rounded-2xl space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-sky-900 flex items-center gap-1.5">
                  <Truck size={15} className="text-sky-600" />
                  <span>رسوم التوصيل (دليفري الحجز)</span>
                </span>
                {bookingDeliveryFee > 0 && (
                  <button
                    type="button"
                    onClick={() => setBookingDeliveryFee(0)}
                    className="text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-2 py-0.5 rounded-lg"
                  >
                    إلغاء الدليفري
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowBookingDeliveryPicker(true)}
                className={`w-full py-2 px-3 rounded-xl border text-xs font-black flex items-center justify-between transition-all cursor-pointer ${
                  bookingDeliveryFee > 0
                    ? 'bg-sky-600 text-white border-sky-700 shadow-xs'
                    : 'bg-white text-sky-800 border-sky-300 hover:bg-sky-100/70'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <Truck size={14} />
                  <span>
                    {bookingDeliveryFee > 0
                      ? `رسوم دليفري الحجز: +${bookingDeliveryFee.toFixed(2)} ${currencySymbol}`
                      : 'إضافة رسوم دليفري للحجز (اختياري)'}
                  </span>
                </span>
                <span className="text-[11px] opacity-90">{bookingDeliveryFee > 0 ? 'تغيير' : 'اختيار'}</span>
              </button>
            </div>
          )}

          {/* ── المبلغ ── */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">المبلغ المطلوب (ج.م) *</label>
            <div className="flex gap-2">
              <input
                type="number"
                step="0.01"
                min="1"
                autoFocus
                required
                value={amount}
                onChange={e => setAmount(e.target.value)}
                placeholder="0.00"
                className="flex-1 px-3 py-2.5 text-lg font-black text-slate-900 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none text-left"
              />
              <button
                type="button"
                onClick={() => setTouchNumpadTarget('amount')}
                className="px-4 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-800 font-black text-xs flex items-center gap-1.5 shrink-0"
                title="إدخال المبلغ بلوحة الأرقام التاتش"
              >
                <Calculator size={17} />
                <span>تاتش</span>
              </button>
            </div>
          </div>

          {/* ── حساب المصروف (EXPENSE فقط) ── */}
          {payoutType === 'EXPENSE' && (
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">حساب المصروف التشغيلي *</label>
              {loadingAccounts ? (
                <div className="text-xs text-slate-400 py-2">جارٍ تحميل الحسابات…</div>
              ) : (
                <select
                  required
                  value={selectedExpenseAccount}
                  onChange={e => setSelectedExpenseAccount(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm focus:ring-2 focus:ring-red-400 outline-none bg-white text-slate-900 font-medium"
                >
                  <option value="" className="text-slate-900 bg-white">— اختر حساب المصروف —</option>
                  {expenseAccounts.map(a => (
                    <option key={a.id} value={a.id} className="text-slate-900 bg-white">{a.code} — {a.name}</option>
                  ))}
                </select>
              )}
            </div>
          )}

          {/* ── الخزينة المستهدفة (VAULT_TRANSFER فقط) ── */}
          {payoutType === 'VAULT_TRANSFER' && (
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">الخزينة المستهدفة للتوريد *</label>
              {loadingAccounts ? (
                <div className="text-xs text-slate-400 py-2">جارٍ تحميل الخزائن…</div>
              ) : (
                <select
                  required
                  value={selectedTargetAccount}
                  onChange={e => setSelectedTargetAccount(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm focus:ring-2 focus:ring-blue-400 outline-none bg-white text-slate-900 font-medium"
                >
                  <option value="" className="text-slate-900 bg-white">— اختر الخزينة —</option>
                  {vaultAccounts.map(a => (
                    <option key={a.id} value={a.id} className="text-slate-900 bg-white">{a.code} — {a.name}</option>
                  ))}
                </select>
              )}
            </div>
          )}

          {/* ── اسم المستلم وحساب العهدة (CUSTODIAN) ── */}
          {payoutType === 'CUSTODIAN' && (
            <div className="space-y-3 p-3.5 bg-purple-50/70 border border-purple-200 rounded-2xl">
              <div>
                <label className="block text-xs font-bold text-purple-950 mb-1">حساب العهدة المحمّل (أستاذ عام) *</label>
                {loadingAccounts ? (
                  <div className="text-xs text-slate-400 py-2">جارٍ تحميل حسابات العهد…</div>
                ) : (
                  <select
                    required
                    value={selectedCustodyAccount}
                    onChange={e => setSelectedCustodyAccount(e.target.value)}
                    className="w-full px-3 py-2 border border-purple-300 rounded-xl text-sm focus:ring-2 focus:ring-purple-500 outline-none bg-white text-slate-900 font-bold"
                  >
                    <option value="">— اختر حساب العهدة —</option>
                    {custodyAccounts.map(a => (
                      <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-purple-950 mb-1">اسم مستلم العهدة (الموظف / المشرف) *</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={receiverName}
                    onChange={e => setReceiverName(e.target.value)}
                    placeholder="اسم الموظف أو المشرف الموقّع على الاستلام"
                    className="flex-1 px-3 py-2 border border-purple-300 rounded-xl text-sm bg-white text-slate-900 focus:ring-2 focus:ring-purple-500 outline-none font-bold"
                  />
                  <button
                    type="button"
                    onClick={() => setTouchKeyboardTarget('receiverName')}
                    className="px-3 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-800 shrink-0"
                    title="كتابة اسم المستلم باللمس"
                  >
                    <Keyboard size={16} />
                  </button>
                </div>
                <p className="text-[11px] text-purple-800 mt-1.5 font-medium">
                  سيتم تحميل المبلغ على حساب العهد المختار وإظهار إيصال رسمي للتوقيع والطباعة فوراً.
                </p>
              </div>
            </div>
          )}

          {/* ── البيان والملاحظات ── */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              {payoutType === 'REFUND_DEPOSIT_OUT' ? 'سبب إلغاء الحجز *' : 'البيان / تفاصيل الأوردر'}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                required={payoutType === 'REFUND_DEPOSIT_OUT'}
                value={reason}
                onChange={e => setReason(e.target.value)}
                placeholder={
                  payoutType === 'REFUND_DEPOSIT_OUT' ? 'مثال: إلغاء المناسبة بناءً على رغبة العميل' :
                  payoutType === 'ADVANCE_DEPOSIT_IN' ? 'تفاصيل التورتة/الأوردر، النكهة، الكتابة...' :
                  'وصف توضيحي إضافي…'
                }
                className="flex-1 px-3 py-2 border border-slate-300 rounded-xl text-sm focus:ring-2 focus:ring-amber-500 outline-none"
              />
              <button
                type="button"
                onClick={() => setTouchKeyboardTarget('reason')}
                className="px-3 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-800 shrink-0"
                title="كتابة البيان بكيبورد التاتش"
              >
                <Keyboard size={16} />
              </button>
            </div>
          </div>

          {/* ── أثر النقدية على الدرج ── */}
          {amount && parseFloat(amount) > 0 && affectsDrawerCash && (
            <div className={`rounded-xl p-3 text-xs flex items-center gap-2 ${
              payoutType !== 'PAID_IN' && payoutType !== 'ADVANCE_DEPOSIT_IN' && parseFloat(amount) > currentDrawerTotal
                ? 'bg-red-50 border border-red-200 text-red-700'
                : 'bg-emerald-50 border border-emerald-200 text-emerald-700'
            }`}>
              <AlertCircle size={14} className="shrink-0" />
              <span>
                رصيد الدرج المقدر بعد الحركة:{' '}
                <strong>
                  {(
                    currentDrawerTotal +
                    (payoutType === 'PAID_IN' || payoutType === 'ADVANCE_DEPOSIT_IN' ? parseFloat(amount) : -parseFloat(amount))
                  ).toFixed(2)} ج.م
                </strong>
                {payoutType !== 'PAID_IN' && payoutType !== 'ADVANCE_DEPOSIT_IN' && parseFloat(amount) > currentDrawerTotal && ' ⚠️ المبلغ أكبر من نقدية الدرج الحالية!'}
              </span>
            </div>
          )}

          {confirmOverdraft && (
            <div className="rounded-xl p-3 bg-rose-50 border-2 border-rose-300 text-rose-800 text-xs font-bold flex items-center justify-between gap-2">
              <span>تأكيد: السحب أكبر من رصيد الدرج المتاح. اضغط &quot;تأكيد السحب والمتابعة&quot; للاستمرار.</span>
              <button
                type="button"
                onClick={() => setConfirmOverdraft(false)}
                className="px-2.5 py-1 rounded-lg bg-white border border-rose-300 text-rose-700 shrink-0"
              >
                تراجع
              </button>
            </div>
          )}

          {/* ── أزرار الحفظ والإلغاء ── */}
          <div className="flex gap-2 pt-2">
            <button
              type="button"
              onClick={handleCancelAndClose}
              className="w-1/2 py-2.5 rounded-xl border border-slate-300 text-slate-600 hover:bg-slate-50 font-bold text-sm transition-colors cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className={`w-1/2 py-2.5 rounded-xl text-white font-bold text-sm shadow-md transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                confirmOverdraft ? 'bg-rose-600 hover:bg-rose-700' : 'bg-amber-600 hover:bg-amber-700'
              }`}
            >
              <Printer size={16} />
              <span>{confirmOverdraft ? 'تأكيد السحب والمتابعة' : 'تأكيد وطباعة الإيصال'}</span>
            </button>
          </div>
        </form>
      </div>

      <TouchNumpadModal
        isOpen={touchNumpadTarget !== null}
        title={touchNumpadTarget === 'customerPhone' ? 'إدخال رقم هاتف العميل' : 'إدخال المبلغ'}
        initialValue={touchNumpadTarget === 'customerPhone' ? customerPhone : amount}
        allowDecimal={touchNumpadTarget !== 'customerPhone'}
        maxDecimalPlaces={2}
        minValue={touchNumpadTarget === 'customerPhone' ? undefined : 1}
        unitLabel={touchNumpadTarget === 'customerPhone' ? undefined : 'ج.م'}
        onClose={() => setTouchNumpadTarget(null)}
        onConfirm={(val) => {
          if (touchNumpadTarget === 'customerPhone') {
            setCustomerPhone(val);
          } else {
            setAmount(val);
          }
          setTouchNumpadTarget(null);
        }}
      />

      <TouchKeyboardModal
        isOpen={touchKeyboardTarget !== null}
        title={
          touchKeyboardTarget === 'receiverName'
            ? (isDepositAction ? 'اسم العميل صاحب الحجز' : 'اسم مستلم العهدة')
            : touchKeyboardTarget === 'itemSearch'
            ? 'بحث عن صنف للحجز'
            : 'البيان / تفاصيل الأوردر'
        }
        initialValue={
          touchKeyboardTarget === 'receiverName'
            ? receiverName
            : touchKeyboardTarget === 'itemSearch'
            ? itemSearchQuery
            : reason
        }
        quickPresets={
          touchKeyboardTarget === 'reason'
            ? payoutType === 'ADVANCE_DEPOSIT_IN'
              ? ['تورتة عيد ميلاد شوكولاتة', 'تورتة فواكه دورين', 'علبة حلويات شرقية مشكلة', 'الاستلام عصراً']
              : ['فكة للدرج', 'توريد لخزينة الإدارة', 'مصروف مستلزمات فرع']
            : undefined
        }
        onClose={() => setTouchKeyboardTarget(null)}
        onConfirm={(val) => {
          if (touchKeyboardTarget === 'receiverName') {
            setReceiverName(val);
          } else if (touchKeyboardTarget === 'itemSearch') {
            setItemSearchQuery(val);
          } else {
            setReason(val);
          }
          setTouchKeyboardTarget(null);
        }}
      />

      {showBookingDeliveryPicker && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="قائمة رسوم دليفري الحجز"
          onClick={() => setShowBookingDeliveryPicker(false)}
          className="fixed inset-0 z-[120] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
          dir="rtl"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden flex flex-col max-h-[85vh]"
          >
            <div className="bg-gradient-to-r from-sky-600 to-cyan-600 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2 font-black text-sm">
                <Truck size={18} />
                <span>اختر رسوم دليفري الحجز</span>
              </div>
              <button
                type="button"
                onClick={() => setShowBookingDeliveryPicker(false)}
                aria-label="إغلاق قائمة دليفري الحجز"
                className="p-1 rounded-lg hover:bg-white/15"
              >
                <X size={18} />
              </button>
            </div>
            <div className="p-4 overflow-y-auto grid grid-cols-2 gap-2">
              {DELIVERY_FEE_OPTIONS.map((fee) => (
                <button
                  key={fee}
                  type="button"
                  onClick={() => {
                    setBookingDeliveryFee(fee);
                    setShowBookingDeliveryPicker(false);
                  }}
                  className={`py-2.5 px-3 rounded-xl border text-xs font-black transition-all cursor-pointer ${
                    bookingDeliveryFee === fee
                      ? 'bg-sky-600 text-white border-sky-700 shadow-sm'
                      : 'bg-slate-50 hover:bg-sky-50 text-slate-800 border-slate-200'
                  }`}
                >
                  دليفري {fee} {currencySymbol}
                </button>
              ))}
              {bookingDeliveryFee > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setBookingDeliveryFee(0);
                    setShowBookingDeliveryPicker(false);
                  }}
                  className="col-span-2 py-2.5 px-3 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-black"
                >
                  بدون دليفري (0 {currencySymbol})
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowBookingDeliveryPicker(false)}
                className="col-span-2 py-2 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {showEmbeddedCatalog && !onStartPosPicking && (
        <div
          className="fixed inset-0 z-[115] bg-slate-950/90 backdrop-blur-sm flex flex-col p-3 sm:p-4"
          dir="rtl"
          role="dialog"
          aria-label="اختيار الأصناف المحجوزة من أزرار الكاشير"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl flex-1 min-h-0 flex flex-col overflow-hidden text-slate-100">
            <div className="p-3.5 bg-gradient-to-r from-teal-800 to-emerald-800 border-b border-teal-500/40 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <LayoutGrid size={18} className="text-teal-200" />
                <div>
                  <h3 className="font-black text-sm text-white">اختيار الأصناف المحجوزة من أزرار الكاشير</h3>
                  <p className="text-[11px] text-teal-100">
                    اضغط على الصنف لإضافته للحجز ({reservedItems.length} صنف • {reservedItemsEstimatedTotal.toFixed(2)} {currencySymbol})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowEmbeddedCatalog(false)}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs shadow-sm"
              >
                تم — العودة للعربون ({reservedItems.length})
              </button>
            </div>
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <PastryTouchCatalog
                products={availableProducts}
                categories={categories}
                searchQuery={itemSearchQuery}
                currencySymbol={currencySymbol}
                pricingTier={pricingTier}
                warehouseId={warehouseId}
                selectedLabelsByProductId={selectedLabelsByProductId}
                onSelectProduct={(prod) => {
                  setReservedItems((prev) => mergeProductIntoReservedItems(prev, prod));
                  showToast(`تمت إضافة "${prod.name}" للأصناف المحجوزة`, 'success');
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
