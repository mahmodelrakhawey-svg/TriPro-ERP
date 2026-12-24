import React, { useEffect, useState } from 'react';
import { ShieldCheck, Percent, UserCheck, X, Lock, Keyboard, AlertTriangle } from 'lucide-react';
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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = approverName.trim();
    if (!cleanName) {
      setErrorMsg('يرجى تحديد أو كتابة اسم المسؤول عن الخصم');
      return;
    }
    if (!hasConfiguredPin) {
      setErrorMsg('رمز تصريح المشرف (PIN) غير مضبوط في الإعدادات المالية. يرجى تعيينه أولاً.');
      return;
    }
    const cleanedPin = pinInput.trim().toUpperCase().replace(/^(SUP-|SUPERVISOR-|PIN-)/i, '');
    if (cleanedPin !== trimmedConfiguredPin) {
      setErrorMsg('رمز تصريح المشرف (PIN) غير صحيح');
      return;
    }
    onConfirm(cleanName);
  };

  return (
    <div className="fixed inset-0 z-[110] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4" dir="rtl">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in duration-150">
        <div className="bg-gradient-to-r from-amber-600 to-orange-600 text-white p-4 flex items-center justify-between">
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

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          <div className="bg-amber-950/40 border border-amber-800/50 rounded-xl p-3 flex items-center justify-between">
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
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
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
                      className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold transition-all ${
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
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-white font-bold focus:border-amber-500 outline-none"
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

          {hasConfiguredPin ? (
            <div>
              <label className="block font-bold text-slate-300 mb-1.5 flex items-center gap-1.5">
                <Lock size={14} className="text-rose-400" />
                <span>رمز تصريح المشرف (PIN / باركود المشرف) *</span>
              </label>
              <input
                type="password"
                required
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="أدخل رمز المشرف المعتمد..."
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-white font-mono font-bold focus:border-rose-500 outline-none"
              />
            </div>
          ) : (
            <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-700 text-rose-200 font-bold flex items-center gap-2">
              <AlertTriangle size={16} className="shrink-0 text-rose-400" />
              <span>رمز تصريح المشرف (PIN) غير مضبوط في الإعدادات المالية؛ يجب تعيينه (4 أرقام على الأقل) لاعتماد خصومات الكاشير.</span>
            </div>
          )}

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
              disabled={!hasConfiguredPin}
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
