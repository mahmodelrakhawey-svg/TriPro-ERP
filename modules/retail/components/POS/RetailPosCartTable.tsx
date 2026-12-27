import React from 'react';
import { 
  Barcode, 
  Search, 
  ShoppingCart, 
  Scale, 
  Minus, 
  Plus, 
  Trash2, 
  Sparkles,
  Keyboard,
  Calculator,
  FileText,
  Scissors
} from 'lucide-react';
import { PosCartItem, isItemOfferActive, getItemEffectivePrice } from '../../hooks/usePosCart';
import { getDisplayUnitLabel } from '../../utils/posProductFilter';
import type { ScaleBarcodeMode } from '../../services/posProductResolver';
import type { CachedProduct } from '../../../../services/offlineService';
import './retailPosLayout.css';

export interface RetailPosCartTableProps {
  barcodeInput: string;
  setBarcodeInput: (val: string) => void;
  barcodeInputRef: React.RefObject<HTMLInputElement>;
  handleBarcodeSubmit: (e: React.FormEvent) => void;
  searchQuery: string;
  setSearchQuery: (val: string) => void;
  searchResults: any[];
  addToCart: (product: CachedProduct) => void;
  onSelectSearchResult?: (product: CachedProduct) => void;
  pricingTier: 'retail' | 'wholesale' | 'half';
  setPricingTier: (tier: 'retail' | 'wholesale' | 'half') => void;
  cart: PosCartItem[];
  currencySymbol: string;
  updateQuantity: (productId: string, delta: number, uomId?: string, lineId?: string) => void;
  onVoidItem: (item: PosCartItem) => void;
  onSplitCartLine?: (lineId: string) => void;
  appliedPromotions: any[];
  subtotal: number;
  totalPromoDiscount: number;
  totalDiscount?: number;
  couponDiscount?: number;
  cashierDiscountPercent?: number;
  cashierDiscountAmount?: number;
  discountApprovedBy?: string | null;
  deliveryFee?: number;
  isTaxEnabled: boolean;
  vatRate: number;
  tax: number;
  total: number;
  catalogNode?: React.ReactNode;
  onOpenTouchBarcodePad?: () => void;
  onOpenTouchSearchKeyboard?: () => void;
  onEditItemQuantityTouch?: (item: PosCartItem) => void;
  onEditItemNote?: (item: PosCartItem) => void;
  scaleBarcodeMode?: ScaleBarcodeMode;
  onChangeScaleBarcodeMode?: (mode: ScaleBarcodeMode) => void;
}

