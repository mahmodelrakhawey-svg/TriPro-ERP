import React, { useMemo, useState } from 'react';
import { Cake, Cookie, IceCream, Scale, Sparkles, Tag, Package, Candy } from 'lucide-react';
import type { CachedProduct } from '../../../../services/offlineService';
import { getItemEffectivePrice, isItemOfferActive, PricingTier } from '../../hooks/usePosCart';
import { isPosSellableCategory, isPosSellableProduct, isWeightProduct, type PosCategoryLike } from '../../utils/posProductFilter';

export interface PastryTouchCatalogProps {
  products: CachedProduct[];
  categories: PosCategoryLike[];
  searchQuery: string;
  currencySymbol: string;
  pricingTier: PricingTier;
  onSelectProduct: (product: CachedProduct) => void;
}

function getPastryCategoryIcon(name: string) {
  const lower = name.toLowerCase();
  if (lower.includes('تورت') || lower.includes('كيك') || lower.includes('cake')) return <Cake size={15} />;
  if (lower.includes('جاتوه') || lower.includes('شرقي') || lower.includes('بسكويت') || lower.includes('كحك')) return <Cookie size={15} />;
  if (lower.includes('آيس') || lower.includes('ايس') || lower.includes('ice')) return <IceCream size={15} />;
  if (lower.includes('شيكولات') || lower.includes('شوكولات') || lower.includes('choc')) return <Candy size={15} />;
  return <Package size={15} />;
}

/**
 * كتالوج اللمس للأصناف الجاهزة للحلواني (الأقسام + شبكة البطاقات السريعة بالصور والأسعار)
 */
export const PastryTouchCatalog: React.FC<PastryTouchCatalogProps> = ({
  products,
  categories,
  searchQuery,
  currencySymbol,
  pricingTier,
  onSelectProduct,
}) => {
  const [selectedFilter, setSelectedFilter] = useState<string>('ALL');

  const sellableCategories = useMemo(
    () => (categories || []).filter(c => c.id && isPosSellableCategory(c)),
    [categories]
  );

  const sellableProducts = useMemo(
    () => (products || []).filter(p => isPosSellableProduct(p, categories)),
    [products, categories]
  );

  // Only show categories that actually have at least 1 sellable product (or all sellable categories if products lack category_id)
  const visibleCategories = useMemo(() => {
    const usedCatIds = new Set(sellableProducts.map(p => p.category_id).filter(Boolean));
    return sellableCategories.filter(c => c.id && usedCatIds.has(c.id));
  }, [sellableCategories, sellableProducts]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sellableProducts.filter(p => {
      if (q) {
        const matchesQuery =
          p.name.toLowerCase().includes(q) ||
          (p.sku && p.sku.toLowerCase().includes(q)) ||
          (p.barcode && p.barcode.toLowerCase().includes(q)) ||
          (p.barcode2 && p.barcode2.toLowerCase().includes(q));
        if (!matchesQuery) return false;
      }

      if (selectedFilter === 'SCALE') return isWeightProduct(p);
      if (selectedFilter === 'OFFERS') return isItemOfferActive(p);
      if (selectedFilter !== 'ALL') return p.category_id === selectedFilter;
      return true;
    });
  }, [sellableProducts, searchQuery, selectedFilter]);

  return (
    <div className="flex flex-col border-b border-slate-800 bg-slate-950/30">
      {/* Category Filter Pills */}
      <div className="px-4 py-2.5 border-b border-slate-800/80 flex items-center gap-2 overflow-x-auto">
        <button
          type="button"
          onClick={() => setSelectedFilter('ALL')}
          className={`px-3.5 py-2 rounded-xl text-xs font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
            selectedFilter === 'ALL'
              ? 'bg-amber-500 text-slate-950 shadow-lg shadow-amber-500/20'
              : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
          }`}
        >
          <Sparkles size={14} />
          <span>الكل ({sellableProducts.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedFilter('SCALE')}
          className={`px-3.5 py-2 rounded-xl text-xs font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
            selectedFilter === 'SCALE'
              ? 'bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/20'
              : 'bg-slate-900 text-emerald-300 border border-slate-800 hover:bg-slate-800'
          }`}
        >
          <Scale size={14} />
          <span>أصناف الميزان</span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedFilter('OFFERS')}
          className={`px-3.5 py-2 rounded-xl text-xs font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
            selectedFilter === 'OFFERS'
              ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/20'
              : 'bg-slate-900 text-rose-300 border border-slate-800 hover:bg-slate-800'
          }`}
        >
          <Tag size={14} />
          <span>العروض</span>
        </button>

        {visibleCategories.map(cat => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setSelectedFilter(cat.id!)}
            className={`px-3.5 py-2 rounded-xl text-xs font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
              selectedFilter === cat.id
                ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-500/20'
                : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
            }`}
          >
            {getPastryCategoryIcon(cat.name || '')}
            <span>{cat.name}</span>
          </button>
        ))}
      </div>

      {/* Visual Touch Product Grid */}
      <div className="p-3 max-h-[300px] overflow-y-auto">
        {filteredProducts.length === 0 ? (
          <div className="py-8 text-center text-xs font-bold text-slate-500">
            لا توجد أصناف بيع مطابقة في هذا القسم
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5">
            {filteredProducts.map(product => {
              const isOffer = isItemOfferActive(product);
              const price = getItemEffectivePrice(product, undefined, pricingTier);
              const weighed = isWeightProduct(product);

              return (
                <button
                  key={product.id}
                  type="button"
                  onClick={() => onSelectProduct(product)}
                  className="group relative text-right bg-slate-900 hover:bg-slate-800/90 active:scale-[0.98] border border-slate-800 hover:border-amber-500/60 rounded-2xl p-2.5 flex flex-col justify-between gap-2 transition-all shadow-sm min-h-[104px]"
                >
                  {/* Top Badges */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="w-10 h-10 rounded-xl bg-slate-950 border border-slate-800 overflow-hidden flex items-center justify-center shrink-0">
                      {product.image_url ? (
                        <img
                          src={product.image_url}
                          alt={product.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className={weighed ? 'text-emerald-400' : 'text-amber-400'}>
                          {weighed ? <Scale size={18} /> : <Cake size={18} />}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-col items-end gap-1">
                      {weighed && (
                        <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-emerald-950 text-emerald-300 border border-emerald-800/60">
                          ⚖️ وزن
                        </span>
                      )}
                      {isOffer && (
                        <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-300 border border-amber-500/40">
                          عرض
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Product Name */}
                  <div className="font-bold text-xs text-white leading-snug line-clamp-2">
                    {product.name}
                  </div>

                  {/* Price Footer */}
                  <div className="flex items-baseline justify-between pt-1 border-t border-slate-800/70">
                    <span className="font-mono font-black text-sm text-amber-400">
                      {price.toFixed(2)} <span className="text-[10px] text-slate-400">{currencySymbol}</span>
                    </span>
                    <span className="text-[10px] text-slate-500 font-bold">
                      {weighed ? 'كجم' : (product.uom || 'قطعة')}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default PastryTouchCatalog;
