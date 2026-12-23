import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Cake,
  Candy,
  ChevronLeft,
  Cookie,
  FolderTree,
  IceCream,
  Package,
  Scale,
  Sparkles,
  Tag,
} from 'lucide-react';
import type { CachedProduct } from '../../../../services/offlineService';
import { getItemEffectivePrice, isItemOfferActive, PricingTier } from '../../hooks/usePosCart';
import {
  getDisplayUnitLabel,
  getProductAvailableStock,
  isPosSellableCategory,
  isPosSellableProduct,
  isWeightProduct,
  type PosCategoryLike,
} from '../../utils/posProductFilter';
import {
  buildCategoryIndex,
  getCategoryAncestors,
  getCategoryDescendantIds,
} from '../../../../utils/categoryTree';
import './retailPosLayout.css';

export interface PastryTouchCatalogProps {
  products: CachedProduct[];
  categories: PosCategoryLike[];
  searchQuery: string;
  currencySymbol: string;
  pricingTier: PricingTier;
  warehouseId?: string | null;
  onSelectProduct: (product: CachedProduct) => void;
  selectedLabelsByProductId?: Record<string, string>;
}

function getPastryCategoryIcon(name: string) {
  const lower = name.toLowerCase();
  if (lower.includes('تورت') || lower.includes('كيك') || lower.includes('cake')) return <Cake size={15} />;
  if (lower.includes('جاتوه') || lower.includes('شرقي') || lower.includes('بسكويت') || lower.includes('كحك')) return <Cookie size={15} />;
  if (lower.includes('آيس') || lower.includes('ايس') || lower.includes('ice')) return <IceCream size={15} />;
  if (lower.includes('شيكولات') || lower.includes('شوكولات') || lower.includes('choc')) return <Candy size={15} />;
  return <Package size={15} />;
}

function renderCategoryVisual(cat: PosCategoryLike) {
  if (cat.image_url) {
    return (
      <img
        src={cat.image_url}
        alt={cat.name || ''}
        className="w-4 h-4 rounded object-cover shrink-0 border border-white/15"
      />
    );
  }
  return getPastryCategoryIcon(cat.name || '');
}

/**
 * كتالوج اللمس للأصناف الجاهزة للحلواني (شجرة تصنيفات متعددة المستويات + شبكة البطاقات السريعة بالصور والأسعار)
 */
