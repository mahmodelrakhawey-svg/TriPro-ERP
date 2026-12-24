import { useAuth } from '../../../../context/AuthContext';
import React, { useState } from 'react';
import { Coins, Loader2, LogOut, Calculator } from 'lucide-react';
import { TouchNumpadModal } from './TouchInputModals';
import './retailPosLayout.css';

export interface RetailPosShiftOpenViewProps {
  terminals: Record<string, any>[];
  selectedTerminal: Record<string, any> | null;
  setSelectedTerminal: (terminal: Record<string, any> | null) => void;
  openingBalance: number;
  setOpeningBalance: (val: number) => void;
  currencySymbol: string;
  isLoadingTerminals: boolean;
  isOpeningShift: boolean;
  onOpenShift: () => void;
}

export const RetailPosShiftOpenView: React.FC<RetailPosShiftOpenViewProps> = ({
  terminals,
  selectedTerminal,
  setSelectedTerminal,
  openingBalance,
  setOpeningBalance,
  currencySymbol,
  isLoadingTerminals,
  isOpeningShift,
  onOpenShift
}) => {
  const { logout } = useAuth();
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const [isOpeningNumpadOpen, setIsOpeningNumpadOpen] = useState(false);

  const handleLogout = async () => {
    if (!confirmingLogout) {
      setConfirmingLogout(true);
      return;
    }
    try {
      await logout();
    } catch {
      window.location.hash = '/login';
      window.location.reload();
    }
  };
  return (
    <div className="pos-shift-wrap flex-1 min-h-0 overflow-y-auto flex items-center justify-center bg-slate-900/50 print:hidden">
      <div className="pos-shift-card bg-slate-950 border border-slate-800 w-full max-w-md rounded-2xl shadow-2xl flex flex-col">
        <div className="w-14 h-14 bg-indigo-950 text-indigo-400 border border-indigo-900/50 rounded-2xl flex items-center justify-center mx-auto shadow-inner">
          <Coins size={28} />
        </div>
        
        <div className="text-center space-y-1.5">
          <h2 className="text-xl sm:text-2xl font-black text-white">بدء وردية الكاشير</h2>
          <p className="text-slate-400 text-xs sm:text-sm">الرجاء اختيار منفذ البيع الحالي وإدخال الرصيد الافتتاحي للدرج النقدي.</p>
        </div>

        {isLoadingTerminals ? (
          <div className="flex justify-center p-6">
            <Loader2 className="animate-spin text-indigo-500" size={32} />
          </div>
        ) : (
          <div className="space-y-3.5">
            <div>
              <label className="block text-xs font-black text-slate-400 mb-1.5">اختر جهاز الكاشير (الممر)</label>
              <select 
                className="w-full bg-white text-slate-900 border border-slate-300 rounded-xl px-3.5 py-2.5 font-bold focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30 outline-none"
                value={selectedTerminal?.id || ''}
                onChange={(e) => {
                  const selected = terminals.find(t => t.id === e.target.value);
                  setSelectedTerminal(selected ?? null);
                }}
              >
                <option value="">-- اختر الكاشير --</option>
                {terminals.map(t => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              {terminals.length === 0 && (
                <p className="mt-1.5 text-[11px] font-bold text-rose-400">
                  ⚠️ لا توجد نقاط بيع مرتبطة بخزينتك المصرح بها في هذا الفرع. يرجى مراجعة المدير لربط نقطة البيع بحساب الخزينة الصحيح.
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-black text-slate-400 mb-1.5">الرصيد الافتتاحي (عهدة البداية)</label>
              <div className="flex gap-2">
                <input 
                  type="number" 
                  value={openingBalance} 
                  onChange={e => setOpeningBalance(Math.max(0, Number(e.target.value) || 0))} 
                  className="flex-1 bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-center text-xl sm:text-2xl font-bold text-white focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
                  placeholder={`0.00 ${currencySymbol}`}
                />
                <button
                  type="button"
                  onClick={() => setIsOpeningNumpadOpen(true)}
                  className="px-3.5 rounded-xl bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 text-amber-300 font-black text-xs flex flex-col items-center justify-center gap-0.5 shrink-0 transition-all"
                  title="إدخال الرصيد عبر لوحة الأرقام التاتش"
                >
                  <Calculator size={17} />
                  <span>تاتش</span>
                </button>
              </div>
              <div className="grid grid-cols-4 gap-1.5 mt-2">
                {[0, 500, 1000, 2000].map(preset => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setOpeningBalance(preset)}
                    className={`py-1.5 rounded-lg text-xs font-black border transition-all ${
                      openingBalance === preset
                        ? 'bg-indigo-600/30 border-indigo-500 text-indigo-200'
                        : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {preset} {currencySymbol}
                  </button>
                ))}
              </div>
            </div>

            <TouchNumpadModal
              isOpen={isOpeningNumpadOpen}
              title="الرصيد الافتتاحي للدرج"
              subtitle="أدخل قيمة عهدة بداية الوردية"
              initialValue={openingBalance > 0 ? String(openingBalance) : ''}
              allowDecimal
              maxDecimalPlaces={2}
              minValue={0}
              unitLabel={currencySymbol}
              presets={[
                { label: '0 (بدون عهدة)', value: '0' },
                { label: `500 ${currencySymbol}`, value: '500' },
                { label: `1000 ${currencySymbol}`, value: '1000' }
              ]}
              onClose={() => setIsOpeningNumpadOpen(false)}
              onConfirm={(val) => {
                const parsed = Number(val);
                if (Number.isFinite(parsed) && parsed >= 0) {
                  setOpeningBalance(parsed);
                }
                setIsOpeningNumpadOpen(false);
              }}
            />

            <button 
              disabled={isOpeningShift || !selectedTerminal}
              onClick={onOpenShift}
              className="w-full bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-black py-3.5 rounded-xl shadow-lg shadow-indigo-500/10 transition-all flex justify-center items-center gap-2 text-base sm:text-lg"
            >
              {isOpeningShift && <Loader2 className="animate-spin" size={20} />}
              فتح الدرج وبدء البيع
            </button>

            <div className="pt-2 border-t border-slate-800/80 text-center flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={handleLogout}
                className={`flex-1 text-xs font-bold py-2 rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                  confirmingLogout
                    ? 'bg-rose-600 text-white hover:bg-rose-500'
                    : 'text-slate-400 hover:text-rose-400'
                }`}
              >
                <LogOut size={14} /> {confirmingLogout ? 'اضغط مرة أخرى لتأكيد الخروج' : 'تسجيل الخروج والدخول بيوزر آخر'}
              </button>
              {confirmingLogout && (
                <button
                  type="button"
                  onClick={() => setConfirmingLogout(false)}
                  className="text-xs px-3 py-2 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 font-bold"
                >
                  إلغاء
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default RetailPosShiftOpenView;
