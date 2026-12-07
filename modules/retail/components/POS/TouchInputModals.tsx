import React, { useEffect, useState } from 'react';
import { Delete, Check, X, Scale, Keyboard, Globe, Sparkles } from 'lucide-react';

export interface TouchNumpadModalProps {
  isOpen: boolean;
  title: string;
  subtitle?: string;
  initialValue?: string;
  allowDecimal?: boolean;
  unitLabel?: string;
  presets?: Array<{ label: string; value: string }>;
  liveScaleReading?: { connected: boolean; weight: number };
  onClose: () => void;
  onConfirm: (value: string) => void;
}

/**
 * لوحة أرقام باللمس (Touch Numpad) لإدخال الأوزان والكميات والمبالغ والباركود بدون كيبورد
 */
export const TouchNumpadModal: React.FC<TouchNumpadModalProps> = ({
  isOpen,
  title,
  subtitle,
  initialValue = '',
  allowDecimal = true,
  unitLabel,
  presets,
  liveScaleReading,
  onClose,
  onConfirm,
}) => {
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    if (isOpen) {
      setValue(initialValue);
    }
  }, [isOpen, initialValue]);

  if (!isOpen) return null;

  const handleDigit = (char: string) => {
    if (char === '.' && (!allowDecimal || value.includes('.'))) return;
    if (value === '0' && char !== '.') {
      setValue(char);
      return;
    }
    setValue(prev => `${prev}${char}`);
  };

  const handleBackspace = () => {
    setValue(prev => prev.slice(0, -1));
  };

  const handleConfirm = () => {
    if (!value.trim()) return;
    onConfirm(value.trim());
  };

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', allowDecimal ? '.' : '00', '0'];

  return (
    <div
      className="fixed inset-0 bg-black/75 backdrop-blur-sm z-[120] flex items-center justify-center p-4"
      dir="rtl"
    >
      <div className="bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl w-full max-w-md overflow-hidden">
        <div className="p-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="font-black text-base text-white">{title}</h3>
            {subtitle && <p className="text-xs text-slate-400 mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white transition-all"
            aria-label="إغلاق لوحة الأرقام"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Display */}
          <div className="bg-slate-950 border border-slate-800 rounded-2xl px-4 py-4 flex items-center justify-between">
            <span className="text-3xl font-black font-mono text-white tracking-wider truncate" dir="ltr">
              {value || '0'}
            </span>
            {unitLabel && (
              <span className="text-sm font-black text-amber-400 bg-amber-950/50 border border-amber-800/50 px-2.5 py-1 rounded-lg">
                {unitLabel}
              </span>
            )}
          </div>

          {/* Live Electronic Scale Quick Button */}
          {liveScaleReading?.connected && liveScaleReading.weight > 0 && (
            <button
              type="button"
              onClick={() => onConfirm(liveScaleReading.weight.toFixed(3))}
              className="w-full py-3 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 transition-all"
            >
              <Scale size={18} />
              <span>اعتماد قراءة الميزان المباشرة: {liveScaleReading.weight.toFixed(3)} كجم</span>
            </button>
          )}

          {/* Presets (e.g. 0.250, 0.500, 1.000 kg) */}
          {presets && presets.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {presets.map(preset => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => onConfirm(preset.value)}
                  className="py-2.5 px-2 rounded-xl bg-amber-950/40 hover:bg-amber-900/60 border border-amber-700/50 text-amber-200 font-black text-xs transition-all"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}

          {/* Numeric Keypad */}
          <div className="grid grid-cols-3 gap-2.5" dir="ltr">
            {keys.map(k => (
              <button
                key={k}
                type="button"
                onClick={() => handleDigit(k)}
                className="h-14 rounded-2xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white font-black font-mono text-2xl border border-slate-700 transition-all"
              >
                {k}
              </button>
            ))}
            <button
              type="button"
              onClick={handleBackspace}
              className="h-14 rounded-2xl bg-rose-950/70 hover:bg-rose-900 active:scale-95 text-rose-300 font-black text-lg border border-rose-800/60 flex items-center justify-center transition-all"
              aria-label="حذف رقم"
            >
              <Delete size={22} />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              onClick={() => setValue('')}
              className="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-black text-sm transition-all"
            >
              مسح
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={!value.trim()}
              className="py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-black text-sm flex items-center justify-center gap-2 transition-all"
            >
              <Check size={18} />
              <span>تأكيد</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export interface TouchKeyboardModalProps {
  isOpen: boolean;
  title: string;
  placeholder?: string;
  initialValue?: string;
  quickPresets?: string[];
  onClose: () => void;
  onConfirm: (value: string) => void;
}

const ARABIC_ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['ض', 'ص', 'ث', 'ق', 'ف', 'غ', 'ع', 'ه', 'خ', 'ح', 'ج', 'د'],
  ['ش', 'س', 'ي', 'ب', 'ل', 'ا', 'ت', 'ن', 'م', 'ك', 'ط'],
  ['ئ', 'ء', 'ؤ', 'ر', 'لا', 'ى', 'ة', 'و', 'ز', 'ظ', 'ذ'],
];

const ENGLISH_ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M', '-', '.'],
];

