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

  it('detects weight-based items via is_scale_item or uom', () => {
    expect(isWeightProduct({ id: '1', is_scale_item: true })).toBe(true);
    expect(isWeightProduct({ id: '2', uom: 'كجم' })).toBe(true);
    expect(isWeightProduct({ id: '3', unit: 'kg' })).toBe(true);
    expect(isWeightProduct({ id: '4', uom: 'قطعة', is_scale_item: false })).toBe(false);
  });
});
