import { describe, expect, it } from 'vitest';
import { buildArabicSearchVariants, getLocalDateString } from './formatters';

describe('formatters utilities (local date & Arabic search normalization)', () => {
  it('formats local date as YYYY-MM-DD without UTC midnight shift', () => {
    const lateNightLocal = new Date(2026, 11, 10, 23, 45, 0); // Dec 10, 2026 23:45 local time
    expect(getLocalDateString(lateNightLocal)).toBe('2026-12-10');
  });

  it('generates Arabic spelling variants for ى/ي، أ/ا، ة/ه so statements match manual entries', () => {
    const cashSupplierVariants = buildArabicSearchVariants('مورد نقدى');
    expect(cashSupplierVariants).toContain('مورد نقدى');
    expect(cashSupplierVariants).toContain('مورد نقدي');

    const hamzaAndTaVariants = buildArabicSearchVariants('شركة أحمد للتجارة');
    expect(hamzaAndTaVariants).toContain('شركة أحمد للتجارة');
    expect(hamzaAndTaVariants).toContain('شركه احمد للتجاره');

    expect(buildArabicSearchVariants('   ')).toEqual([]);
  });
});
