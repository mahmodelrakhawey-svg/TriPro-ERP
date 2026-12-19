import { logger } from '../utils/logger';
import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { 
  Search, X, Truck, Phone, FileText, Plus, Edit2, RefreshCw, 
  Check, Hash, User, ChevronDown, Sparkles, MapPin, Building,
  DollarSign, Loader2
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAccounting } from '../context/AccountingContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../supabaseClient';
import { fetchSingleSupplierBalance } from '../services/balanceService';
import { getActiveOrgIdSync, resolveActiveOrgId } from '../services/tenantContext';
import { secureStorage } from '../utils/securityMiddleware';

export interface SupplierOption {
  id: string;
  name: string;
  code?: string | null;
  phone?: string | null;
  tax_number?: string | null;
  taxId?: string | null;
  address?: string | null;
  contact_person?: string | null;
  contactPerson?: string | null;
  opening_balance?: number | null;
  balance?: number | null;
  email?: string | null;
  [key: string]: any;
}

export interface SupplierSearchSelectProps {
  value: string;
  onChange: (supplierId: string, supplier?: SupplierOption) => void;
  suppliers?: SupplierOption[];
  label?: React.ReactNode;
  required?: boolean;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  autoFocus?: boolean;
  theme?: 'emerald' | 'blue' | 'purple' | 'slate';
  appearance?: 'light' | 'dark';
  showBalance?: boolean;
  showQuickAdd?: boolean;
  showQuickEdit?: boolean;
  showStatementButton?: boolean;
  overrideBalance?: number | null;
}

const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const EASTERN_ARABIC_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

