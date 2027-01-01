import React, { useState, useEffect, useRef, useCallback } from 'react';
import { logger } from '../../../../utils/logger';
import { useToast } from '../../../../context/ToastContext';
import { supabase } from '../../../../supabaseClient';
import { useAccounting, DEFAULT_OFFLINE_PRODUCTS } from '../../../../context/AccountingContext';
import { db, offlineService, isValidUUID } from '../../../../services/offlineService';
import type { CachedProduct } from '../../../../services/offlineService';
import { secureStorage } from '../../../../utils/securityMiddleware';
import SupervisorPinModal from './SupervisorPinModal';
import CashDropModal, {
  mergeProductIntoReservedItems,
  calcReservedItemsTotal,
  buildSelectedLabelsByProductId,
} from './CashDropModal';
import PosReturnModal from './PosReturnModal';
import PosBookingsReportModal from './PosBookingsReportModal';
import CustodyReceiptModal, { type CustodyReceiptData } from './CustodyReceiptModal';
import { updatePosBookingStatus, type PosBookingRecord, type PosBookingReservedItem } from '../../services/posBookingsService';
import SupervisorBadgePrintModal from './SupervisorBadgePrintModal';
import SplitPaymentModal, { SplitPaymentDetails } from './SplitPaymentModal';
import ScaleConnectModal from './ScaleConnectModal';
import { scaleService, ScaleReading } from '../../services/scaleService';
import { evaluatePromotions, type PromotionRule } from '../../services/promotionEngine';
import { couponService, RetailCoupon } from '../../services/couponService';
import {
  loyaltyService,
  type CentralLoyaltySettings,
  DEFAULT_CENTRAL_LOYALTY_SETTINGS,
} from '../../../../services/loyaltyService';
import { generateCode128Svg } from '../../utils/barcodeSvg';
import { getLiveShiftFinancials, calculateClosingShiftSummary } from '../../services/posShiftService';
import {
  resolveScannedBarcode,
  getScaleBarcodeMode,
  setScaleBarcodeMode,
  type ScaleBarcodeMode,
} from '../../services/posProductResolver';
import { usePosCart, PosCartItem, isItemOfferActive, calculateCartTax, normalizeCartLineIds } from '../../hooks/usePosCart';
import { processPosCheckout } from '../../services/posCheckoutService';
import { filterTerminalsForUser } from '../../utils/terminalFilter';
import HeldOrdersModal, { HeldOrder } from './HeldOrdersModal';
import { 
  Barcode, 
  Trash2, 
  Plus, 
  Minus, 
  Search, 
  Lock, 
  RefreshCw, 
  Wifi, 
  WifiOff, 
  Coins, 
  User, 
  ShoppingCart, 
  Printer, 
  Scale, 
  Volume2, 
  Loader2,
  Pause,
  Play,
  Clock,
  Tag,
  FileSpreadsheet,
  RotateCcw,
  Banknote,
  Monitor,
  Sparkles,
  ShieldAlert,
  ShieldCheck,
  Percent,
  Ticket,
  CreditCard,
  Gift,
  CheckCircle2,
  PackagePlus,
  Keyboard,
  X
} from 'lucide-react';
import RetailPosHeader from './RetailPosHeader';
import RetailPosCartTable from './RetailPosCartTable';
import RetailPosShiftOpenView from './RetailPosShiftOpenView';
import RetailPosPaymentPanel from './RetailPosPaymentPanel';
import RetailPosShiftCloseModal, { ShiftReconciliationPayload } from './RetailPosShiftCloseModal';
import RetailPosPrintReceipt, { buildRetailPosReceiptHtml } from './RetailPosPrintReceipt';
import { printHtmlDocument } from '../../../../utils/printHtml';
import RetailPosShortcutsFooter from './RetailPosShortcutsFooter';
import PastryTouchCatalog from './PastryTouchCatalog';
import DiscountApproverModal from './DiscountApproverModal';
import { TouchNumpadModal, TouchKeyboardModal } from './TouchInputModals';
import { isPosSellableProduct, isWeightProduct } from '../../utils/posProductFilter';
import './retailPosLayout.css';

type CartItem = PosCartItem;

export interface RetailPosScreenProps {
  defaultLayoutMode?: 'pastry_touch' | 'classic_barcode';
}

const PASTRY_WEIGHT_PRESETS = [
  { label: 'ربع كيلو (0.250)', value: '0.250' },
  { label: 'نصف كيلو (0.500)', value: '0.500' },
  { label: 'إلا ربع (0.750)', value: '0.750' },
  { label: '1 كيلو (1.000)', value: '1.000' },
  { label: '1.5 كيلو (1.500)', value: '1.500' },
  { label: '2 كيلو (2.000)', value: '2.000' },
];

const PASTRY_NOTE_PRESETS = [
  'يكتب على التورتة:',
  'شمعة عيد ميلاد',
  'علبة هدايا',
  'بدون مكسرات',
  'تغليف خاص',
  'مشكل حسب الطلب',
];

const EMPTY_CATEGORIES: any[] = [];

