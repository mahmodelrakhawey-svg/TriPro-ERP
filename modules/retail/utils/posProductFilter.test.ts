import { describe, it, expect } from 'vitest';
import { isPosSellableCategory, isPosSellableProduct, isWeightProduct } from './posProductFilter';

describe('posProductFilter', () => {
  const categories = [
    { id: 'cat-torte', name: 'تورت وجاتوهات' },
    { id: 'cat-raw', name: 'خامات الحلويات الأولية' },
    { id: 'cat-pack', name: 'خامات التعبئة والتغليف' },
  ];

  it('excludes raw materials, intermediate products, packaging categories, and inactive items', () => {
    expect(isPosSellableProduct({ id: '1', name: 'دقيق فاخر', product_type: 'RAW_MATERIAL' }, categories)).toBe(false);
    expect(isPosSellableProduct({ id: '2', name: 'كريمة خام', mfg_type: 'intermediate' }, categories)).toBe(false);
    expect(isPosSellableProduct({ id: '3', name: 'علبة كرتون تورتة', category_id: 'cat-pack', product_type: 'STOCK' }, categories)).toBe(false);
    expect(isPosSellableProduct({ id: '4', name: 'شيكولاتة خام', category_id: 'cat-raw' }, categories)).toBe(false);
    expect(isPosSellableProduct({ id: '5', name: 'صنف موقوف', product_type: 'MANUFACTURED', is_active: false }, categories)).toBe(false);
    expect(isPosSellableProduct({ id: '6', name: 'تورتة لوتس (تجريبي) موقوف', product_type: 'MANUFACTURED', is_active: true }, categories)).toBe(false);
  });

  it('allows manufactured, stock, and legacy items without product_type', () => {
    expect(isPosSellableProduct({ id: '10', name: 'تورتة شوكولاتة لينزا', product_type: 'MANUFACTURED', category_id: 'cat-torte' }, categories)).toBe(true);
    expect(isPosSellableProduct({ id: '11', name: 'بسبوسة بالمكسرات', product_type: 'STOCK', is_scale_item: true }, categories)).toBe(true);
    expect(isPosSellableProduct({ id: '12', name: 'صنف افتراضي' }, categories)).toBe(true);
  });

  it('excludes raw/packaging categories from POS category tabs', () => {
    expect(isPosSellableCategory(categories[0])).toBe(true);
    expect(isPosSellableCategory(categories[1])).toBe(false);
    expect(isPosSellableCategory(categories[2])).toBe(false);
  });

  it('excludes child subcategories and products whose ancestor is a raw/packaging category', () => {
    const nested = [
      ...categories,
      { id: 'cat-raw-nuts', name: 'مكسرات ولوز', parent_id: 'cat-raw' },
      { id: 'cat-torte-18', name: 'تورت مقاس 18', parent_id: 'cat-torte' },
    ];
    expect(isPosSellableCategory({ id: 'cat-raw-nuts', name: 'مكسرات ولوز', parent_id: 'cat-raw' }, nested)).toBe(false);
    expect(isPosSellableCategory({ id: 'cat-torte-18', name: 'تورت مقاس 18', parent_id: 'cat-torte' }, nested)).toBe(true);
    expect(isPosSellableProduct({ id: '99', name: 'لوز مقشر', category_id: 'cat-raw-nuts' }, nested)).toBe(false);
    expect(isPosSellableProduct({ id: '100', name: 'تورتة 18', category_id: 'cat-torte-18' }, nested)).toBe(true);
  });

  it('detects weight-based items via is_scale_item or uom', () => {
    expect(isWeightProduct({ id: '1', is_scale_item: true })).toBe(true);
    expect(isWeightProduct({ id: '2', uom: 'كجم' })).toBe(true);
    expect(isWeightProduct({ id: '3', unit: 'kg' })).toBe(true);
    expect(isWeightProduct({ id: '4', uom: 'قطعة', is_scale_item: false })).toBe(false);
  });
});
