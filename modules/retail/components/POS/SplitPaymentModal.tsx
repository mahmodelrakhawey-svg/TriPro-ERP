import React, { useState, useEffect } from 'react';
import { useToast } from '../../../../context/ToastContext';
import { 
  X, CheckCircle, CreditCard, Banknote, UserCheck, 
  Gift, Percent, AlertCircle, ArrowRight, ShieldCheck,
  Zap, Smartphone, CalendarCheck, Calculator
} from 'lucide-react';
import { TouchNumpadModal } from './TouchInputModals';
import { fetchPosBookings, type PosBookingRecord } from '../../services/posBookingsService';

export interface SplitPaymentDetails {
  cash: number;
  card: number;
  instapay?: number;
  wallet?: number;
  deposit?: number; // عربون حجز / دفعة مقدمة مستهلكة
  bookingTransactionId?: string;
  credit: number;
  loyalty: number;
  couponDiscount: number;
  couponCode?: string;
  loyaltyPointsUsed?: number;
  cashReceived: number; // For cash change calculation
}

interface SplitPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  totalAmount: number;
  selectedCustomer: Record<string, any> | null;
  currencySymbol: string;
  onConfirm: (details: SplitPaymentDetails) => void;
  couponDiscount?: number;
  couponCode?: string;
  orgId?: string;
  prefillBooking?: PosBookingRecord | null;
  onSelectBookingDeliveryFee?: (fee: number) => void;
  loyaltyPointValue?: number;
  minPointsToRedeem?: number;
}

