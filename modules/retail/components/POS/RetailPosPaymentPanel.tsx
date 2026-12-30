import React, { useEffect, useState } from 'react';
import { User, UserPlus, Gift, Ticket, Coins, Printer, Pause, Loader2, CalendarCheck, Keyboard, Calculator, Percent, Truck, X, ChevronLeft } from 'lucide-react';
import { PosCartItem } from '../../hooks/usePosCart';
import { RetailCoupon } from '../../services/couponService';
import './retailPosLayout.css';

export const CASHIER_DISCOUNT_PERCENTAGES = [5, 10, 15, 20, 25, 30, 35, 40, 50, 100] as const;
export const DELIVERY_FEE_OPTIONS = [
  20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 100, 120, 150, 200,
] as const;

type PosPickerModalType = 'discount' | 'delivery' | null;

interface PosChoiceModalProps {
  isOpen: boolean;
  ariaLabel: string;
  title: string;
  icon: React.ReactNode;
  headerGradientClass: string;
  maxWidthClass?: string;
  closeButtonAriaLabel: string;
  onClose: () => void;
  children: React.ReactNode;
}

const PosChoiceModal: React.FC<PosChoiceModalProps> = ({
  isOpen,
  ariaLabel,
  title,
  icon,
  headerGradientClass,
  maxWidthClass = 'max-w-xs sm:max-w-sm',
  closeButtonAriaLabel,
  onClose,
  children,
}) => {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onClick={onClose}
      className="fixed inset-0 z-[110] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
      dir="rtl"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full ${maxWidthClass} overflow-hidden flex flex-col max-h-[90dvh] animate-in fade-in zoom-in duration-150`}
      >
        <div className={`${headerGradientClass} text-white px-4 py-3 flex items-center justify-between shrink-0`}>
          <div className="flex items-center gap-2 font-black text-sm sm:text-base">
            {icon}
            <span>{title}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeButtonAriaLabel}
            className="p-1 rounded-lg hover:bg-white/15 text-white/85 hover:text-white transition"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-4 flex flex-col gap-2.5 overflow-y-auto">
          {children}
          <button
            type="button"
            onClick={onClose}
            className="w-full py-2.5 px-4 rounded-xl text-sm font-black border border-rose-800/70 bg-rose-950/50 hover:bg-rose-900/70 text-rose-200 transition-all flex flex-col items-center justify-center gap-0.5 mt-0.5"
          >
            <X size={20} className="text-sky-400 stroke-[3]" />
            <span>إلغاء</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export interface RetailPosPaymentPanelProps {
  selectedCustomer: Record<string, any> | null;
  setSelectedCustomer: (cust: Record<string, any> | null) => void;
  customerSearch: string;
  setCustomerSearch: (val: string) => void;
  customerResults: any[];
  setCustomerResults: (results: any[]) => void;
  onOpenSplitPayment: () => void;
  appliedCoupon: RetailCoupon | null;
  couponDiscount: number;
  couponInput: string;
  setCouponInput: (val: string) => void;
  onApplyCoupon: () => void;
  onRemoveCoupon: () => void;
  cashierDiscountPercent?: number;
  cashierDiscountAmount?: number;
  discountApprovedBy?: string | null;
  onSelectCashierDiscount?: (percent: number) => void;
  onClearCashierDiscount?: () => void;
  onPickerModalOpenChange?: (isOpen: boolean) => void;
  deliveryFee?: number;
  onSelectDeliveryFee?: (fee: number) => void;
  cart: PosCartItem[];
  currencySymbol: string;
  paymentMethod: 'CASH' | 'CARD';
  setPaymentMethod: (method: 'CASH' | 'CARD') => void;
  amountPaid: number;
  setAmountPaid: React.Dispatch<React.SetStateAction<number>>;
  total: number;
  isPrinting: boolean;
  onPayment: () => void;
  onHoldOrder: () => void;
  onClearCart: () => void;
  hasLastReceipt?: boolean;
  onReprintLastReceipt?: () => void;
  onOpenTouchCustomerKeyboard?: () => void;
  onOpenTouchCouponKeyboard?: () => void;
  onOpenTouchCashPad?: () => void;
  loyaltyPointValue?: number;
  loyaltyEnabled?: boolean;
  onQuickCreateCustomer?: (name: string, phone: string) => Promise<void>;
}

export const RetailPosPaymentPanel: React.FC<RetailPosPaymentPanelProps> = ({
  selectedCustomer,
  setSelectedCustomer,
  customerSearch,
  setCustomerSearch,
  customerResults,
  setCustomerResults,
  onOpenSplitPayment,
  appliedCoupon,
  couponDiscount,
  couponInput,
  setCouponInput,
  onApplyCoupon,
  onRemoveCoupon,
  cashierDiscountPercent = 0,
  cashierDiscountAmount = 0,
  discountApprovedBy = null,
  onSelectCashierDiscount,
  onClearCashierDiscount,
  onPickerModalOpenChange,
  deliveryFee = 0,
  onSelectDeliveryFee,
  cart,
  currencySymbol,
  paymentMethod,
  setPaymentMethod,
  amountPaid,
  setAmountPaid,
  total,
  isPrinting,
  onPayment,
  onHoldOrder,
  onClearCart,
  hasLastReceipt,
  onReprintLastReceipt,
  onOpenTouchCustomerKeyboard,
  onOpenTouchCouponKeyboard,
  onOpenTouchCashPad,
  loyaltyPointValue = 0.10,
  loyaltyEnabled = true,
  onQuickCreateCustomer,
}) => {
  const [activePickerModal, setActivePickerModal] = useState<PosPickerModalType>(null);
  const [showQuickAddCustomer, setShowQuickAddCustomer] = useState(false);
  const [quickCustName, setQuickCustName] = useState('');
  const [quickCustPhone, setQuickCustPhone] = useState('');
  const [isCreatingCustomer, setIsCreatingCustomer] = useState(false);

  const handleQuickCustomerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onQuickCreateCustomer) return;
    const cleanName = quickCustName.trim();
    const cleanPhone = quickCustPhone.trim();
    if (!cleanName && !cleanPhone) return;
    setIsCreatingCustomer(true);
    try {
      await onQuickCreateCustomer(cleanName || cleanPhone, cleanPhone);
      setQuickCustName('');
      setQuickCustPhone('');
      setShowQuickAddCustomer(false);
    } finally {
      setIsCreatingCustomer(false);
    }
  };

  const openPickerModal = (modal: PosPickerModalType) => {
    setActivePickerModal(modal);
    onPickerModalOpenChange?.(modal !== null);
  };

  useEffect(() => {
    if (cart.length === 0 && activePickerModal === 'discount') {
      openPickerModal(null);
    }
  }, [cart.length, activePickerModal]);

  useEffect(() => {
    if (!activePickerModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        openPickerModal(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activePickerModal]);

  return (
    <div className="pos-payment-panel custom-scrollbar bg-slate-950/60">
      {/* Customer Loyalty Search */}
      <div className="pos-pay-section">
        <h3 className="pos-pay-heading font-black text-slate-400 flex items-center gap-1.5">
          <User size={13} /> العميل وبرنامج الولاء
        </h3>
        <div className="pos-pay-card flex flex-col bg-slate-950 border border-slate-800 rounded-xl lg:rounded-2xl">
          {selectedCustomer ? (
            <div className="space-y-1.5">
              <div className="flex justify-between items-center bg-indigo-950/40 p-2 rounded-xl border border-indigo-900/30 gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-white text-xs sm:text-sm truncate">{selectedCustomer.name}</div>
                  <div className="text-[11px] text-indigo-300 font-mono">{selectedCustomer.phone || 'بدون هاتف'}</div>
                </div>
                <button 
                  onClick={() => setSelectedCustomer(null)}
                  className="text-[11px] bg-slate-900 hover:bg-slate-800 text-red-400 px-2 py-1 rounded-lg border border-slate-800 transition-all font-bold shrink-0"
                >
                  إلغاء
                </button>
              </div>

              {/* Customer Loyalty Points Badge & Quick Redeem */}
              {loyaltyEnabled && (
                <div className="bg-amber-950/30 border border-amber-800/40 p-2 rounded-xl flex items-center justify-between text-[11px] gap-1.5">
                  <span className="text-amber-300 font-bold flex items-center gap-1 truncate">
                    <Gift size={13} className="text-amber-400 shrink-0" />
                    رصيد: <span className="font-mono font-black text-amber-200">{Number(selectedCustomer.loyalty_points || 0)}</span> نقطة
                    {Number(selectedCustomer.loyalty_points || 0) > 0 && (
                      <span className="text-[10px] text-emerald-300">
                        ({(Number(selectedCustomer.loyalty_points || 0) * Math.max(0.01, loyaltyPointValue)).toFixed(2)} {currencySymbol})
                      </span>
                    )}
                  </span>
                  {Number(selectedCustomer.loyalty_points || 0) > 0 && (
                    <button
                      onClick={onOpenSplitPayment}
                      className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-black px-2 py-0.5 rounded text-[11px] transition-all shrink-0"
                    >
                      استبدال النقاط
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="relative flex gap-1.5">
                <input
                  type="text"
                  value={customerSearch}
                  onChange={e => setCustomerSearch(e.target.value)}
                  placeholder="ابحث عن العميل بالاسم أو رقم الهاتف..."
                  className="pos-pay-input flex-1 min-w-0 bg-slate-900 border border-slate-800 rounded-xl text-white placeholder:text-slate-600 focus:border-indigo-500 outline-none"
                />
                {onQuickCreateCustomer && (
                  <button
                    type="button"
                    onClick={() => setShowQuickAddCustomer(v => !v)}
                    title="تسجيل عميل جديد سريعاً للولاء"
                    className="px-2.5 rounded-xl bg-indigo-950/70 hover:bg-indigo-900/70 border border-indigo-700/70 text-indigo-200 flex items-center justify-center transition-all shrink-0"
                  >
                    <UserPlus size={14} />
                  </button>
                )}
                {onOpenTouchCustomerKeyboard && (
                  <button
                    type="button"
                    onClick={onOpenTouchCustomerKeyboard}
                    title="فتح كيبورد الشاشة للبحث عن العميل"
                    className="px-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sky-400 flex items-center justify-center transition-all shrink-0"
                  >
                    <Keyboard size={14} />
                  </button>
                )}
                {customerResults.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-slate-950 border border-slate-850 rounded-xl shadow-2xl z-50 overflow-hidden max-h-40 overflow-y-auto">
                    {customerResults.map(c => (
                      <div
                        key={c.id}
                        onClick={() => {
                          setSelectedCustomer(c);
                          setCustomerSearch('');
                          setCustomerResults([]);
                        }}
                        className="p-2 border-b border-slate-800/50 hover:bg-slate-900 cursor-pointer flex justify-between items-center text-xs transition-all"
                      >
                        <div className="min-w-0">
                          <span className="font-bold text-white block truncate">{c.name}</span>
                          {Number(c.loyalty_points || 0) > 0 && (
                            <span className="text-[10px] text-amber-300 font-bold">⭐ {c.loyalty_points} نقطة</span>
                          )}
                        </div>
                        <span className="text-slate-500 font-mono shrink-0">{c.phone}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {showQuickAddCustomer && onQuickCreateCustomer && (
                <form onSubmit={handleQuickCustomerSubmit} className="p-2 bg-slate-900/90 border border-indigo-800/50 rounded-xl space-y-1.5">
                  <div className="text-[10px] font-black text-indigo-300">تسجيل عميل جديد لنقاط الولاء</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={quickCustName}
                      onChange={e => setQuickCustName(e.target.value)}
                      placeholder="اسم العميل *"
                      className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
                    />
                    <input
                      type="text"
                      value={quickCustPhone}
                      onChange={e => setQuickCustPhone(e.target.value)}
                      placeholder="رقم الموبايل"
                      className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white font-mono outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowQuickAddCustomer(false)}
                      className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-[10px] font-bold"
                    >
                      إلغاء
                    </button>
                    <button
                      type="submit"
                      disabled={isCreatingCustomer || (!quickCustName.trim() && !quickCustPhone.trim())}
                      className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-black disabled:opacity-50"
                    >
                      {isCreatingCustomer ? 'جاري الحفظ...' : 'حفظ وربط بالفاتورة'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 🎟️ Coupon / Promo Code Input Box */}
      <div className="pos-pay-section">
        <div className="flex items-center justify-between gap-1">
          <h3 className="pos-pay-heading font-black text-slate-400 flex items-center gap-1.5">
            <Ticket size={13} className="text-amber-400" /> كود خصم / كوبون
          </h3>
          {appliedCoupon && (
            <span className="text-[10px] bg-emerald-950 text-emerald-400 border border-emerald-800 px-1.5 py-0.5 rounded font-bold truncate">
              مفعّل: {appliedCoupon.name} (-{couponDiscount.toFixed(2)} {currencySymbol})
            </span>
          )}
        </div>

        <div className="flex gap-1.5">
          <input
            type="text"
            value={couponInput}
            onChange={e => setCouponInput(e.target.value.toUpperCase())}
            placeholder="أدخل كود الكوبون..."
            className="pos-pay-input flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-xl text-white uppercase font-mono font-bold placeholder:text-slate-600 focus:border-indigo-500 outline-none"
          />
          {onOpenTouchCouponKeyboard && !appliedCoupon && (
            <button
              type="button"
              onClick={onOpenTouchCouponKeyboard}
              title="فتح كيبورد الشاشة لإدخال الكوبون"
              className="px-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sky-400 flex items-center justify-center transition-all shrink-0"
            >
              <Keyboard size={14} />
            </button>
          )}
          {appliedCoupon ? (
            <button
              onClick={onRemoveCoupon}
              className="bg-rose-950/80 hover:bg-rose-900 border border-rose-800 text-rose-300 px-2.5 rounded-xl text-xs font-bold transition-all shrink-0"
            >
              إلغاء
            </button>
          ) : (
            <button
              onClick={onApplyCoupon}
              disabled={cart.length === 0}
              className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white px-3 rounded-xl text-xs font-bold transition-all shadow-md shrink-0"
            >
              تطبيق
            </button>
          )}
        </div>
      </div>

      {/* 💯 Cashier Percentage Discount (Single button -> Popup vertical menu) */}
      {onSelectCashierDiscount && (
        <div className="pos-pay-section">
          <div className="flex items-center justify-between gap-1">
            <h3 className="pos-pay-heading font-black text-slate-400 flex items-center gap-1.5">
              <Percent size={13} className="text-amber-400" /> خصم نسبة (لا يشمل الدليفري)
            </h3>
            {cashierDiscountPercent > 0 && onClearCashierDiscount && (
              <button
                type="button"
                onClick={onClearCashierDiscount}
                className="text-[10px] bg-rose-950/80 hover:bg-rose-900 text-rose-300 border border-rose-800 px-1.5 py-0.5 rounded font-bold shrink-0"
              >
                إلغاء الخصم
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={cart.length === 0}
            onClick={() => openPickerModal('discount')}
            className={`w-full py-2.5 px-3 rounded-xl text-xs font-black border transition-all flex items-center justify-between gap-2 disabled:opacity-40 ${
              cashierDiscountPercent > 0
                ? 'bg-amber-500/15 border-amber-500/70 text-amber-300 hover:bg-amber-500/25 shadow-sm'
                : 'bg-slate-950 border-slate-800 hover:bg-slate-900 hover:border-amber-500/50 text-amber-300'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <Percent size={15} className="text-amber-400 shrink-0" />
              <span className="truncate">
                {cashierDiscountPercent > 0
                  ? `خصم نسبة (${cashierDiscountPercent}%)`
                  : 'خصم نسبة %'}
              </span>
            </span>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-300 flex items-center gap-1 shrink-0">
              <span>{cashierDiscountPercent > 0 ? 'تغيير' : 'اختيار'}</span>
              <ChevronLeft size={12} />
            </span>
          </button>

          {cashierDiscountPercent > 0 && (
            <div className="text-[11px] bg-amber-950/40 border border-amber-800/50 text-amber-200 px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-1.5 font-bold">
              <span className="truncate">
                المسؤول: <strong className="text-amber-300">{discountApprovedBy || 'غير محدد'}</strong>
              </span>
              <span className="font-mono font-black text-amber-300 whitespace-nowrap">
                -{cashierDiscountAmount.toFixed(2)} {currencySymbol}
              </span>
            </div>
          )}
        </div>
      )}

      {/* 🛵 Delivery Fee Selector (Single button -> Popup sorted menu) */}
      {onSelectDeliveryFee && (
        <div className="pos-pay-section">
          <div className="flex items-center justify-between gap-1">
            <h3 className="pos-pay-heading font-black text-slate-400 flex items-center gap-1.5">
              <Truck size={13} className="text-sky-400" /> الدليفري (رسوم التوصيل)
            </h3>
            {deliveryFee > 0 && (
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10px] bg-sky-950 text-sky-300 border border-sky-800 px-1.5 py-0.5 rounded font-bold font-mono">
                  +{deliveryFee.toFixed(2)} {currencySymbol}
                </span>
                <button
                  type="button"
                  onClick={() => onSelectDeliveryFee(0)}
                  className="text-[10px] bg-rose-950/80 hover:bg-rose-900 text-rose-300 border border-rose-800 px-1.5 py-0.5 rounded font-bold"
                >
                  إلغاء الدليفري
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => openPickerModal('delivery')}
            className={`w-full py-2.5 px-3 rounded-xl text-xs font-black border transition-all flex items-center justify-between gap-2 ${
              deliveryFee > 0
                ? 'bg-sky-500/15 border-sky-500/70 text-sky-300 hover:bg-sky-500/25 shadow-sm'
                : 'bg-slate-950 border-slate-800 hover:bg-slate-900 hover:border-sky-500/50 text-sky-300'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <Truck size={15} className="text-sky-400 shrink-0" />
              <span className="truncate">
                {deliveryFee > 0
                  ? `رسوم الدليفري (${deliveryFee} ${currencySymbol})`
                  : 'رسوم الدليفري'}
              </span>
            </span>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-300 flex items-center gap-1 shrink-0">
              <span>{deliveryFee > 0 ? 'تغيير' : 'اختيار'}</span>
              <ChevronLeft size={12} />
            </span>
          </button>
        </div>
      )}

      {/* Payment Method Selector */}
      <div className="pos-pay-section">
        <h3 className="pos-pay-heading font-black text-slate-400 flex items-center gap-1.5">
          <Coins size={13} /> طريقة الدفع
        </h3>
        <div className="grid grid-cols-2 gap-1.5">
          <button 
            onClick={() => setPaymentMethod('CASH')}
            className={`pos-pay-method-btn rounded-xl font-black flex items-center justify-center gap-1.5 border transition-all whitespace-nowrap ${
              paymentMethod === 'CASH' 
                ? 'bg-indigo-600 border-indigo-500 text-white shadow-lg shadow-indigo-500/10' 
                : 'bg-slate-950 border-slate-800 hover:bg-slate-900 text-slate-400'
            }`}
          >
            💵 دفع نقدي (كاش)
          </button>
          <button 
            onClick={() => setPaymentMethod('CARD')}
            className={`pos-pay-method-btn rounded-xl font-black flex items-center justify-center gap-1.5 border transition-all whitespace-nowrap ${
              paymentMethod === 'CARD' 
                ? 'bg-indigo-600 border-indigo-500 text-white shadow-lg shadow-indigo-500/10' 
                : 'bg-slate-950 border-slate-800 hover:bg-slate-900 text-slate-400'
            }`}
          >
            💳 بطاقة بنكية (فيزا)
          </button>
        </div>

        {/* زر تنفيذ الحجز واستهلاك العربون / تعدد القنوات */}
        <button 
          type="button"
          onClick={onOpenSplitPayment}
          className="pos-pay-split-btn w-full rounded-xl font-bold flex items-center justify-center gap-1.5 border border-teal-500/50 bg-teal-950/40 hover:bg-teal-900/60 text-teal-300 hover:text-white transition-all shadow-sm hover:shadow-teal-500/10 text-center"
        >
          <CalendarCheck size={14} className="text-teal-400 shrink-0" />
          <span>🎯 تنفيذ حجز / استهلاك عربون مسبق<span className="hidden 2xl:inline"> (Split Payment)</span></span>
        </button>
      </div>

      {/* Cash Input Drawer / Card Info */}
      <div className="pos-pay-section">
        <h3 className="pos-pay-heading font-black text-slate-400 flex items-center gap-1.5">
          <Coins size={13} /> حساب النقدية المقبوضة
        </h3>

        <div className="pos-pay-card flex flex-col bg-slate-950 border border-slate-800 rounded-xl lg:rounded-2xl shadow-inner">
          {paymentMethod === 'CASH' ? (
            <>
              <div>
                <div className="flex items-center justify-between mb-1 gap-1.5">
                  <label className="block text-[11px] font-bold text-slate-500">المبلغ المستلم من العميل</label>
                  {onOpenTouchCashPad && (
                    <button
                      type="button"
                      onClick={onOpenTouchCashPad}
                      className="text-[10px] font-black text-amber-300 bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 px-2 py-0.5 rounded-lg flex items-center gap-1 transition-all shrink-0"
                    >
                      <Calculator size={12} />
                      <span>لوحة أرقام التاتش</span>
                    </button>
                  )}
                </div>
                <input 
                  type="number" 
                  value={amountPaid || ''} 
                  onChange={e => setAmountPaid(Number(e.target.value))}
                  className="pos-pay-amount-input w-full bg-slate-900 border border-slate-800 rounded-xl text-left font-black text-white font-mono focus:border-indigo-500 outline-none"
                  placeholder={`0.00 ${currencySymbol}`}
                />
              </div>

              {/* Quick cash adder buttons */}
              <div className="grid grid-cols-4 gap-1.5">
                {[5, 10, 50, 100, 200, 500].map(val => (
                  <button 
                    key={val}
                    onClick={() => setAmountPaid(prev => Math.round(((prev + val) + Number.EPSILON) * 100) / 100)}
                    className="pos-pay-quick-btn bg-slate-900 hover:bg-slate-800 font-bold rounded-xl border border-slate-800 transition-all text-slate-200"
                  >
                    +{val}
                  </button>
                ))}
                <button 
                  onClick={() => setAmountPaid(Math.round((total + Number.EPSILON) * 100) / 100)}
                  className="pos-pay-quick-btn col-span-2 bg-indigo-950 hover:bg-indigo-900 border border-indigo-900 font-black rounded-xl transition-all text-indigo-400"
                >
                  المبلغ بالضبط
                </button>
              </div>

              {/* Calculated change */}
              {amountPaid > 0 && (
                <div className={`pos-pay-change-box rounded-xl flex justify-between items-center gap-2 ${
                  amountPaid >= total - 0.005 ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-900' : 'bg-red-950/80 text-red-400 border border-red-900'
                }`}>
                  <span className="font-bold text-[11px] sm:text-xs leading-tight">
                    {amountPaid >= total - 0.005 ? 'المبلغ المتبقي للعميل (الفكة):' : 'المبلغ المتبقي غير كافٍ، ينقص:'}
                  </span>
                  <span className="text-base lg:text-xl font-black font-mono whitespace-nowrap">
                    {Math.max(0, Math.abs(amountPaid - total)).toFixed(2)} {currencySymbol}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="bg-indigo-950/20 p-3 rounded-xl border border-indigo-900/30 text-center space-y-1">
              <span className="block text-[11px] text-indigo-400/80">المبلغ المطلوب خصمه من البطاقة البنكية</span>
              <span className="block text-xl lg:text-2xl font-black font-mono text-indigo-400">{total.toFixed(2)} {currencySymbol}</span>
              <span className="block text-[10px] text-emerald-400 font-bold">💳 جاهز للتحصيل الفوري عبر جهاز الشبكة</span>
            </div>
          )}
        </div>
      </div>

      {/* Direct Pay Action Button */}
      <div className="pos-pay-actions">
        <button 
          disabled={isPrinting || cart.length === 0 || (paymentMethod === 'CASH' && amountPaid < total - 0.005)}
          onClick={onPayment}
          className="pos-pay-submit-btn w-full bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-black rounded-xl lg:rounded-2xl shadow-xl shadow-indigo-600/10 transition-all flex justify-center items-center gap-2"
        >
          {isPrinting ? (
            <Loader2 className="animate-spin" size={20} />
          ) : (
            <Printer size={20} />
          )}
          <span>دفع وطباعة الفاتورة (F8)</span>
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <button 
            onClick={onHoldOrder}
            disabled={cart.length === 0}
            className="pos-pay-secondary-btn bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 disabled:opacity-40 font-black rounded-xl border border-amber-500/30 transition-all flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Pause size={14} /> تعليق الفاتورة (F6)
          </button>
          <button 
            onClick={onClearCart}
            className="pos-pay-secondary-btn bg-slate-900 hover:bg-slate-850 text-slate-400 hover:text-white font-bold rounded-xl border border-slate-800 transition-all whitespace-nowrap"
          >
            إفراغ السلة (F2)
          </button>
        </div>

        {hasLastReceipt && onReprintLastReceipt && (
          <button
            type="button"
            onClick={onReprintLastReceipt}
            className="pos-pay-reprint-btn w-full bg-slate-900 hover:bg-slate-800 text-sky-400 font-bold rounded-xl border border-slate-800 transition-all flex items-center justify-center gap-1.5"
          >
            <Printer size={13} /> إعادة طباعة آخر فاتورة
          </button>
        )}
      </div>

      {/* 💯 Cashier Discount Percentage Picker Modal */}
      {onSelectCashierDiscount && (
        <PosChoiceModal
          isOpen={activePickerModal === 'discount'}
          ariaLabel="قائمة نسب الخصم"
          title="نقطة البيع — اختيار نسبة الخصم"
          icon={<Percent size={18} />}
          headerGradientClass="bg-gradient-to-r from-amber-600 to-orange-600"
          closeButtonAriaLabel="إغلاق قائمة الخصم"
          onClose={() => openPickerModal(null)}
        >
          <div className="flex flex-col gap-2">
            {CASHIER_DISCOUNT_PERCENTAGES.map((pct, index) => {
              const isSelected = cashierDiscountPercent === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  onClick={() => {
                    openPickerModal(null);
                    onSelectCashierDiscount(pct);
                  }}
                  className={`w-full py-2.5 px-4 rounded-xl text-sm font-black border transition-all flex items-center justify-center gap-2 shadow-sm ${
                    isSelected
                      ? 'bg-amber-500 border-amber-400 text-slate-950 shadow-amber-500/20'
                      : 'bg-slate-800/90 hover:bg-slate-700 border-slate-700 hover:border-amber-500/60 text-white'
                  }`}
                >
                  <span className={isSelected ? 'text-slate-900 font-mono' : 'text-amber-400 font-mono'}>
                    {index + 1}.
                  </span>
                  <span>خصم {pct}%</span>
                </button>
              );
            })}

            {cashierDiscountPercent > 0 && (
              <button
                type="button"
                onClick={() => {
                  openPickerModal(null);
                  if (onClearCashierDiscount) {
                    onClearCashierDiscount();
                  } else {
                    onSelectCashierDiscount(0);
                  }
                }}
                className="w-full py-2.5 px-4 rounded-xl text-xs font-black border border-amber-700/60 bg-amber-950/40 hover:bg-amber-900/50 text-amber-200 transition-all flex items-center justify-center gap-1.5"
              >
                <span>بدون خصم (إلغاء الخصم الحالي)</span>
              </button>
            )}
          </div>
        </PosChoiceModal>
      )}

      {/* 🛵 Delivery Fee Picker Modal (Sorted ascending, 2-column touch layout) */}
      {onSelectDeliveryFee && (
        <PosChoiceModal
          isOpen={activePickerModal === 'delivery'}
          ariaLabel="قائمة رسوم الدليفري"
          title="نقطة البيع — اختيار رسوم الدليفري"
          icon={<Truck size={18} />}
          headerGradientClass="bg-gradient-to-r from-sky-600 to-indigo-600"
          maxWidthClass="max-w-sm sm:max-w-md"
          closeButtonAriaLabel="إغلاق قائمة الدليفري"
          onClose={() => openPickerModal(null)}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {DELIVERY_FEE_OPTIONS.map((fee, index) => {
              const isSelected = deliveryFee === fee;
              return (
                <button
                  key={fee}
                  type="button"
                  onClick={() => {
                    openPickerModal(null);
                    onSelectDeliveryFee(fee);
                  }}
                  className={`w-full py-2.5 px-3 rounded-xl text-sm font-black border transition-all flex items-center justify-center gap-2 shadow-sm ${
                    isSelected
                      ? 'bg-sky-500 border-sky-400 text-slate-950 shadow-sky-500/20'
                      : 'bg-slate-800/90 hover:bg-slate-700 border-slate-700 hover:border-sky-500/60 text-white'
                  }`}
                >
                  <span className={isSelected ? 'text-slate-900 font-mono' : 'text-sky-400 font-mono'}>
                    {index + 1}.
                  </span>
                  <span>دليفري {fee} {currencySymbol}</span>
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => {
                openPickerModal(null);
                onSelectDeliveryFee(0);
              }}
              className={`w-full py-2.5 px-3 rounded-xl text-sm font-black border transition-all flex items-center justify-center gap-1.5 ${
                deliveryFee === 0
                  ? 'bg-slate-800 border-slate-600 text-slate-200'
                  : 'bg-amber-950/40 hover:bg-amber-900/50 border-amber-700/60 text-amber-200'
              }`}
            >
              <span>إلغاء رسم التوصيل</span>
            </button>
          </div>
        </PosChoiceModal>
      )}
    </div>
  );
};

export default RetailPosPaymentPanel;