export const PastryTouchCatalog: React.FC<PastryTouchCatalogProps> = ({
  products,
  categories,
  searchQuery,
  currencySymbol,
  pricingTier,
  warehouseId,
  onSelectProduct,
  selectedLabelsByProductId,
}) => {
  const [selectedFilter, setSelectedFilter] = useState<string>('ALL');

  const sellableCategories = useMemo(
    () => (categories || []).filter(c => c.id && isPosSellableCategory(c, categories)),
    [categories]
  );

  const sellableProducts = useMemo(
    () => (products || []).filter(p => isPosSellableProduct(p, categories)),
    [products, categories]
  );

  const categoryIndex = useMemo(
    () => buildCategoryIndex(sellableCategories),
    [sellableCategories]
  );

  // Total sellable products in each category including all descendant subcategories
  const recursiveProductCountByCat = useMemo(() => {
    const directCounts = new Map<string, number>();
    for (const product of sellableProducts) {
      if (product.category_id && categoryIndex.byId.has(product.category_id)) {
        directCounts.set(
          product.category_id,
          (directCounts.get(product.category_id) || 0) + 1
        );
      }
    }

    const memo = new Map<string, number>();
    const visiting = new Set<string>();

    const countSubtree = (catId: string): number => {
      if (memo.has(catId)) return memo.get(catId)!;
      if (visiting.has(catId)) return 0;
      visiting.add(catId);

      let total = directCounts.get(catId) || 0;
      const children = categoryIndex.childrenByParent.get(catId) || [];
      for (const child of children) {
        if (child.id) {
          total += countSubtree(child.id);
        }
      }

      visiting.delete(catId);
      memo.set(catId, total);
      return total;
    };

    for (const catId of categoryIndex.byId.keys()) {
      countSubtree(catId);
    }

    return memo;
  }, [sellableProducts, categoryIndex]);

  const getVisibleChildren = useMemo(() => {
    return (parentId: string | null): PosCategoryLike[] => {
      const list = categoryIndex.childrenByParent.get(parentId) || [];
      if (parentId === null) {
        return list.filter(c => c.id && (recursiveProductCountByCat.get(c.id) || 0) > 0);
      }
      return list.filter(c => Boolean(c.id));
    };
  }, [categoryIndex, recursiveProductCountByCat]);

  const visibleRootCategories = useMemo(
    () => getVisibleChildren(null),
    [getVisibleChildren]
  );

  const isSpecialFilter =
    selectedFilter === 'ALL' || selectedFilter === 'SCALE' || selectedFilter === 'OFFERS';
  const effectiveFilter =
    isSpecialFilter || categoryIndex.byId.has(selectedFilter) ? selectedFilter : 'ALL';

  const selectedAncestors = useMemo(() => {
    if (
      effectiveFilter === 'ALL' ||
      effectiveFilter === 'SCALE' ||
      effectiveFilter === 'OFFERS'
    ) {
      return [];
    }
    return getCategoryAncestors(effectiveFilter, categoryIndex.byId);
  }, [effectiveFilter, categoryIndex]);

  const activeRootId = selectedAncestors[0]?.id || null;
  const selectedCategory =
    selectedAncestors.length > 0 ? selectedAncestors[selectedAncestors.length - 1] : null;
  const parentCategory =
    selectedAncestors.length > 1 ? selectedAncestors[selectedAncestors.length - 2] : null;

  const currentChildren = useMemo(
    () => (selectedCategory?.id ? getVisibleChildren(selectedCategory.id) : []),
    [selectedCategory, getVisibleChildren]
  );

  const siblingCategories = useMemo(
    () => (parentCategory?.id ? getVisibleChildren(parentCategory.id) : []),
    [parentCategory, getVisibleChildren]
  );

  const showSubCategoryBar = Boolean(
    selectedCategory && (currentChildren.length > 0 || selectedAncestors.length > 1)
  );

  const matchingCategoryIds = useMemo(() => {
    if (
      effectiveFilter === 'ALL' ||
      effectiveFilter === 'SCALE' ||
      effectiveFilter === 'OFFERS'
    ) {
      return null;
    }
    return getCategoryDescendantIds(effectiveFilter, categoryIndex);
  }, [effectiveFilter, categoryIndex]);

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

      if (effectiveFilter === 'SCALE') return isWeightProduct(p);
      if (effectiveFilter === 'OFFERS') return isItemOfferActive(p);
      if (matchingCategoryIds) {
        return Boolean(p.category_id && matchingCategoryIds.has(p.category_id));
      }
      return true;
    });
  }, [sellableProducts, searchQuery, effectiveFilter, matchingCategoryIds]);

  // Decide which child pills to render in the sub-bar:
  // - If current category has children: show "كل <current>" + its children
  // - If current category is a leaf inside a parent: show "كل <parent>" + siblings for 1-tap switching
  const subBarScopeCategory = currentChildren.length > 0 ? selectedCategory : parentCategory;
  const subBarItems = currentChildren.length > 0 ? currentChildren : siblingCategories;

  return (
    <div className="pos-catalog-root bg-slate-950/30">
      {/* Level 1: Quick Filters + Root Categories */}
      <div className="pos-catalog-cats custom-scrollbar border-b border-slate-800/80">
        <button
          type="button"
          onClick={() => setSelectedFilter('ALL')}
          className={`pos-catalog-cat-btn rounded-xl font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
            effectiveFilter === 'ALL'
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
          className={`pos-catalog-cat-btn rounded-xl font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
            effectiveFilter === 'SCALE'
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
          className={`pos-catalog-cat-btn rounded-xl font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
            effectiveFilter === 'OFFERS'
              ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/20'
              : 'bg-slate-900 text-rose-300 border border-slate-800 hover:bg-slate-800'
          }`}
        >
          <Tag size={14} />
          <span>العروض</span>
        </button>

        {visibleRootCategories.map(cat => {
          const isActiveRoot = activeRootId === cat.id;
          const hasChildren = getVisibleChildren(cat.id!).length > 0;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedFilter(cat.id!)}
              className={`pos-catalog-cat-btn rounded-xl font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
                isActiveRoot
                  ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-500/20'
                  : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
              }`}
            >
              {renderCategoryVisual(cat)}
              <span>{cat.name}</span>
              {hasChildren && (
                <ChevronLeft
                  size={13}
                  className={isActiveRoot ? 'text-indigo-200' : 'text-slate-500'}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Multi-Level Drill-Down Bar (Sub-Categories + Breadcrumb) */}
      {showSubCategoryBar && subBarScopeCategory && (
        <div
          data-testid="pastry-subcategory-bar"
          className="pos-catalog-subbar border-b border-slate-800/70 bg-slate-900/60 flex flex-col"
        >
          {/* Breadcrumb & Back Navigation when inside depth >= 2 */}
          {selectedAncestors.length > 1 && (
            <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
              <button
                type="button"
                onClick={() => setSelectedFilter(parentCategory?.id || 'ALL')}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 font-black flex items-center gap-1 border border-slate-700 transition-colors"
              >
                <ArrowRight size={12} />
                <span>رجوع</span>
              </button>

              <FolderTree size={13} className="text-slate-500 mx-0.5" />

              {selectedAncestors.map((ancestor, idx) => {
                const isLast = idx === selectedAncestors.length - 1;
                return (
                  <React.Fragment key={ancestor.id}>
                    {idx > 0 && <ChevronLeft size={12} className="text-slate-600" />}
                    <button
                      type="button"
                      onClick={() => setSelectedFilter(ancestor.id!)}
                      className={`px-2 py-0.5 rounded-md font-bold transition-colors ${
                        isLast
                          ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/40'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800'
                      }`}
                    >
                      {ancestor.name}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          )}

          {/* Sub-Category Choice Pills */}
          <div className="pos-catalog-subcats custom-scrollbar pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedFilter(subBarScopeCategory.id!)}
              className={`pos-catalog-cat-btn rounded-xl font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
                effectiveFilter === subBarScopeCategory.id
                  ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                  : 'bg-slate-950 text-slate-300 border border-slate-800 hover:bg-slate-800'
              }`}
            >
              <span>كل {subBarScopeCategory.name}</span>
              <span className="text-[10px] opacity-80">
                ({recursiveProductCountByCat.get(subBarScopeCategory.id!) || 0})
              </span>
            </button>

            {subBarItems.map(subCat => {
              const isSelected = effectiveFilter === subCat.id;
              const subCount = recursiveProductCountByCat.get(subCat.id!) || 0;
              const hasGrandChildren = getVisibleChildren(subCat.id!).length > 0;
              return (
                <button
                  key={subCat.id}
                  type="button"
                  onClick={() => setSelectedFilter(subCat.id!)}
                  className={`pos-catalog-cat-btn rounded-xl font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
                    isSelected
                      ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20 ring-1 ring-indigo-300/40'
                      : 'bg-slate-950 text-slate-200 border border-slate-800 hover:border-indigo-500/50 hover:bg-slate-800'
                  }`}
                >
                  {renderCategoryVisual(subCat)}
                  <span>{subCat.name}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded-md ${
                      isSelected ? 'bg-indigo-500/60 text-white' : 'bg-slate-900 text-slate-400'
                    }`}
                  >
                    {subCount}
                  </span>
                  {hasGrandChildren && (
                    <ChevronLeft
                      size={12}
                      className={isSelected ? 'text-indigo-200' : 'text-amber-400'}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Visual Touch Product Grid */}
      <div className="pos-catalog-grid-scroll custom-scrollbar">
        {filteredProducts.length === 0 ? (
          <div className="h-full min-h-[120px] flex items-center justify-center py-8 text-center text-xs font-bold text-slate-500">
            لا توجد أصناف بيع مطابقة في هذا القسم
          </div>
        ) : (
          <div className="pos-catalog-grid">
            {filteredProducts.map(product => {
              const isOffer = isItemOfferActive(product);
              const price = getItemEffectivePrice(product, undefined, pricingTier);
              const weighed = isWeightProduct(product);
              const unitLabel = getDisplayUnitLabel(product);
              const hasWarehouseMap = Boolean(
                warehouseId && product.warehouse_stock && Object.keys(product.warehouse_stock).length > 0
              );
              const hasStockData = product.stock !== undefined || hasWarehouseMap;
              const availableStock = getProductAvailableStock(product, warehouseId, true);
              const isStopped86 = Boolean((product as any).is_86);
              const isLowStock = hasStockData && availableStock > 0 && availableStock <= 5;
              const isOutOfStock = hasStockData && availableStock <= 0;
              const selectedBadgeLabel = product.id ? selectedLabelsByProductId?.[product.id] : undefined;

              return (
                <button
                  key={product.id}
                  type="button"
                  disabled={isStopped86}
                  onClick={() => onSelectProduct(product)}
                  className={`pos-product-card group relative text-right border rounded-2xl flex flex-col justify-between transition-all shadow-sm ${
                    isStopped86
                      ? 'bg-slate-900/40 border-rose-900/50 opacity-55 cursor-not-allowed'
                      : selectedBadgeLabel
                      ? 'bg-teal-950/60 hover:bg-teal-900/60 active:scale-[0.98] border-teal-400 ring-2 ring-teal-400/50'
                      : 'bg-slate-900 hover:bg-slate-800/90 active:scale-[0.98] border-slate-800 hover:border-amber-500/60'
                  }`}
                >
                  {/* Top Badges */}
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="pos-product-thumb rounded-xl bg-slate-950 border border-slate-800 overflow-hidden flex items-center justify-center shrink-0">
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

                    <div className="flex flex-col items-end gap-0.5 min-w-0">
                      {selectedBadgeLabel && (
                        <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-teal-500 text-slate-950 shadow-xs whitespace-nowrap">
                          ✓ {selectedBadgeLabel}
                        </span>
                      )}
                      {weighed && (
                        <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-emerald-950 text-emerald-300 border border-emerald-800/60 whitespace-nowrap">
                          ⚖️ وزن
                        </span>
                      )}
                      {isOffer && (
                        <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-300 border border-amber-500/40 whitespace-nowrap">
                          عرض
                        </span>
                      )}
                      {isStopped86 ? (
                        <span className="text-[9px] font-black px-1.5 py-0.5 rounded-md bg-rose-950 text-rose-300 border border-rose-800/60 whitespace-nowrap">
                          نفد اليوم
                        </span>
                      ) : hasStockData && (
                        <span
                          className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded-md border whitespace-nowrap ${
                            isOutOfStock
                              ? 'bg-rose-950/70 text-rose-300 border-rose-800/60'
                              : isLowStock
                              ? 'bg-amber-950/70 text-amber-300 border-amber-800/60'
                              : 'bg-slate-950 text-slate-400 border-slate-800'
                          }`}
                        >
                          {weighed ? availableStock.toFixed(1) : Math.floor(availableStock)} متاح
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Product Name */}
                  <div className="pos-product-name font-bold text-white line-clamp-2">
                    {product.name}
                  </div>

                  {/* Price Footer */}
                  <div className="flex items-baseline justify-between gap-1 pt-1 border-t border-slate-800/70">
                    <span className="pos-product-price font-mono font-black text-amber-400 whitespace-nowrap">
                      {price.toFixed(2)} <span className="text-[10px] text-slate-400">{currencySymbol}</span>
                    </span>
                    <span className="text-[10px] text-slate-500 font-bold truncate">
                      {unitLabel}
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