/**
 * كيبورد شاشة اللمس الكامل (عربي / إنجليزي + أرقام) للفروع التي لا تحتوي على لوحة مفاتيح
 */
export const TouchKeyboardModal: React.FC<TouchKeyboardModalProps> = ({
  isOpen,
  title,
  placeholder = 'اكتب هنا...',
  initialValue = '',
  quickPresets,
  onClose,
  onConfirm,
}) => {
  const [value, setValue] = useState(initialValue);
  const [lang, setLang] = useState<'ar' | 'en'>('ar');

  useEffect(() => {
    if (isOpen) {
      setValue(initialValue);
    }
  }, [isOpen, initialValue]);

  if (!isOpen) return null;

  const rows = lang === 'ar' ? ARABIC_ROWS : ENGLISH_ROWS;

  return (
    <div
      className="fixed inset-0 bg-black/75 backdrop-blur-sm z-[125] flex items-end sm:items-center justify-center p-3"
      dir="rtl"
    >
      <div className="bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl w-full max-w-3xl overflow-hidden">
        {/* Header */}
        <div className="p-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard size={18} className="text-amber-400" />
            <h3 className="font-black text-base text-white">{title}</h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLang(prev => (prev === 'ar' ? 'en' : 'ar'))}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-black text-sky-300 flex items-center gap-1.5"
            >
              <Globe size={14} />
              <span>{lang === 'ar' ? 'EN إنجليزي' : 'عربي'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white"
              aria-label="إغلاق الكيبورد"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-3">
          {/* Text Preview */}
          <div className="flex gap-2">
            <input
              type="text"
              value={value}
              onChange={e => setValue(e.target.value)}
              placeholder={placeholder}
              className="flex-1 bg-slate-950 border border-slate-700 rounded-2xl px-4 py-3 text-lg font-bold text-white outline-none focus:border-amber-500"
            />
            <button
              type="button"
              onClick={() => setValue('')}
              className="px-4 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-black"
            >
              مسح
            </button>
          </div>

          {/* Quick Pastry Note Presets */}
          {quickPresets && quickPresets.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              <span className="text-[11px] font-bold text-amber-400 flex items-center gap-1 ml-1">
                <Sparkles size={12} /> اختصارات سريعة:
              </span>
              {quickPresets.map(preset => (
                <button
                  key={preset}
                  type="button"
                  onClick={() =>
                    setValue(prev => (prev ? `${prev} ${preset}`.trim() : preset))
                  }
                  className="px-2.5 py-1 rounded-xl bg-amber-950/50 hover:bg-amber-900/70 border border-amber-700/50 text-amber-200 text-xs font-bold transition-all"
                >
                  + {preset}
                </button>
              ))}
            </div>
          )}

          {/* Keys Grid */}
          <div className="space-y-2 select-none" dir="ltr">
            {rows.map((row, rowIdx) => (
              <div key={rowIdx} className="flex justify-center gap-1.5">
                {row.map(keyChar => (
                  <button
                    key={keyChar}
                    type="button"
                    onClick={() => setValue(prev => prev + keyChar)}
                    className="flex-1 min-w-[2.1rem] h-12 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white font-bold text-base border border-slate-700 transition-all"
                  >
                    {keyChar}
                  </button>
                ))}
              </div>
            ))}

            {/* Bottom Action Row */}
            <div className="flex gap-2 pt-1" dir="rtl">
              <button
                type="button"
                onClick={() => setValue(prev => prev.slice(0, -1))}
                className="px-5 h-12 rounded-xl bg-rose-950/70 hover:bg-rose-900 border border-rose-800/60 text-rose-200 font-black text-sm flex items-center gap-1.5"
              >
                <Delete size={16} /> مسح حرف
              </button>
              <button
                type="button"
                onClick={() => setValue(prev => `${prev} `)}
                className="flex-1 h-12 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-black text-sm"
              >
                مسافة (Space)
              </button>
              <button
                type="button"
                onClick={() => onConfirm(value.trim())}
                className="px-7 h-12 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm flex items-center gap-1.5 shadow-lg shadow-emerald-600/20"
              >
                <Check size={18} /> اعتماد
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
