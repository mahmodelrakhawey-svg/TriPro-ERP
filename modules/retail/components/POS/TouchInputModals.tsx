import React, { useEffect, useState } from 'react';
import { Delete, Check, X, Scale, Keyboard, Globe, Sparkles } from 'lucide-react';

export interface TouchNumpadModalProps {
  isOpen: boolean;
  title: string;
  subtitle?: string;
  initialValue?: string;
  allowDecimal?: boolean;
  maxDecimalPlaces?: number;
  minValue?: number;
  maxValue?: number;
  allowEmpty?: boolean;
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
  maxDecimalPlaces,
  minValue,
  maxValue,
  allowEmpty = false,
  unitLabel,
  presets,
  liveScaleReading,
  onClose,
  onConfirm,
}) => {
  const [value, setValue] = useState(initialValue);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setValue(initialValue);
      setValidationError(null);
    }
  }, [isOpen, initialValue]);

  if (!isOpen) return null;

  const handleDigit = (char: string) => {
    setValidationError(null);
    if (char === '.' && (!allowDecimal || value.includes('.'))) return;
    if (maxDecimalPlaces !== undefined && value.includes('.')) {
      const decimals = value.split('.')[1] || '';
      if (decimals.length >= maxDecimalPlaces) return;
    }
    if (value === '0' && char !== '.' && char !== '00') {
      setValue(char);
      return;
    }
    if (value === '' && char === '.') {
      setValue('0.');
      return;
    }
    setValue(prev => `${prev}${char}`);
  };

  const handleBackspace = () => {
    setValidationError(null);
    setValue(prev => prev.slice(0, -1));
  };

  const handleConfirm = () => {
    const trimmed = value.trim();
    if (!trimmed) {
      if (allowEmpty) {
        onConfirm('');
        return;
      }
      setValidationError('يرجى إدخال قيمة صحيحة قبل التأكيد');
      return;
    }

    const numericValue = Number(trimmed);
    if (!Number.isFinite(numericValue)) {
      setValidationError('القيمة المدخلة غير صالحة');
      return;
    }
    if (minValue !== undefined && numericValue < minValue) {
      setValidationError(`يجب أن تكون القيمة ${minValue} على الأقل`);
      return;
    }
    if (maxValue !== undefined && numericValue > maxValue) {
      setValidationError(`الحد الأقصى المسموح به هو ${maxValue}`);
      return;
    }

    onConfirm(trimmed);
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

          {validationError && (
            <div className="bg-rose-950/70 border border-rose-700/70 text-rose-200 text-xs font-bold px-3.5 py-2 rounded-xl text-center">
              {validationError}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              onClick={() => {
                setValue('');
                setValidationError(null);
              }}
              className="py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-black text-sm transition-all"
            >
              مسح
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-black text-sm flex items-center justify-center gap-2 transition-all"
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
  maxLength?: number;
  maskInput?: boolean;
  initialLang?: 'ar' | 'en';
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
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm', '_', '.'],
];

const SYMBOL_ROW = ['-', '/', ':', '+', '(', ')', '@', '!', "'", '❤️'];

/**
 * كيبورد شاشة اللمس الكامل (عربي / إنجليزي + أرقام ورموز) للفروع التي لا تحتوي على لوحة مفاتيح
 */
export const TouchKeyboardModal: React.FC<TouchKeyboardModalProps> = ({
  isOpen,
  title,
  placeholder = 'اكتب هنا...',
  initialValue = '',
  quickPresets,
  maxLength,
  maskInput = false,
  initialLang = 'ar',
  onClose,
  onConfirm,
}) => {
  const [value, setValue] = useState(initialValue);
  const [lang, setLang] = useState<'ar' | 'en'>(initialLang);
  const [isUpper, setIsUpper] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setValue(initialValue);
      setLang(initialLang);
    }
  }, [isOpen, initialValue, initialLang]);

  if (!isOpen) return null;

  const appendText = (chunk: string) => {
    setValue(prev => {
      const next = `${prev}${chunk}`;
      return maxLength !== undefined ? next.slice(0, maxLength) : next;
    });
  };

  const baseRows = lang === 'ar' ? ARABIC_ROWS : ENGLISH_ROWS;
  const rows = [
    ...baseRows.map(row =>
      lang === 'en' && isUpper ? row.map(ch => ch.toUpperCase()) : row
    ),
    SYMBOL_ROW
  ];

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
            {lang === 'en' && (
              <button
                type="button"
                onClick={() => setIsUpper(prev => !prev)}
                className={`px-3 py-1.5 rounded-xl border text-xs font-black transition-all ${
                  isUpper
                    ? 'bg-amber-600 border-amber-500 text-white'
                    : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {isUpper ? 'ABC كبير' : 'abc صغير'}
              </button>
            )}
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
              type={maskInput ? 'password' : 'text'}
              value={value}
              maxLength={maxLength}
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
                    setValue(prev => {
                      const next = prev ? `${prev} ${preset}`.trim() : preset;
                      return maxLength !== undefined ? next.slice(0, maxLength) : next;
                    })
                  }
                  className="px-2.5 py-1 rounded-xl bg-amber-950/50 hover:bg-amber-900/70 border border-amber-700/50 text-amber-200 text-xs font-bold transition-all"
                >
                  + {preset}
                </button>
              ))}
            </div>
          )}

          {/* Keys Grid */}
          <div className="space-y-1.5 select-none" dir="ltr">
            {rows.map((row, rowIdx) => (
              <div key={rowIdx} className="flex justify-center gap-1.5">
                {row.map(keyChar => (
                  <button
                    key={keyChar}
                    type="button"
                    onClick={() => appendText(keyChar)}
                    className="flex-1 min-w-[2rem] h-11 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white font-bold text-base border border-slate-700 transition-all"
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
                onClick={() => appendText(' ')}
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
