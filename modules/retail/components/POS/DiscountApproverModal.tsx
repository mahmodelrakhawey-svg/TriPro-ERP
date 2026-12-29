import React, { useEffect, useState } from 'react';
import { ShieldCheck, Percent, UserCheck, X, Lock, Keyboard, AlertTriangle, Delete } from 'lucide-react';
import { supabase } from '../../../../supabaseClient';
import { TouchKeyboardModal } from './TouchInputModals';

interface StaffOption {
  id: string;
  full_name: string;
  role?: string | null;
}

export interface DiscountApproverModalProps {
  isOpen: boolean;
  percent: number;
  discountAmount: number;
  currencySymbol: string;
  orgId?: string | null;
  currentUserName: string;
  initialApprover?: string | null;
  configuredSupervisorPin?: string;
  requirePin?: boolean;
  onClose: () => void;
  onConfirm: (approvedBy: string) => void;
}

export default function DiscountApproverModal({
  isOpen,
  percent,
  discountAmount,
  currencySymbol,
  orgId,
  currentUserName,
  initialApprover,
  configuredSupervisorPin,
  requirePin = true,
  onClose,
  onConfirm,
}: DiscountApproverModalProps) {
  const [approverName, setApproverName] = useState<string>('');
  const [pinInput, setPinInput] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [staffList, setStaffList] = useState<StaffOption[]>([]);
  const [isTouchKeyboardOpen, setIsTouchKeyboardOpen] = useState(false);

  const trimmedConfiguredPin = (configuredSupervisorPin || '').trim();
  const hasConfiguredPin = trimmedConfiguredPin.length >= 4;
  const expectedPinLength = Math.max(4, trimmedConfiguredPin.length);

  useEffect(() => {
    if (!isOpen) return;
    setApproverName(initialApprover || currentUserName || '');
    setPinInput('');
    setErrorMsg('');
  }, [isOpen, initialApprover, currentUserName]);

  useEffect(() => {
    if (!isOpen || !orgId) return;
    let active = true;
    supabase
      .from('profiles')
      .select('id, full_name, role')
      .eq('organization_id', orgId)
      .order('full_name')
      .limit(30)
      .then(
        ({ data }) => {
          if (!active) return;
          const rows = (Array.isArray(data) ? data : []) as StaffOption[];
          setStaffList(rows.filter((r) => Boolean(r?.full_name?.trim())));
        },
        () => {
          if (active) setStaffList([]);
        }
      );
    return () => {
      active = false;
    };
  }, [isOpen, orgId]);

  if (!isOpen) return null;

  const handleDigit = (digit: string) => {
    setErrorMsg('');
    setPinInput((prev) => {
      if (prev.length >= expectedPinLength) return prev;
      return `${prev}${digit}`;
    });
  };

  const handleBackspace = () => {
    setErrorMsg('');
    setPinInput((prev) => prev.slice(0, -1));
  };

  const handleClearPin = () => {
    setErrorMsg('');
    setPinInput('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = approverName.trim();
    if (!cleanName) {
      setErrorMsg('يرجى تحديد أو كتابة اسم المسؤول عن الخصم');
      return;
    }
    if (!requirePin) {
      onConfirm(cleanName);
      return;
    }
    if (!hasConfiguredPin) {
      setErrorMsg('رمز تصريح المشرف (PIN) غير مضبوط في الإعدادات المالية. يرجى تعيينه أولاً.');
      return;
    }
    const cleanedPin = pinInput.trim().toUpperCase().replace(/^(SUP-|SUPERVISOR-|PIN-)/i, '');
    if (!cleanedPin) {
      setErrorMsg(`يرجى إدخال رمز تصريح المشرف (${expectedPinLength} أرقام)`);
      return;
    }
    if (cleanedPin.length < expectedPinLength) {
      setErrorMsg(`يرجى إدخال ${expectedPinLength} أرقام كاملة لرمز المشرف`);
      return;
    }
    if (cleanedPin !== trimmedConfiguredPin) {
      setErrorMsg('رمز تصريح المشرف (PIN) غير صحيح');
      setPinInput('');
      return;
    }
    onConfirm(cleanName);
  };

  return (
    <div className="fixed inset-0 z-[110] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4" dir="rtl">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-md max-h-[94dvh] flex flex-col overflow-hidden animate-in fade-in zoom-in duration-150">
        <div className="bg-gradient-to-r from-amber-600 to-orange-600 text-white p-3.5 sm:p-4 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 font-black text-base">
            <ShieldCheck size={20} />
            <span>تسجيل المسؤول عن الخصم ({percent}%)</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-white/10 text-white/80 hover:text-white transition"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-5 space-y-3 text-xs overflow-y-auto min-h-0">
          <div className="bg-amber-950/40 border border-amber-800/50 rounded-xl p-2.5 sm:p-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-amber-200 font-bold">
              <Percent size={16} className="text-amber-400" />
              <span>قيمة الخصم على الأصناف (بدون الدليفري):</span>
            </div>
            <span className="font-mono font-black text-base text-amber-300">
              -{discountAmount.toFixed(2)} {currencySymbol}
            </span>
          </div>

          {staffList.length > 0 && (
            <div>
              <label className="block font-bold text-slate-300 mb-1.5">اختر المسؤول عن الخصم:</label>
              <div
                className={
                  requirePin
                    ? 'flex flex-wrap gap-1.5 max-h-24 overflow-y-auto'
                    : 'grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-48 overflow-y-auto p-2 rounded-xl bg-slate-950/70 border border-slate-800'
                }
              >
                {staffList.map((st) => {
                  const isSelected = approverName.trim() === st.full_name.trim();
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => {
                        setApproverName(st.full_name);
                        setErrorMsg('');
                      }}
                      className={`px-2.5 py-2 rounded-lg border text-[11px] font-bold transition-all text-center ${
                        isSelected
                          ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-sm'
                          : 'bg-slate-950 text-slate-200 border-slate-700 hover:border-amber-500/60'
                      }`}
                    >
                      {st.full_name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label className="block font-bold text-slate-300 mb-1.5 flex items-center gap-1.5">
              <UserCheck size={14} className="text-emerald-400" />
              <span>اسم المسؤول عن الخصم *</span>
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                required
                value={approverName}
                onChange={(e) => {
                  setApproverName(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="اكتب اسم المشرف أو المسؤول عن الخصم..."
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white font-bold focus:border-amber-500 outline-none"
              />
              <button
                type="button"
                onClick={() => setIsTouchKeyboardOpen(true)}
                className="px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300 shrink-0"
                title="كتابة الاسم بكيبورد التاتش"
              >
                <Keyboard size={16} />
              </button>
            </div>
          </div>

          {requirePin &&
            (hasConfiguredPin ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-slate-300 flex items-center gap-1.5">
                    <Lock size={14} className="text-rose-400" />
                    <span>رمز تصريح المشرف ({expectedPinLength} أرقام / باركود المشرف) *</span>
                  </label>
                  <span className="font-mono text-[11px] font-bold text-amber-300">
                    {Math.min(pinInput.length, expectedPinLength)}/{expectedPinLength}
                  </span>
                </div>

                {/* مؤشر النقاط المرئي لرمز المشرف */}
                <div
                  aria-label="حالة إدخال رمز المشرف"
                  className={`flex items-center justify-center gap-3.5 h-11 rounded-xl border-2 transition-all ${
                    errorMsg ? 'border-rose-500 bg-rose-950/30' : 'border-slate-700 bg-slate-950'
                  }`}
                >
                  {Array.from({ length: expectedPinLength }).map((_, i) => (
                    <div
                      key={i}
                      className={`w-3.5 h-3.5 rounded-full transition-all ${
                        i < pinInput.length
                          ? errorMsg
                            ? 'bg-rose-400 scale-110'
                            : 'bg-amber-400 scale-110'
                          : 'bg-slate-700'
                      }`}
                    />
                  ))}
                </div>

                {/* حقل متوافق مع قارئ الباركود الليزري ولوحة المفاتيح دون إظهار كيبورد النظام على التاتش */}
                <input
                  type="password"
                  inputMode="none"
                  autoFocus
                  value={pinInput}
                  onChange={(e) => {
                    setPinInput(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="أدخل رمز المشرف المعتمد..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono font-bold text-center tracking-widest focus:border-rose-500 outline-none"
                />

                {/* لوحة أرقام التاتش لإدخال الرمز السري بسهولة بدون كيبورد */}
                <div
                  role="group"
                  aria-label="لوحة أرقام رمز المشرف"
                  className="grid grid-cols-3 gap-1.5 pt-0.5 select-none"
                  dir="ltr"
                >
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => handleDigit(digit)}
                      className="h-11 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white text-lg font-black font-mono border border-slate-700 transition-all shadow-sm"
                    >
                      {digit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={handleClearPin}
                    className="h-11 rounded-xl bg-amber-950/60 hover:bg-amber-900/70 active:scale-95 text-amber-300 text-xs font-black border border-amber-800/60 transition-all"
                  >
                    مسح
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDigit('0')}
                    className="h-11 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white text-lg font-black font-mono border border-slate-700 transition-all shadow-sm"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={handleBackspace}
                    aria-label="حذف رقم"
                    className="h-11 rounded-xl bg-rose-950/70 hover:bg-rose-900/80 active:scale-95 text-rose-300 text-xs font-black border border-rose-800/60 flex items-center justify-center gap-1 transition-all"
                  >
                    <Delete size={16} />
                    <span>حذف</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-700 text-rose-200 font-bold flex items-center gap-2">
                <AlertTriangle size={16} className="shrink-0 text-rose-400" />
                <span>رمز تصريح المشرف (PIN) غير مضبوط في الإعدادات المالية؛ يجب تعيينه (4 أرقام على الأقل) لاعتماد خصومات الكاشير.</span>
              </div>
            ))}

          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-950/60 border border-rose-700 text-rose-300 font-bold flex items-center gap-1.5">
              <AlertTriangle size={14} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="w-1/2 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={requirePin && !hasConfiguredPin}
              className="w-1/2 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-black shadow-lg"
            >
              اعتماد الخصم ({percent}%)
            </button>
          </div>
        </form>
      </div>

      <TouchKeyboardModal
        isOpen={isTouchKeyboardOpen}
        title="اسم المسؤول عن الخصم"
        initialValue={approverName}
        onClose={() => setIsTouchKeyboardOpen(false)}
        onConfirm={(val) => {
          setApproverName(val);
          setErrorMsg('');
          setIsTouchKeyboardOpen(false);
        }}
      />
    </div>
  );
}