export default function SplitPaymentModal({
  isOpen,
  onClose,
  totalAmount,
  selectedCustomer,
  currencySymbol,
  onConfirm,
  couponDiscount = 0,
  couponCode = '',
  orgId,
  prefillBooking = null,
  onSelectBookingDeliveryFee,
  loyaltyPointValue = 0.10,
  minPointsToRedeem = 50,
}: SplitPaymentModalProps) {
  const { showToast } = useToast();
  const [cash, setCash] = useState<number>(0);
  const [card, setCard] = useState<number>(0);
  const [instapay, setInstapay] = useState<number>(0);
  const [wallet, setWallet] = useState<number>(0);
  const [deposit, setDeposit] = useState<number>(0);
  const [selectedBookingId, setSelectedBookingId] = useState<string>('');
  const [pendingBookings, setPendingBookings] = useState<PosBookingRecord[]>([]);
  const [credit, setCredit] = useState<number>(0);
  const [loyalty, setLoyalty] = useState<number>(0);
  const [cashReceived, setCashReceived] = useState<number>(0);
  const [activeTouchField, setActiveTouchField] = useState<
    'cash' | 'cashReceived' | 'card' | 'instapay' | 'wallet' | 'deposit' | 'credit' | 'loyalty' | null
  >(null);

  // حساب النقاط المتاحة للعميل وقيمتها المالية حسب إعدادات الولاء المركزية
  // totalAmount القادم من شاشة الكاشير مخصوم منه الكوبون مسبقاً
  const customerPoints = Number(selectedCustomer?.loyalty_points || 0);
  const safePointValue = Math.max(0.01, Number(loyaltyPointValue || 0.10));
  const customerLoyaltyCashValue = Math.max(0, Number((customerPoints * safePointValue).toFixed(2)));
  const maxLoyaltyValue = Math.max(0, Number(Math.min(customerLoyaltyCashValue, totalAmount).toFixed(2)));
  const pointsUsedForLoyalty = loyalty > 0 ? Math.round((loyalty / safePointValue) * 100) / 100 : 0;

  // جلب الحجوزات غير المنفذة لربطها عند استهلاك العربون
  useEffect(() => {
    if (!isOpen || !orgId) return;
    fetchPosBookings({ orgId })
      .then((rows) => setPendingBookings(rows.filter((b) => b.status === 'PENDING')))
      .catch(() => setPendingBookings([]));
  }, [isOpen, orgId]);

  // إعادة ضبط القيم عند الفتح (totalAmount مخصوم منه الكوبون بالفعل في شاشة الكاشير)
  useEffect(() => {
    if (isOpen) {
      const netTotal = Math.max(0, totalAmount);
      const initialDep = prefillBooking ? Math.min(netTotal, Number(prefillBooking.amount || 0)) : 0;
      const initialCash = Math.max(0, Number((netTotal - initialDep).toFixed(2)));
      setDeposit(initialDep);
      setSelectedBookingId(prefillBooking?.id || '');
      setCash(initialCash);
      setCashReceived(initialCash);
      setCard(0);
      setInstapay(0);
      setWallet(0);
      setCredit(0);
      setLoyalty(0);
    }
  }, [isOpen, totalAmount, prefillBooking]);

  if (!isOpen) return null;

  const roundMoney = (val: number): number =>
    Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;

  const totalPaid = roundMoney(
    Number(cash || 0) +
    Number(card || 0) +
    Number(instapay || 0) +
    Number(wallet || 0) +
    Number(deposit || 0) +
    Number(credit || 0) +
    Number(loyalty || 0)
  );

  const remaining = Math.max(0, roundMoney(totalAmount - totalPaid));
  const overpayment = Math.max(0, roundMoney(totalPaid - totalAmount));
  const isOverpaid = totalPaid > totalAmount + 0.01;
  const isFullyCovered = totalPaid >= totalAmount - 0.01;
  const cashChange = Math.max(0, roundMoney((cashReceived || 0) - (cash || 0)));

  const syncCashWithNonCash = (overrides: Partial<{
    card: number;
    instapay: number;
    wallet: number;
    deposit: number;
    credit: number;
    loyalty: number;
  }>) => {
    const nextCard = overrides.card ?? card;
    const nextInstapay = overrides.instapay ?? instapay;
    const nextWallet = overrides.wallet ?? wallet;
    const nextDeposit = overrides.deposit ?? deposit;
    const nextCredit = overrides.credit ?? credit;
    const nextLoyalty = overrides.loyalty ?? loyalty;

    const nonCashSum = roundMoney(
      Number(nextCard || 0) +
      Number(nextInstapay || 0) +
      Number(nextWallet || 0) +
      Number(nextDeposit || 0) +
      Number(nextCredit || 0) +
      Number(nextLoyalty || 0)
    );
    const nextCash = Math.max(0, roundMoney(totalAmount - nonCashSum));
    const wasSyncedWithCash = Math.abs(cashReceived - cash) <= 0.01;

    setCash(nextCash);
    if (nextCash === 0) {
      setCashReceived(0);
    } else if (wasSyncedWithCash || cashReceived < nextCash) {
      setCashReceived(nextCash);
    }
  };

  const handleFillRemaining = (type: 'cash' | 'card' | 'instapay' | 'wallet' | 'deposit' | 'credit') => {
    const currentVal = type === 'cash' ? cash :
                       type === 'card' ? card :
                       type === 'instapay' ? instapay :
                       type === 'wallet' ? wallet :
                       type === 'deposit' ? deposit : credit;
    const currentOthers = roundMoney(totalPaid - currentVal);
    const need = Math.max(0, roundMoney(totalAmount - currentOthers));

    if (type === 'cash') {
      setCash(need);
      setCashReceived(need);
    } else if (type === 'card') {
      setCard(need);
      syncCashWithNonCash({ card: need });
    } else if (type === 'instapay') {
      setInstapay(need);
      syncCashWithNonCash({ instapay: need });
    } else if (type === 'wallet') {
      setWallet(need);
      syncCashWithNonCash({ wallet: need });
    } else if (type === 'deposit') {
      setDeposit(need);
      syncCashWithNonCash({ deposit: need });
    } else if (type === 'credit') {
      if (!selectedCustomer) {
        showToast('يجب تحديد عميل أولاً لاستخدام الدفع الآجل', 'warning');
        return;
      }
      setCredit(need);
      syncCashWithNonCash({ credit: need });
    }
  };

  const handleApplyLoyalty = () => {
    if (!selectedCustomer) {
      showToast('يجب تحديد عميل لاستبدال نقاط الولاء', 'warning');
      return;
    }
    if (minPointsToRedeem > 0 && customerPoints < minPointsToRedeem) {
      showToast(`الحد الأدنى لاستبدال النقاط هو ${minPointsToRedeem} نقطة (رصيد العميل: ${customerPoints} نقطة)`, 'warning');
      return;
    }
    const nonCashWithoutLoyalty = totalPaid - loyalty - cash;
    const maxApplicable = Math.max(0, roundMoney(totalAmount - nonCashWithoutLoyalty));
    const cashDiscountToUse = Math.min(maxLoyaltyValue, maxApplicable);
    const nextCash = Math.max(0, roundMoney(totalAmount - nonCashWithoutLoyalty - cashDiscountToUse));
    setLoyalty(cashDiscountToUse);
    setCash(nextCash);
    if (cashReceived === cash || nextCash === 0) {
      setCashReceived(nextCash);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFullyCovered) {
      showToast(`المبلغ المسدد (${totalPaid.toFixed(2)}) أقل من إجمالي الفاتورة (${totalAmount.toFixed(2)})!`, 'error');
      return;
    }
    if (isOverpaid) {
      showToast(
        `مجموع قنوات الدفع (${totalPaid.toFixed(2)}) يتجاوز إجمالي الفاتورة (${totalAmount.toFixed(2)}) بمقدار ${overpayment.toFixed(2)}. يرجى تعديل القيم (أو إدخال المبلغ المستلم لحساب الفكة في خانة المستلم من العميل).`,
        'error'
      );
      return;
    }
    if (credit > 0 && !selectedCustomer) {
      showToast('لا يمكن تسجيل مبلغ آجل بدون اختيار عميل مسجل!', 'error');
      return;
    }
    if (loyalty > 0) {
      if (!selectedCustomer) {
        showToast('يجب تحديد عميل لاستبدال نقاط الولاء!', 'error');
        return;
      }
      if (loyalty > customerLoyaltyCashValue + 0.01) {
        showToast(`قيمة نقاط الولاء المدخلة (${loyalty.toFixed(2)}) تتجاوز رصيد العميل (${customerLoyaltyCashValue.toFixed(2)} ${currencySymbol})!`, 'error');
        return;
      }
      if (minPointsToRedeem > 0 && customerPoints < minPointsToRedeem) {
        showToast(`الحد الأدنى لاستبدال النقاط هو ${minPointsToRedeem} نقطة!`, 'error');
        return;
      }
    }
    onConfirm({
      cash: Number(cash) || 0,
      card: Number(card) || 0,
      instapay: Number(instapay) || 0,
      wallet: Number(wallet) || 0,
      deposit: Number(deposit) || 0,
      bookingTransactionId: selectedBookingId || undefined,
      credit: Number(credit) || 0,
      loyalty: Number(loyalty) || 0,
      couponDiscount: Number(couponDiscount) || 0,
      couponCode,
      loyaltyPointsUsed: pointsUsedForLoyalty,
      cashReceived: Number(cashReceived) || Number(cash) || 0
    });
  };

  return (
    <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4" dir="rtl">
      <div className="bg-slate-900 border border-slate-800 w-full max-w-2xl rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-in fade-in zoom-in duration-200">
        {/* Header */}
        <div className="bg-slate-950 p-4 px-6 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <CreditCard size={22} />
            </div>
            <div>
              <h2 className="text-lg font-black text-white">تعدد طرق وقنوات الدفع (Split Payment)</h2>
              <p className="text-xs text-slate-400">تقسيم سداد الفاتورة بدقة: كاش، فيزا، إنستاباي، محافظ، عربون، آجل</p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-2 hover:bg-slate-800 text-slate-400 hover:text-white rounded-xl transition-all"
          >
            <X size={20} />
          </button>
        </div>

        {/* Total Summary Banner */}
        <div className="p-4 px-6 bg-slate-950/50 border-b border-slate-800 flex items-center justify-between flex-wrap gap-4">
          <div>
            <div className="text-xs text-slate-400 font-bold">إجمالي الفاتورة المطلوب</div>
            <div className="text-2xl font-black text-amber-400 font-mono">
              {totalAmount.toFixed(2)} <span className="text-sm font-normal">{currencySymbol}</span>
            </div>
          </div>

          <div className="flex items-center gap-6">
            <div>
              <div className="text-xs text-slate-400 font-bold">المسدد حتى الآن</div>
              <div className={`text-xl font-black font-mono ${isOverpaid ? 'text-rose-400' : isFullyCovered ? 'text-emerald-400' : 'text-slate-300'}`}>
                {totalPaid.toFixed(2)} <span className="text-xs font-normal">{currencySymbol}</span>
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-400 font-bold">{isOverpaid ? 'زيادة غير مسموحة' : 'المتبقي المطلوب'}</div>
              <div className={`text-xl font-black font-mono ${isOverpaid || remaining > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                {(isOverpaid ? overpayment : remaining).toFixed(2)} <span className="text-xs font-normal">{currencySymbol}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-3.5 flex-1 text-xs">
          {isOverpaid && (
            <div className="p-3 bg-rose-950/60 border border-rose-700/70 rounded-xl flex items-start gap-2.5 text-rose-200 text-xs font-bold">
              <AlertCircle size={16} className="text-rose-400 shrink-0 mt-0.5" />
              <span>
                مجموع قنوات الدفع ({totalPaid.toFixed(2)}) أكبر من إجمالي الفاتورة ({totalAmount.toFixed(2)}) بمقدار {overpayment.toFixed(2)} {currencySymbol}.
                {' '}يرجى تعديل المبالغ (لحساب الفكة أدخل المبلغ المستلم في خانة &quot;المبلغ المستلم من العميل&quot; وليس في خانة المبلغ المحسوب).
              </span>
            </div>
          )}
          {/* Coupon Display if applied */}
          {couponDiscount > 0 && (
            <div className="p-3 bg-amber-950/30 border border-amber-800/50 rounded-xl flex items-center justify-between text-amber-300 text-sm font-bold">
              <div className="flex items-center gap-2">
                <Percent size={16} />
                <span>كوبون خصم مفعّل (مخصوم مسبقاً من الإجمالي): <code className="bg-amber-900/60 px-1.5 py-0.5 rounded font-mono">{couponCode}</code></span>
              </div>
              <span className="font-mono font-black">-{couponDiscount.toFixed(2)} {currencySymbol}</span>
            </div>
          )}

          {/* 1. Cash Payment */}
          <div className="p-3 bg-slate-950/60 border border-slate-800/80 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-black text-slate-200 flex items-center gap-2">
                <Banknote size={16} className="text-emerald-400" />
                الدفع نقداً في الدرج (Cash)
              </label>
              <button
                type="button"
                onClick={() => handleFillRemaining('cash')}
                className="text-[11px] text-indigo-400 hover:text-indigo-300 font-bold hover:underline"
              >
                تخصيص المتبقي كاش
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="text-[10px] text-slate-400 block mb-0.5">المبلغ المحسوب من الفاتورة</span>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={cash || ''}
                    onChange={e => {
                      const val = parseFloat(e.target.value) || 0;
                      setCash(val);
                      if (cashReceived < val) setCashReceived(val);
                    }}
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-white font-mono font-bold focus:border-indigo-500 focus:outline-none"
                    placeholder="0.00"
                  />
                  <button
                    type="button"
                    onClick={() => setActiveTouchField('cash')}
                    className="px-2.5 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 text-amber-300 shrink-0"
                    title="إدخال الكاش باللمس"
                  >
                    <Calculator size={15} />
                  </button>
                </div>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block mb-0.5">المبلغ المستلم من العميل (لحساب الفكة)</span>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={cashReceived || ''}
                    onChange={e => setCashReceived(parseFloat(e.target.value) || 0)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-emerald-400 font-mono font-bold focus:border-indigo-500 focus:outline-none"
                    placeholder="0.00"
                  />
                  <button
                    type="button"
                    onClick={() => setActiveTouchField('cashReceived')}
                    className="px-2.5 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 text-amber-300 shrink-0"
                    title="إدخال المستلم باللمس"
                  >
                    <Calculator size={15} />
                  </button>
                </div>
              </div>
            </div>
            {cashChange > 0 && (
              <div className="text-[11px] text-emerald-400 font-bold flex items-center justify-between pt-1">
                <span>المتبقي للعميل (الفكة):</span>
                <span className="font-mono text-sm">{cashChange.toFixed(2)} {currencySymbol}</span>
              </div>
            )}
          </div>

          {/* 2. Card / POS Payment */}
          <div className="p-3 bg-slate-950/60 border border-slate-800/80 rounded-xl space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-black text-slate-200 flex items-center gap-2">
                <CreditCard size={16} className="text-sky-400" />
                بطاقة بنكية / فيزا وماستركارد (Card / POS)
              </label>
              <button
                type="button"
                onClick={() => handleFillRemaining('card')}
                className="text-[11px] text-indigo-400 hover:text-indigo-300 font-bold hover:underline"
              >
                تخصيص المتبقي فيزا
              </button>
            </div>
            <div className="flex gap-1.5">
              <input
                type="number"
                step="0.01"
                min="0"
                value={card || ''}
                onChange={e => {
                  const val = Math.max(0, parseFloat(e.target.value) || 0);
                  setCard(val);
                  syncCashWithNonCash({ card: val });
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-white font-mono font-bold focus:border-indigo-500 focus:outline-none"
                placeholder="0.00"
              />
              <button
                type="button"
                onClick={() => setActiveTouchField('card')}
                className="px-3 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 text-amber-300 shrink-0"
                title="إدخال الفيزا باللمس"
              >
                <Calculator size={16} />
              </button>
            </div>
          </div>

          {/* 3. InstaPay & Mobile Wallets (2 Columns) */}
          <div className="grid grid-cols-2 gap-3">
            {/* InstaPay */}
            <div className="p-3 bg-slate-950/60 border border-slate-800/80 rounded-xl space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-black text-slate-200 flex items-center gap-1.5">
                  <Zap size={15} className="text-amber-400" />
                  إنستاباي (InstaPay)
                </label>
                <button
                  type="button"
                  onClick={() => handleFillRemaining('instapay')}
                  className="text-[10px] text-indigo-400 hover:text-indigo-300 font-bold hover:underline"
                >
                  المتبقي
                </button>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={instapay || ''}
                  onChange={e => {
                    const val = Math.max(0, parseFloat(e.target.value) || 0);
                    setInstapay(val);
                    syncCashWithNonCash({ instapay: val });
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-white font-mono font-bold focus:border-indigo-500 focus:outline-none"
                  placeholder="0.00"
                />
                <button
                  type="button"
                  onClick={() => setActiveTouchField('instapay')}
                  className="px-2.5 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 text-amber-300 shrink-0"
                  title="إدخال إنستاباي باللمس"
                >
                  <Calculator size={15} />
                </button>
              </div>
            </div>

            {/* Mobile Wallet */}
            <div className="p-3 bg-slate-950/60 border border-slate-800/80 rounded-xl space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-black text-slate-200 flex items-center gap-1.5">
                  <Smartphone size={15} className="text-rose-400" />
                  محفظة (Vodafone/Orange)
                </label>
                <button
                  type="button"
                  onClick={() => handleFillRemaining('wallet')}
                  className="text-[10px] text-indigo-400 hover:text-indigo-300 font-bold hover:underline"
                >
                  المتبقي
                </button>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={wallet || ''}
                  onChange={e => {
                    const val = Math.max(0, parseFloat(e.target.value) || 0);
                    setWallet(val);
                    syncCashWithNonCash({ wallet: val });
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-white font-mono font-bold focus:border-indigo-500 focus:outline-none"
                  placeholder="0.00"
                />
                <button
                  type="button"
                  onClick={() => setActiveTouchField('wallet')}
                  className="px-2.5 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 text-amber-300 shrink-0"
                  title="إدخال المحفظة باللمس"
                >
                  <Calculator size={15} />
                </button>
              </div>
            </div>
          </div>

          {/* 4. Redeemed Deposit / استهلاك عربون حجز مسبق */}
          <div className="p-3 bg-slate-950/60 border border-slate-800/80 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-black text-slate-200 flex items-center gap-2">
                <CalendarCheck size={16} className="text-emerald-400" />
                استهلاك عربون حجز مسبق (Redeemed Advance)
              </label>
              <button
                type="button"
                onClick={() => handleFillRemaining('deposit')}
                className="text-[11px] text-indigo-400 hover:text-indigo-300 font-bold hover:underline"
              >
                تخصيص المتبقي كعربون
              </button>
            </div>
            {pendingBookings.length > 0 && (
              <select
                value={selectedBookingId}
                onChange={(e) => {
                  const bid = e.target.value;
                  setSelectedBookingId(bid);
                  const found = pendingBookings.find((b) => b.id === bid);
                  if (found) {
                    const bookingDelivery = Number(found.deliveryFee || 0);
                    if (bookingDelivery > 0 && onSelectBookingDeliveryFee) {
                      onSelectBookingDeliveryFee(bookingDelivery);
                    }
                    const effectiveTotal = totalAmount + (bookingDelivery > 0 && !prefillBooking ? bookingDelivery : 0);
                    const netTotal = Math.max(0, effectiveTotal - couponDiscount);
                    const appliedDep = Math.min(netTotal, Number(found.amount || 0));
                    const restCash = Math.max(0, Number((netTotal - appliedDep - card - (instapay || 0) - (wallet || 0) - credit - loyalty).toFixed(2)));
                    setDeposit(appliedDep);
                    setCash(restCash);
                    setCashReceived(restCash);
                  }
                }}
                className="w-full bg-slate-900 border border-emerald-700/60 rounded-lg p-2 text-emerald-300 text-xs font-bold outline-none focus:border-emerald-500"
              >
                <option value="">— اختيار حجز غير منفذ لتحديده تلقائياً كـ (منفذ) —</option>
                {pendingBookings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.customerName} — {b.amount.toFixed(2)} {currencySymbol}{b.deliveryDate ? ` (تسليم ${b.deliveryDate})` : ''} — {b.bookingNotes}
                  </option>
                ))}
              </select>
            )}
            <div className="flex gap-1.5">
              <input
                type="number"
                step="0.01"
                min="0"
                value={deposit || ''}
                onChange={e => {
                  const val = Math.max(0, parseFloat(e.target.value) || 0);
                  setDeposit(val);
                  syncCashWithNonCash({ deposit: val });
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-white font-mono font-bold focus:border-indigo-500 focus:outline-none"
                placeholder="0.00 (لا يتطلب كاش من الدرج)"
              />
              <button
                type="button"
                onClick={() => setActiveTouchField('deposit')}
                className="px-3 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 text-amber-300 shrink-0"
                title="إدخال العربون باللمس"
              >
                <Calculator size={16} />
              </button>
            </div>
          </div>

          {/* 5. Customer Credit / الآجل */}
          <div className={`p-3 border rounded-xl space-y-1.5 ${selectedCustomer ? 'bg-slate-950/60 border-slate-800/80' : 'bg-slate-950/30 border-slate-900 opacity-60'}`}>
            <div className="flex items-center justify-between">
              <label className="text-xs font-black text-slate-200 flex items-center gap-2">
                <UserCheck size={16} className="text-purple-400" />
                حساب العميل (آجل / على الحساب)
                {selectedCustomer && (
                  <span className="text-[11px] text-purple-300 bg-purple-950/80 px-2 py-0.5 rounded font-normal">
                    {selectedCustomer.name}
                  </span>
                )}
              </label>
              {selectedCustomer && (
                <button
                  type="button"
                  onClick={() => handleFillRemaining('credit')}
                  className="text-[11px] text-indigo-400 hover:text-indigo-300 font-bold hover:underline"
                >
                  تخصيص المتبقي آجل
                </button>
              )}
            </div>
            <div className="flex gap-1.5">
              <input
                type="number"
                step="0.01"
                min="0"
                disabled={!selectedCustomer}
                value={credit || ''}
                onChange={e => {
                  const val = Math.max(0, parseFloat(e.target.value) || 0);
                  setCredit(val);
                  syncCashWithNonCash({ credit: val });
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-white font-mono font-bold focus:border-indigo-500 focus:outline-none disabled:bg-slate-950 disabled:text-slate-600"
                placeholder={selectedCustomer ? "0.00" : "اختر عميلاً أولاً لتفعيل الآجل"}
              />
              {selectedCustomer && (
                <button
                  type="button"
                  onClick={() => setActiveTouchField('credit')}
                  className="px-3 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 text-amber-300 shrink-0"
                  title="إدخال الآجل باللمس"
                >
                  <Calculator size={16} />
                </button>
              )}
            </div>
          </div>

          {/* 6. Loyalty Points / نقاط الولاء */}
          {selectedCustomer && customerPoints > 0 && (
            <div className="p-3 bg-amber-950/20 border border-amber-800/40 rounded-xl space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-black text-amber-300 flex items-center gap-2">
                  <Gift size={16} className="text-amber-400" />
                  استبدال نقاط الولاء ({customerPoints} نقطة = {customerLoyaltyCashValue.toFixed(2)} {currencySymbol})
                </label>
                <button
                  type="button"
                  onClick={handleApplyLoyalty}
                  className="text-[11px] text-amber-400 hover:text-amber-300 font-bold hover:underline shrink-0"
                >
                  أقصى استبدال متاح
                </button>
              </div>
              {loyalty > 0 && (
                <div className="text-[10px] text-amber-200/80 font-bold">
                  سيتم خصم {pointsUsedForLoyalty} نقطة مقابل {loyalty.toFixed(2)} {currencySymbol}
                </div>
              )}
              <div className="flex gap-1.5">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max={maxLoyaltyValue}
                  value={loyalty || ''}
                  onChange={e => {
                    const val = Math.min(maxLoyaltyValue, Math.max(0, parseFloat(e.target.value) || 0));
                    setLoyalty(val);
                    syncCashWithNonCash({ loyalty: val });
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-amber-300 font-mono font-bold focus:border-indigo-500 focus:outline-none"
                  placeholder="0.00"
                />
                <button
                  type="button"
                  onClick={() => setActiveTouchField('loyalty')}
                  className="px-3 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 text-amber-300 shrink-0"
                  title="إدخال نقاط الولاء باللمس"
                >
                  <Calculator size={16} />
                </button>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="pt-2 flex gap-3">
            <button
              type="button"
              onClick={onClose}
              className="w-1/3 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-xl transition-all"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={!isFullyCovered || isOverpaid}
              className={`w-2/3 py-2.5 font-black rounded-xl transition-all flex items-center justify-center gap-2 shadow-lg ${
                isFullyCovered && !isOverpaid
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-900/30' 
                  : 'bg-slate-800 text-slate-500 cursor-not-allowed'
              }`}
            >
              <CheckCircle size={18} />
              تأكيد الدفع المتعدد ({totalPaid.toFixed(2)} {currencySymbol})
            </button>
          </div>
        </form>
      </div>

      <TouchNumpadModal
        isOpen={activeTouchField !== null}
        title={
          activeTouchField === 'cash' ? 'مبلغ الكاش المطلوب' :
          activeTouchField === 'cashReceived' ? 'المبلغ المستلم من العميل' :
          activeTouchField === 'card' ? 'مبلغ البطاقة البنكية / فيزا' :
          activeTouchField === 'instapay' ? 'مبلغ إنستاباي (InstaPay)' :
          activeTouchField === 'wallet' ? 'مبلغ المحفظة الإلكترونية' :
          activeTouchField === 'deposit' ? 'مبلغ العربون المستهلك' :
          activeTouchField === 'credit' ? 'مبلغ الآجل على العميل' :
          'قيمة نقاط الولاء'
        }
        initialValue={(() => {
          const val =
            activeTouchField === 'cash' ? cash :
            activeTouchField === 'cashReceived' ? cashReceived :
            activeTouchField === 'card' ? card :
            activeTouchField === 'instapay' ? instapay :
            activeTouchField === 'wallet' ? wallet :
            activeTouchField === 'deposit' ? deposit :
            activeTouchField === 'credit' ? credit : loyalty;
          return val > 0 ? String(val) : '';
        })()}
        allowDecimal
        maxDecimalPlaces={2}
        minValue={0}
        unitLabel={currencySymbol}
        presets={
          remaining > 0 && activeTouchField !== 'cashReceived'
            ? [
                { label: `المتبقي (${remaining.toFixed(2)})`, value: remaining.toFixed(2) },
                { label: '0 (تصفير)', value: '0' }
              ]
            : activeTouchField && !['cash', 'cashReceived', 'loyalty'].includes(activeTouchField) && cash > 0
              ? [
                  { label: `تحويل الكاش (${cash.toFixed(2)})`, value: cash.toFixed(2) },
                  { label: '0 (تصفير)', value: '0' }
                ]
              : [{ label: '0 (تصفير)', value: '0' }]
        }
        onClose={() => setActiveTouchField(null)}
        onConfirm={(val) => {
          const num = Math.max(0, Number(val) || 0);
          if (activeTouchField === 'cash') {
            setCash(num);
            if (cashReceived < num) setCashReceived(num);
          } else if (activeTouchField === 'cashReceived') {
            setCashReceived(num);
          } else if (activeTouchField === 'card') {
            setCard(num);
            syncCashWithNonCash({ card: num });
          } else if (activeTouchField === 'instapay') {
            setInstapay(num);
            syncCashWithNonCash({ instapay: num });
          } else if (activeTouchField === 'wallet') {
            setWallet(num);
            syncCashWithNonCash({ wallet: num });
          } else if (activeTouchField === 'deposit') {
            setDeposit(num);
            syncCashWithNonCash({ deposit: num });
          } else if (activeTouchField === 'credit') {
            setCredit(num);
            syncCashWithNonCash({ credit: num });
          } else if (activeTouchField === 'loyalty') {
            const clamped = Math.min(maxLoyaltyValue, num);
            setLoyalty(clamped);
            syncCashWithNonCash({ loyalty: clamped });
          }
          setActiveTouchField(null);
        }}
      />
    </div>
  );
}
