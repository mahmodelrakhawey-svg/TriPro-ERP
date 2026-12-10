import React, { useEffect, useState } from 'react';
import { Delete, Check, X, Scale, Keyboard, Globe, Sparkles } from 'lucide-react';
import './retailPosLayout.css';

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
      className="fixed inset-0 bg-black/75 backdrop-blur-sm z-[120] flex items-center justify-center p-3 sm:p-4"
      dir="rtl"
    >
      <div className="bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col max-h-[94dvh]">
        <div className="p-3.5 sm:p-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div>
            <h3 className="font-black text-sm sm:text-base text-white">{title}</h3>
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

        <div className="p-4 sm:p-5 space-y-3 overflow-y-auto min-h-0">
          {/* Display */}
          <div className="bg-slate-950 border border-slate-800 rounded-2xl px-3.5 py-3 flex items-center justify-between">
            <span className="text-2xl sm:text-3xl font-black font-mono text-white tracking-wider truncate" dir="ltr">
              {value || '0'}
            </span>
            {unitLabel && (
              <span className="text-xs sm:text-sm font-black text-amber-400 bg-amber-950/50 border border-amber-800/50 px-2.5 py-1 rounded-lg">
                {unitLabel}
              </span>
            )}
          </div>

          {/* Live Electronic Scale Quick Button */}
          {liveScaleReading?.connected && liveScaleReading.weight > 0 && (
            <button
              type="button"
              onClick={() => onConfirm(liveScaleReading.weight.toFixed(3))}
              className="w-full py-2.5 px-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 transition-all"
            >
              <Scale size={17} />
              <span>اعتماد قراءة الميزان المباشرة: {liveScaleReading.weight.toFixed(3)} كجم</span>
            </button>
          )}

          {/* Presets (e.g. 0.250, 0.500, 1.000 kg) */}
          {presets && presets.length > 0 && (
            <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
              {presets.map(preset => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => onConfirm(preset.value)}
                  className="py-2 px-1.5 rounded-xl bg-amber-950/40 hover:bg-amber-900/60 border border-amber-700/50 text-amber-200 font-black text-[11px] sm:text-xs transition-all"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}

          {/* Numeric Keypad */}
          <div className="grid grid-cols-3 gap-2" dir="ltr">
            {keys.map(k => (
              <button
                key={k}
                type="button"
                onClick={() => handleDigit(k)}
                className="pos-numpad-key rounded-2xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white font-black font-mono border border-slate-700 transition-all"
              >
                {k}
              </button>
            ))}
            <button
              type="button"
              onClick={handleBackspace}
              className="pos-numpad-key rounded-2xl bg-rose-950/70 hover:bg-rose-900 active:scale-95 text-rose-300 font-black border border-rose-800/60 flex items-center justify-center transition-all"
              aria-label="حذف رقم"
            >
              <Delete size={20} />
            </button>
          </div>

          {validationError && (
            <div className="bg-rose-950/70 border border-rose-700/70 text-rose-200 text-xs font-bold px-3 py-2 rounded-xl text-center">
              {validationError}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5 pt-0.5">
            <button
              type="button"
              onClick={() => {
                setValue('');
                setValidationError(null);
              }}
              className="py-2.5 sm:py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-black text-xs sm:text-sm transition-all"
            >
              مسح
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="py-2.5 sm:py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 transition-all"
            >
              <Check size={17} />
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
      className="fixed inset-0 bg-black/75 backdrop-blur-sm z-[125] flex items-end sm:items-center justify-center p-2.5 sm:p-3"
      dir="rtl"
    >
      <div className="bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[94dvh]">
        {/* Header */}
        <div className="p-3 sm:p-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Keyboard size={18} className="text-amber-400 shrink-0" />
            <h3 className="font-black text-sm sm:text-base text-white truncate">{title}</h3>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {lang === 'en' && (
              <button
                type="button"
                onClick={() => setIsUpper(prev => !prev)}
                className={`px-2.5 py-1.5 rounded-xl border text-xs font-black transition-all ${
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
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-black text-sky-300 flex items-center gap-1.5"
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

        <div className="p-3 sm:p-4 space-y-2.5 overflow-y-auto min-h-0">
          {/* Text Preview */}
          <div className="flex gap-2">
            <input
              type={maskInput ? 'password' : 'text'}
              value={value}
              maxLength={maxLength}
              onChange={e => setValue(e.target.value)}
              placeholder={placeholder}
              className="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded-2xl px-3.5 py-2.5 text-base sm:text-lg font-bold text-white outline-none focus:border-amber-500"
            />
            <button
              type="button"
              onClick={() => setValue('')}
              className="px-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-black shrink-0"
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
              <div key={rowIdx} className="flex justify-center gap-1 sm:gap-1.5">
                {row.map(keyChar => (
                  <button
                    key={keyChar}
                    type="button"
                    onClick={() => appendText(keyChar)}
                    className="pos-touch-key flex-1 min-w-0 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white font-bold border border-slate-700 transition-all"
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
                className="px-4 sm:px-5 h-11 rounded-xl bg-rose-950/70 hover:bg-rose-900 border border-rose-800/60 text-rose-200 font-black text-xs sm:text-sm flex items-center gap-1.5 shrink-0"
              >
                <Delete size={16} /> مسح حرف
              </button>
              <button
                type="button"
                onClick={() => appendText(' ')}
                className="flex-1 h-11 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-black text-xs sm:text-sm"
              >
                مسافة (Space)
              </button>
              <button
                type="button"
                onClick={() => onConfirm(value.trim())}
                className="px-5 sm:px-7 h-11 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs sm:text-sm flex items-center gap-1.5 shadow-lg shadow-emerald-600/20 shrink-0"
              >
                <Check size={17} /> اعتماد
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
