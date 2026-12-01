import { describe, it, expect } from 'vitest';
import { buildAvailablePackagingRules } from './stockTransferPackaging';
import { secureStorage } from '../../../utils/securityMiddleware';

describe('📦 Stock Transfer Packaging Rules', () => {
  it('يرجع الوحدة الأساسية فقط عند عدم وجود شجرة تعبئة للصنف', () => {
    const rules = buildAvailablePackagingRules({ id: 'p1', name: 'سكر' }, 'كجم', []);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      unitName: 'كجم',
      ratio: 1,
      tierLevel: 'base',
    });
  });

  it('يبني شجرة التعبئة كاملة (صغرى، وسيطة، كبرى) بمعاملات تحويل دقيقة', () => {
    secureStorage.setItem('tripro_pkg_hierarchy_p1', {
      bulkUnitName: 'كرتونة',
      mediumUnitsPerBulk: 4,
      mediumUnitName: 'علبة',
      smallUnitsPerMedium: 6,
      smallUnitName: 'زجاجة',
      baseQtyPerSmallUnit: 0.5,
    });

    const rules = buildAvailablePackagingRules({ id: 'p1', name: 'زيت' }, 'لتر', []);
    secureStorage.removeItem('tripro_pkg_hierarchy_p1');
    const base = rules.find(r => r.unitName === 'لتر');
    const small = rules.find(r => r.unitName === 'زجاجة');
    const medium = rules.find(r => r.unitName === 'علبة');
    const bulk = rules.find(r => r.unitName === 'كرتونة');

    expect(base?.ratio).toBe(1);
    expect(small?.ratio).toBe(0.5);
    expect(medium?.ratio).toBe(3); // 6 * 0.5
    expect(bulk?.ratio).toBe(12); // 4 * 3
  });
});
