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
  'خامات الحلويات',
  'خامات أولية',
  'خامات التعبئة والتغليف',
  'خامات التعبئة',
  'خامات',
  'مواد خام',
  'مواد أولية',
  'مكونات خام',
  'مواد تعبئة',
  'مواد تغليف',
  'تعبئة وتغليف',
  'علب وتغليف',
  'علب فارغة',
  'مستلزمات تعبئة',
  'مستلزمات إنتاج',
  'أصناف وسيطة',
  'نصف مصنع',
  'raw material',
  'raw_material',
  'packaging',
  'intermediate',
];

const EXACT_WEIGHT_UOM_KEYWORDS = new Set([
  'كجم',
  'كيلو',
  'كيلوجرام',
  'كيلو جرام',
  'kg',
  'kgs',
  'kilogram',
  'kilograms',
  'جم',
  'جرام',
  'غرام',
  'g',
  'gm',
  'gram',
  'grams',
]);

const DISPLAY_UNIT_LABELS: Record<string, string> = {
  piece: 'قطعة',
  pcs: 'قطعة',
  pc: 'قطعة',
  count: 'عدد',
  unit: 'وحدة',
  kg: 'كجم',
  kgs: 'كجم',
  kilogram: 'كجم',
  g: 'جرام',
  gm: 'جرام',
  gram: 'جرام',
  l: 'لتر',
  liter: 'لتر',
  ml: 'مل',
  box: 'علبة',
  crate: 'صندوق',
  pallet: 'بالتة',
  m: 'متر',
};

/**
 * التحقق مما إذا كان الصنف مخصصاً للبيع في شاشة الكاشير (استبعاد الخامات ومواد التعبئة والوسيط والمحذوف)
 */
export function isPosSellableProduct(
  product: Record<string, any> | null | undefined,
  categories?: PosCategoryLike[]
): boolean {
  if (!product) return false;
  if (product.is_active === false) return false;
  if (product.deleted_at) return false;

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
  if (EXACT_WEIGHT_UOM_KEYWORDS.has(uomText)) return true;
  const tokens = uomText.split(/[\s()/\\\-_,]+/).filter(Boolean);
  return tokens.some(tok => EXACT_WEIGHT_UOM_KEYWORDS.has(tok));
}

/**
 * ترجمة وتوحيد اسم وحدة القياس للعرض في بطاقة الكاشير والفاتورة
 */
export function getDisplayUnitLabel(product: Record<string, any> | null | undefined): string {
  if (!product) return 'قطعة';
  if (isWeightProduct(product)) return 'كجم';
  const rawUnit = String(product.uom || product.unit || '').trim();
  if (!rawUnit) return 'قطعة';
  const mapped = DISPLAY_UNIT_LABELS[rawUnit.toLowerCase()];
  return mapped || rawUnit;
}

/**
 * حساب الرصيد المتاح للصنف في مستودع الفرع المحدد أو الإجمالي العام كبديل
 */
export function getProductAvailableStock(
  product: Record<string, any> | null | undefined,
  warehouseId?: string | null
): number {
  if (!product) return 0;
  if (warehouseId && product.warehouse_stock && typeof product.warehouse_stock === 'object') {
    const whMap = product.warehouse_stock as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(whMap, warehouseId)) {
      return Number(whMap[warehouseId] ?? 0);
    }
  }
  return Number(product.stock ?? 0);
}
