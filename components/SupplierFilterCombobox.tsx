import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Search, X, Truck, Phone, Check, ChevronDown, Clock, Receipt, Sparkles } from 'lucide-react';
import {
  normalizeArabic,
  HighlightedText,
  buildIndexedSupplier,
  filterAndRankSuppliers,
} from './SupplierSearchSelect';
import { secureStorage } from '../utils/securityMiddleware';

const RECENT_SUPPLIERS_KEY = 'tripro_recent_suppliers';

export interface SupplierFilterOption {
  id: string;
  name: string;
  phone?: string | null;
  code?: string | null;
  tax_number?: string | null;
  taxId?: string | null;
  balance?: number | null;
  contact_person?: string | null;
  contactPerson?: string | null;
  address?: string | null;
  email?: string | null;
  [key: string]: any;
}

export interface SupplierFilterMeta {
  voucherCount?: number;
  totalPaid?: number;
  lastPaymentDate?: string | null;
}

export interface SupplierFilterComboboxProps {
  id?: string;
  ariaLabel?: string;
  value: string;
  onChange: (supplierId: string, supplier?: SupplierFilterOption) => void;
  suppliers: SupplierFilterOption[];
  supplierStats?: Record<string, SupplierFilterMeta>;
  showBalance?: boolean;
  theme?: 'blue' | 'indigo';
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export const matchSupplierSmart = (supplier: SupplierFilterOption, searchInput: string): boolean => {
  if (!searchInput) return true;
  const cleanQuery = normalizeArabic(searchInput);
  if (!cleanQuery) return true;

  const normName = normalizeArabic(supplier.name || '');
  const phone = normalizeArabic(supplier.phone || '');
  const code = normalizeArabic(supplier.code || '');
  const taxNumber = normalizeArabic(supplier.tax_number || supplier.taxId || '');

  // Fast direct match
  if (
    normName.includes(cleanQuery) ||
    phone.includes(cleanQuery) ||
    code.includes(cleanQuery) ||
    taxNumber.includes(cleanQuery)
  ) {
    return true;
  }

  // Multi-word token match
  const tokens = cleanQuery.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    if (tokens.every(token => normName.includes(token))) {
      return true;
    }
  }

  return false;
};

const readRecentSupplierIds = (): string[] => {
  try {
    const saved = secureStorage.getItem<string[]>(RECENT_SUPPLIERS_KEY, []);
    return Array.isArray(saved) ? saved.map(String) : [];
  } catch {
    return [];
  }
};

const persistRecentSupplierId = (supplierId: string): string[] => {
  const prev = readRecentSupplierIds();
  const next = [String(supplierId), ...prev.filter(id => id !== String(supplierId))].slice(0, 5);
  try {
    secureStorage.setItem(RECENT_SUPPLIERS_KEY, next);
  } catch {
    // Ignore storage quota / test environment errors
  }
  return next;
};