export default function RetailPosScreen({ defaultLayoutMode }: RetailPosScreenProps = {}) {
  const { currentUser, organization, settings, warehouses, menuCategories = EMPTY_CATEGORIES, refreshData, currentSelectedOrgId } = useAccounting() as any;
  const { showToast } = useToast();

  const currencySymbol = settings?.currency || 'ج.م';
  const effectiveOrgId = (currentSelectedOrgId && isValidUUID(currentSelectedOrgId))
    ? currentSelectedOrgId
    : ((organization?.id && isValidUUID(organization.id))
        ? organization.id
        : ((currentUser?.organization_id && isValidUUID(currentUser.organization_id))
            ? currentUser.organization_id
            : null));

  // Network Status
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  // Terminals and Shift State
  const [terminals, setTerminals] = useState<any[]>([]);
  const [selectedTerminal, setSelectedTerminal] = useState<any>(null);
  const [activeShift, setActiveShift] = useState<any>(null);
  const [isLoadingTerminals, setIsLoadingTerminals] = useState(true);

  const activeWarehouseId: string | null =
    selectedTerminal?.warehouse_id ||
    settings?.defaultWarehouseId ||
    settings?.default_warehouse_id ||
    (warehouses && warehouses[0]?.id) ||
    null;
  const hasExplicitTerminalWarehouse = Boolean(selectedTerminal?.warehouse_id);
  const activeWarehouseObj = Array.isArray(warehouses)
    ? warehouses.find((w: { id?: string; name?: string }) => w?.id === activeWarehouseId)
    : null;
  const activeWarehouseName: string | null = activeWarehouseObj?.name || null;

  // Opening Shift Dialog State
  const [openingBalance, setOpeningBalance] = useState<number>(0);
  const [isOpeningShift, setIsOpeningShift] = useState(false);

  // Closing Shift Dialog State
  const [isCloseModalOpen, setIsCloseModalOpen] = useState(false);
  const [actualCash, setActualCash] = useState<number>(0);
  const [closingNotes, setClosingNotes] = useState<string>('');
  const [isClosingShift, setIsClosingShift] = useState(false);
  const [shiftSummary, setShiftSummary] = useState<any>(null);
  const [shiftFinancials, setShiftFinancials] = useState<{
    cashSales: number;
    cashReturns: number;
    cashDrops: number;
    drawerCash: number;
  }>({
    cashSales: 0,
    cashReturns: 0,
    cashDrops: 0,
    drawerCash: 0
  });

  // Cart State (managed by usePosCart hook)
  const {
    cart,
    setCart,
    pricingTier,
    setPricingTier,
    addToCart,
    updateQuantity,
    setItemQuantity,
    setItemWeight,
    updateItemNote,
    splitCartLine,
    getItemEffectivePrice: getEffectivePriceHook
  } = usePosCart();

  // 🎂 Pastry Touch Mode & Scoped Tenant/Cashier Storage
  const isBakeryContext = Boolean(
    /bakery|confectionery|pastry|sweet|patisserie|حلواني|حلويات|مخبوزات|مخبز/i.test(String(organization?.activity_type || '')) ||
    String(currentUser?.role || '').toLowerCase().startsWith('bakery_')
  );

  const storageScopeId = `${effectiveOrgId || currentUser?.organization_id || 'default'}_${currentUser?.id || 'anon'}`;
  const layoutStorageKey = `tripro_retail_pos_layout_mode_${storageScopeId}`;
  const heldOrdersStorageKey = `tripro_retail_held_orders_${storageScopeId}`;

  const [layoutMode, setLayoutMode] = useState<'pastry_touch' | 'classic_barcode'>(() => {
    if (defaultLayoutMode) return defaultLayoutMode;
    try {
      const saved = secureStorage.getItem<string>(layoutStorageKey);
      if (saved === 'pastry_touch' || saved === 'classic_barcode') return saved;
    } catch {}
    return isBakeryContext ? 'pastry_touch' : 'classic_barcode';
  });

  const [scaleBarcodeMode, setScaleBarcodeModeState] = useState<ScaleBarcodeMode>(() => getScaleBarcodeMode());

  const handleChangeScaleBarcodeMode = (mode: ScaleBarcodeMode) => {
    setScaleBarcodeModeState(mode);
    setScaleBarcodeMode(mode);
    showToast(
      mode === 'PRICE'
        ? 'تم تفعيل قراءة باركود الميزان بالسعر الإجمالي ✅'
        : 'تم تفعيل قراءة باركود الميزان بالوزن المباشر ✅',
      'info'
    );
  };

  useEffect(() => {
    if (defaultLayoutMode) {
      setLayoutMode(defaultLayoutMode);
      return;
    }
    try {
      const saved = secureStorage.getItem<string>(layoutStorageKey);
      if (saved === 'pastry_touch' || saved === 'classic_barcode') {
        setLayoutMode(saved);
      } else {
        setLayoutMode(isBakeryContext ? 'pastry_touch' : 'classic_barcode');
      }
    } catch {}
  }, [defaultLayoutMode, isBakeryContext, layoutStorageKey]);

  const handleToggleLayoutMode = () => {
    setLayoutMode(prev => {
      const next = prev === 'pastry_touch' ? 'classic_barcode' : 'pastry_touch';
      try { secureStorage.setItem(layoutStorageKey, next); } catch {}
      return next;
    });
  };

  const [catalogProducts, setCatalogProducts] = useState<CachedProduct[]>([]);
  const loadCatalogProducts = useCallback(async () => {
    try {
      const all = await db.products.toArray();
      setCatalogProducts((all || []).filter(p => isPosSellableProduct(p, menuCategories)));
    } catch {}
  }, [menuCategories]);

  useEffect(() => {
    if (activeShift) {
      void loadCatalogProducts();
    }
  }, [activeShift, loadCatalogProducts]);

  const [touchNumpadState, setTouchNumpadState] = useState<{
    isOpen: boolean;
    mode: 'weight_add' | 'weight_edit' | 'qty_edit' | 'cash_paid' | 'barcode' | 'booking_weight_add';
    title: string;
    subtitle?: string;
    initialValue: string;
    allowDecimal: boolean;
    unitLabel?: string;
    targetProduct?: CachedProduct;
    targetCartItem?: PosCartItem;
  }>({
    isOpen: false,
    mode: 'cash_paid',
    title: '',
    initialValue: '',
    allowDecimal: true,
  });

  const [touchKeyboardState, setTouchKeyboardState] = useState<{
    isOpen: boolean;
    mode: 'product_search' | 'customer_search' | 'coupon' | 'item_note' | 'booking_catalog_search';
    title: string;
    placeholder?: string;
    initialValue: string;
    quickPresets?: string[];
    targetCartItem?: PosCartItem;
  }>({
    isOpen: false,
    mode: 'product_search',
    title: '',
    initialValue: '',
  });
  const [barcodeInput, setBarcodeInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<CachedProduct[]>([]);
  
  // Payment & Loyalty State
  const [amountPaid, setAmountPaid] = useState<number>(0);
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD'>('CASH');
  const [selectedCustomer, setSelectedCustomer] = useState<any>(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerResults, setCustomerResults] = useState<any[]>([]);
  const [loyaltyConfig, setLoyaltyConfig] = useState<CentralLoyaltySettings>(DEFAULT_CENTRAL_LOYALTY_SETTINGS);
  
  // Printing Receipt State
  const [receiptOrder, setReceiptOrder] = useState<any>(null);
  const [isPrinting, setIsPrinting] = useState(false);

  // 🛡️ Supervisor PIN Security State
  const [supervisorModalState, setSupervisorModalState] = useState<{
    isOpen: boolean;
    actionTitle: string;
    actionDescription?: string;
    onSuccess: () => void;
  }>({
    isOpen: false,
    actionTitle: '',
    onSuccess: () => {}
  });

  // نافذة تأكيد داخل التطبيق (لتفادي تجمّد تركيز حقل الباركود في Electron مع window.confirm)
  const [confirmModalState, setConfirmModalState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {}
  });

  // 💵 Cash Drop State (سحب النقدية أثناء الوردية)
  const [isCashDropOpen, setIsCashDropOpen] = useState(false);
  const [isPickingBookingItems, setIsPickingBookingItems] = useState(false);
  const [bookingReservedItems, setBookingReservedItems] = useState<PosBookingReservedItem[]>([]);
  const [bookingCatalogSearch, setBookingCatalogSearch] = useState('');
  const [cashDrops, setCashDrops] = useState<Array<{ amount: number; reason: string; receiverName: string; time: string; type?: string }>>([]);
  const [isBookingsModalOpen, setIsBookingsModalOpen] = useState(false);
  const [activePrefillBooking, setActivePrefillBooking] = useState<PosBookingRecord | null>(null);
  const [cashDropPrefillBooking, setCashDropPrefillBooking] = useState<PosBookingRecord | null>(null);
  const [custodyReceiptState, setCustodyReceiptState] = useState<{ isOpen: boolean; receipt: CustodyReceiptData | null }>({
    isOpen: false,
    receipt: null,
  });

  // 🔄 POS Returns State (مرتجعات الكاشير بالباركود)
  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false);

  // 🪪 Supervisor Badge Print State (طباعة شارة باركود المشرف)
  const [isBadgePrintOpen, setIsBadgePrintOpen] = useState(false);

  const accountMappingsRecord = (settings?.accountMappings || (settings as Record<string, unknown> | undefined)?.account_mappings) as Record<string, unknown> | undefined;
  const configuredSupervisorPin = String(
    accountMappingsRecord?.POS_SUPERVISOR_PIN ||
    accountMappingsRecord?.pos_supervisor_pin ||
    ''
  ).trim() || undefined;
  const canPrintSupervisorBadge = ['admin', 'manager', 'owner', 'super_admin', 'pos_supervisor', 'retail_supervisor', 'bakery_branch_supervisor'].includes(currentUser?.role || '');
  // وضع الفترة التجريبية: السماح للكاشير بإدراج الخصم (مع تحديد المسؤول بدون كارت) وفتح المرتجع دون كارت المشرف (لتفعيل كارت المشرف لاحقاً غيّر القيمة إلى true)
  const REQUIRE_SUPERVISOR_FOR_DISCOUNT = false;
  const REQUIRE_SUPERVISOR_FOR_RETURN = false;

  // فتح شاشة المرتجعات (مباشرة في الوضع التجريبي أو بتصريح كارت المشرف عند التفعيل)
  const handleOpenReturnModalWithSupervisorCheck = () => {
    if (!REQUIRE_SUPERVISOR_FOR_RETURN) {
      setIsReturnModalOpen(true);
      return;
    }
    setSupervisorModalState({
      isOpen: true,
      actionTitle: 'تصريح مرتجع مبيعات (Return Approval)',
      actionDescription: 'قم بتمرير كارت باركود المشرف بمسدس الليزر أو إدخال الرمز السري لفتح المرتجعات',
      onSuccess: () => {
        setSupervisorModalState(prev => ({ ...prev, isOpen: false }));
        setIsReturnModalOpen(true);
      }
    });
  };

  // 🎁 Promotions Engine State (محرك العروض الترويجية)
  const [promotions, setPromotions] = useState<PromotionRule[]>([]);

  // 🎟️ Coupons State (كوبونات وقسائم الخصم)
  const [couponsList, setCouponsList] = useState<RetailCoupon[]>([]);
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<RetailCoupon | null>(null);
  const [couponDiscount, setCouponDiscount] = useState(0);

  // 💯 Cashier Percentage Discount (5% - 35% + Approver) & Delivery Fee (20 - 100 EGP)
  const [cashierDiscountPercent, setCashierDiscountPercent] = useState<number>(0);
  const [discountApprovedBy, setDiscountApprovedBy] = useState<string | null>(null);
  const [pendingDiscountPercent, setPendingDiscountPercent] = useState<number | null>(null);
  const [isPaymentPickerModalOpen, setIsPaymentPickerModalOpen] = useState(false);
  const [deliveryFee, setDeliveryFee] = useState<number>(0);

  // 🔄 Split Payment State (تعدد طرق الدفع)
  const [isSplitPaymentOpen, setIsSplitPaymentOpen] = useState(false);
  const [splitPaymentData, setSplitPaymentData] = useState<SplitPaymentDetails | null>(null);

  // ⚖️ Electronic Scale State (الميزان الإلكتروني المباشر)
  const [isScaleModalOpen, setIsScaleModalOpen] = useState(false);
  const [scaleReading, setScaleReading] = useState<ScaleReading>(scaleService.currentReading);

  useEffect(() => {
    const unsubscribe = scaleService.subscribe(reading => {
      setScaleReading(reading);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const loadPromos = async () => {
      const orgId = currentSelectedOrgId || currentUser?.organization_id || organization?.id || 'default_org';
      try {
        let dbActivePromos: PromotionRule[] = [];
        try {
          const { data } = await supabase
            .from('retail_promotions')
            .select('*')
            .eq('organization_id', orgId)
            .eq('is_active', true);
          if (data && Array.isArray(data) && data.length > 0) {
            dbActivePromos = data;
          }
        } catch (e) {}

        secureStorage.removeItem('tripro_promos_active');
        if (dbActivePromos && Array.isArray(dbActivePromos)) {
          setPromotions(dbActivePromos);
        } else {
          const local = (secureStorage.getItem(`tripro_promos_${orgId}`) || []) as PromotionRule[];
          if (Array.isArray(local) && local.length > 0) {
            setPromotions(local.filter(p => p.is_active !== false));
          } else {
            setPromotions([]);
          }
        }
      } catch (e) {}

      // Load coupons
      try {
        const couponData = await couponService.getCoupons(orgId);
        setCouponsList(couponData);
      } catch (e) {}
    };

    loadPromos();

    // Re-check when window regains focus (e.g. user created a promotion in another tab or screen)
    window.addEventListener('focus', loadPromos);
    return () => {
      window.removeEventListener('focus', loadPromos);
    };
  }, [currentUser, organization, currentSelectedOrgId]);

  // Handle apply / remove coupon
  const handleApplyCoupon = () => {
    if (!couponInput.trim()) {
      showToast('يرجى إدخال رمز الكوبون أولاً', 'error');
      return;
    }
    const result = couponService.validateCoupon(couponInput, subtotal, couponsList);
    if (!result.valid) {
      showToast(result.message || 'كوبون غير صالح', 'error');
      return;
    }
    setAppliedCoupon(result.coupon || null);
    setCouponDiscount(result.discountAmount);
    showToast(result.message || 'تم تطبيق الكوبون بنجاح ✅', 'success');
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponDiscount(0);
    setCouponInput('');
    showToast('تم إلغاء الكوبون', 'info');
  };

  const clearCartSessionState = () => {
    setCart([]);
    setAmountPaid(0);
    setSelectedCustomer(null);
    setCustomerSearch('');
    setPaymentMethod('CASH');
    setAppliedCoupon(null);
    setCouponDiscount(0);
    setCouponInput('');
    setCashierDiscountPercent(0);
    setDiscountApprovedBy(null);
    setPendingDiscountPercent(null);
    setIsPaymentPickerModalOpen(false);
    setDeliveryFee(0);
    setSplitPaymentData(null);
    setActivePrefillBooking(null);
    setPricingTier('retail');
  };

  // ⏸️ Held / Parked Invoices State (تعليق واسترجاع الفواتير - F6) - معزول لكل فرع ومستخدم
  const [heldOrders, setHeldOrders] = useState<HeldOrder[]>(() => {
    try {
      return secureStorage.getItem(heldOrdersStorageKey) || [];
    } catch {
      return [];
    }
  });
  const [isHeldModalOpen, setIsHeldModalOpen] = useState(false);

  useEffect(() => {
    try {
      setHeldOrders(secureStorage.getItem(heldOrdersStorageKey) || []);
    } catch {
      setHeldOrders([]);
    }
  }, [heldOrdersStorageKey]);

  // تعليق الفاتورة الحالية (Hold / Park)
  const handleHoldOrder = () => {
    if (cart.length === 0) {
      showToast('سلة المشتريات فارغة، لا يوجد ما يمكن تعليقه', 'warning');
      return;
    }
    const newHeld: HeldOrder = {
      id: `HOLD-${Date.now().toString().slice(-4)}`,
      heldAt: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }),
      customer: selectedCustomer,
      cart: [...cart],
      subtotal,
      tax,
      total,
      pricingTier,
      appliedCoupon,
      couponDiscount,
      cashierDiscountPercent,
      discountApprovedBy,
      deliveryFee,
    };
    const updated = [newHeld, ...heldOrders];
    setHeldOrders(updated);
    secureStorage.setItem(heldOrdersStorageKey, updated);
    
    // إفراغ السلة والخصومات لخدمة العميل التالي فوراً
    clearCartSessionState();
    showToast(`تم تعليق الفاتورة (${newHeld.id}) بنجاح، يمكنك خدمة العميل التالي`, 'info');
  };

  // استرجاع فاتورة معلقة (Resume)
  const applyResumeOrder = (held: HeldOrder) => {
    setCart(normalizeCartLineIds(held.cart));
    setSelectedCustomer(held.customer);
    setAmountPaid(0);
    setPricingTier(held.pricingTier || 'retail');
    setAppliedCoupon(held.appliedCoupon || null);
    setCouponDiscount(held.couponDiscount || 0);
    setCouponInput(held.appliedCoupon?.code || '');
    setCashierDiscountPercent(held.cashierDiscountPercent || 0);
    setDiscountApprovedBy(held.discountApprovedBy || null);
    setDeliveryFee(held.deliveryFee || 0);
    setSplitPaymentData(null);

    const updated = heldOrders.filter(h => h.id !== held.id);
    setHeldOrders(updated);
    secureStorage.setItem(heldOrdersStorageKey, updated);
    setIsHeldModalOpen(false);
    showToast(`تم استرجاع الفاتورة (${held.id}) بنجاح ✅`, 'success');
  };

  const handleResumeOrder = (held: HeldOrder) => {
    if (cart.length > 0) {
      setConfirmModalState({
        isOpen: true,
        title: 'استبدال السلة الحالية',
        message: 'توجد أصناف بالسلة الحالية! هل تريد استبدالها بالفاتورة المعلقة المسترجعة؟',
        onConfirm: () => {
          setConfirmModalState(prev => ({ ...prev, isOpen: false }));
          applyResumeOrder(held);
        }
      });
      return;
    }
    applyResumeOrder(held);
  };

  // حذف فاتورة معلقة
  const handleDeleteHeld = (id: string) => {
    const updated = heldOrders.filter(h => h.id !== id);
    setHeldOrders(updated);
    secureStorage.setItem(heldOrdersStorageKey, updated);
    showToast('تم حذف الفاتورة المعلقة', 'info');
  };

  // Audio for Scan confirmation
  const playBeep = () => {
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, audioCtx.currentTime); // A5 note (clear beep)
      gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.1);
    } catch (e) {
      logger.warn('Audio context blocked or unsupported');
    }
  };

  // Focus references
  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const printAreaRef = useRef<HTMLDivElement>(null);
  const isSubmittingRef = useRef(false);

  // 🏷️ دالة تحديد السعر الفعلي للصنف من خلال hook السلة الموحد
  const getItemEffectivePrice = (product: CachedProduct, customPrice?: number): number => {
    return getEffectivePriceHook(product, customPrice);
  };

  // Calculations & Promotions Evaluation
  const roundMoney = (val: number): number => Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;
  // إذا لم تُحمَّل إعدادات الشركة بعد أو في وضع أوفلاين بدون إعدادات محفوظة، لا تُفعَّل الضريبة افتراضياً
  const isTaxEnabled = Boolean(settings?.enable_tax ?? settings?.enableTax ?? false);
  const vatRate = isTaxEnabled ? (settings?.vat_rate !== undefined ? Number(settings.vat_rate) : 0.14) : 0;

  const subtotal = roundMoney(cart.reduce((sum, item) => {
    const price = getItemEffectivePrice(item.product, item.customPrice);
    const qty = item.weight !== undefined ? item.weight : item.quantity;
    return sum + roundMoney(price * qty);
  }, 0));

  const { totalPromoDiscount, appliedPromotions } = evaluatePromotions(
    cart.map(it => {
      const price = getItemEffectivePrice(it.product, it.customPrice);
      return {
        product: {
          id: it.product.id,
          name: it.product.name,
          sales_price: price,
          category_id: it.product.category_id
        },
        quantity: it.weight !== undefined ? it.weight : it.quantity,
        price
      };
    }),
    promotions
  );

  const roundedPromoDiscount = roundMoney(totalPromoDiscount);
  const cashierDiscountAmount = cashierDiscountPercent > 0
    ? roundMoney((subtotal * cashierDiscountPercent) / 100)
    : 0;
  const totalDiscount = Math.min(subtotal, roundMoney(roundedPromoDiscount + couponDiscount + cashierDiscountAmount));
  const subtotalAfterPromo = Math.max(0, roundMoney(subtotal - totalDiscount));
  const tax = roundMoney(calculateCartTax(cart, subtotal, totalDiscount, vatRate, isTaxEnabled, pricingTier));
  const safeDeliveryFee = roundMoney(deliveryFee);
  // الدليفري يُضاف بعد الخصم والضريبة ولا يشمله الخصم
  const total = roundMoney(subtotalAfterPromo + tax + safeDeliveryFee);

  // 📺 Broadcast to Dual-Screen Customer Display (/retail/customer-display)
  useEffect(() => {
    const payload = {
      cart: cart.map(it => {
        const itemPrice = getItemEffectivePrice(it.product, it.customPrice);
        return {
          id: it.lineId || it.product.id,
          name: it.product.name,
          quantity: it.quantity,
          price: itemPrice,
          weight: it.weight,
          note: it.note,
          total: roundMoney(itemPrice * (it.weight !== undefined ? it.weight : it.quantity)),
          image_url: it.product.image_url,
          uomName: it.uomName,
          isOffer: isItemOfferActive(it.product) && it.customPrice === undefined,
          originalPrice: Number(it.product.sales_price || 0)
        };
      }),
      subtotal,
      discount: totalDiscount,
      deliveryFee: safeDeliveryFee,
      tax,
      total,
      cashierName: currentUser?.full_name || currentUser?.name || currentUser?.username || 'الكاشير',
      storeName: organization?.name || (isBakeryContext ? 'TriPro Bakery' : 'TriPro Hypermarket'),
      isBakeryContext,
      customerName: selectedCustomer?.name,
      status: cart.length > 0 ? 'scanning' : 'idle'
    };

    try {
      secureStorage.setItem('tripro_customer_display_state', payload);
      const channel = new BroadcastChannel('tripro_pos_customer_display');
      channel.postMessage(payload);
      channel.close();
    } catch (e) {}
  }, [cart, subtotal, totalDiscount, couponDiscount, tax, total, currentUser, organization, selectedCustomer, isBakeryContext]);

  // Load centralized Loyalty Config for POS
  useEffect(() => {
    if (!effectiveOrgId || currentUser?.role === 'demo') return;
    loyaltyService
      .fetchCentralConfig(effectiveOrgId)
      .then((cfg) => setLoyaltyConfig(cfg))
      .catch(() => undefined);
  }, [effectiveOrgId, currentUser?.role]);

  // Customer Search effect (Loyalty)
  useEffect(() => {
    const searchCustomers = async () => {
      const targetOrgId = effectiveOrgId || currentUser?.organization_id;
      if (!customerSearch.trim() || !targetOrgId) {
        setCustomerResults([]);
        return;
      }
      const q = customerSearch.trim();
      try {
        const res = await supabase
          .from('customers')
          .select('id, name, phone, pricing_tier, loyalty_points, loyalty_tier, total_loyalty_earned, deleted_at')
          .eq('organization_id', targetOrgId)
          .or(`name.ilike.%${q}%,phone.ilike.%${q}%`)
          .limit(8);
        if (!res.error) {
          setCustomerResults((res.data || []).filter((c: Record<string, any>) => !c.deleted_at));
        } else {
          const fallbackRes = await supabase
            .from('customers')
            .select('id, name, phone, pricing_tier')
            .eq('organization_id', targetOrgId)
            .or(`name.ilike.%${q}%,phone.ilike.%${q}%`)
            .limit(8);
          setCustomerResults(fallbackRes.data || []);
        }
      } catch {
        setCustomerResults([]);
      }
    };
    const timer = setTimeout(searchCustomers, 300);
    return () => clearTimeout(timer);
  }, [customerSearch, effectiveOrgId, currentUser]);

  const handleQuickCreateCustomer = useCallback(async (name: string, phone: string) => {
    const targetOrgId = effectiveOrgId || currentUser?.organization_id;
    if (!targetOrgId) {
      showToast('تعذر تحديد المنشأة لتسجيل العميل.', 'error');
      return;
    }
    try {
      const { data: custId, error: rpcErr } = await supabase.rpc('resolve_or_create_pos_customer', {
        p_org_id: targetOrgId,
        p_name: name.trim() || null,
        p_phone: phone.trim() || null,
      });

      let resolvedRow: Record<string, any> | null = null;
      if (!rpcErr && custId) {
        const fetchRes = await supabase
          .from('customers')
          .select('id, name, phone, pricing_tier, loyalty_points, loyalty_tier, total_loyalty_earned')
          .eq('id', custId)
          .maybeSingle();
        resolvedRow = fetchRes.data || { id: custId, name: name.trim() || phone.trim(), phone: phone.trim(), loyalty_points: 0 };
      } else {
        const insertRes = await supabase
          .from('customers')
          .insert({
            organization_id: targetOrgId,
            name: name.trim() || phone.trim(),
            phone: phone.trim() || null,
            customer_type: 'individual',
            pricing_tier: 'retail',
            is_active: true,
          })
          .select('id, name, phone, pricing_tier')
          .single();
        if (insertRes.error) throw insertRes.error;
        resolvedRow = { ...insertRes.data, loyalty_points: 0 };
      }

      if (resolvedRow) {
        setSelectedCustomer(resolvedRow);
        setCustomerSearch('');
        setCustomerResults([]);
        showToast(`تم تسجيل وربط العميل (${resolvedRow.name}) بنجاح ✅`, 'success');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('تعذر حفظ العميل: ' + msg, 'error');
      throw err;
    }
  }, [effectiveOrgId, currentUser?.organization_id, showToast]);

  // 🏷️ ربط فئة التسعير آلياً بالعميل المختار في نقطة البيع (POS)
  useEffect(() => {
    if (selectedCustomer) {
      const tier = selectedCustomer.pricing_tier || selectedCustomer.pricingTier;
      if (tier && (tier === 'retail' || tier === 'wholesale' || tier === 'half')) {
        setPricingTier(tier);
      }
    } else {
      setPricingTier('retail');
    }
  }, [selectedCustomer, setPricingTier]);

  // Handle Card Auto Amount Paid
  useEffect(() => {
    if (paymentMethod === 'CARD') {
      setAmountPaid(total);
    }
  }, [paymentMethod, total]);

  // Detect internet connection changes
  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  // Sync Products & Fetch Terminals
  useEffect(() => {
    fetchTerminalsAndCheckShifts();
  }, [currentUser]);

  const [isSyncingProducts, setIsSyncingProducts] = useState(false);
  const handleSyncProducts = async () => {
    const targetOrgId = effectiveOrgId || currentUser?.organization_id;
    if (!currentUser || !targetOrgId) return;
    setIsSyncingProducts(true);
    try {
      await Promise.all([
        offlineService.syncProductsLocally(targetOrgId, true),
        typeof refreshData === 'function' ? refreshData() : Promise.resolve(),
      ]);
      await loadCatalogProducts();
      showToast('تم تحديث قائمة المنتجات والباركود بنجاح 🔄', 'success');
      playBeep();
    } catch (e) {
      showToast('فشل المزامنة: ' + e.message, 'error');
    } finally {
      setIsSyncingProducts(false);
    }
  };

  // Check if any modal or dialog is currently open
  const isAnyModalActive = isReturnModalOpen || 
    isCloseModalOpen || 
    isSplitPaymentOpen || 
    isScaleModalOpen || 
    supervisorModalState.isOpen || 
    pendingDiscountPercent !== null ||
    isPaymentPickerModalOpen ||
    isBadgePrintOpen || 
    isHeldModalOpen || 
    isCashDropOpen ||
    isBookingsModalOpen ||
    custodyReceiptState.isOpen ||
    confirmModalState.isOpen ||
    touchNumpadState.isOpen ||
    touchKeyboardState.isOpen;

  // Keep barcode input focused at all times for continuous scanning (only when NO modal is open)
  useEffect(() => {
    if (activeShift && !isAnyModalActive) {
      // Focus on mount/shift activation
      barcodeInputRef.current?.focus();

      const interval = setInterval(() => {
        const activeTag = document.activeElement?.tagName;
        if (
          document.activeElement !== barcodeInputRef.current && 
          activeTag !== 'INPUT' && 
          activeTag !== 'TEXTAREA' && 
          activeTag !== 'SELECT' && 
          activeTag !== 'BUTTON'
        ) {
          barcodeInputRef.current?.focus();
        }
      }, 1000);

      // Redirect global key presses to barcode input immediately (only when not interacting with an input/select)
      const handleGlobalKeyDown = (e: KeyboardEvent) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key && e.key.startsWith('F') && e.key.length > 1) return;

        const activeTag = document.activeElement?.tagName;
        if (
          document.activeElement !== barcodeInputRef.current && 
          activeTag !== 'INPUT' && 
          activeTag !== 'TEXTAREA' && 
          activeTag !== 'SELECT'
        ) {
          barcodeInputRef.current?.focus();
        }
      };

      window.addEventListener('keydown', handleGlobalKeyDown);

      return () => {
        clearInterval(interval);
        window.removeEventListener('keydown', handleGlobalKeyDown);
      };
    }
  }, [activeShift, isAnyModalActive]);

  // Keyboard Shortcuts Handler (F-keys control)
  useEffect(() => {
    if (!activeShift) return;

    const handleShortcuts = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (touchNumpadState.isOpen) {
          e.preventDefault();
          setTouchNumpadState(prev => ({ ...prev, isOpen: false }));
          return;
        }
        if (touchKeyboardState.isOpen) {
          e.preventDefault();
          setTouchKeyboardState(prev => ({ ...prev, isOpen: false }));
          return;
        }
        if (isHeldModalOpen) {
          e.preventDefault();
          setIsHeldModalOpen(false);
          return;
        }
        if (isPickingBookingItems) {
          e.preventDefault();
          setIsPickingBookingItems(false);
          setBookingCatalogSearch('');
          return;
        }
        if (!isAnyModalActive) {
          e.preventDefault();
          setSearchQuery('');
          barcodeInputRef.current?.focus();
        }
        return;
      }

      if (isAnyModalActive) return;

      // F3: Open Returns Modal (Supervisor gated)
      if (e.key === 'F3') {
        e.preventDefault();
        handleOpenReturnModalWithSupervisorCheck();
        return;
      }
      // F8: Pay
      if (e.key === 'F8') {
        e.preventDefault();
        const hasSufficientPayment = paymentMethod === 'CARD' || amountPaid >= total - 0.005;
        if (cart.length > 0 && hasSufficientPayment && !isPrinting) {
          handlePayment();
        } else if (cart.length === 0) {
          showToast('سلة التسوق فارغة!', 'error');
        } else if (!hasSufficientPayment) {
          showToast('المبلغ المدفوع أقل من إجمالي الفاتورة', 'error');
        }
      }
      // F9: Focus Amount Paid input
      if (e.key === 'F9') {
        e.preventDefault();
        const paidInput = document.querySelector('input[placeholder*="المستلم"]') as HTMLInputElement;
        paidInput?.focus();
        paidInput?.select();
      }
      // F10: Split Payment & Deposit Redemption (تنفيذ حجز / استهلاك عربون)
      if (e.key === 'F10') {
        e.preventDefault();
        if (cart.length > 0) {
          setIsSplitPaymentOpen(true);
        } else {
          showToast('أضف أصنافاً للسلة أولاً لتنفيذ الحجز وسداد الفاتورة', 'warning');
        }
      }
      // F2: Clear Cart
      if (e.key === 'F2') {
        e.preventDefault();
        if (cart.length > 0) {
          setConfirmModalState({
            isOpen: true,
            title: 'إفراغ السلة',
            message: 'هل أنت متأكد من رغبتك في إفراغ سلة التسوق؟',
            onConfirm: () => {
              clearCartSessionState();
              setConfirmModalState(prev => ({ ...prev, isOpen: false }));
            }
          });
        }
      }
      // F6: Hold / Park Order (تعليق الفاتورة)
      if (e.key === 'F6') {
        e.preventDefault();
        handleHoldOrder();
      }
      // F7: Open Held Orders Modal (عرض الفواتير المعلقة)
      if (e.key === 'F7') {
        e.preventDefault();
        setIsHeldModalOpen(prev => !prev);
      }
      // F4: Focus Search input
      if (e.key === 'F4') {
        e.preventDefault();
        const searchInput = document.querySelector('input[placeholder*="بحث سريع"]') as HTMLInputElement;
        searchInput?.focus();
        searchInput?.select();
      }
    };

    window.addEventListener('keydown', handleShortcuts);
    return () => window.removeEventListener('keydown', handleShortcuts);
  }, [activeShift, cart, amountPaid, total, isPrinting, isAnyModalActive, touchNumpadState.isOpen, touchKeyboardState.isOpen, isHeldModalOpen, isPickingBookingItems]);

  const fetchTerminalsAndCheckShifts = async () => {
    if (!currentUser) return;
    setIsLoadingTerminals(true);
    try {
      let termData: any[] = [];
      const targetOrg = effectiveOrgId || (currentUser?.organization_id && isValidUUID(currentUser.organization_id) ? currentUser.organization_id : null);

      if (navigator.onLine && currentUser.role !== 'demo' && targetOrg) {
        try {
          const { data, error: termErr } = await supabase
            .from('pos_terminals')
            .select('*')
            .eq('status', 'ACTIVE')
            .eq('organization_id', targetOrg);
          if (!termErr && data) {
            termData = data;
          }
        } catch (e) {}
      }

      // 🛡️ Auto-provision a default terminal in DB if none exists for this organization and user is online
      if ((!termData || termData.length === 0) && navigator.onLine && currentUser.role !== 'demo' && targetOrg) {
        try {
          let defaultCashId = settings?.accountMappings?.CASH || settings?.account_mappings?.CASH || null;
          if (!isValidUUID(defaultCashId)) {
            defaultCashId = null;
          }
          let defaultWarehouseId =
            settings?.defaultWarehouseId ||
            settings?.default_warehouse_id ||
            (warehouses && warehouses[0]?.id) ||
            null;
          if (!isValidUUID(defaultWarehouseId)) {
            defaultWarehouseId = null;
          }

          const { data: insertedTerm, error: insErr } = await supabase
            .from('pos_terminals')
            .insert({
              name: 'الكاشير الرئيسي 1',
              organization_id: targetOrg,
              cash_account_id: defaultCashId,
              warehouse_id: defaultWarehouseId,
              status: 'ACTIVE'
            })
            .select('*')
            .maybeSingle();

          if (!insErr && insertedTerm) {
            termData = [insertedTerm];
          }
        } catch (seedErr) {
          logger.warn('Could not auto-create pos_terminal in database:', seedErr);
        }
      }

      // Seed a default terminal fallback if still none exists (demo or offline purposes)
      if (!termData || termData.length === 0) {
        const cachedValidOrg = secureStorage.getItem<string>('tripro_last_valid_org_id') || 
          (typeof window !== 'undefined' ? window.localStorage?.getItem('tripro_last_valid_org_id') : null);
        const effectiveFallbackOrg = targetOrg || (cachedValidOrg || '00000000-0000-0000-0000-000000000000');

        const defaultTerm = {
          id: 'term-offline-1',
          name: 'الكاشير الرئيسي 1',
          status: 'ACTIVE',
          cash_account_id: 'acc-cash',
          organization_id: effectiveFallbackOrg
        };
        termData = [defaultTerm];
      }
      const filteredTerminals = filterTerminalsForUser(termData, currentUser);
      setTerminals(filteredTerminals);

      // 2. Sync products locally if online, or seed fallback products
      if (navigator.onLine && currentUser.role !== 'demo') {
        const syncOrg = targetOrg || currentUser?.organization_id;
        if (syncOrg) {
          await offlineService.syncProductsLocally(syncOrg);
        }
      } else {
        await offlineService.seedFallbackProducts(DEFAULT_OFFLINE_PRODUCTS);
      }
      await loadCatalogProducts();

      let activeShiftDb: Record<string, any> | null = null;
      const cachedShift = secureStorage.getItem<any>(`tripro_shift_${currentUser.id}`);
      if (cachedShift) {
        const parsed = typeof cachedShift === 'string' ? JSON.parse(cachedShift) : cachedShift;
        if (navigator.onLine && currentUser.role !== 'demo' && isValidUUID(parsed?.id)) {
          try {
            const { data: dbShift, error: shiftErr } = await supabase
              .from('shifts')
              .select('*, pos_terminals(*)')
              .eq('id', parsed.id)
              .is('end_time', null)
              .maybeSingle();

            if (!shiftErr && dbShift) {
              activeShiftDb = dbShift;
            } else {
              secureStorage.removeItem(`tripro_shift_${currentUser.id}`);
            }
          } catch {
            activeShiftDb = parsed;
          }
        } else {
          activeShiftDb = parsed;
        }
      }

      // If not found in localStorage and online, check DB for open shift
      if (!activeShiftDb && navigator.onLine && currentUser.role !== 'demo') {
        try {
          let shiftQuery = supabase
            .from('shifts')
            .select('*, pos_terminals(*)')
            .eq('user_id', currentUser.id)
            .is('end_time', null);

          if (targetOrg) {
            shiftQuery = shiftQuery.eq('organization_id', targetOrg);
          }

          const { data: dbShift, error: shiftErr } = await shiftQuery
            .order('start_time', { ascending: false })
            .limit(1)
            .maybeSingle();

          if (!shiftErr && dbShift) {
            activeShiftDb = dbShift;
          }
        } catch {}
      }

      if (activeShiftDb) {
        setActiveShift(activeShiftDb);
        const resolvedTerm = activeShiftDb.pos_terminals || (filteredTerminals && filteredTerminals.find((t: Record<string, any>) => t.id === activeShiftDb.terminal_id)) || (filteredTerminals && filteredTerminals.length > 0 ? filteredTerminals[0] : null);
        setSelectedTerminal(resolvedTerm);
        secureStorage.setItem(`tripro_shift_${currentUser.id}`, activeShiftDb);
      } else if (filteredTerminals && filteredTerminals.length > 0) {
        setSelectedTerminal(filteredTerminals[0]);
      }
    } catch (err) {
      logger.error('Error in setup:', err);
    } finally {
      setIsLoadingTerminals(false);
    }
  };

  // Open Shift
  const handleOpenShift = async () => {
    const termToUse = selectedTerminal || (terminals.length > 0 ? terminals[0] : null);
    if (!termToUse) {
      showToast('الرجاء اختيار نقطة البيع/الكاشير أولاً', 'error');
      return;
    }
    setIsOpeningShift(true);
    try {
      if (!navigator.onLine || currentUser?.role === 'demo') {
        const offlineShift = {
          id: 'shift-retail-offline-' + Date.now(),
          shift_number: 'SHIFT-' + Math.floor(1000 + Math.random() * 9000),
          user_id: currentUser.id,
          opening_balance: Number(openingBalance) || 0,
          opening_float: Number(openingBalance) || 0,
          start_time: new Date().toISOString(),
          status: 'OPEN',
          terminal_id: termToUse.id,
          pos_terminals: termToUse
        };
        setActiveShift(offlineShift);
        setSelectedTerminal(termToUse);
        secureStorage.setItem(`tripro_shift_${currentUser.id}`, offlineShift);
        showToast('تم فتح الوردية بنجاح ✅', 'success');
        return;
      }

      const targetOrg = effectiveOrgId || (currentUser?.organization_id && isValidUUID(currentUser.organization_id) ? currentUser.organization_id : null);

      // 🔄 سحب أحدث أرصدة المخازن والتحويلات عند بدء/استئناف الوردية
      if (navigator.onLine && currentUser?.role !== 'demo' && targetOrg && typeof offlineService.syncProductsLocally === 'function') {
        void Promise.resolve(offlineService.syncProductsLocally(targetOrg, true))
          .then(() => loadCatalogProducts())
          .catch(() => undefined);
      }

      const validTerminalId = isValidUUID(termToUse?.id) ? termToUse.id : null;
      const validUserId = (currentUser?.id && isValidUUID(currentUser.id)) ? currentUser.id : null;

      // 🛡️ 1. فحص إذا كان لدى المستخدم نفسه وردية مفتوحة بالفعل في قاعدة البيانات
      try {
        let openCheckQuery = supabase
          .from('shifts')
          .select('*, pos_terminals(*)')
          .eq('user_id', currentUser.id)
          .is('end_time', null);

        if (targetOrg) {
          openCheckQuery = openCheckQuery.eq('organization_id', targetOrg);
        }

        const { data: alreadyOpen } = await openCheckQuery
          .order('start_time', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (alreadyOpen && alreadyOpen.id) {
          if (validTerminalId && alreadyOpen.terminal_id && alreadyOpen.terminal_id !== validTerminalId) {
            const otherTermName =
              alreadyOpen.pos_terminals?.name ||
              terminals.find((t: Record<string, any>) => t.id === alreadyOpen.terminal_id)?.name ||
              'نقطة بيع أخرى';
            showToast(
              `لديك وردية مفتوحة بالفعل على نقطة البيع (${otherTermName}). يرجى إغلاقها أو اختيارها للاستئناف أولاً.`,
              'error'
            );
            return;
          }

          setActiveShift(alreadyOpen);
          const resolvedTerm = alreadyOpen.pos_terminals || (terminals && terminals.find((t: Record<string, any>) => t.id === alreadyOpen.terminal_id)) || termToUse;
          setSelectedTerminal(resolvedTerm);
          secureStorage.setItem(`tripro_shift_${currentUser.id}`, alreadyOpen);
          showToast('تم العثور على وردية مفتوحة واستئنافها بنجاح ✅', 'success');
          return;
        }
      } catch (checkErr) {
        logger.warn('Check existing shift failed:', checkErr);
      }

      // 🛡️ 1.5 فحص إذا كانت نقطة البيع المختارة مفتوحة حالياً بمستخدم آخر لمنع تداخل ورديات الفروع
      if (validTerminalId) {
        try {
          let terminalCheckQuery = supabase
            .from('shifts')
            .select('id, user_id, start_time')
            .eq('terminal_id', validTerminalId)
            .is('end_time', null);

          if (targetOrg) {
            terminalCheckQuery = terminalCheckQuery.eq('organization_id', targetOrg);
          }

          const { data: terminalActiveShift } = await terminalCheckQuery
            .order('start_time', { ascending: false })
            .limit(1)
            .maybeSingle();

          if (
            terminalActiveShift &&
            terminalActiveShift.user_id &&
            terminalActiveShift.user_id !== (validUserId || currentUser.id)
          ) {
            let ownerLabel = 'مستخدم آخر';
            try {
              const { data: ownerProfile } = await supabase
                .from('profiles')
                .select('full_name')
                .eq('id', terminalActiveShift.user_id)
                .maybeSingle();
              if (ownerProfile?.full_name) {
                ownerLabel = ownerProfile.full_name;
              }
            } catch {}

            showToast(
              `نقطة البيع (${termToUse.name}) مفتوحة حالياً بوردية نشطة للمستخدم (${ownerLabel}). لا يمكن فتحها بمستخدم آخر قبل إغلاق الوردية الحالية.`,
              'error'
            );
            return;
          }
        } catch (termCheckErr) {
          logger.warn('Check terminal active shift failed:', termCheckErr);
        }
      }

      // Resolve treasury account linked to terminal or fetch default
      let treasuryId = termToUse?.cash_account_id;
      if (!treasuryId || !isValidUUID(treasuryId)) {
        treasuryId = settings?.accountMappings?.CASH || settings?.account_mappings?.CASH || null;
        if ((!treasuryId || !isValidUUID(treasuryId)) && targetOrg) {
          const { data: mappings } = await supabase
            .from('company_settings')
            .select('account_mappings')
            .eq('organization_id', targetOrg)
            .maybeSingle();
          treasuryId = mappings?.account_mappings?.CASH || null;
        }
      }

      const validTreasuryId = isValidUUID(treasuryId) ? treasuryId : null;
      const validOrgId = targetOrg;

      // 🛡️ 2. استدعاء start_pos_shift مع دعم ذكي لتعدد التواقيع (Overload Ambiguity Resilience)
      let newShift: Record<string, any> | null = null;
      let rpcError: Record<string, any> | null = null;

      // المحاولة الأولى: تمرير 6 معاملات (النمط الكامل مع معرّف الجهاز والمنظمة)
      const res6 = await supabase.rpc('start_pos_shift', {
        p_opening_balance: Number(openingBalance) || 0,
        p_resume_existing: false,
        p_treasury_account_id: validTreasuryId,
        p_user_id: validUserId,
        p_org_id: validOrgId,
        p_terminal_id: validTerminalId
      });

      if (!res6.error && res6.data) {
        newShift = res6.data;
      } else {
        rpcError = res6.error;
        logger.warn('start_pos_shift (6 params) error:', res6.error);

        // المحاولة الثانية: إذا كان الخطأ بسبب عدم تطابق التوقيع أو تداخل الدوال (PGRST202 / PGRST203)
        if (res6.error?.code === 'PGRST202' || res6.error?.code === 'PGRST203' || res6.error?.code === '42883' || res6.error?.message?.includes('candidate') || res6.error?.message?.includes('function')) {
          const res5 = await supabase.rpc('start_pos_shift', {
            p_opening_balance: Number(openingBalance) || 0,
            p_resume_existing: false,
            p_treasury_account_id: validTreasuryId,
            p_user_id: validUserId,
            p_org_id: validOrgId
          });

          if (!res5.error && res5.data) {
            newShift = res5.data;
            rpcError = null;
          } else {
            rpcError = res5.error;
            logger.warn('start_pos_shift (5 params) error:', res5.error);

            // المحاولة الثالثة: النمط الأساسي 4 معاملات
            const res4 = await supabase.rpc('start_pos_shift', {
              p_opening_balance: Number(openingBalance) || 0,
              p_resume_existing: false,
              p_treasury_account_id: validTreasuryId,
              p_user_id: validUserId
            });

            if (!res4.error && res4.data) {
              newShift = res4.data;
              rpcError = null;
            } else {
              rpcError = res4.error;
              logger.warn('start_pos_shift (4 params) error:', res4.error);
            }
          }
        }
      }

      // إذا ردت قاعدة البيانات بأن نقطة البيع مشغولة بمستخدم آخر أو للمستخدم وردية على جهاز آخر، نمنع الفتح فوراً
      if (rpcError) {
        const errorMsg = String(rpcError.message || rpcError.details || '');
        if (
          errorMsg.includes('SHIFT_TERMINAL_BUSY') ||
          errorMsg.includes('SHIFT_USER_BUSY') ||
          errorMsg.includes('مفتوحة حالياً') ||
          errorMsg.includes('بمستخدم آخر')
        ) {
          showToast(errorMsg.replace(/^SHIFT_(TERMINAL|USER)_BUSY:\s*/i, ''), 'error');
          return;
        }

        if (errorMsg.includes('مفتوحة بالفعل') || errorMsg.includes('already open') || errorMsg.includes('already')) {
          const { data: dbExistingShift } = await supabase
            .from('shifts')
            .select('*, pos_terminals(*)')
            .eq('user_id', currentUser.id)
            .is('end_time', null)
            .order('start_time', { ascending: false })
            .limit(1)
            .maybeSingle();

          if (dbExistingShift && dbExistingShift.id) {
            if (validTerminalId && dbExistingShift.terminal_id && dbExistingShift.terminal_id !== validTerminalId) {
              const otherTermName =
                dbExistingShift.pos_terminals?.name ||
                terminals.find((t: Record<string, any>) => t.id === dbExistingShift.terminal_id)?.name ||
                'نقطة بيع أخرى';
              showToast(
                `لديك وردية مفتوحة بالفعل على نقطة البيع (${otherTermName}). يرجى إغلاقها أو اختيارها للاستئناف أولاً.`,
                'error'
              );
              return;
            }
            setActiveShift(dbExistingShift);
            secureStorage.setItem(`tripro_shift_${currentUser.id}`, dbExistingShift);
            showToast('تم العثور على وردية مفتوحة واستئنافها بنجاح ✅', 'success');
            return;
          }
        }
        throw rpcError;
      }

      if (newShift && newShift.id) {
        let fullShift = newShift;
        try {
          const { data: fetchedShift } = await supabase
            .from('shifts')
            .select('*, pos_terminals(*)')
            .eq('id', newShift.id)
            .maybeSingle();
          if (fetchedShift) fullShift = fetchedShift;
        } catch {}

        setActiveShift(fullShift);
        secureStorage.setItem(`tripro_shift_${currentUser.id}`, fullShift);
        showToast('تم فتح الوردية بنجاح ✅', 'success');
      }
    } catch (err: unknown) {
      logger.error('handleOpenShift error:', err);
      const errMsg =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err
            ? String((err as { message?: unknown }).message ?? '')
            : String(err ?? '');
      const errCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
      const isBusinessGuard =
        errCode === 'P0001' ||
        errMsg.includes('SHIFT_TERMINAL_BUSY') ||
        errMsg.includes('SHIFT_USER_BUSY') ||
        errMsg.includes('مفتوحة حالياً') ||
        errMsg.includes('بمستخدم آخر') ||
        errMsg.includes('لديك وردية مفتوحة');

      if (isBusinessGuard) {
        showToast(errMsg.replace(/^SHIFT_(TERMINAL|USER)_BUSY:\s*/i, ''), 'error');
        return;
      }

      // Fallback offline shift ONLY on real connectivity / network issues
      const termToUse = selectedTerminal || (terminals.length > 0 ? terminals[0] : null);
      const offlineShift = {
        id: 'shift-retail-offline-' + Date.now(),
        shift_number: 'SHIFT-' + Math.floor(1000 + Math.random() * 9000),
        user_id: currentUser.id,
        opening_balance: Number(openingBalance) || 0,
        opening_float: Number(openingBalance) || 0,
        start_time: new Date().toISOString(),
        status: 'OPEN',
        terminal_id: termToUse?.id || 'term-offline-1',
        pos_terminals: termToUse
      };
      setActiveShift(offlineShift);
      secureStorage.setItem(`tripro_shift_${currentUser.id}`, offlineShift);
      showToast(`تم فتح الوردية محلياً (وضع أوفلاين) - ${errMsg || 'قاعدة البيانات غير متاحة'}`, 'warning');
    } finally {
      setIsOpeningShift(false);
    }
  };

  // 💵 Calculate and refresh real-time drawer balance and shift financials
  const refreshShiftFinancials = useCallback(async (currentShift?: Record<string, any>) => {
    const shift = currentShift || activeShift;
    if (!shift || !shift.id) {
      setShiftFinancials({ cashSales: 0, cashReturns: 0, cashDrops: 0, drawerCash: 0 });
      return;
    }

    const totalSafeDrops = cashDrops
      .filter(d => !d.type || d.type === 'SAFE_DROP' || d.type === 'CUSTODIAN_ADVANCE')
      .reduce((sum, d) => sum + Number(d.amount || 0), 0);
    const financials = await getLiveShiftFinancials(supabase, shift, currentUser?.id, totalSafeDrops);
    setShiftFinancials(financials);
  }, [activeShift, currentUser?.id, cashDrops]);

  // استعادة حركات الدرج المحفوظة محلياً للوردية النشطة (تضمن عدم فقدان السحوبات أوفلاين عند إعادة التشغيل)
  useEffect(() => {
    if (!activeShift?.id) {
      setCashDrops([]);
      return;
    }
    try {
      const saved = secureStorage.getItem<Array<{ amount: number; reason: string; receiverName: string; time: string; type?: string }>>(
        `tripro_cash_drops_${activeShift.id}`
      );
      if (Array.isArray(saved)) {
        setCashDrops(saved);
      } else {
        setCashDrops([]);
      }
    } catch {
      setCashDrops([]);
    }
  }, [activeShift?.id]);

  useEffect(() => {
    if (activeShift) {
      refreshShiftFinancials(activeShift);
    }
  }, [activeShift, cashDrops]);

  // Close Shift Setup
  const handleOpenCloseShiftModal = async () => {
    if (!activeShift) return;
    try {
      const totalSafeDrops = cashDrops
        .filter(d => !d.type || d.type === 'SAFE_DROP' || d.type === 'CUSTODIAN_ADVANCE')
        .reduce((sum, d) => sum + Number(d.amount || 0), 0);
      const { summary, calculatedExpectedCash } = await calculateClosingShiftSummary(
        supabase,
        activeShift,
        currentUser?.id,
        totalSafeDrops
      );
      setShiftSummary(summary);
      setActualCash(calculatedExpectedCash);
      setIsCloseModalOpen(true);
    } catch (e) {
      logger.error(e);
      showToast('خطأ في جلب بيانات الإغلاق', 'error');
    }
  };

  // Close Shift Final
  const executeCloseShift = async (reconciliation?: ShiftReconciliationPayload) => {
    setIsClosingShift(true);
    try {
      const isOnlineServerShift =
        currentUser?.role !== 'demo' &&
        isValidUUID(activeShift?.id) &&
        !String(activeShift?.id).startsWith('shift-retail-offline-');

      if (isOnlineServerShift && !navigator.onLine) {
        showToast('تعذر إغلاق الوردية وترحيل المبيعات لانقطاع الإنترنت؛ تظل الوردية مفتوحة حتى عودة الاتصال.', 'error');
        return;
      }

      if (!isOnlineServerShift) {
        showToast('تم إغلاق الوردية وترحيل المبيعات بنجاح 🏁', 'success');
        if (activeShift?.id) secureStorage.removeItem(`tripro_cash_drops_${activeShift.id}`);
        secureStorage.removeItem(`tripro_shift_${currentUser.id}`);
        setActiveShift(null);
        setCashDrops([]);
        setCart([]);
        setIsCloseModalOpen(false);
        return;
      }

      const { error } = await supabase.rpc('close_shift', {
        p_shift_id: activeShift.id,
        p_actual_cash: Number(actualCash),
        p_notes: closingNotes || 'إغلاق وردية التجزئة السريعة',
        p_org_id: effectiveOrgId || activeShift.organization_id || currentUser.organization_id,
        p_reconciliation: reconciliation || null
      });
      if (error) throw error;

      showToast('تم إغلاق الوردية وترحيل المبيعات بنجاح 🏁', 'success');
      if (activeShift?.id) secureStorage.removeItem(`tripro_cash_drops_${activeShift.id}`);
      secureStorage.removeItem(`tripro_shift_${currentUser.id}`);
      setActiveShift(null);
      setCashDrops([]);
      setCart([]);
      setIsCloseModalOpen(false);
      await refreshData();
    } catch (err) {
      logger.error('Error closing shift via RPC:', err);
      const errMsg = err instanceof Error ? err.message : (err as { message?: string })?.message || 'تعذر الاتصال بقاعدة البيانات';
      showToast('فشل إغلاق الوردية في الخادم (تظل الوردية مفتوحة): ' + errMsg, 'error');
    } finally {
      setIsClosingShift(false);
    }
  };

  const handleConfirmCloseShift = async (reconciliation?: ShiftReconciliationPayload) => {
    if (actualCash === 0 && Number(shiftSummary?.expected_cash || 0) > 0) {
      setConfirmModalState({
        isOpen: true,
        title: 'تأكيد إغلاق الدرج بصفر',
        message: `تنبيه هام: المبلغ الفعلي المدخل 0.00 ${currencySymbol} بينما المتوقع ${Number(shiftSummary.expected_cash).toFixed(2)} ${currencySymbol}. سيتم تسجيل هذا الفارق كعجز بالكامل. هل تريد المتابعة؟`,
        onConfirm: () => {
          setConfirmModalState(prev => ({ ...prev, isOpen: false }));
          executeCloseShift(reconciliation);
        }
      });
      return;
    }

    await executeCloseShift(reconciliation);
  };

  const processBarcodeCode = async (rawCodeInput: string) => {
    const rawCode = rawCodeInput.trim();
    if (!rawCode) return;

    setBarcodeInput('');
    playBeep();

    try {
      const targetOrgId = effectiveOrgId || currentUser?.organization_id;
      const { matchedProduct, matchedUomInfo, weight, multiplier, cleanCode, parsedGS1, parsedScale, scalePriceFallback, rejectedReason } = await resolveScannedBarcode(
        rawCode,
        targetOrgId,
        menuCategories,
        scaleBarcodeMode
      );

      if (rejectedReason === 'NOT_SELLABLE') {
        showToast('هذا الصنف خامة أو مادة تعبئة غير مخصصة للبيع في شاشة الكاشير', 'warning');
        return;
      }

      if (matchedProduct) {
        const proceedAdd = () => {
          addToCart(
            matchedProduct,
            weight,
            multiplier,
            matchedUomInfo?.uom_name,
            matchedUomInfo?.customPrice,
            matchedUomInfo?.uom_id,
            { skipAgeConfirm: true }
          );
          if (scalePriceFallback && parsedScale) {
            showToast(
              `تمت قراءة باركود الميزان كسعر إجمالي (${parsedScale.totalPrice.toFixed(2)} ${currencySymbol}) بدلاً من ${parsedScale.weight.toFixed(3)} كجم — فعّل وضع "بالسعر" من شريط الميزان`,
              'warning'
            );
          } else if (parsedGS1?.isGS1 && (parsedGS1.batchNumber || parsedGS1.expiryDate)) {
            showToast(`تم مسح باركود دوائي (GS1): تشغيلة ${parsedGS1.batchNumber || '-'} | صلاحية ${parsedGS1.expiryDate || '-'}`, 'info');
          }
        };

        if ((matchedProduct as any).age_restricted) {
          setConfirmModalState({
            isOpen: true,
            title: 'تنبيه تقييد العمر (+18)',
            message: `الصنف (${matchedProduct.name}) مقيد بالعمر (+18). هل تأكدت من أن عمر العميل 18 سنة فأكبر؟`,
            onConfirm: () => {
              setConfirmModalState(prev => ({ ...prev, isOpen: false }));
              proceedAdd();
            }
          });
          return;
        }
        proceedAdd();
      } else {
        showToast(`لم يتم العثور على صنف بالرمز: ${cleanCode || rawCode}`, 'error');
      }
    } catch (err) {
      logger.error('Barcode resolution error:', err);
    }
  };

  // Handle barcode submission using isolated resolver service
  const handleBarcodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await processBarcodeCode(barcodeInput);
  };

  const addProductToBookingItems = (product: CachedProduct, customWeight?: number) => {
    const unitPrice = getItemEffectivePrice(product);
    setBookingReservedItems((prev) =>
      mergeProductIntoReservedItems(prev, product, {
        weight: customWeight,
        unitPrice,
      })
    );
  };

  const finishBookingItemPicking = () => {
    setIsPickingBookingItems(false);
    setBookingCatalogSearch('');
  };

  const bookingEstimatedTotal = calcReservedItemsTotal(bookingReservedItems);
  const bookingSelectedLabels = buildSelectedLabelsByProductId(bookingReservedItems);

  // Handle selecting a product from Pastry Touch Catalog or Search Dropdown
  const handleCatalogProductSelect = (product: CachedProduct) => {
    if (isPickingBookingItems) {
      if (isWeightProduct(product)) {
        const initialWeight = scaleReading.connected && scaleReading.weight > 0
          ? scaleReading.weight.toFixed(3)
          : '';
        setTouchNumpadState({
          isOpen: true,
          mode: 'booking_weight_add',
          title: `تحديد وزن للحجز: ${product.name}`,
          subtitle: `${getItemEffectivePrice(product).toFixed(2)} ${currencySymbol} / كجم`,
          initialValue: initialWeight,
          allowDecimal: true,
          unitLabel: 'كجم',
          targetProduct: product,
        });
        return;
      }
      playBeep();
      addProductToBookingItems(product);
      showToast(`تمت إضافة "${product.name}" للأصناف المحجوزة`, 'success');
      return;
    }

    const proceedSelect = () => {
      if (getItemEffectivePrice(product) <= 0) {
        showToast(`لا يمكن بيع الصنف (${product.name}) بسعر صفر — يرجى تحديد سعر البيع من بطاقة الصنف أولاً.`, 'warning');
        return;
      }
      if (isWeightProduct(product)) {
        const initialWeight = scaleReading.connected && scaleReading.weight > 0
          ? scaleReading.weight.toFixed(3)
          : '';
        setTouchNumpadState({
          isOpen: true,
          mode: 'weight_add',
          title: `تحديد وزن: ${product.name}`,
          subtitle: `${getItemEffectivePrice(product).toFixed(2)} ${currencySymbol} / كجم`,
          initialValue: initialWeight,
          allowDecimal: true,
          unitLabel: 'كجم',
          targetProduct: product,
        });
        return;
      }
      playBeep();
      addToCart(product, undefined, 1, undefined, undefined, undefined, { skipAgeConfirm: true });
    };

    if ((product as any).age_restricted) {
      setConfirmModalState({
        isOpen: true,
        title: 'تنبيه تقييد العمر (+18)',
        message: `الصنف (${product.name}) مقيد بالعمر (+18). هل تأكدت من أن عمر العميل 18 سنة فأكبر؟`,
        onConfirm: () => {
          setConfirmModalState(prev => ({ ...prev, isOpen: false }));
          proceedSelect();
        }
      });
      return;
    }

    proceedSelect();
  };

  // Search Products locally (excluding raw materials and packaging)
  useEffect(() => {
    const runSearch = async () => {
      if (!searchQuery.trim()) {
        setSearchResults([]);
        return;
      }
      const q = searchQuery.toLowerCase();
      const sourceList = catalogProducts.length > 0 ? catalogProducts : await db.products.toArray();
      const results = (sourceList || [])
        .filter(p =>
          isPosSellableProduct(p, menuCategories) && (
            p.name.toLowerCase().includes(q) ||
            (p.sku && p.sku.toLowerCase().includes(q)) ||
            (p.barcode && p.barcode.toLowerCase().includes(q)) ||
            (p.barcode2 && p.barcode2.toLowerCase().includes(q)) ||
            (Array.isArray((p as any).unit_barcodes) && (p as any).unit_barcodes.some((ub: Record<string, any>) => ub.barcode && ub.barcode.toLowerCase().includes(q)))
          )
        )
        .slice(0, 10);
      setSearchResults(results);
    };
    runSearch();
  }, [searchQuery, menuCategories, catalogProducts]);

  // 🖨️ طباعة الفاتورة مباشرة عبر مستند حراري معزول (طباعة صامتة في Electron أو iframe نظيف بالمتصفح لمنع الصفحة البيضاء)
  const triggerReceiptPrint = useCallback(async (orderOverride?: Record<string, unknown> | null) => {
    const targetOrder = orderOverride || receiptOrder;
    if (!targetOrder) {
      window.print();
      return;
    }

    const receiptHtml = buildRetailPosReceiptHtml({
      receiptOrder: targetOrder,
      organization,
      currentUser,
      selectedTerminal,
      currencySymbol,
      vatRate,
    });

    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.isDesktop && typeof electronAPI.silentPrint === 'function') {
      try {
        const result = await electronAPI.silentPrint({ html: receiptHtml });
        if (result?.success) return;
        logger.warn('Silent print failed, falling back to print dialog:', result?.error);
      } catch (err) {
        logger.warn('Silent print error, falling back to print dialog:', err);
      }
    }

    if (printHtmlDocument(receiptHtml, { windowFeatures: 'width=420,height=700', delayMs: 250 })) {
      return;
    }
    window.print();
  }, [receiptOrder, organization, currentUser, selectedTerminal, currencySymbol, vatRate]);

  // Process Checkout
  const handlePayment = async (splitData?: SplitPaymentDetails) => {
    // 🛡️ صمام أمان التزامن السريع لمنع تكرار عمليات الدفع بالنقر المزدوج (Double-Submit Guard)
    if (isSubmittingRef.current || isPrinting) return;

    if (cart.length === 0) {
      showToast('سلة التسوق فارغة!', 'error');
      return;
    }

    if (cart.some(it => getItemEffectivePrice(it.product, it.customPrice) <= 0)) {
      showToast('يوجد صنف بسعر 0 في السلة — لا يمكن إتمام البيع المجاني.', 'error');
      return;
    }

    const effectiveDirectPaid = paymentMethod === 'CARD' ? total : amountPaid;
    if (!splitData && paymentMethod !== 'CARD' && effectiveDirectPaid < total - 0.005) {
      showToast('المبلغ المدفوع أقل من إجمالي الفاتورة', 'error');
      return;
    }

    isSubmittingRef.current = true;
    setIsPrinting(true);

    try {
      const checkoutResult = await processPosCheckout({
        cart,
        currentUser,
        organization,
        selectedTerminal,
        activeShift,
        selectedCustomer,
        paymentMethod,
        splitData,
        amountPaid: splitData ? amountPaid : effectiveDirectPaid,
        total,
        subtotal,
        tax,
        totalDiscount,
        totalPromoDiscount: roundedPromoDiscount,
        cashierDiscountPercent,
        cashierDiscountAmount,
        discountApprovedBy,
        deliveryFee: safeDeliveryFee,
        appliedPromotions,
        appliedCoupon,
        couponDiscount,
        settings,
        warehouses,
        isOnline,
        getItemEffectivePrice,
        isItemOfferActive
      });

      const soldDeltas = cart
        .filter((it) => it?.product?.id)
        .map((it) => ({
          productId: it.product.id,
          quantityDelta: -Number(it.weight !== undefined ? it.weight : it.quantity || 0),
        }));
      if (soldDeltas.length > 0 && typeof offlineService.adjustLocalProductStock === 'function') {
        void Promise.resolve(offlineService.adjustLocalProductStock(soldDeltas, activeWarehouseId))
          .then(() => loadCatalogProducts())
          .catch(() => undefined);
      }

      setReceiptOrder(checkoutResult.receiptOrder);
      const loyaltyMsgParts: string[] = [];
      if (checkoutResult.loyaltyEarned > 0) {
        loyaltyMsgParts.push(`+${checkoutResult.loyaltyEarned} نقطة ولاء`);
      }
      if (checkoutResult.loyaltyRedeemed > 0) {
        loyaltyMsgParts.push(`تم استبدال ${checkoutResult.loyaltyRedeemed} نقطة`);
      }
      if (loyaltyMsgParts.length > 0 && checkoutResult.loyaltyBalance !== undefined) {
        loyaltyMsgParts.push(`الرصيد الحالي: ${checkoutResult.loyaltyBalance} نقطة`);
      }
      showToast(
        `تم إتمام العملية بنجاح. المتبقي للعميل: ${checkoutResult.change.toFixed(2)} ${currencySymbol}${loyaltyMsgParts.length > 0 ? ` | ⭐ ${loyaltyMsgParts.join(' • ')}` : ''}`,
        'success'
      );
      
      // Refresh shift financials immediately after sale
      if (activeShift) {
        refreshShiftFinancials(activeShift);
      }
      setCart([]);
      setAmountPaid(0);
      setSearchQuery('');
      setSelectedCustomer(null);
      setPaymentMethod('CASH');
      setAppliedCoupon(null);
      setCouponDiscount(0);
      setCouponInput('');
      setCashierDiscountPercent(0);
      setDiscountApprovedBy(null);
      setPendingDiscountPercent(null);
      setDeliveryFee(0);
      setIsSplitPaymentOpen(false);
      setSplitPaymentData(null);
      setActivePrefillBooking(null);

      // Auto trigger print immediately with the newly created receiptOrder
      setTimeout(() => {
        void triggerReceiptPrint(checkoutResult.receiptOrder);
      }, 150);

    } catch (err) {
      showToast(err.message || 'فشل إتمام عملية الدفع', 'error');
    } finally {
      setIsPrinting(false);
      isSubmittingRef.current = false;
    }
  };

  const handleVoidCartItem = (item: PosCartItem) => {
    setCart(prev =>
      prev.filter(i =>
        item.lineId
          ? i.lineId !== item.lineId
          : !(i.product.id === item.product.id && i.uomId === item.uomId)
      )
    );
    showToast(`تم حذف الصنف (${item.product.name}) من السلة`, 'info');
  };

  const cashierDisplayName = currentUser?.full_name || currentUser?.name || currentUser?.username || 'الكاشير';

  return (
    <div className="pos-shell bg-slate-900 print:bg-white text-slate-100 font-sans select-none" dir="rtl">
      
      <RetailPosHeader
        scaleReading={scaleReading}
        onOpenScaleModal={() => setIsScaleModalOpen(true)}
        isOnline={isOnline}
        activeShift={activeShift}
        currentUser={currentUser}
        selectedTerminal={selectedTerminal}
        activeWarehouseName={activeWarehouseName}
        hasExplicitTerminalWarehouse={hasExplicitTerminalWarehouse}
        shiftFinancials={shiftFinancials}
        currencySymbol={currencySymbol}
        onOpenReturnModal={handleOpenReturnModalWithSupervisorCheck}
        onOpenBadgePrint={() => {
          if (canPrintSupervisorBadge) {
            setIsBadgePrintOpen(true);
          }
        }}
        onOpenCashDrop={() => {
          setCashDropPrefillBooking(null);
          setIsPickingBookingItems(false);
          setBookingReservedItems([]);
          setBookingCatalogSearch('');
          setIsCashDropOpen(true);
        }}
        onOpenBookingsReport={() => setIsBookingsModalOpen(true)}
        onOpenHeldModal={() => setIsHeldModalOpen(true)}
        heldOrdersCount={heldOrders.length}
        onSyncProducts={handleSyncProducts}
        isSyncingProducts={isSyncingProducts}
        onOpenCloseShiftModal={handleOpenCloseShiftModal}
        isPastryTouchMode={layoutMode === 'pastry_touch'}
        onTogglePastryTouchMode={handleToggleLayoutMode}
      />

      {/* 🔐 Shift Activation Modal / Screen */}
      {!activeShift ? (
        <RetailPosShiftOpenView
          terminals={terminals}
          selectedTerminal={selectedTerminal}
          setSelectedTerminal={setSelectedTerminal}
          openingBalance={openingBalance}
          setOpeningBalance={setOpeningBalance}
          currencySymbol={currencySymbol}
          isLoadingTerminals={isLoadingTerminals}
          isOpeningShift={isOpeningShift}
          onOpenShift={handleOpenShift}
        />
      ) : (
        /* 🛒 Main Cashier Interface */
        <>
          {isPickingBookingItems && (
            <div
              role="region"
              aria-label="شريط اختيار الأصناف المحجوزة"
              className="bg-gradient-to-r from-teal-900 via-emerald-900 to-teal-900 border-b-2 border-teal-400 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shadow-lg print:hidden"
            >
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-teal-500/20 border border-teal-400/50 text-teal-200">
                  <PackagePlus size={18} />
                </span>
                <div>
                  <div className="text-sm font-black text-white">
                    وضع اختيار الأصناف المحجوزة (استلام عربون حجز)
                  </div>
                  <div className="text-[11px] text-teal-100 font-medium">
                    اضغط على أزرار الأصناف في شاشة الكاشير لإضافتها للحجز دون التأثير على سلة البيع الحالية
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="px-3 py-1.5 rounded-xl bg-slate-950/60 border border-teal-400/40 text-xs font-black text-teal-200">
                  {bookingReservedItems.length} صنف • {bookingEstimatedTotal.toFixed(2)} {currencySymbol}
                </span>
                <button
                  type="button"
                  onClick={finishBookingItemPicking}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-md transition-all cursor-pointer"
                >
                  <CheckCircle2 size={15} />
                  <span>تأكيد الأصناف والعودة للعربون ({bookingReservedItems.length})</span>
                </button>
              </div>
            </div>
          )}

          <div
            className="pos-workspace print:hidden"
            data-layout={isPickingBookingItems ? 'pastry_touch' : layoutMode}
          >
            {(layoutMode === 'pastry_touch' || isPickingBookingItems) && (
              <section className="pos-area-catalog" aria-label="كتالوج الأصناف والتصنيفات">
                <PastryTouchCatalog
                  products={catalogProducts}
                  categories={menuCategories}
                  searchQuery={isPickingBookingItems ? bookingCatalogSearch : searchQuery}
                  currencySymbol={currencySymbol}
                  pricingTier={pricingTier}
                  warehouseId={activeWarehouseId}
                  selectedLabelsByProductId={isPickingBookingItems ? bookingSelectedLabels : undefined}
                  onSelectProduct={handleCatalogProductSelect}
                />
              </section>
            )}

            {/* Scanned Items & Cart OR Reserved Items Picker Panel */}
            <section className="pos-area-cart" aria-label={isPickingBookingItems ? 'الأصناف المحجوزة المختارة' : 'سلة المشتريات'}>
              {isPickingBookingItems ? (
                <div className="h-full flex flex-col bg-slate-950/70 p-3 gap-3 overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                    <div className="flex items-center gap-2">
                      <PackagePlus size={18} className="text-teal-400" />
                      <h2 className="text-sm font-black text-white">الأصناف المحجوزة للحجز</h2>
                    </div>
                    <span className="text-xs font-black text-teal-300 bg-teal-950/70 border border-teal-700/60 px-2.5 py-1 rounded-lg">
                      {bookingReservedItems.length} صنف
                    </span>
                  </div>

                  {/* Quick filter for catalog buttons */}
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <Search size={14} className="absolute right-3 top-2.5 text-slate-400" />
                      <input
                        type="text"
                        value={bookingCatalogSearch}
                        onChange={(e) => setBookingCatalogSearch(e.target.value)}
                        placeholder="تصفية أزرار الأصناف بالاسم أو الباركود..."
                        className="w-full pr-8 pl-8 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-bold text-white placeholder:text-slate-500 focus:border-teal-400 outline-none"
                      />
                      {bookingCatalogSearch && (
                        <button
                          type="button"
                          onClick={() => setBookingCatalogSearch('')}
                          className="absolute left-2.5 top-2 text-slate-400 hover:text-white"
                          title="مسح البحث"
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setTouchKeyboardState({
                          isOpen: true,
                          mode: 'booking_catalog_search',
                          title: 'تصفية أزرار الأصناف بالحجز',
                          placeholder: 'اكتب اسم الصنف لتصفية الأزرار...',
                          initialValue: bookingCatalogSearch,
                        })
                      }
                      className="px-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 shrink-0"
                      title="بحث بكيبورد التاتش"
                    >
                      <Keyboard size={15} />
                    </button>
                  </div>

                  {/* Selected reserved items list */}
                  <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar space-y-2 pr-0.5">
                    {bookingReservedItems.length === 0 ? (
                      <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center p-4 border-2 border-dashed border-slate-800 rounded-2xl text-slate-400 gap-2">
                        <PackagePlus size={28} className="text-teal-500/70" />
                        <p className="text-xs font-bold text-slate-300">
                          لم يتم اختيار أصناف محجوزة بعد
                        </p>
                        <p className="text-[11px] text-slate-500">
                          اضغط على أي صنف من أزرار الكاشير لإضافته مباشرة إلى قائمة الحجز
                        </p>
                      </div>
                    ) : (
                      bookingReservedItems.map((it, idx) => {
                        const isWeight = it.weight !== undefined;
                        const lineVal = Number(it.unitPrice || 0) * Number(isWeight ? it.weight : it.quantity);
                        return (
                          <div key={`${it.productId}-${idx}`} className="bg-slate-900 border border-slate-800 rounded-xl p-2.5 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-black text-white truncate">{it.productName}</div>
                                <div className="text-[11px] text-slate-400 font-mono">
                                  {it.unitPrice.toFixed(2)} {currencySymbol} ×{' '}
                                  {isWeight ? `${Number(it.weight).toFixed(3)} كجم` : `${it.quantity} ${it.uomName || 'قطعة'}`}{' '}
                                  = <strong className="text-teal-300">{lineVal.toFixed(2)} {currencySymbol}</strong>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setBookingReservedItems((prev) =>
                                      prev.map((row, rIdx) =>
                                        rIdx !== idx
                                          ? row
                                          : isWeight
                                          ? { ...row, weight: Math.max(0.1, Number(((row.weight || 1) - 0.25).toFixed(3))) }
                                          : { ...row, quantity: Math.max(1, row.quantity - 1) }
                                      )
                                    )
                                  }
                                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                                  title="إنقاص"
                                >
                                  <Minus size={12} />
                                </button>
                                <span className="min-w-[2.5rem] text-center text-xs font-mono font-black text-white">
                                  {isWeight ? Number(it.weight).toFixed(2) : it.quantity}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setBookingReservedItems((prev) =>
                                      prev.map((row, rIdx) =>
                                        rIdx !== idx
                                          ? row
                                          : isWeight
                                          ? { ...row, weight: Number(((row.weight || 1) + 0.25).toFixed(3)) }
                                          : { ...row, quantity: row.quantity + 1 }
                                      )
                                    )
                                  }
                                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                                  title="زيادة"
                                >
                                  <Plus size={12} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setBookingReservedItems((prev) => prev.filter((_, rIdx) => rIdx !== idx))
                                  }
                                  className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-950/60"
                                  title="حذف الصنف"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </div>
                            <input
                              type="text"
                              value={it.note || ''}
                              onChange={(e) =>
                                setBookingReservedItems((prev) =>
                                  prev.map((row, rIdx) => (rIdx === idx ? { ...row, note: e.target.value } : row))
                                )
                              }
                              placeholder="ملاحظة خاصة بالصنف (مثال: كتابة الاسم على التورتة)..."
                              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-teal-500 outline-none"
                            />
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              ) : (
                <RetailPosCartTable
              barcodeInput={barcodeInput}
              setBarcodeInput={setBarcodeInput}
              barcodeInputRef={barcodeInputRef}
              handleBarcodeSubmit={handleBarcodeSubmit}
              searchQuery={searchQuery}
              setSearchQuery={setSearchQuery}
              searchResults={searchResults}
              addToCart={addToCart}
              onSelectSearchResult={handleCatalogProductSelect}
              pricingTier={pricingTier}
              setPricingTier={setPricingTier}
              cart={cart}
              currencySymbol={currencySymbol}
              updateQuantity={updateQuantity}
              onVoidItem={handleVoidCartItem}
              onSplitCartLine={(lineId) => {
                const splitId = splitCartLine(lineId);
                if (splitId) {
                  showToast('تم فصل قطعة واحدة لكتابة ملاحظة خاصة بها', 'info');
                }
              }}
              appliedPromotions={appliedPromotions}
              subtotal={subtotal}
              totalPromoDiscount={totalPromoDiscount}
              totalDiscount={totalDiscount}
              couponDiscount={couponDiscount}
              cashierDiscountPercent={cashierDiscountPercent}
              cashierDiscountAmount={cashierDiscountAmount}
              discountApprovedBy={discountApprovedBy}
              deliveryFee={safeDeliveryFee}
              isTaxEnabled={isTaxEnabled}
              vatRate={vatRate}
              tax={tax}
              total={total}
              onOpenTouchBarcodePad={() => setTouchNumpadState({
                isOpen: true,
                mode: 'barcode',
                title: 'إدخال الباركود / كود الصنف باللمس',
                subtitle: 'اكتب رقم الباركود أو PLU ثم اضغط تأكيد',
                initialValue: barcodeInput,
                allowDecimal: false,
              })}
              onOpenTouchSearchKeyboard={() => setTouchKeyboardState({
                isOpen: true,
                mode: 'product_search',
                title: 'بحث باللمس عن صنف',
                placeholder: 'اكتب اسم التورتة أو الجاتوه أو الصنف...',
                initialValue: searchQuery,
              })}
              onEditItemQuantityTouch={(item) => {
                const isW = item.weight !== undefined;
                setTouchNumpadState({
                  isOpen: true,
                  mode: isW ? 'weight_edit' : 'qty_edit',
                  title: isW ? `تعديل وزن: ${item.product.name}` : `تعديل كمية: ${item.product.name}`,
                  initialValue: String(isW ? item.weight : item.quantity),
                  allowDecimal: isW,
                  unitLabel: isW ? 'كجم' : (item.uomName || 'حبة'),
                  targetCartItem: item,
                });
              }}
              onEditItemNote={(item) => setTouchKeyboardState({
                isOpen: true,
                mode: 'item_note',
                title: `ملاحظة الصنف: ${item.product.name}`,
                placeholder: 'مثال: يكتب على التورتة كل عام وأنتم بخير...',
                initialValue: item.note || '',
                quickPresets: PASTRY_NOTE_PRESETS,
                targetCartItem: item,
              })}
              scaleBarcodeMode={scaleBarcodeMode}
              onChangeScaleBarcodeMode={handleChangeScaleBarcodeMode}
            />
              )}
          </section>

          {/* Payment & Quick Keys OR Booking Picker Summary */}
          <section className="pos-area-payment" aria-label={isPickingBookingItems ? 'تأكيد أصناف الحجز' : 'لوحة الدفع'}>
            {isPickingBookingItems ? (
              <div className="h-full bg-slate-950/80 p-4 flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="p-3.5 rounded-2xl bg-teal-950/60 border border-teal-700/60 space-y-1.5">
                    <div className="text-xs font-black text-teal-300">اختيار أصناف الحجز من الكاشير</div>
                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      اضغط على أزرار الأصناف في الكتالوج لإضافتها إلى استلام العربون. يمكنك تعديل الكميات والأوزان والملاحظات ثم الضغط على زر العودة لإكمال بيانات العربون.
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span>عدد الأصناف المختارة:</span>
                      <strong className="text-white font-mono text-sm">{bookingReservedItems.length}</strong>
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-400 border-t border-slate-800 pt-2">
                      <span>الإجمالي التقديري للأصناف:</span>
                      <strong className="text-amber-400 font-mono text-base">
                        {bookingEstimatedTotal.toFixed(2)} {currencySymbol}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={finishBookingItemPicking}
                    className="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-400 hover:to-emerald-400 text-slate-950 font-black text-sm shadow-lg flex items-center justify-center gap-2 transition-all cursor-pointer"
                  >
                    <CheckCircle2 size={18} />
                    <span>اعتماد الأصناف والعودة للعربون</span>
                  </button>
                  {bookingReservedItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setBookingReservedItems([])}
                      className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-rose-300 font-bold text-xs transition-all cursor-pointer"
                    >
                      مسح كل الأصناف المختارة
                    </button>
                  )}
                </div>
              </div>
            ) : (
            <RetailPosPaymentPanel
              selectedCustomer={selectedCustomer}
              setSelectedCustomer={setSelectedCustomer}
              customerSearch={customerSearch}
              setCustomerSearch={setCustomerSearch}
              customerResults={customerResults}
              setCustomerResults={setCustomerResults}
              onOpenSplitPayment={() => setIsSplitPaymentOpen(true)}
              appliedCoupon={appliedCoupon}
              couponDiscount={couponDiscount}
              couponInput={couponInput}
              setCouponInput={setCouponInput}
              onApplyCoupon={handleApplyCoupon}
              onRemoveCoupon={handleRemoveCoupon}
              cashierDiscountPercent={cashierDiscountPercent}
              cashierDiscountAmount={cashierDiscountAmount}
              discountApprovedBy={discountApprovedBy}
              onSelectCashierDiscount={(pct) => {
                if (pct <= 0) {
                  setCashierDiscountPercent(0);
                  setDiscountApprovedBy(null);
                  return;
                }
                // فتح نافذة تحديد المسؤول عن الخصم (مع أو بدون طلب كارت/رمز المشرف حسب REQUIRE_SUPERVISOR_FOR_DISCOUNT)
                setPendingDiscountPercent(pct);
              }}
              onClearCashierDiscount={() => {
                setCashierDiscountPercent(0);
                setDiscountApprovedBy(null);
              }}
              onPickerModalOpenChange={setIsPaymentPickerModalOpen}
              deliveryFee={safeDeliveryFee}
              onSelectDeliveryFee={(fee) => setDeliveryFee(fee)}
              cart={cart}
              currencySymbol={currencySymbol}
              paymentMethod={paymentMethod}
              setPaymentMethod={setPaymentMethod}
              amountPaid={amountPaid}
              setAmountPaid={setAmountPaid}
              total={total}
              isPrinting={isPrinting}
              onPayment={() => handlePayment()}
              onHoldOrder={handleHoldOrder}
              onClearCart={() => {
                if (cart.length > 0) {
                  setConfirmModalState({
                    isOpen: true,
                    title: 'إفراغ السلة',
                    message: 'هل أنت متأكد من رغبتك في إفراغ سلة التسوق؟',
                    onConfirm: () => {
                      clearCartSessionState();
                      setConfirmModalState(prev => ({ ...prev, isOpen: false }));
                    }
                  });
                }
              }}
              hasLastReceipt={Boolean(receiptOrder)}
              onReprintLastReceipt={() => { void triggerReceiptPrint(); }}
              onOpenTouchCustomerKeyboard={() => setTouchKeyboardState({
                isOpen: true,
                mode: 'customer_search',
                title: 'بحث عن العميل بالاسم أو الهاتف',
                placeholder: 'اكتب اسم العميل أو رقم الموبايل...',
                initialValue: customerSearch,
              })}
              onOpenTouchCouponKeyboard={() => setTouchKeyboardState({
                isOpen: true,
                mode: 'coupon',
                title: 'إدخال كود الخصم / الكوبون',
                placeholder: 'أدخل كود الكوبون...',
                initialValue: couponInput,
              })}
              onOpenTouchCashPad={() => setTouchNumpadState({
                isOpen: true,
                mode: 'cash_paid',
                title: 'إدخال المبلغ المستلم من العميل',
                subtitle: `الإجمالي المطلوب: ${total.toFixed(2)} ${currencySymbol}`,
                initialValue: amountPaid > 0 ? String(amountPaid) : '',
                allowDecimal: true,
                unitLabel: currencySymbol,
              })}
              loyaltyPointValue={loyaltyConfig.pointRedemptionValue}
              loyaltyEnabled={loyaltyConfig.isEnabled}
              onQuickCreateCustomer={handleQuickCreateCustomer}
            />
            )}
          </section>

        </div>
        </>
      )}

      {/* ⏸️ Held / Parked Orders Modal */}
      <HeldOrdersModal
        isOpen={isHeldModalOpen}
        onClose={() => setIsHeldModalOpen(false)}
        heldOrders={heldOrders}
        onResumeOrder={handleResumeOrder}
        onDeleteHeld={handleDeleteHeld}
        currencySymbol={currencySymbol}
      />

      {/* 🏁 Close Shift Modal */}
      <RetailPosShiftCloseModal
        isOpen={isCloseModalOpen}
        shiftSummary={shiftSummary}
        currencySymbol={currencySymbol}
        actualCash={actualCash}
        setActualCash={setActualCash}
        closingNotes={closingNotes}
        setClosingNotes={setClosingNotes}
        isClosingShift={isClosingShift}
        onClose={() => setIsCloseModalOpen(false)}
        onConfirmCloseShift={handleConfirmCloseShift}
      />

      {/* 🖨️ Printable Receipt Area */}
      <RetailPosPrintReceipt
        receiptOrder={receiptOrder}
        printAreaRef={printAreaRef}
        organization={organization}
        currentUser={currentUser}
        selectedTerminal={selectedTerminal}
        currencySymbol={currencySymbol}
        vatRate={vatRate}
      />

      {/* Injecting CSS styles for silent/receipt print layout */}
      <style>{`
        @page {
          size: 80mm 297mm;
          margin: 0;
        }
        @media print {
          html, body {
            width: 100% !important;
            max-width: none !important;
            height: auto !important;
            min-height: 0 !important;
            overflow: visible !important;
            background: #ffffff !important;
            color: #000000 !important;
            margin: 0 !important;
            padding: 0 !important;
            direction: ltr !important;
          }
          body > *:not(#root) {
            display: none !important;
          }
          .pos-shell {
            display: block !important;
            width: 100% !important;
            max-width: none !important;
            min-height: 0 !important;
            height: auto !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            color: #000000 !important;
            border: 0 !important;
            box-shadow: none !important;
            direction: ltr !important;
          }
          .pos-shell > *:not(.retail-pos-receipt-host) {
            display: none !important;
          }
          .retail-pos-receipt-host {
            display: block !important;
            width: 72mm !important;
            max-width: 72mm !important;
            margin: 0 !important;
            margin-left: 0 !important;
            margin-right: auto !important;
            padding: 0 !important;
            background: #ffffff !important;
            color: #000000 !important;
            direction: rtl !important;
          }
          .print-area {
            position: static !important;
            width: 100% !important;
            max-width: 70mm !important;
            margin: 0 auto !important;
            padding: 1.5mm 2mm !important;
            box-sizing: border-box !important;
            background: #ffffff !important;
            color: #000000 !important;
            border: 0 !important;
            box-shadow: none !important;
          }
          .print-area tr {
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .print-area svg {
            max-width: 100% !important;
            height: auto !important;
          }
        }
      `}</style>

      {/* ⌨️ Keyboard Shortcuts Info Bar */}
      {activeShift && (
        <RetailPosShortcutsFooter
          heldOrdersCount={heldOrders.length}
        />
      )}

      {/* 🛡️ Supervisor PIN Modal */}
      <SupervisorPinModal
        isOpen={supervisorModalState.isOpen}
        onClose={() => setSupervisorModalState(prev => ({ ...prev, isOpen: false }))}
        onSuccess={supervisorModalState.onSuccess}
        actionTitle={supervisorModalState.actionTitle}
        actionDescription={supervisorModalState.actionDescription}
        expectedPin={configuredSupervisorPin}
        showPrintButton={canPrintSupervisorBadge}
        orgName={organization?.name || (isBakeryContext ? 'TriPro Bakery' : 'TriPro Hypermarket')}
      />

      {/* 💵 Cash Drop Modal */}
      <CashDropModal
        isOpen={isCashDropOpen}
        isPosPickingMode={isPickingBookingItems}
        onStartPosPicking={() => setIsPickingBookingItems(true)}
        reservedItems={bookingReservedItems}
        onReservedItemsChange={setBookingReservedItems}
        onClose={() => {
          setIsCashDropOpen(false);
          setIsPickingBookingItems(false);
          setBookingReservedItems([]);
          setBookingCatalogSearch('');
          setCashDropPrefillBooking(null);
        }}
        organizationId={effectiveOrgId || currentSelectedOrgId || currentUser?.organization_id}
        prefillBooking={cashDropPrefillBooking}
        catalogProducts={catalogProducts}
        categories={menuCategories}
        pricingTier={pricingTier}
        warehouseId={activeWarehouseId}
        currencySymbol={currencySymbol}
        onConfirm={async (amt, reason, receiver, payoutType, expenseAccountId, targetAccountId, depositDetails, meta) => {
          const isDeposit = payoutType === 'ADVANCE_DEPOSIT_IN';
          const isRefund = payoutType === 'REFUND_DEPOSIT_OUT';
          const isCustody = payoutType === 'CUSTODIAN';
          const paymentMethod = depositDetails?.paymentMethod || 'CASH';
          const isCashFlow = (!isDeposit && !isRefund) || paymentMethod === 'CASH';

          // Map payoutType to unified pos_drawer_transactions type & persist via RPC
          let drawerType = 'SAFE_DROP';
          if (payoutType === 'EXPENSE') drawerType = 'PAID_OUT_EXPENSE';
          else if (payoutType === 'PAID_IN') drawerType = 'PAID_IN';
          else if (payoutType === 'ADVANCE_DEPOSIT_IN') {
            if (paymentMethod === 'WALLET') drawerType = 'ADVANCE_DEPOSIT_WALLET';
            else if (paymentMethod === 'INSTAPAY') drawerType = 'ADVANCE_DEPOSIT_INSTAPAY';
            else if (paymentMethod === 'CARD') drawerType = 'ADVANCE_DEPOSIT_CARD';
            else drawerType = 'ADVANCE_DEPOSIT_IN';
          } else if (payoutType === 'REFUND_DEPOSIT_OUT') {
            if (paymentMethod === 'WALLET') drawerType = 'REFUND_DEPOSIT_WALLET';
            else if (paymentMethod === 'INSTAPAY') drawerType = 'REFUND_DEPOSIT_INSTAPAY';
            else drawerType = 'REFUND_DEPOSIT_CASH';
          } else if (isCustody) {
            drawerType = 'CUSTODIAN_ADVANCE';
          } else if (payoutType === 'VAULT_TRANSFER') {
            drawerType = 'SAFE_DROP';
          }

          // أضف للحركات النقدية المحلية فقط إذا كانت الحركة تمس نقدية الدرج الورقية
          if (isCashFlow) {
            const newDrop = {
              type: drawerType,
              amount: amt,
              reason: isRefund ? `رد عربون حجز: ${reason || ''}` : (isDeposit ? `عربون حجز: ${reason || ''}` : reason),
              receiverName: receiver,
              time: new Date().toLocaleTimeString('ar-EG')
            };
            setCashDrops(prev => {
              const updated = [newDrop, ...prev];
              if (activeShift?.id) {
                secureStorage.setItem(`tripro_cash_drops_${activeShift.id}`, updated);
              }
              return updated;
            });
          }

          let recordedViaRpc = false;
          let createdTransId: string | null = null;
          try {
            if (activeShift?.id && isValidUUID(activeShift.id)) {
              const resolvedAccountId = payoutType === 'EXPENSE' ? expenseAccountId : targetAccountId;
              const cleanAccountId = (resolvedAccountId && typeof resolvedAccountId === 'string' && resolvedAccountId.trim() !== '') ? resolvedAccountId.trim() : null;
              const cleanCustomerPhone = (depositDetails?.customerPhone && depositDetails.customerPhone.trim() !== '') ? depositDetails.customerPhone.trim() : null;
              const cleanDeliveryDate = (depositDetails?.deliveryDate && depositDetails.deliveryDate.trim() !== '') ? depositDetails.deliveryDate.trim() : null;
              const cleanBookingNotes = (depositDetails?.bookingNotes && depositDetails.bookingNotes.trim() !== '') ? depositDetails.bookingNotes.trim() : null;
              const cleanReservedItems = Array.isArray(depositDetails?.reservedItems) && depositDetails.reservedItems.length > 0
                ? depositDetails.reservedItems
                : null;
              const cleanBookingDeliveryFee = Number(depositDetails?.deliveryFee || 0);

              const baseDrawerParams = {
                p_shift_id: activeShift.id,
                p_transaction_type: drawerType,
                p_type: drawerType,
                p_amount: amt,
                p_reason: reason || payoutType,
                p_account_id: cleanAccountId,
                p_custodian_name: (isCustody || isDeposit || isRefund) ? (receiver || null) : null,
                p_org_id: effectiveOrgId || currentSelectedOrgId || currentUser?.organization_id,
                p_payment_method: paymentMethod,
                p_customer_phone: cleanCustomerPhone,
                p_delivery_date: cleanDeliveryDate,
                p_booking_notes: cleanBookingNotes
              };

              let drawerRes = await supabase.rpc('record_pos_drawer_transaction', {
                ...baseDrawerParams,
                p_reserved_items: cleanReservedItems,
                ...(cleanBookingDeliveryFee > 0 ? { p_delivery_fee: cleanBookingDeliveryFee } : {}),
              });

              if (
                drawerRes.error &&
                (drawerRes.error.code === 'PGRST202' ||
                  drawerRes.error.code === '42883' ||
                  String(drawerRes.error.message || '').includes('function') ||
                  String(drawerRes.error.message || '').includes('candidate'))
              ) {
                drawerRes = await supabase.rpc('record_pos_drawer_transaction', {
                  ...baseDrawerParams,
                  p_reserved_items: cleanReservedItems,
                });
                if (
                  drawerRes.error &&
                  (drawerRes.error.code === 'PGRST202' ||
                    drawerRes.error.code === '42883' ||
                    String(drawerRes.error.message || '').includes('function') ||
                    String(drawerRes.error.message || '').includes('candidate'))
                ) {
                  drawerRes = await supabase.rpc('record_pos_drawer_transaction', baseDrawerParams);
                }
              }

              const { data: drawerData, error: drawerErr } = drawerRes;
              if (drawerErr) {
                logger.warn('Error recording drawer transaction via RPC:', drawerErr);
              } else {
                recordedViaRpc = true;
                createdTransId = typeof drawerData === 'string' ? drawerData : null;
              }
            }
          } catch (drawerErr) {
            logger.warn('Error recording drawer transaction via RPC:', drawerErr);
          }

          // Fallback ONLY when RPC was unavailable, and ONLY for cash drawer flows
          if (!recordedViaRpc && isCashFlow) {
            try {
              const resolvedAccountId = payoutType === 'EXPENSE' ? expenseAccountId : targetAccountId;
              const cleanAccountId = (resolvedAccountId && typeof resolvedAccountId === 'string' && resolvedAccountId.trim() !== '') ? resolvedAccountId.trim() : null;

              const { error: dropErr } = await supabase.from('pos_petty_cash_payouts').insert({
                organization_id: effectiveOrgId || currentSelectedOrgId || currentUser?.organization_id,
                public_shift_id: (activeShift?.id && isValidUUID(activeShift.id)) ? activeShift.id : null,
                cashier_id: currentUser?.id,
                amount: amt,
                payout_type: (payoutType === 'PAID_IN' || isDeposit) ? 'PAID_IN' : (payoutType === 'EXPENSE' ? 'EXPENSE' : 'SAFE_DROP'),
                reason: reason || payoutType,
                expense_account_id: payoutType === 'EXPENSE' ? cleanAccountId : null,
                target_account_id: payoutType !== 'EXPENSE' ? cleanAccountId : null,
                custodian_name: (isCustody || isDeposit || isRefund) ? (receiver || null) : null,
              });
              if (dropErr) {
                logger.warn('Could not persist cash drop to pos_petty_cash_payouts:', dropErr);
              }
            } catch (dropErr) {
              logger.warn('Could not persist cash drop to pos_petty_cash_payouts:', dropErr);
            }
          }

          // تحديث حالة الحجز المرتبط عند رد العربون الملغي
          if (isRefund && meta?.relatedBookingId) {
            await updatePosBookingStatus({
              transactionId: meta.relatedBookingId,
              status: 'CANCELLED',
              fulfilledShiftId: activeShift?.id || null,
            });
          }

          // إظهار إيصال استلام العهدة الرسمي للتوقيع والطباعة فوراً
          if (isCustody) {
            const refCode = createdTransId
              ? `CUST-${createdTransId.slice(0, 8).toUpperCase()}`
              : `CUST-${Date.now().toString().slice(-6)}`;
            setCustodyReceiptState({
              isOpen: true,
              receipt: {
                referenceNumber: refCode,
                createdAt: new Date().toISOString(),
                orgName: organization?.name || 'TriPro POS',
                terminalName: selectedTerminal?.name || 'جهاز كاشير',
                cashierName: cashierDisplayName,
                receiverName: receiver,
                accountLabel: meta?.accountLabel || 'حساب العهد (1224)',
                amount: amt,
                reason: reason || 'سحب عهدة نقدية من الدرج',
                currencySymbol,
              },
            });
          }

          if (activeShift) {
            refreshShiftFinancials(activeShift);
          }
        }}
        currentDrawerTotal={shiftFinancials.drawerCash}
        cashierName={cashierDisplayName}
        orgName={organization?.name || 'TriPro Confectionery & Hypermarket'}
      />

      {/* 📅 Cashier Bookings Report Modal (المنفذة والغير منفذة) */}
      <PosBookingsReportModal
        isOpen={isBookingsModalOpen}
        onClose={() => setIsBookingsModalOpen(false)}
        orgId={effectiveOrgId || currentSelectedOrgId || currentUser?.organization_id || ''}
        orgName={organization?.name || 'TriPro POS'}
        currencySymbol={currencySymbol}
        onFulfillInCart={async (booking) => {
          setIsBookingsModalOpen(false);
          setActivePrefillBooking(booking);

          // ربط العميل صاحب الحجز تلقائياً بالفاتورة لاحتساب واستبدال نقاط الولاء عند الاستلام
          if (booking.customerId || booking.customerPhone || booking.customerName) {
            try {
              const targetOrgId = effectiveOrgId || currentSelectedOrgId || currentUser?.organization_id;
              let matchedCustomer: Record<string, any> | null = null;
              if (booking.customerId) {
                const { data } = await supabase
                  .from('customers')
                  .select('id, name, phone, pricing_tier, loyalty_points, loyalty_tier, total_loyalty_earned')
                  .eq('id', booking.customerId)
                  .maybeSingle();
                if (data) matchedCustomer = data;
              } else if (targetOrgId && booking.customerPhone) {
                const cleanPhone = booking.customerPhone.trim();
                const { data } = await supabase
                  .from('customers')
                  .select('id, name, phone, pricing_tier, loyalty_points, loyalty_tier, total_loyalty_earned')
                  .eq('organization_id', targetOrgId)
                  .is('deleted_at', null)
                  .eq('phone', cleanPhone)
                  .limit(1)
                  .maybeSingle();
                if (data) matchedCustomer = data;
              }
              if (matchedCustomer) {
                setSelectedCustomer(matchedCustomer);
              }
            } catch {
              // ignore customer prefill lookup error
            }
          }

          const bookingDelivery = Number(booking.deliveryFee || 0);
          if (bookingDelivery > 0) {
            setDeliveryFee(bookingDelivery);
          }

          const bookingItems = booking.reservedItems || [];
          if (bookingItems.length > 0) {
            const allDbProducts = catalogProducts.length > 0
              ? catalogProducts
              : await db.products.toArray().catch(() => []);
            const prodMap = new Map<string, CachedProduct>();
            for (const p of (allDbProducts || []) as CachedProduct[]) {
              if (p?.id) prodMap.set(p.id, p);
            }

            for (const ri of bookingItems) {
              const matched = ri.productId ? prodMap.get(ri.productId) : undefined;
              const productObj: CachedProduct = matched || ({
                id: ri.productId,
                name: ri.productName,
                sales_price: ri.unitPrice,
                cost: 0,
                stock: 0,
                unit: ri.uomName || 'قطعة',
                is_scale_item: ri.weight !== undefined,
              } as CachedProduct);

              addToCart(
                productObj,
                ri.weight,
                ri.weight !== undefined ? 1 : ri.quantity,
                ri.uomName,
                matched ? undefined : ri.unitPrice,
                ri.uomId,
                {
                  note: ri.note,
                  separateLine: Boolean(ri.note),
                  skipAgeConfirm: true,
                }
              );
            }

            setIsSplitPaymentOpen(true);
            showToast(
              `تم تنزيل ${bookingItems.length} صنف من حجز (${booking.customerName})${bookingDelivery > 0 ? ` + دليفري ${bookingDelivery.toFixed(2)} ${currencySymbol}` : ''} وخصم العربون (${booking.amount.toFixed(2)} ${currencySymbol})`,
              'success'
            );
            return;
          }

          if (cart.length > 0) {
            setIsSplitPaymentOpen(true);
          } else {
            showToast(
              `تم اختيار حجز (${booking.customerName} — ${booking.amount.toFixed(2)} ${currencySymbol}). أضف أصناف الفاتورة ثم اضغط الدفع المتعدد (F10) لاستهلاك العربون.`,
              'info'
            );
          }
        }}
        onRefundBooking={(booking) => {
          setIsBookingsModalOpen(false);
          setIsPickingBookingItems(false);
          setBookingReservedItems([]);
          setBookingCatalogSearch('');
          setCashDropPrefillBooking(booking);
          setIsCashDropOpen(true);
        }}
      />

      {/* ✍️ Signed Custody Withdrawal Receipt Modal */}
      <CustodyReceiptModal
        isOpen={custodyReceiptState.isOpen}
        receipt={custodyReceiptState.receipt}
        onClose={() => setCustodyReceiptState({ isOpen: false, receipt: null })}
      />


      {/* 🔄 POS Returns Modal */}
      <PosReturnModal
        isOpen={isReturnModalOpen}
        onClose={() => setIsReturnModalOpen(false)}
        shiftId={activeShift?.id}
        warehouseId={activeWarehouseId || undefined}
        onSuccess={(returnSummary) => {
          const returnItems = Array.isArray(returnSummary.items)
            ? (returnSummary.items as Array<{ product_id?: string; return_qty?: number }>)
                .filter((it) => it?.product_id && Number(it.return_qty) > 0)
                .map((it) => ({
                  productId: String(it.product_id),
                  quantityDelta: Number(it.return_qty),
                }))
            : [];
          if (returnItems.length > 0 && typeof offlineService.adjustLocalProductStock === 'function') {
            void Promise.resolve(offlineService.adjustLocalProductStock(returnItems, activeWarehouseId))
              .then(() => loadCatalogProducts())
              .catch(() => undefined);
          }
          showToast(`تم تسجيل المرتجع (${returnSummary.returnNumber}) بمبلغ ${returnSummary.totalRefund.toFixed(2)} ${currencySymbol} بنجاح`, 'success');
          if (activeShift) {
            refreshShiftFinancials(activeShift);
          }
        }}
        orgId={currentSelectedOrgId || currentUser?.organization_id || organization?.id || ''}
        cashierId={currentUser?.id || ''}
        cashierName={cashierDisplayName}
      />

      {/* 🪪 Supervisor Badge Print Modal */}
      <SupervisorBadgePrintModal
        isOpen={isBadgePrintOpen && canPrintSupervisorBadge}
        onClose={() => setIsBadgePrintOpen(false)}
        orgName={organization?.name || 'TriPro Hypermarket'}
        supervisorName={cashierDisplayName}
        supervisorPin={configuredSupervisorPin}
      />

      {/* 🔄 Split Payment Modal (تعدد طرق الدفع) */}
      <SplitPaymentModal
        isOpen={isSplitPaymentOpen}
        onClose={() => setIsSplitPaymentOpen(false)}
        totalAmount={total}
        selectedCustomer={selectedCustomer}
        currencySymbol={currencySymbol}
        couponDiscount={couponDiscount}
        couponCode={appliedCoupon?.code}
        orgId={effectiveOrgId || currentSelectedOrgId || currentUser?.organization_id || ''}
        prefillBooking={activePrefillBooking}
        loyaltyPointValue={loyaltyConfig.pointRedemptionValue}
        minPointsToRedeem={loyaltyConfig.minPointsToRedeem}
        onSelectBookingDeliveryFee={(fee) => {
          if (fee > 0) setDeliveryFee(fee);
        }}
        onConfirm={(details) => {
          setSplitPaymentData(details);
          handlePayment(details);
        }}
      />

      {/* ⚖️ Electronic Scale Modal */}
      <ScaleConnectModal
        isOpen={isScaleModalOpen}
        onClose={() => setIsScaleModalOpen(false)}
        barcodeMode={scaleBarcodeMode}
        onBarcodeModeChange={setScaleBarcodeModeState}
      />

      {/* 🔢 Touch Numpad Modal (Weight / Quantity / Cash / Barcode) */}
      <TouchNumpadModal
        isOpen={touchNumpadState.isOpen}
        title={touchNumpadState.title}
        subtitle={touchNumpadState.subtitle}
        initialValue={touchNumpadState.initialValue}
        allowDecimal={touchNumpadState.allowDecimal}
        maxDecimalPlaces={
          touchNumpadState.mode === 'weight_add' || touchNumpadState.mode === 'weight_edit' || touchNumpadState.mode === 'booking_weight_add'
            ? 3
            : touchNumpadState.mode === 'cash_paid'
            ? 2
            : 0
        }
        minValue={
          touchNumpadState.mode === 'weight_add' || touchNumpadState.mode === 'weight_edit' || touchNumpadState.mode === 'booking_weight_add'
            ? 0.001
            : touchNumpadState.mode === 'qty_edit'
            ? 1
            : 0
        }
        unitLabel={touchNumpadState.unitLabel}
        presets={touchNumpadState.mode === 'weight_add' || touchNumpadState.mode === 'weight_edit' || touchNumpadState.mode === 'booking_weight_add' ? PASTRY_WEIGHT_PRESETS : undefined}
        liveScaleReading={touchNumpadState.mode === 'weight_add' || touchNumpadState.mode === 'weight_edit' || touchNumpadState.mode === 'booking_weight_add' ? scaleReading : undefined}
        onClose={() => setTouchNumpadState(prev => ({ ...prev, isOpen: false }))}
        onConfirm={(val) => {
          const num = Number(val);
          if (touchNumpadState.mode === 'barcode') {
            setTouchNumpadState(prev => ({ ...prev, isOpen: false }));
            void processBarcodeCode(val);
            return;
          }
          if (touchNumpadState.mode === 'cash_paid' && !isNaN(num) && num >= 0) {
            setAmountPaid(num);
          } else if (touchNumpadState.mode === 'booking_weight_add' && touchNumpadState.targetProduct && !isNaN(num) && num > 0) {
            playBeep();
            addProductToBookingItems(touchNumpadState.targetProduct, num);
            showToast(`تمت إضافة "${touchNumpadState.targetProduct.name}" (${num.toFixed(3)} كجم) للأصناف المحجوزة`, 'success');
          } else if (touchNumpadState.mode === 'weight_add' && touchNumpadState.targetProduct && !isNaN(num) && num > 0) {
            playBeep();
            addToCart(touchNumpadState.targetProduct, num, 1, 'كجم', undefined, undefined, { skipAgeConfirm: true });
          } else if (touchNumpadState.mode === 'weight_edit' && touchNumpadState.targetCartItem && !isNaN(num) && num > 0) {
            setItemWeight(
              touchNumpadState.targetCartItem.product.id,
              num,
              touchNumpadState.targetCartItem.uomId,
              touchNumpadState.targetCartItem.lineId
            );
          } else if (touchNumpadState.mode === 'qty_edit' && touchNumpadState.targetCartItem && !isNaN(num) && num >= 1) {
            setItemQuantity(
              touchNumpadState.targetCartItem.product.id,
              num,
              touchNumpadState.targetCartItem.uomId,
              touchNumpadState.targetCartItem.lineId
            );
          }
          setTouchNumpadState(prev => ({ ...prev, isOpen: false }));
        }}
      />

      {/* ⌨️ Touch Keyboard Modal (Arabic / English + Notes) */}
      <TouchKeyboardModal
        isOpen={touchKeyboardState.isOpen}
        title={touchKeyboardState.title}
        placeholder={touchKeyboardState.placeholder}
        initialValue={touchKeyboardState.initialValue}
        quickPresets={touchKeyboardState.quickPresets}
        onClose={() => setTouchKeyboardState(prev => ({ ...prev, isOpen: false }))}
        onConfirm={(val) => {
          if (touchKeyboardState.mode === 'product_search') {
            setSearchQuery(val);
          } else if (touchKeyboardState.mode === 'booking_catalog_search') {
            setBookingCatalogSearch(val);
          } else if (touchKeyboardState.mode === 'customer_search') {
            setCustomerSearch(val);
          } else if (touchKeyboardState.mode === 'coupon') {
            setCouponInput(val.toUpperCase());
          } else if (touchKeyboardState.mode === 'item_note' && touchKeyboardState.targetCartItem) {
            updateItemNote(
              touchKeyboardState.targetCartItem.product.id,
              val,
              touchKeyboardState.targetCartItem.uomId,
              touchKeyboardState.targetCartItem.lineId
            );
          }
          setTouchKeyboardState(prev => ({ ...prev, isOpen: false }));
        }}
      />

      {/* 💯 Discount Approver Modal */}
      <DiscountApproverModal
        isOpen={pendingDiscountPercent !== null}
        percent={pendingDiscountPercent || 0}
        discountAmount={pendingDiscountPercent ? roundMoney((subtotal * pendingDiscountPercent) / 100) : 0}
        currencySymbol={currencySymbol}
        orgId={effectiveOrgId || currentSelectedOrgId || currentUser?.organization_id}
        currentUserName={cashierDisplayName}
        initialApprover={discountApprovedBy}
        configuredSupervisorPin={configuredSupervisorPin}
        requirePin={REQUIRE_SUPERVISOR_FOR_DISCOUNT}
        onClose={() => setPendingDiscountPercent(null)}
        onConfirm={(approvedBy) => {
          if (pendingDiscountPercent !== null) {
            setCashierDiscountPercent(pendingDiscountPercent);
            setDiscountApprovedBy(approvedBy);
            showToast(`تم اعتماد خصم ${pendingDiscountPercent}% بواسطة: ${approvedBy}`, 'success');
          }
          setPendingDiscountPercent(null);
        }}
      />

      {/* 🔔 Non-blocking In-App Confirm Dialog */}
      {confirmModalState.isOpen && (
        <div className="fixed inset-0 z-[120] bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4 print:hidden" dir="rtl">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <h3 className="text-base font-black text-white">{confirmModalState.title}</h3>
            <p className="text-sm text-slate-300 leading-relaxed">{confirmModalState.message}</p>
            <div className="flex gap-2 justify-end pt-2">
              <button
                type="button"
                onClick={() => setConfirmModalState(prev => ({ ...prev, isOpen: false }))}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={confirmModalState.onConfirm}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black"
              >
                تأكيد
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