// 🚀 دالة تطبيع فائقة السرعة للغة العربية والأرقام
export const normalizeArabic = (text: string): string => {
  if (!text) return '';
  return text
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // إزالة علامات التشكيل والتطويل
    .replace(/[أإآٱ]/g, 'ا')                    // توحيد الألف
    .replace(/ة/g, 'ه')                         // توحيد التاء المربوطة
    .replace(/[ىي]/g, 'ي')                      // توحيد الألف المقصورة والياء
    .replace(/[٠-٩]/g, d => String(ARABIC_INDIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, d => String(EASTERN_ARABIC_DIGITS.indexOf(d)))
    .toLowerCase()
    .trim();
};

const toArabicAwarePattern = (word: string): string => {
  return word
    .split('')
    .map(ch => {
      if (ch === 'ا') return '[اأإآٱ]';
      if (ch === 'ه') return '[ةه]';
      if (ch === 'ي') return '[ىي]';
      if (ch >= '0' && ch <= '9') {
        const idx = Number(ch);
        return `[${ch}${ARABIC_INDIC_DIGITS[idx]}${EASTERN_ARABIC_DIGITS[idx]}]`;
      }
      return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('[\\u064B-\\u065F\\u0670\\u0640]*');
};

// مكون تظليل الحروف المطابقة
export const HighlightedText: React.FC<{ text: string; query: string }> = ({ text, query }) => {
  if (!text) return null;
  const cleanQuery = normalizeArabic(query);
  if (!cleanQuery) return <span>{text}</span>;

  const words = cleanQuery.split(/\s+/).filter(w => w.length > 0);
  if (words.length === 0) return <span>{text}</span>;

  const regexPattern = words.map(toArabicAwarePattern).join('|');
  try {
    const parts = text.split(new RegExp(`(${regexPattern})`, 'gi'));
    return (
      <span>
        {parts.map((part, i) => {
          const isMatch = words.some(w => normalizeArabic(w) === normalizeArabic(part));
          return isMatch ? (
            <mark key={i} className="bg-amber-300 text-slate-950 rounded-sm px-0.5 font-bold">
              {part}
            </mark>
          ) : (
            <span key={i}>{part}</span>
          );
        })}
      </span>
    );
  } catch {
    return <span>{text}</span>;
  }
};

const RECENT_SUPPLIERS_KEY = 'tripro_recent_suppliers';

export interface IndexedSupplier {
  supplier: SupplierOption;
  code: string;
  normCode: string;
  normName: string;
  nameWords: string[];
  phone: string;
  compactPhone: string;
  taxNumber: string;
  compactTax: string;
  contact: string;
  fullSearchable: string;
  compactSearchable: string;
}

export function buildIndexedSupplier(s: SupplierOption): IndexedSupplier {
  const code = s.code ? String(s.code).trim() : '';
  const normCode = normalizeArabic(code);
  const name = s.name || '';
  const normName = normalizeArabic(name);
  const phone = s.phone ? String(s.phone).trim() : '';
  const normPhone = normalizeArabic(phone);
  const compactPhone = normPhone.replace(/[\s\-()+]/g, '');
  const taxNumber = String(s.tax_number || s.taxId || '').trim();
  const normTax = normalizeArabic(taxNumber);
  const compactTax = normTax.replace(/[\s\-]/g, '');
  const contact = String(s.contact_person || s.contactPerson || '').trim();
  const normContact = normalizeArabic(contact);
  const normAddress = normalizeArabic(s.address || '');
  const email = (s.email || '').toLowerCase().trim();

  // التعامل مع ألـ التعريف
  const nameWords = normName.split(/\s+/).filter(Boolean);
  const variations = nameWords.map(w => (w.startsWith('ال') && w.length > 3 ? w.slice(2) : `ال${w}`)).join(' ');

  const fullSearchable = `${normCode} ${normName} ${variations} ${normPhone} ${normTax} ${normContact} ${normAddress} ${email}`.toLowerCase();
  const compactSearchable = `${normCode.replace(/[\s\-]/g, '')} ${compactPhone} ${compactTax}`;

  return {
    supplier: s,
    code,
    normCode,
    normName,
    nameWords,
    phone,
    compactPhone,
    taxNumber,
    compactTax,
    contact,
    fullSearchable,
    compactSearchable
  };
}

export function filterAndRankSuppliers(
  indexed: IndexedSupplier[],
  query: string,
  recentIds: string[] = []
): IndexedSupplier[] {
  const cleanQuery = normalizeArabic(query);
  if (!cleanQuery) return indexed;

  const tokens = cleanQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return indexed;

  const compactQuery = cleanQuery.replace(/[\s\-]/g, '');
  const recentSet = new Set(recentIds.map(String));

  const scored: Array<{ item: IndexedSupplier; score: number; idx: number }> = [];

  for (let idx = 0; idx < indexed.length; idx++) {
    const item = indexed[idx];
    const matchesAll = tokens.every(token => {
      if (item.fullSearchable.includes(token)) return true;
      if (token.startsWith('ال') && token.length > 3 && item.fullSearchable.includes(token.slice(2))) return true;
      const compactTok = token.replace(/[\s\-]/g, '');
      if (compactTok.length >= 2 && item.compactSearchable.includes(compactTok)) return true;
      return false;
    });

    if (!matchesAll) continue;

    let score = 0;
    if (item.normCode && item.normCode === cleanQuery) score += 120;
    else if (item.normName === cleanQuery) score += 110;
    else if (item.normCode && item.normCode.startsWith(cleanQuery)) score += 80;
    else if (item.normName.startsWith(cleanQuery)) score += 70;
    else if (item.nameWords.some(w => w.startsWith(cleanQuery))) score += 50;
    else if (compactQuery && (item.compactPhone.startsWith(compactQuery) || item.compactTax.startsWith(compactQuery))) score += 45;
    else if (item.normName.includes(cleanQuery)) score += 30;

    if (recentSet.has(String(item.supplier.id))) score += 10;

    scored.push({ item, score, idx });
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
  return scored.map(entry => entry.item);
}

export const SupplierSearchSelect: React.FC<SupplierSearchSelectProps> = ({
  value,
  onChange,
  suppliers: propSuppliers,
  label = 'المورد',
  required = false,
  placeholder = 'ابحث باسم المورد، الكود، الهاتف، أو الرقم الضريبي...',
  disabled = false,
  className = '',
  autoFocus = false,
  theme = 'emerald',
  appearance = 'light',
  showBalance = true,
  showQuickAdd = true,
  showQuickEdit = true,
  showStatementButton = true,
  overrideBalance
}) => {
  const navigate = useNavigate();
  const { 
    suppliers: contextSuppliers, 
    addSupplier, 
    updateSupplier, 
    currentUser, 
    currentSelectedOrgId, 
    refreshData 
  } = useAccounting();
  const { showToast } = useToast();

  const suppliersList = propSuppliers || contextSuppliers || [];
  const isDark = appearance === 'dark';

  // Theme configuration
  const themeStyles = useMemo(() => {
    switch (theme) {
      case 'blue':
        return {
          primary: isDark ? 'text-blue-400' : 'text-blue-600',
          bgPrimary: 'bg-blue-600',
          bgLight: isDark ? 'bg-blue-950/70' : 'bg-blue-50',
          borderActive: 'border-blue-500 focus:border-blue-500 focus:ring-blue-100',
          hoverBg: isDark ? 'hover:bg-blue-950/50' : 'hover:bg-blue-50',
          badge: isDark ? 'bg-blue-950/80 text-blue-300 border-blue-800/70' : 'bg-blue-100 text-blue-800 border-blue-200',
          ring: isDark ? 'focus:ring-blue-950' : 'focus:ring-blue-200'
        };
      case 'purple':
        return {
          primary: isDark ? 'text-purple-400' : 'text-purple-600',
          bgPrimary: 'bg-purple-600',
          bgLight: isDark ? 'bg-purple-950/70' : 'bg-purple-50',
          borderActive: 'border-purple-500 focus:border-purple-500 focus:ring-purple-100',
          hoverBg: isDark ? 'hover:bg-purple-950/50' : 'hover:bg-purple-50',
          badge: isDark ? 'bg-purple-950/80 text-purple-300 border-purple-800/70' : 'bg-purple-100 text-purple-800 border-purple-200',
          ring: isDark ? 'focus:ring-purple-950' : 'focus:ring-purple-200'
        };
      case 'slate':
        return {
          primary: isDark ? 'text-slate-300' : 'text-slate-700',
          bgPrimary: 'bg-slate-800',
          bgLight: isDark ? 'bg-slate-800' : 'bg-slate-100',
          borderActive: 'border-slate-500 focus:border-slate-500 focus:ring-slate-100',
          hoverBg: isDark ? 'hover:bg-slate-800' : 'hover:bg-slate-100',
          badge: isDark ? 'bg-slate-800 text-slate-200 border-slate-700' : 'bg-slate-100 text-slate-800 border-slate-200',
          ring: isDark ? 'focus:ring-slate-800' : 'focus:ring-slate-200'
        };
      case 'emerald':
      default:
        return {
          primary: isDark ? 'text-emerald-400' : 'text-emerald-600',
          bgPrimary: 'bg-emerald-600',
          bgLight: isDark ? 'bg-emerald-950/70' : 'bg-emerald-50',
          borderActive: 'border-emerald-500 focus:border-emerald-500 focus:ring-emerald-100',
          hoverBg: isDark ? 'hover:bg-emerald-950/50' : 'hover:bg-emerald-50',
          badge: isDark ? 'bg-emerald-950/80 text-emerald-300 border-emerald-800/70' : 'bg-emerald-100 text-emerald-800 border-emerald-200',
          ring: isDark ? 'focus:ring-emerald-950' : 'focus:ring-emerald-200'
        };
    }
  }, [theme, isDark]);

  const [searchTerm, setSearchTerm] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [isRefreshingBalance, setIsRefreshingBalance] = useState(false);
  const [currentBalance, setCurrentBalance] = useState<number | null>(null);
  const [recentSupplierIds, setRecentSupplierIds] = useState<string[]>([]);

  // Modals
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [isQuickEditOpen, setIsQuickEditOpen] = useState(false);
  const [quickAddSubmitting, setQuickAddSubmitting] = useState(false);
  const [newSupplierForm, setNewSupplierForm] = useState({
    name: '',
    code: '',
    phone: '',
    tax_number: '',
    address: '',
    opening_balance: 0
  });
  const [editSupplierForm, setEditSupplierForm] = useState({
    name: '',
    code: '',
    phone: '',
    tax_number: '',
    address: ''
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // تحميل الموردين الأحدث من secureStorage
  useEffect(() => {
    try {
      const saved = secureStorage.getItem<string[]>(RECENT_SUPPLIERS_KEY);
      if (Array.isArray(saved)) {
        setRecentSupplierIds(saved);
      }
    } catch {}
  }, []);

  const saveRecentSupplier = (id: string) => {
    try {
      const updated = [id, ...recentSupplierIds.filter(item => item !== id)].slice(0, 5);
      setRecentSupplierIds(updated);
      secureStorage.setItem(RECENT_SUPPLIERS_KEY, updated);
    } catch {}
  };

  // المورد المختار حالياً
  const selectedSupplier = useMemo(() => {
    return suppliersList.find(s => String(s.id) === String(value));
  }, [suppliersList, value]);

  // جلب رصيد المورد المختار تلقائياً بدقة تشمل قيود اليومية
  const loadSupplierBalance = useCallback(async (supplierId: string, supplierName?: string, forceRefresh = false) => {
    if (!supplierId) {
      setCurrentBalance(null);
      return;
    }
    const explicitOrgId = currentSelectedOrgId || (currentUser as any)?.organization_id;
    const orgId = getActiveOrgIdSync(explicitOrgId) || await resolveActiveOrgId(explicitOrgId);
    if (!orgId) return;

    setIsRefreshingBalance(true);
    try {
      // استدعاء دالة الرصيد المباشرة الفائقة الدقة المطابقة لكشف الحساب
      const bal = await fetchSingleSupplierBalance(supplierId, orgId, supplierName, forceRefresh);
      setCurrentBalance(bal);
    } catch (err) {
      logger.warn('Could not fetch supplier balance:', err);
    } finally {
      setIsRefreshingBalance(false);
    }
  }, [currentSelectedOrgId, currentUser]);

  useEffect(() => {
    if (selectedSupplier) {
      loadSupplierBalance(selectedSupplier.id, selectedSupplier.name);
    } else {
      setCurrentBalance(null);
    }
  }, [selectedSupplier, loadSupplierBalance]);

  useEffect(() => {
    if (!selectedSupplier || overrideBalance !== undefined) return;
    const handleInvalidated = () => {
      loadSupplierBalance(selectedSupplier.id, selectedSupplier.name, true);
    };
    window.addEventListener('tripro:balance-invalidated', handleInvalidated);
    return () => window.removeEventListener('tripro:balance-invalidated', handleInvalidated);
  }, [selectedSupplier, overrideBalance, loadSupplierBalance]);

  // 🚀 الفهرسة المسبقة الفائقة السرعة في الذاكرة
  const indexedSuppliers = useMemo(() => {
    return suppliersList.map(buildIndexedSupplier);
  }, [suppliersList]);

  // 🚀 التصفية والترتيب الذكي حسب درجة التطابق وأحدث التعاملات
  const filteredSuppliers = useMemo(() => {
    return filterAndRankSuppliers(indexedSuppliers, searchTerm, recentSupplierIds);
  }, [indexedSuppliers, searchTerm, recentSupplierIds]);

  // حصر المعروض لأول 50 مورد للحفاظ على 60fps
  const visibleItems = useMemo(() => {
    return filteredSuppliers.slice(0, 50);
  }, [filteredSuppliers]);

  // قائمة الموردين الأكثر تعاملاً
  const recentSuppliers = useMemo(() => {
    if (recentSupplierIds.length === 0) return [];
    return recentSupplierIds
      .map(id => suppliersList.find(s => String(s.id) === String(id)))
      .filter((s): s is SupplierOption => Boolean(s));
  }, [recentSupplierIds, suppliersList]);

  const canQuickAdd = showQuickAdd && typeof addSupplier === 'function';
  const canQuickEdit = showQuickEdit && typeof updateSupplier === 'function';

  const openAndFocusSearch = () => {
    setIsOpen(true);
    setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
  };

  // ضبط المؤشر عند تغير نتائج البحث
  useEffect(() => {
    setHighlightedIndex(0);
  }, [filteredSuppliers]);

  const handleSelect = (supplier: SupplierOption) => {
    onChange(supplier.id, supplier);
    saveRecentSupplier(supplier.id);
    setIsOpen(false);
    setSearchTerm('');
  };

  const handleClear = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    onChange('');
    setSearchTerm('');
    setCurrentBalance(null);
    setIsOpen(false);
    setTimeout(() => {
      inputRef.current?.focus();
    }, 50);
  };

  // التحكم بلوحة المفاتيح
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex(prev => (prev + 1 < visibleItems.length ? prev + 1 : 0));
      scrollHighlightedIntoView(highlightedIndex + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex(prev => (prev > 0 ? prev - 1 : visibleItems.length - 1));
      scrollHighlightedIntoView(highlightedIndex - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (visibleItems[highlightedIndex]) {
        handleSelect(visibleItems[highlightedIndex].supplier);
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
    }
  };

  const scrollHighlightedIntoView = (index: number) => {
    if (!listRef.current) return;
    const items = listRef.current.querySelectorAll('.supplier-select-item');
    if (items[index]) {
      (items[index] as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  };

  // إغلاق القائمة عند النقر خارجها
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // إضافة مورد جديد سريع
  const handleQuickAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSupplierForm.name.trim()) {
      showToast('يرجى إدخال اسم المورد', 'warning');
      return;
    }

    setQuickAddSubmitting(true);
    try {
      const created = await addSupplier({
        name: newSupplierForm.name.trim(),
        code: newSupplierForm.code.trim() || null,
        phone: newSupplierForm.phone.trim() || null,
        tax_number: newSupplierForm.tax_number.trim() || null,
        address: newSupplierForm.address.trim() || null,
        opening_balance: Number(newSupplierForm.opening_balance || 0)
      });

      if (created && created.id) {
        onChange(created.id, created);
        saveRecentSupplier(created.id);
        setIsQuickAddOpen(false);
        setNewSupplierForm({ name: '', code: '', phone: '', tax_number: '', address: '', opening_balance: 0 });
        showToast(`تمت إضافة واختيار المورد "${created.name}" بنجاح ✅`, 'success');
        if (refreshData) refreshData();
      }
    } catch (err) {
      showToast('تعذر إضافة المورد: ' + (err.message || ''), 'error');
    } finally {
      setQuickAddSubmitting(false);
    }
  };

  // تعديل بيانات المورد المختار
  const handleQuickEditOpen = () => {
    if (!selectedSupplier) return;
    setEditSupplierForm({
      name: selectedSupplier.name || '',
      code: selectedSupplier.code || '',
      phone: selectedSupplier.phone || '',
      tax_number: selectedSupplier.tax_number || selectedSupplier.taxId || '',
      address: selectedSupplier.address || ''
    });
    setIsQuickEditOpen(true);
  };

  const handleQuickEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSupplier) return;
    if (!editSupplierForm.name.trim()) {
      showToast('يرجى إدخال اسم المورد', 'warning');
      return;
    }

    setQuickAddSubmitting(true);
    try {
      await updateSupplier(selectedSupplier.id, {
        name: editSupplierForm.name.trim(),
        code: editSupplierForm.code.trim() || null,
        phone: editSupplierForm.phone.trim() || null,
        tax_number: editSupplierForm.tax_number.trim() || null,
        address: editSupplierForm.address.trim() || null
      });

      showToast('تم تحديث بيانات المورد بنجاح ✅', 'success');
      setIsQuickEditOpen(false);
      if (refreshData) refreshData();
    } catch (err) {
      showToast('تعذر تحديث المورد: ' + (err.message || ''), 'error');
    } finally {
      setQuickAddSubmitting(false);
    }
  };

  const modalCardClass = isDark
    ? 'bg-slate-900 rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-700 text-slate-100 animate-in zoom-in-95 duration-200'
    : 'bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-200 animate-in zoom-in-95 duration-200';
  const modalHeaderClass = isDark
    ? 'bg-slate-950/70 px-6 py-4 border-b border-slate-800 flex justify-between items-center'
    : 'bg-slate-50 px-6 py-4 border-b border-slate-100 flex justify-between items-center';
  const modalLabelClass = isDark
    ? 'block text-xs font-bold text-slate-300 mb-1'
    : 'block text-xs font-bold text-slate-600 mb-1';
  const modalInputClass = isDark
    ? `w-full border border-slate-700 rounded-xl p-3 text-sm font-bold bg-slate-950 text-white placeholder:text-slate-500 focus:bg-slate-950 outline-none ${themeStyles.borderActive}`
    : `w-full border rounded-xl p-3 text-sm font-bold bg-slate-50 focus:bg-white outline-none ${themeStyles.borderActive}`;

  return (
    <div className={`space-y-1.5 ${className}`} ref={containerRef}>
      {/* التسمية والأزرار العلوية السريعة */}
      <div className="flex items-center justify-between">
        <label className={`block text-xs font-black ${isDark ? 'text-slate-300' : 'text-slate-700'}`}>
          {label} {required && <span className="text-red-500">*</span>}
        </label>

        <div className="flex items-center gap-1.5">
          {canQuickAdd && !disabled && (
            <button
              type="button"
              onClick={() => setIsQuickAddOpen(true)}
              className={`text-xs font-black px-2.5 py-0.5 rounded-lg border transition-all flex items-center gap-1 shadow-2xs ${themeStyles.badge} hover:opacity-90`}
              title="إضافة مورد جديد فوري دون مغادرة الصفحة"
            >
              <Plus size={12} /> مورد جديد
            </button>
          )}

          {selectedSupplier && canQuickEdit && !disabled && (
            <button
              type="button"
              onClick={handleQuickEditOpen}
              className={`text-xs font-bold px-1.5 py-0.5 rounded-md transition-colors flex items-center gap-1 ${
                isDark
                  ? 'text-slate-400 hover:text-amber-400 hover:bg-slate-800'
                  : 'text-slate-500 hover:text-amber-600 hover:bg-slate-100'
              }`}
              title="تعديل بيانات هذا المورد"
            >
              <Edit2 size={12} /> تعديل
            </button>
          )}
        </div>
      </div>

      {/* الحالة 1: يوجد مورد مختار (عرض البطاقة الذكية) */}
      {selectedSupplier && !isOpen ? (
        <div className={`p-3 rounded-2xl border-2 transition-all shadow-xs ${
          isDark
            ? theme === 'purple'
              ? 'bg-slate-900 border-purple-500/40 hover:border-purple-400/60'
              : theme === 'emerald'
              ? 'bg-slate-900 border-emerald-500/40 hover:border-emerald-400/60'
              : theme === 'blue'
              ? 'bg-slate-900 border-blue-500/40 hover:border-blue-400/60'
              : 'bg-slate-900 border-slate-700 hover:border-slate-600'
            : theme === 'emerald'
            ? 'bg-white border-emerald-200 hover:border-emerald-300'
            : theme === 'blue'
            ? 'bg-white border-blue-200 hover:border-blue-300'
            : theme === 'purple'
            ? 'bg-white border-purple-200 hover:border-purple-300'
            : 'bg-white border-slate-200 hover:border-slate-300'
        }`}>
          <div className="flex items-start justify-between gap-3">
            
            {/* تفاصيل المورد */}
            <div className="flex items-start gap-3 min-w-0">
              <div className={`p-2.5 rounded-xl shrink-0 mt-0.5 ${themeStyles.bgLight} ${themeStyles.primary}`}>
                <Truck size={20} />
              </div>
              
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  {selectedSupplier.code && (
                    <span className={`inline-flex items-center gap-1 text-xs font-mono font-black px-2 py-0.5 rounded-md border ${
                      isDark
                        ? 'text-indigo-300 bg-indigo-950/70 border-indigo-800/70'
                        : 'text-indigo-700 bg-indigo-50 border-indigo-200'
                    }`} title="كود المورد">
                      #{selectedSupplier.code}
                    </span>
                  )}
                  <h4 className={`text-base font-black truncate ${isDark ? 'text-white' : 'text-slate-800'}`}>
                    {selectedSupplier.name}
                  </h4>
                  
                  {selectedSupplier.phone && (
                    <a
                      href={`tel:${selectedSupplier.phone}`}
                      className={`inline-flex items-center gap-1 text-[11px] font-mono font-bold px-2 py-0.5 rounded-md transition-colors ${
                        isDark
                          ? 'text-slate-200 bg-slate-800 hover:bg-slate-700'
                          : 'text-slate-600 bg-slate-100 hover:bg-slate-200'
                      }`}
                      title="اتصال بالمورد"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Phone size={11} className="text-slate-400" />
                      <span dir="ltr">{selectedSupplier.phone}</span>
                    </a>
                  )}

                  {(selectedSupplier.tax_number || selectedSupplier.taxId) && (
                    <span className={`inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                      isDark
                        ? 'text-slate-300 bg-slate-800/70 border-slate-700'
                        : 'text-slate-500 bg-slate-50 border-slate-200'
                    }`}>
                      <Hash size={10} /> ضريبي: {selectedSupplier.tax_number || selectedSupplier.taxId}
                    </span>
                  )}
                </div>

                {/* الرصيد المالي المباشر والإجراءات */}
                <div className="flex items-center gap-3 text-xs flex-wrap pt-0.5">
                  {showBalance && (() => {
                    const displayedBalance = overrideBalance !== undefined ? overrideBalance : currentBalance;
                    return (
                      <div className="flex items-center gap-1.5 font-bold">
                        <span className="text-slate-400 text-[11px]">الرصيد:</span>
                        {isRefreshingBalance && overrideBalance === undefined ? (
                          <Loader2 size={12} className={`animate-spin ${themeStyles.primary}`} />
                        ) : displayedBalance !== null ? (
                          <span className={`font-black font-mono px-2 py-0.5 rounded-md text-[11px] ${
                            displayedBalance > 0.01 
                              ? isDark ? 'bg-amber-950/70 text-amber-300 border border-amber-800/60' : 'bg-amber-100 text-amber-800'
                              : displayedBalance < -0.01 
                              ? isDark ? 'bg-emerald-950/70 text-emerald-300 border border-emerald-800/60' : 'bg-emerald-100 text-emerald-800'
                              : isDark ? 'bg-slate-800 text-slate-300' : 'bg-slate-100 text-slate-600'
                          }`}>
                            {Math.abs(displayedBalance).toLocaleString()} ج.م
                            <span className="mr-1 text-[10px]">
                              {displayedBalance > 0.01 ? '(مستحق له)' : displayedBalance < -0.01 ? '(مدفوع مقدم)' : '(خالص)'}
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-400 text-[11px]">--</span>
                        )}

                        <button
                          type="button"
                          onClick={() => loadSupplierBalance(selectedSupplier.id, selectedSupplier.name, true)}
                          disabled={isRefreshingBalance}
                          className={`p-1 rounded transition-all disabled:opacity-50 ${
                            isDark ? 'text-slate-400 hover:text-white hover:bg-slate-800' : 'text-slate-400 hover:text-slate-700 hover:bg-slate-100'
                          }`}
                          title="تحديث الرصيد فورياً"
                        >
                          <RefreshCw size={11} className={isRefreshingBalance ? 'animate-spin' : ''} />
                        </button>
                      </div>
                    );
                  })()}

                  {showStatementButton && (
                    <button
                      type="button"
                      onClick={() => navigate('/supplier-statement', { state: { selectedSupplierId: selectedSupplier.id } })}
                      className={`inline-flex items-center gap-1 text-[11px] font-bold ${themeStyles.primary} hover:underline`}
                      title="فتح كشف حساب المورد"
                    >
                      <FileText size={12} /> كشف الحساب
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* زر تغيير / مسح المورد */}
            <div className="flex items-center gap-1 shrink-0">
              {!disabled && (
                <button
                  type="button"
                  onClick={openAndFocusSearch}
                  className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all ${
                    isDark
                      ? 'text-slate-200 hover:text-white bg-slate-800 hover:bg-slate-700 border border-slate-700'
                      : 'text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200'
                  }`}
                  title="تغيير المورد"
                >
                  تغيير
                </button>
              )}
              {!disabled && (
                <button
                  type="button"
                  onClick={handleClear}
                  className={`p-1 rounded-lg transition-all ${
                    isDark
                      ? 'text-slate-400 hover:text-red-400 hover:bg-red-950/50'
                      : 'text-slate-400 hover:text-red-500 hover:bg-red-50'
                  }`}
                  title="إلغاء التحديد"
                >
                  <X size={16} />
                </button>
              )}
            </div>

          </div>
        </div>
      ) : (
        /* الحالة 2: حقل البحث الذكي والقائمة المنسدلة */
        <div className="relative">
          <div className="relative">
            <input
              ref={inputRef}
              type="text"
              value={searchTerm}
              disabled={disabled}
              autoFocus={autoFocus}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setIsOpen(true);
              }}
              onFocus={() => setIsOpen(true)}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              className={`w-full border-2 rounded-2xl py-3 pr-10 pl-10 text-sm font-bold outline-none transition-all shadow-xs placeholder:font-normal placeholder:text-xs ${
                isDark
                  ? `bg-slate-900 border-slate-700 text-white placeholder:text-slate-500 focus:bg-slate-950 ${themeStyles.borderActive} ${themeStyles.ring}`
                  : `bg-slate-50 focus:bg-white text-slate-900 placeholder:text-slate-400 ${themeStyles.borderActive} ${themeStyles.ring}`
              }`}
            />

            <div className="absolute right-3.5 top-3.5 text-slate-400 pointer-events-none">
              <Search size={18} />
            </div>

            {searchTerm && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  inputRef.current?.focus();
                }}
                className={`absolute left-3.5 top-3.5 rounded-full ${isDark ? 'text-slate-400 hover:text-white' : 'text-slate-400 hover:text-slate-600'}`}
                title="مسح البحث"
              >
                <X size={16} />
              </button>
            )}

            {!searchTerm && (
              <div className={`absolute left-3.5 top-3.5 pointer-events-none ${isDark ? 'text-slate-500' : 'text-slate-300'}`}>
                <ChevronDown size={18} />
              </div>
            )}
          </div>

          {/* القائمة المنسدلة الذكية */}
          {isOpen && !disabled && (
            <div
              ref={listRef}
              className={`absolute z-50 w-full mt-1.5 border rounded-2xl shadow-2xl max-h-80 overflow-y-auto divide-y animate-in fade-in-50 duration-150 ${
                isDark
                  ? 'bg-slate-900 border-slate-700 divide-slate-800 text-slate-100'
                  : 'bg-white border-slate-200 divide-slate-100 text-slate-900'
              }`}
            >
              {/* شريط معلومات البحث السريع */}
              <div className={`px-3 py-1.5 text-[10px] font-bold flex items-center justify-between ${
                isDark ? 'bg-slate-950/90 text-slate-400' : 'bg-slate-50 text-slate-400'
              }`}>
                <span>بحث ذكي: الاسم، الكود، الهاتف، الضريبي، أو العنوان</span>
                <span className="font-mono">{filteredSuppliers.length} / {suppliersList.length}</span>
              </div>

              {/* شريط الموردين الأكثر تعاملاً / الأحدث (يظهر عند فتح القائمة بدون بحث) */}
              {!searchTerm && recentSuppliers.length > 0 && (
                <div className={`p-2.5 border-b ${isDark ? 'bg-slate-950/60 border-slate-800' : 'bg-slate-50/80 border-slate-100'}`}>
                  <div className="text-[11px] font-black text-slate-400 mb-1.5 flex items-center gap-1">
                    <Sparkles size={12} className="text-amber-500" />
                    الموردين الأكثر تعاملاً / مؤخراً:
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {recentSuppliers.map(s => (
                      <button
                        key={s.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelect(s);
                        }}
                        className={`text-xs font-bold px-2.5 py-1 rounded-xl border transition-all flex items-center gap-1 ${
                          isDark
                            ? 'bg-slate-800 border-slate-700 text-slate-200 hover:border-purple-500 hover:text-purple-300'
                            : 'bg-white border-slate-200 text-slate-700 hover:border-emerald-400 hover:text-emerald-700 hover:shadow-xs'
                        }`}
                      >
                        <span>{s.name}</span>
                        {s.phone && <span className="text-[10px] text-slate-400 font-mono">({s.phone.slice(-4)})</span>}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* عناصر نتائج البحث */}
              {visibleItems.length === 0 ? (
                <div className="p-6 text-center space-y-3">
                  <div className="text-slate-400 text-xs font-bold">
                    لا يوجد مورد مطابق لـ "{searchTerm}"
                  </div>
                  {canQuickAdd && (
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setNewSupplierForm(prev => ({ ...prev, name: searchTerm }));
                        setIsQuickAddOpen(true);
                      }}
                      className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black text-white ${themeStyles.bgPrimary} shadow-xs hover:opacity-90 transition-all`}
                    >
                      <Plus size={14} /> إضافة "{searchTerm}" كمورد جديد الآن
                    </button>
                  )}
                </div>
              ) : (
                visibleItems.map((item, idx) => {
                  const { supplier, phone, taxNumber, contact } = item;
                  const isSelected = String(supplier.id) === String(value);
                  const isHighlighted = idx === highlightedIndex;

                  return (
                    <div
                      key={supplier.id}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelect(supplier);
                      }}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`supplier-select-item p-3 cursor-pointer flex items-center justify-between transition-colors ${
                        isHighlighted
                          ? isDark
                            ? theme === 'purple' ? 'bg-purple-950/70 text-white'
                            : theme === 'emerald' ? 'bg-emerald-950/70 text-white'
                            : theme === 'blue' ? 'bg-blue-950/70 text-white'
                            : 'bg-slate-800 text-white'
                            : theme === 'emerald' ? 'bg-emerald-50/90 text-emerald-950'
                            : theme === 'blue' ? 'bg-blue-50/90 text-blue-950'
                            : theme === 'purple' ? 'bg-purple-50/90 text-purple-950'
                            : 'bg-slate-100 text-slate-900'
                          : isSelected
                          ? isDark ? 'bg-slate-800/70' : 'bg-slate-50'
                          : isDark ? 'hover:bg-slate-800/50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 pr-1">
                        <div className={`p-2 rounded-xl shrink-0 ${
                          isSelected
                            ? `${themeStyles.bgPrimary} text-white`
                            : isHighlighted
                            ? `${themeStyles.bgLight} ${themeStyles.primary}`
                            : isDark ? 'bg-slate-800 text-slate-400' : 'bg-slate-100 text-slate-500'
                        }`}>
                          <Truck size={16} />
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            {supplier.code && (
                              <span className={`text-[11px] font-mono font-black px-1.5 py-0.5 rounded border shrink-0 ${
                                isDark
                                  ? 'text-indigo-300 bg-indigo-950/70 border-indigo-800/70'
                                  : 'text-indigo-700 bg-indigo-50 border-indigo-200'
                              }`} title="كود المورد">
                                #<HighlightedText text={supplier.code} query={searchTerm} />
                              </span>
                            )}

                            <span className={`font-bold text-sm ${isDark ? 'text-slate-100' : 'text-slate-900'}`}>
                              <HighlightedText text={supplier.name} query={searchTerm} />
                            </span>

                            {phone && (
                              <span className={`text-[11px] font-mono flex items-center gap-0.5 px-1.5 py-0.5 rounded ${
                                isDark ? 'text-slate-300 bg-slate-800' : 'text-slate-500 bg-slate-100'
                              }`}>
                                <Phone size={10} className="text-slate-400" />
                                <HighlightedText text={phone} query={searchTerm} />
                              </span>
                            )}

                            {taxNumber && (
                              <span className={`text-[10px] font-mono px-1 py-0.5 rounded border ${
                                isDark ? 'text-slate-300 bg-slate-800/80 border-slate-700' : 'text-slate-400 bg-slate-50 border-slate-200'
                              }`}>
                                ضريبي: <HighlightedText text={taxNumber} query={searchTerm} />
                              </span>
                            )}

                            {contact && (
                              <span className="text-[10px] text-slate-400">
                                (<HighlightedText text={contact} query={searchTerm} />)
                              </span>
                            )}
                          </div>

                          {supplier.address && (
                            <div className="text-[11px] text-slate-400 truncate flex items-center gap-1 mt-0.5">
                              <MapPin size={10} /> <HighlightedText text={supplier.address} query={searchTerm} />
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 mr-2">
                        {isSelected && (
                          <Check size={16} className={themeStyles.primary} />
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {/* تذييل النتائج */}
              {filteredSuppliers.length > visibleItems.length && (
                <div className={`p-2 text-center text-[11px] font-bold border-t sticky bottom-0 ${
                  isDark ? 'text-slate-400 bg-slate-950 border-slate-800' : 'text-slate-500 bg-slate-50 border-slate-100'
                }`}>
                  عرض {visibleItems.length} مورد من أصل {filteredSuppliers.length}. اكتب بالاسم أو الهاتف لمزيد من الدقة...
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 🚀 Modal: إضافة مورد جديد فوري (Quick Add Supplier) */}
      {isQuickAddOpen && (
        <div className="fixed inset-0 bg-black/60 z-[9999] flex items-center justify-center p-4 backdrop-blur-xs animate-in fade-in duration-200">
          <div className={modalCardClass}>
            <div className={modalHeaderClass}>
              <div className="flex items-center gap-2">
                <div className={`p-2 rounded-xl ${themeStyles.bgLight} ${themeStyles.primary}`}>
                  <Truck size={20} />
                </div>
                <h3 className={`font-black text-lg ${isDark ? 'text-white' : 'text-slate-800'}`}>إضافة مورد جديد</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsQuickAddOpen(false)}
                className="p-1.5 text-slate-400 hover:text-red-500 hover:bg-red-500/10 rounded-xl transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleQuickAddSubmit} className="p-6 space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className={modalLabelClass}>
                    اسم المورد / الشركة <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={newSupplierForm.name}
                    onChange={e => setNewSupplierForm({ ...newSupplierForm, name: e.target.value })}
                    placeholder="مثال: شركة الأمل للتوريدات"
                    className={modalInputClass}
                  />
                </div>
                <div>
                  <label className={modalLabelClass}>كود المورد</label>
                  <input
                    type="text"
                    value={newSupplierForm.code}
                    onChange={e => setNewSupplierForm({ ...newSupplierForm, code: e.target.value })}
                    placeholder="مثال: 10"
                    className={`${modalInputClass} font-mono`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={modalLabelClass}>رقم الهاتف / الجوال</label>
                  <input
                    type="tel"
                    dir="ltr"
                    value={newSupplierForm.phone}
                    onChange={e => setNewSupplierForm({ ...newSupplierForm, phone: e.target.value })}
                    placeholder="01xxxxxxxxx"
                    className={modalInputClass}
                  />
                </div>

                <div>
                  <label className={modalLabelClass}>الرقم الضريبي</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={newSupplierForm.tax_number}
                    onChange={e => setNewSupplierForm({ ...newSupplierForm, tax_number: e.target.value })}
                    placeholder="xxx-xxx-xxx"
                    className={modalInputClass}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={modalLabelClass}>العنوان / المدينة</label>
                  <input
                    type="text"
                    value={newSupplierForm.address}
                    onChange={e => setNewSupplierForm({ ...newSupplierForm, address: e.target.value })}
                    placeholder="القاهرة، المنطقة الصناعية"
                    className={modalInputClass}
                  />
                </div>

                <div>
                  <label className={modalLabelClass}>الرصيد الافتتاحي (له)</label>
                  <input
                    type="number"
                    step="any"
                    value={newSupplierForm.opening_balance || ''}
                    onChange={e => setNewSupplierForm({ ...newSupplierForm, opening_balance: parseFloat(e.target.value) || 0 })}
                    placeholder="0.00"
                    className={`${modalInputClass} font-mono`}
                  />
                </div>
              </div>

              <div className={`pt-3 flex items-center justify-end gap-2 border-t ${isDark ? 'border-slate-800' : 'border-slate-100'}`}>
                <button
                  type="button"
                  onClick={() => setIsQuickAddOpen(false)}
                  className={`px-4 py-2.5 rounded-xl text-xs font-bold transition-colors ${
                    isDark ? 'text-slate-300 hover:bg-slate-800' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={quickAddSubmitting}
                  className={`px-5 py-2.5 rounded-xl text-xs font-black text-white ${themeStyles.bgPrimary} hover:opacity-90 transition-all flex items-center gap-1.5 shadow-sm disabled:opacity-50`}
                >
                  {quickAddSubmitting ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
                  حفظ واختيار المورد
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 🚀 Modal: تعديل بيانات المورد (Quick Edit Supplier) */}
      {isQuickEditOpen && (
        <div className="fixed inset-0 bg-black/60 z-[9999] flex items-center justify-center p-4 backdrop-blur-xs animate-in fade-in duration-200">
          <div className={modalCardClass}>
            <div className={modalHeaderClass}>
              <div className="flex items-center gap-2">
                <div className={`p-2 rounded-xl ${isDark ? 'bg-amber-950/60 text-amber-400' : 'bg-amber-50 text-amber-600'}`}>
                  <Edit2 size={18} />
                </div>
                <h3 className={`font-black text-lg ${isDark ? 'text-white' : 'text-slate-800'}`}>تعديل بيانات المورد</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsQuickEditOpen(false)}
                className="p-1.5 text-slate-400 hover:text-red-500 hover:bg-red-500/10 rounded-xl transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleQuickEditSubmit} className="p-6 space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className={modalLabelClass}>اسم المورد <span className="text-red-500">*</span></label>
                  <input
                    type="text"
                    required
                    value={editSupplierForm.name}
                    onChange={e => setEditSupplierForm({ ...editSupplierForm, name: e.target.value })}
                    className={modalInputClass}
                  />
                </div>
                <div>
                  <label className={modalLabelClass}>كود المورد</label>
                  <input
                    type="text"
                    value={editSupplierForm.code}
                    onChange={e => setEditSupplierForm({ ...editSupplierForm, code: e.target.value })}
                    placeholder="مثال: 10"
                    className={`${modalInputClass} font-mono`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={modalLabelClass}>رقم الهاتف</label>
                  <input
                    type="tel"
                    dir="ltr"
                    value={editSupplierForm.phone}
                    onChange={e => setEditSupplierForm({ ...editSupplierForm, phone: e.target.value })}
                    className={modalInputClass}
                  />
                </div>

                <div>
                  <label className={modalLabelClass}>الرقم الضريبي</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={editSupplierForm.tax_number}
                    onChange={e => setEditSupplierForm({ ...editSupplierForm, tax_number: e.target.value })}
                    className={modalInputClass}
                  />
                </div>
              </div>

              <div>
                <label className={modalLabelClass}>العنوان</label>
                <input
                  type="text"
                  value={editSupplierForm.address}
                  onChange={e => setEditSupplierForm({ ...editSupplierForm, address: e.target.value })}
                  className={modalInputClass}
                />
              </div>

              <div className={`pt-3 flex items-center justify-end gap-2 border-t ${isDark ? 'border-slate-800' : 'border-slate-100'}`}>
                <button
                  type="button"
                  onClick={() => setIsQuickEditOpen(false)}
                  className={`px-4 py-2.5 rounded-xl text-xs font-bold transition-colors ${
                    isDark ? 'text-slate-300 hover:bg-slate-800' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={quickAddSubmitting}
                  className="px-5 py-2.5 rounded-xl text-xs font-black text-white bg-amber-600 hover:bg-amber-700 transition-all flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                >
                  {quickAddSubmitting ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
                  حفظ التعديلات
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default SupplierSearchSelect;