export const RetailPosCartTable: React.FC<RetailPosCartTableProps> = ({
  barcodeInput,
  setBarcodeInput,
  barcodeInputRef,
  handleBarcodeSubmit,
  searchQuery,
  setSearchQuery,
  searchResults,
  addToCart,
  onSelectSearchResult,
  pricingTier,
  setPricingTier,
  cart,
  currencySymbol,
  updateQuantity,
  onVoidItem,
  onSplitCartLine,
  appliedPromotions,
  subtotal,
  totalPromoDiscount,
  totalDiscount,
  couponDiscount = 0,
  cashierDiscountPercent = 0,
  cashierDiscountAmount = 0,
  discountApprovedBy = null,
  deliveryFee = 0,
  isTaxEnabled,
  vatRate,
  tax,
  total,
  catalogNode,
  onOpenTouchBarcodePad,
  onOpenTouchSearchKeyboard,
  onEditItemQuantityTouch,
  onEditItemNote,
  scaleBarcodeMode = 'WEIGHT',
  onChangeScaleBarcodeMode
}) => {
  const effectiveTotalDiscount = totalDiscount !== undefined ? totalDiscount : totalPromoDiscount;

  return (
    <div className="pos-cart-panel bg-slate-900">
      
      {/* Barcode & Search Input Panel */}
      <div className="pos-cart-inputs bg-slate-950/40 border-b border-slate-800">
        <form onSubmit={handleBarcodeSubmit} className="w-full relative">
          <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none text-slate-500">
            <Barcode size={18} />
          </div>
          <input 
            ref={barcodeInputRef}
            type="text" 
            value={barcodeInput}
            onChange={e => setBarcodeInput(e.target.value)}
            placeholder="امسح باركود المنتج هنا مباشرة..." 
            className={`pos-cart-barcode-input w-full bg-slate-950 border border-slate-800 rounded-xl pr-9 ${onOpenTouchBarcodePad ? 'pl-11' : 'pl-3'} text-white font-mono font-bold focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none placeholder:text-slate-600`}
            autoFocus
          />
          {onOpenTouchBarcodePad && (
            <button
              type="button"
              onClick={onOpenTouchBarcodePad}
              title="إدخال الباركود أو الكود بلوحة الأرقام (للتاتش)"
              className="absolute inset-y-1 left-1 px-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-amber-400 flex items-center justify-center transition-all"
            >
              <Calculator size={15} />
            </button>
          )}
        </form>

        <div className="w-full relative">
          <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none text-slate-500">
            <Search size={16} />
          </div>
          <input 
            type="text" 
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="بحث سريع بالاسم..." 
            className={`pos-cart-search-input w-full bg-slate-950 border border-slate-800 rounded-xl pr-9 ${onOpenTouchSearchKeyboard ? 'pl-10' : 'pl-3'} text-white focus:border-indigo-500 outline-none placeholder:text-slate-600`}
          />
          {onOpenTouchSearchKeyboard && (
            <button
              type="button"
              onClick={onOpenTouchSearchKeyboard}
              title="فتح كيبورد الشاشة للبحث"
              className="absolute inset-y-1 left-1 px-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sky-400 flex items-center justify-center transition-all"
            >
              <Keyboard size={15} />
            </button>
          )}
          {/* Autocomplete Search Dropdown */}
          {searchResults.length > 0 && (
            <div className="absolute left-0 right-0 top-full mt-1.5 bg-slate-950 border border-slate-800 rounded-xl shadow-2xl max-h-[min(15rem,40vh)] overflow-y-auto z-50">
              {searchResults.map(p => {
                const isOffer = isItemOfferActive(p);
                const effectivePrice = getItemEffectivePrice(p, undefined, pricingTier);
                return (
                  <div 
                    key={p.id} 
                    onClick={() => {
                      if (onSelectSearchResult) {
                        onSelectSearchResult(p);
                      } else {
                        addToCart(p);
                      }
                      setSearchQuery('');
                    }}
                    className="p-2.5 border-b border-slate-800/50 hover:bg-slate-900 cursor-pointer flex justify-between items-center transition-all gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-xs sm:text-sm text-white truncate">{p.name}</span>
                        {isOffer && (
                          <span className="bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] px-1.5 py-0.5 rounded font-black flex items-center gap-1">
                            🔥 عرض خاص
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">{p.barcode || p.sku}</div>
                    </div>
                    <div className="text-left shrink-0">
                      <div className="text-xs sm:text-sm font-black text-indigo-400">{effectivePrice.toFixed(2)} {currencySymbol}</div>
                      {isOffer && (
                        <div className="text-[11px] text-slate-500 line-through font-mono">{Number(p.sales_price || 0).toFixed(2)} {currencySymbol}</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Pricing Tier & Scale Barcode Mode Selector Bar */}
      <div className="pos-tier-bar bg-slate-950/70 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] font-bold text-slate-400">فئة السعر:</span>
          <div className="flex bg-slate-900 p-0.5 rounded-lg border border-slate-800">
            {[
              { id: 'retail', label: 'قطاعي', activeBg: 'bg-indigo-600 text-white' },
              { id: 'wholesale', label: 'جملة', activeBg: 'bg-blue-600 text-white' },
              { id: 'half', label: 'نصف جملة', activeBg: 'bg-sky-600 text-white' },
            ].map(t => (
              <button
                key={t.id}
                type="button"
                onClick={() => setPricingTier(t.id as any)}
                className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition-all whitespace-nowrap ${
                  pricingTier === t.id 
                    ? `${t.activeBg} shadow` 
                    : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {onChangeScaleBarcodeMode && (
            <div className="flex items-center gap-1.5" title="صيغة قراءة باركود ملصقات الميزان (بالوزن أو بالسعر الإجمالي)">
              <span className="text-[11px] font-bold text-slate-400 flex items-center gap-1">
                <Scale size={12} className="text-amber-400" />
                الميزان:
              </span>
              <div className="flex bg-slate-900 p-0.5 rounded-lg border border-slate-800">
                <button
                  type="button"
                  onClick={() => onChangeScaleBarcodeMode('WEIGHT')}
                  className={`px-2 py-0.5 text-[11px] font-bold rounded-md transition-all whitespace-nowrap ${
                    scaleBarcodeMode === 'WEIGHT'
                      ? 'bg-emerald-600 text-white shadow'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  بالوزن
                </button>
                <button
                  type="button"
                  onClick={() => onChangeScaleBarcodeMode('PRICE')}
                  className={`px-2 py-0.5 text-[11px] font-bold rounded-md transition-all whitespace-nowrap ${
                    scaleBarcodeMode === 'PRICE'
                      ? 'bg-amber-600 text-white shadow'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  بالسعر
                </button>
              </div>
            </div>
          )}
          <div className="pos-tier-hint text-[11px] text-slate-500 font-medium whitespace-nowrap">
            {pricingTier === 'wholesale' ? '⚡ أسعار بيع الجملة مفعلة' : pricingTier === 'half' ? '⚡ أسعار نصف الجملة مفعلة' : '🏷️ أسعار البيع بالتجزئة'}
          </div>
        </div>
      </div>

      {/* Optional Embedded Pastry Touch Catalog (fallback if passed directly) */}
      {catalogNode && <div className="border-b border-slate-800">{catalogNode}</div>}

      {/* Cart Table */}
      <div className="pos-cart-scroll custom-scrollbar space-y-2">
        {cart.length === 0 ? (
          <div className="h-full min-h-[100px] flex flex-col items-center justify-center text-slate-600 gap-2 py-4 text-center">
            <ShoppingCart size={36} className="opacity-20" />
            <span className="text-xs sm:text-sm font-bold opacity-60">السلة فارغة. ابدأ بمسح باركود المنتجات.</span>
          </div>
        ) : (
          <div className="bg-slate-950 border border-slate-850 rounded-xl overflow-x-auto">
            <table className="pos-cart-table w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-900/50 font-black text-slate-400">
                  <th>المنتج</th>
                  <th className="pos-col-unit text-center">النوع / الميزان</th>
                  <th className="text-center">الكمية</th>
                  <th className="text-left">السعر</th>
                  <th className="text-left">الإجمالي</th>
                  <th className="text-center">حذف</th>
                </tr>
              </thead>
              <tbody>
                {cart.map((item, idx) => {
                  const isOffer = isItemOfferActive(item.product) && item.customPrice === undefined;
                  const price = getItemEffectivePrice(item.product, item.customPrice, pricingTier);
                  const isWeight = item.weight !== undefined;
                  const qty = isWeight ? item.weight! : item.quantity;
                  const rowTotal = Math.round((price * qty + Number.EPSILON) * 100) / 100;
                  const unitLabel = item.uomName || getDisplayUnitLabel(item.product);
                  const rowKey = item.lineId || `${item.product.id}-${item.uomId || 'base'}-${idx}`;
                  return (
                    <tr key={rowKey} className="border-b border-slate-800/40 hover:bg-slate-900/30 transition-all">
                      <td>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-black text-white leading-snug">{item.product.name}</span>
                          {isOffer && (
                            <span className="bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] px-1.5 py-0.5 rounded font-black flex items-center gap-1 whitespace-nowrap">
                              🔥 عرض خاص
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                          <span className="text-[11px] text-slate-500 font-mono">{item.product.barcode || item.product.sku}</span>
                          <span
                            className={`pos-inline-unit-badge items-center gap-1 text-[10px] font-black px-1.5 py-0.5 rounded ${
                              isWeight
                                ? 'bg-amber-950/80 text-amber-400 border border-amber-900'
                                : 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {isWeight ? (
                              <>
                                <Scale size={9} /> ميزان
                              </>
                            ) : (
                              unitLabel
                            )}
                          </span>
                          {onEditItemNote && (
                            <button
                              type="button"
                              onClick={() => onEditItemNote(item)}
                              className={`text-[10px] px-1.5 py-0.5 rounded border font-bold flex items-center gap-1 transition-all ${
                                item.note
                                  ? 'bg-amber-950/60 border-amber-700/60 text-amber-300'
                                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                              }`}
                              title="إضافة ملاحظة (مثل الكتابة على التورتة أو التغليف)"
                            >
                              <FileText size={10} />
                              <span>{item.note ? item.note : 'ملاحظة'}</span>
                            </button>
                          )}
                          {!isWeight && item.quantity > 1 && onSplitCartLine && item.lineId && (
                            <button
                              type="button"
                              onClick={() => onSplitCartLine(item.lineId!)}
                              className="text-[10px] px-1.5 py-0.5 rounded border bg-slate-900 border-slate-700 text-sky-300 hover:text-white font-bold flex items-center gap-1 transition-all whitespace-nowrap"
                              title="فصل قطعة واحدة بسطر مستقل لكتابة ملاحظة أو إهداء خاص لها"
                            >
                              <Scissors size={10} />
                              <span>فصل قطعة</span>
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="pos-col-unit text-center">
                        {isWeight ? (
                          <span className="bg-amber-950/80 text-amber-400 border border-amber-900 px-2 py-0.5 rounded text-[10px] font-black flex items-center justify-center gap-1 w-fit mx-auto whitespace-nowrap">
                            <Scale size={10} /> ميزان ({Number(item.weight).toFixed(3)} كجم)
                          </span>
                        ) : (
                          <span className="bg-slate-800 text-slate-300 px-2 py-0.5 rounded text-[10px] font-black whitespace-nowrap">
                            {unitLabel}
                          </span>
                        )}
                      </td>
                      <td className="text-center">
                        {!isWeight ? (
                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                if (item.quantity <= 1) {
                                  onVoidItem(item);
                                } else {
                                  updateQuantity(item.product.id, -1, item.uomId, item.lineId);
                                }
                              }}
                              className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded transition-all"
                              title={item.quantity <= 1 ? 'حذف الصنف من السلة' : 'إنقاص الكمية'}
                            >
                              <Minus size={12} />
                            </button>
                            {onEditItemQuantityTouch ? (
                              <button
                                type="button"
                                onClick={() => onEditItemQuantityTouch(item)}
                                className="min-w-[1.9rem] px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 font-black font-mono text-center text-white"
                                title="تعديل الكمية باللمس"
                              >
                                {item.quantity}
                              </button>
                            ) : (
                              <span className="w-7 font-black font-mono text-center text-white">{item.quantity}</span>
                            )}
                            <button
                              type="button"
                              onClick={() => updateQuantity(item.product.id, 1, item.uomId, item.lineId)}
                              className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded transition-all"
                              title="زيادة الكمية"
                            >
                              <Plus size={12} />
                            </button>
                          </div>
                        ) : (
                          onEditItemQuantityTouch ? (
                            <button
                              type="button"
                              onClick={() => onEditItemQuantityTouch(item)}
                              className="px-2 py-1 rounded-lg bg-amber-950/50 hover:bg-amber-900/60 border border-amber-700/50 font-black font-mono text-amber-300 text-xs whitespace-nowrap"
                              title="تعديل الوزن باللمس"
                            >
                              {Number(item.weight).toFixed(3)} كجم
                            </button>
                          ) : (
                            <span className="font-black font-mono text-white whitespace-nowrap">{Number(item.weight).toFixed(3)} كجم</span>
                          )
                        )}
                      </td>
                      <td className="text-left font-bold font-mono whitespace-nowrap">
                        {isOffer ? (
                          <div>
                            <span className="text-amber-400 font-black">{price.toFixed(2)}</span>
                            <span className="text-slate-500 line-through text-[11px] mr-1">{Number(item.product.sales_price || 0).toFixed(2)}</span>
                          </div>
                        ) : (
                          <span className="text-slate-300">{price.toFixed(2)}</span>
                        )}
                      </td>
                      <td className="text-left font-black font-mono text-indigo-400 whitespace-nowrap">{rowTotal.toFixed(2)}</td>
                      <td className="text-center">
                        <button 
                          onClick={() => onVoidItem(item)}
                          className="text-red-500 hover:text-red-400 p-1 rounded-lg hover:bg-red-950/30 transition-all"
                          title="حذف الصنف من السلة"
                        >
                          <Trash2 size={15} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Cart Calculations Summary Footer */}
      <div className="pos-cart-summary bg-slate-950 border-t border-slate-800 space-y-2">
        {appliedPromotions.length > 0 && (
          <div className="space-y-1 bg-purple-950/40 border border-purple-900/50 p-2 rounded-xl text-xs">
            <span className="font-bold text-amber-300 flex items-center gap-1">
              <Sparkles size={13} /> العروض والخصومات المطبقة:
            </span>
            {appliedPromotions.map((p, i) => (
              <div key={i} className="flex justify-between text-purple-200">
                <span>{p.promoName}</span>
                <span className="font-bold font-mono text-emerald-400">-{p.discountAmount.toFixed(2)} {currencySymbol}</span>
              </div>
            ))}
          </div>
        )}

        <div className="pos-summary-grid text-slate-400">
          <div className="pos-summary-card bg-slate-900/50 rounded-xl border border-slate-800/40">
            <span className="pos-summary-label block text-slate-500 mb-0.5">المجموع الفرعي</span>
            <span className="pos-summary-val font-bold font-mono text-slate-300 whitespace-nowrap">{subtotal.toFixed(2)} {currencySymbol}</span>
          </div>
          <div className="pos-summary-card bg-slate-900/50 rounded-xl border border-slate-800/40">
            <span className="pos-summary-label block text-amber-400 mb-0.5">
              {cashierDiscountPercent > 0
                ? `الخصم (${cashierDiscountPercent}%${discountApprovedBy ? ` - ${discountApprovedBy}` : ''})`
                : couponDiscount > 0
                ? 'العروض والكوبون'
                : 'العروض والخصم'}
            </span>
            <span className="pos-summary-val font-bold font-mono text-amber-400 whitespace-nowrap">-{effectiveTotalDiscount.toFixed(2)} {currencySymbol}</span>
          </div>
          <div className="pos-summary-card bg-slate-900/50 rounded-xl border border-slate-800/40">
            <span className="pos-summary-label block text-slate-500 mb-0.5">
              {deliveryFee > 0
                ? 'الدليفري / الضريبة'
                : isTaxEnabled
                ? `الضريبة (${(vatRate * 100).toFixed(0)}%)`
                : 'الضريبة (معطلة)'}
            </span>
            <span className="pos-summary-val font-bold font-mono text-slate-300 whitespace-nowrap">
              {deliveryFee > 0
                ? `+${deliveryFee.toFixed(2)}${isTaxEnabled && tax > 0 ? ` / ${tax.toFixed(2)}` : ''} ${currencySymbol}`
                : isTaxEnabled
                ? `${tax.toFixed(2)} ${currencySymbol}`
                : `0.00 ${currencySymbol}`}
            </span>
          </div>
          <div className="pos-summary-card bg-indigo-950/30 rounded-xl border border-indigo-900/20">
            <span className="pos-summary-label block text-indigo-400/80 mb-0.5">الإجمالي النهائي</span>
            <span className="pos-summary-total font-black font-mono text-indigo-400 whitespace-nowrap">{total.toFixed(2)} {currencySymbol}</span>
          </div>
        </div>
      </div>

    </div>
  );
};

export default RetailPosCartTable;
