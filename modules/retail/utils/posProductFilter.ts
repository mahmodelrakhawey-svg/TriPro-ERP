/**
 * TriPro ERP — POS Product Filter & Classification Helpers
 * تصفية أصناف نقاط البيع لاستبعاد الخامات ومواد التعبئة والمنتجات غير النشطة
 */

export interface PosCategoryLike {
  id?: string | null;
  name?: string | null;
}

const NON_SELLABLE_TYPES = new Set([
  'RAW_MATERIAL',
  'INTERMEDIATE_PRODUCT',
  'PACKAGING',
  'PACKAGING_MATERIAL',
  'CONSUMABLE',
]);

const NON_SELLABLE_MFG_TYPES = new Set(['raw', 'intermediate', 'packaging']);

const NON_SELLABLE_CATEGORY_KEYWORDS = [
  'خامات الحلويات الأولية',
  'خامات التعبئة والتغليف',
  'مواد خام',
  'مواد تعبئة',
  'مواد تغليف',
  'تعبئة وتغليف',
  'raw material',
  'packaging',
];

const WEIGHT_UOM_KEYWORDS = ['كجم', 'كيلو', 'kg', 'kilogram', 'جم', 'جرام', 'gram'];

/**
 * التحقق مما إذا كان الصنف مخصصاً للبيع في شاشة الكاشير (استبعاد الخامات ومواد التعبئة والوسيط)
 */
export function isPosSellableProduct(
  product: Record<string, any> | null | undefined,
  categories?: PosCategoryLike[]
): boolean {
  if (!product) return false;
  if (product.is_active === false) return false;

  const pType = String(product.product_type || product.item_type || '').toUpperCase().trim();
  if (pType && NON_SELLABLE_TYPES.has(pType)) {
    return false;
  }

  const mfgType = String(product.mfg_type || '').toLowerCase().trim();
  if (mfgType && NON_SELLABLE_MFG_TYPES.has(mfgType)) {
    return false;
  }

  const categoryNames: string[] = [];
  if (typeof product.category === 'string' && product.category.trim()) {
    categoryNames.push(product.category.trim().toLowerCase());
  }
  if (product.category_id && Array.isArray(categories) && categories.length > 0) {
    const matchedCat = categories.find(c => c.id === product.category_id);
    if (matchedCat?.name) {
      categoryNames.push(String(matchedCat.name).trim().toLowerCase());
    }
  }

  for (const catName of categoryNames) {
    if (NON_SELLABLE_CATEGORY_KEYWORDS.some(kw => catName.includes(kw.toLowerCase()))) {
      return false;
    }
  }

  return true;
}

/**
 * التحقق مما إذا كان التصنيف نفسه يخص الخامات أو التعبئة لاستبعاده من شريط أقسام الكاشير
 */
export function isPosSellableCategory(category: PosCategoryLike | null | undefined): boolean {
  if (!category?.name) return false;
  const catName = String(category.name).trim().toLowerCase();
  return !NON_SELLABLE_CATEGORY_KEYWORDS.some(kw => catName.includes(kw.toLowerCase()));
}

/**
 * التحقق مما إذا كان الصنف يباع بالوزن (ميزان أو وحدة وزن)
 */
export function isWeightProduct(product: Record<string, any> | null | undefined): boolean {
  if (!product) return false;
  if (product.is_scale_item) return true;
  const uomText = String(product.uom || product.unit || '').toLowerCase().trim();
  if (!uomText) return false;
  return WEIGHT_UOM_KEYWORDS.some(kw => uomText === kw || uomText.includes(kw));
}