export const SupplierFilterCombobox: React.FC<SupplierFilterComboboxProps> = ({
  id,
  ariaLabel,
  value,
  onChange,
  suppliers = [],
  supplierStats,
  showBalance = true,
  theme = 'blue',
  placeholder = 'جميع الموردين',
  disabled = false,
  className = ''
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [onlyWithActivity, setOnlyWithActivity] = useState(false);
  const [recentSupplierIds, setRecentSupplierIds] = useState<string[]>(() => readRecentSupplierIds());

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const isIndigo = theme === 'indigo';
  const accentRing = isIndigo ? 'border-indigo-500 ring-indigo-500/15' : 'border-blue-500 ring-blue-100';
  const accentSelectedBtn = isIndigo ? 'text-indigo-900 bg-indigo-50/50 border-indigo-200' : 'text-blue-900 bg-blue-50/40';
  const accentIcon = isIndigo ? 'text-indigo-600' : 'text-blue-600';
  const accentSelectedRow = isIndigo ? 'bg-indigo-50 text-indigo-700 font-bold' : 'bg-blue-50 text-blue-700 font-bold';

  const selectedSupplier = useMemo(() => {
    if (!value) return null;
    return suppliers.find(s => String(s.id) === String(value)) || null;
  }, [value, suppliers]);

  const indexedSuppliers = useMemo(() => {
    return suppliers.map(buildIndexedSupplier);
  }, [suppliers]);

  const hasStats = Boolean(supplierStats && Object.keys(supplierStats).length > 0);

  const activeSuppliersCount = useMemo(() => {
    if (!supplierStats) return 0;
    return suppliers.filter(s => (supplierStats[String(s.id)]?.voucherCount || 0) > 0).length;
  }, [suppliers, supplierStats]);

  const filteredSuppliers = useMemo(() => {
    const basePool = onlyWithActivity && supplierStats
      ? indexedSuppliers.filter(item => (supplierStats[String(item.supplier.id)]?.voucherCount || 0) > 0)
      : indexedSuppliers;

    if (!searchQuery.trim()) {
      // بدون نص بحث: ترتيب ذكي يضع الموردين ذوي التعامل الأحدث أو الأعلى صرفاً في المقدمة
      if (recentSupplierIds.length === 0 && !supplierStats) {
        return basePool.map(item => item.supplier);
      }
      const recentRank = new Map(recentSupplierIds.map((rid, i) => [rid, i]));
      return [...basePool]
        .sort((a, b) => {
          const aRecent = recentRank.get(String(a.supplier.id));
          const bRecent = recentRank.get(String(b.supplier.id));
          if (aRecent !== undefined && bRecent !== undefined) return aRecent - bRecent;
          if (aRecent !== undefined) return -1;
          if (bRecent !== undefined) return 1;

          if (supplierStats) {
            const aPaid = supplierStats[String(a.supplier.id)]?.totalPaid || 0;
            const bPaid = supplierStats[String(b.supplier.id)]?.totalPaid || 0;
            if (bPaid !== aPaid) return bPaid - aPaid;
          }
          return 0;
        })
        .map(item => item.supplier);
    }

    return filterAndRankSuppliers(basePool, searchQuery, recentSupplierIds).map(item => item.supplier);
  }, [indexedSuppliers, searchQuery, recentSupplierIds, onlyWithActivity, supplierStats]);

  const recentSuppliers = useMemo(() => {
    if (recentSupplierIds.length === 0) return [];
    return recentSupplierIds
      .map(rid => suppliers.find(s => String(s.id) === String(rid)))
      .filter((s): s is SupplierFilterOption => Boolean(s))
      .slice(0, 4);
  }, [recentSupplierIds, suppliers]);

  // حصر المعروض في القائمة لأول 60 مورد للسرعة القصوى
  const visibleSuppliers = useMemo(() => {
    return filteredSuppliers.slice(0, 60);
  }, [filteredSuppliers]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [filteredSuppliers]);

  // التركيز التلقائي على خانة البحث عند فتح القائمة
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
    } else {
      setSearchQuery('');
    }
  }, [isOpen]);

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

  const handleSelect = (supplierId: string, supplier?: SupplierFilterOption) => {
    if (supplierId) {
      setRecentSupplierIds(persistRecentSupplierId(supplierId));
    }
    onChange(supplierId, supplier);
    setIsOpen(false);
    setSearchQuery('');
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange('');
    setIsOpen(false);
    setSearchQuery('');
  };

  const scrollIntoView = (index: number) => {
    if (!listRef.current) return;
    const items = listRef.current.querySelectorAll('.combobox-item');
    if (items[index]) {
      (items[index] as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      // +1 لأن الخيار رقم 0 هو "جميع الموردين"
      const maxIndex = visibleSuppliers.length;
      const nextIndex = highlightedIndex < maxIndex ? highlightedIndex + 1 : 0;
      setHighlightedIndex(nextIndex);
      scrollIntoView(nextIndex);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const maxIndex = visibleSuppliers.length;
      const prevIndex = highlightedIndex > 0 ? highlightedIndex - 1 : maxIndex;
      setHighlightedIndex(prevIndex);
      scrollIntoView(prevIndex);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIndex === 0) {
        handleSelect('');
      } else if (visibleSuppliers[highlightedIndex - 1]) {
        const item = visibleSuppliers[highlightedIndex - 1];
        handleSelect(item.id, item);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
    }
  };

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      {/* زر المشغل الرئيسي (Trigger Button) */}
      <button
        id={id}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={isOpen}
        disabled={disabled}
        onClick={() => !disabled && setIsOpen(!isOpen)}
        onKeyDown={handleKeyDown}
        className={`w-full px-3 py-2.5 bg-slate-50/70 border rounded-xl text-xs font-bold outline-none flex items-center justify-between gap-1.5 transition-all text-right disabled:opacity-40 disabled:cursor-not-allowed ${
          isOpen ? `${accentRing} ring-2 bg-white` : 'border-slate-200 hover:border-slate-300'
        } ${selectedSupplier ? accentSelectedBtn : 'text-slate-600'}`}
        title={selectedSupplier ? selectedSupplier.name : placeholder}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <Truck size={14} className={selectedSupplier ? `${accentIcon} shrink-0` : 'text-slate-400 shrink-0'} />
          <span className="truncate">
            {selectedSupplier
              ? `${selectedSupplier.name}${selectedSupplier.code ? ` (#${selectedSupplier.code})` : ''}`
              : placeholder}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {selectedSupplier && !disabled && (
            <span
              role="button"
              tabIndex={0}
              onClick={handleClear}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleClear(e as any); }}
              className={`p-0.5 rounded-full transition-colors ${isIndigo ? 'hover:bg-indigo-200/60 text-indigo-600' : 'hover:bg-blue-200/60 text-blue-600'}`}
              title="إلغاء التصفية بالمورد"
            >
              <X size={12} />
            </span>
          )}
          <ChevronDown
            size={14}
            className={`text-slate-400 transition-transform duration-200 ${isOpen ? `rotate-180 ${accentIcon}` : ''}`}
          />
        </div>
      </button>

      {/* القائمة المنسدلة الذكية */}
      {isOpen && (
        <div className="absolute top-full right-0 mt-1.5 w-80 sm:w-96 bg-white border border-slate-200 rounded-2xl shadow-2xl z-50 overflow-hidden animate-in fade-in-50 zoom-in-95 duration-150">
          {/* حقل البحث داخل القائمة */}
          <div className="p-2.5 border-b border-slate-100 bg-slate-50/80 space-y-2">
            <div className="relative">
              <Search className="absolute right-2.5 top-2.5 text-slate-400" size={14} />
              <input
                ref={inputRef}
                type="text"
                placeholder="ابحث بالاسم، الكود، الهاتف، أو الرقم الضريبي..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                className="w-full pr-8 pl-7 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 transition-all placeholder:text-slate-400 text-slate-800"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute left-2 top-2 text-slate-400 hover:text-slate-600 p-0.5 rounded-full hover:bg-slate-100"
                  title="مسح نص البحث"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 px-0.5">
              <span className="flex items-center gap-1 font-bold text-slate-400">
                <Sparkles size={11} className={accentIcon} />
                <span>بحث ذكي فائق السرعة</span>
              </span>
              <div className="flex items-center gap-1.5">
                {hasStats && activeSuppliersCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setOnlyWithActivity(prev => !prev)}
                    className={`px-2 py-0.5 rounded-full font-bold border transition-colors ${
                      onlyWithActivity
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'
                    }`}
                  >
                    لديهم صرف ({activeSuppliersCount})
                  </button>
                )}
                <span className="font-mono font-bold text-slate-400">
                  {filteredSuppliers.length}/{suppliers.length}
                </span>
              </div>
            </div>

            {/* شريط الوصول السريع للموردين الأحدث */}
            {!searchQuery && recentSuppliers.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                <span className="text-[10px] font-bold text-slate-400 flex items-center gap-0.5">
                  <Clock size={10} />
                  الأحدث:
                </span>
                {recentSuppliers.map(rs => (
                  <button
                    key={rs.id}
                    type="button"
                    onClick={() => handleSelect(rs.id, rs)}
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full border transition-colors truncate max-w-[130px] ${
                      String(rs.id) === String(value)
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/50'
                    }`}
                    title={rs.name}
                  >
                    {rs.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* قائمة الموردين */}
          <div ref={listRef} className="max-h-64 overflow-y-auto divide-y divide-slate-50 text-xs">
            {/* خيار "جميع الموردين" */}
            <button
              type="button"
              onClick={() => handleSelect('')}
              className={`combobox-item w-full px-3 py-2 text-right flex items-center justify-between transition-colors ${
                !value ? accentSelectedRow : highlightedIndex === 0 ? 'bg-slate-100' : 'hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center gap-2">
                <Truck size={13} className={!value ? accentIcon : 'text-slate-400'} />
                <span>جميع الموردين (عرض الكل)</span>
              </div>
              {!value && <Check size={14} className={accentIcon} />}
            </button>

            {/* عناصر الموردين المفلترة */}
            {visibleSuppliers.map((sup, idx) => {
              const isSelected = String(sup.id) === String(value);
              const isHighlighted = highlightedIndex === idx + 1;
              const meta = supplierStats?.[String(sup.id)];
              const hasBalance = showBalance && sup.balance !== undefined && sup.balance !== null;

              return (
                <button
                  key={sup.id}
                  type="button"
                  onClick={() => handleSelect(sup.id, sup)}
                  className={`combobox-item w-full px-3 py-2 text-right flex items-center justify-between gap-2 transition-colors ${
                    isSelected
                      ? accentSelectedRow
                      : isHighlighted
                      ? 'bg-slate-100 text-slate-900'
                      : 'hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="flex flex-col min-w-0 flex-1 pl-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold truncate">
                        {searchQuery ? (
                          <HighlightedText text={sup.name} query={searchQuery} />
                        ) : (
                          sup.name
                        )}
                      </span>
                      {meta && (meta.voucherCount || 0) > 0 && (
                        <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/70 text-[10px] font-bold font-mono">
                          <Receipt size={10} />
                          <span>{meta.voucherCount}</span>
                          <span>•</span>
                          <span>{Number(meta.totalPaid || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}</span>
                        </span>
                      )}
                    </div>

                    <div className="flex items-center flex-wrap gap-2 mt-0.5 text-[11px] text-slate-400 font-mono" dir="ltr">
                      {sup.phone && (
                        <span className="flex items-center gap-1">
                          <Phone size={10} className="text-slate-400" />
                          <span>
                            {searchQuery ? (
                              <HighlightedText text={sup.phone} query={searchQuery} />
                            ) : (
                              sup.phone
                            )}
                          </span>
                        </span>
                      )}
                      {sup.code && (
                        <span className="text-[10px] bg-slate-100 px-1.5 rounded text-slate-500">
                          {searchQuery ? <HighlightedText text={sup.code} query={searchQuery} /> : sup.code}
                        </span>
                      )}
                      {hasBalance && (
                        <span
                          dir="rtl"
                          className={`text-[10px] font-bold px-1.5 rounded ${
                            Number(sup.balance) > 0
                              ? 'bg-amber-50 text-amber-700'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          رصيد: {Number(sup.balance).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
                        </span>
                      )}
                    </div>
                  </div>

                  {isSelected && <Check size={14} className={`${accentIcon} shrink-0`} />}
                </button>
              );
            })}

            {visibleSuppliers.length === 0 && (
              <div className="p-4 text-center text-slate-400 text-xs">
                لا يوجد مورد مطابق لـ "{searchQuery}"
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default SupplierFilterCombobox;
