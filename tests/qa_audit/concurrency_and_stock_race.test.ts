import { describe, it, expect } from 'vitest';
import { isLenzaOrganization, normalizeCompanySettings } from '../../context/domains/domainUtils';
import { RateLimiter } from '../../utils/securityMiddleware';

describe('⚡ QA Audit — Concurrency, Negative Stock & Rate Limiting', () => {
  it('يفعّل البيع بالسالب تلقائياً فقط لشركة لينزا ويمنعه افتراضياً للشركات الأخرى', () => {
    expect(isLenzaOrganization({ name: 'حلواني لينزا' })).toBe(true);
    expect(isLenzaOrganization({ name: 'شركة النور للتجارة' })).toBe(false);

    const lenzaSettings = normalizeCompanySettings(
      { companyName: 'Lenza Confectionery' },
      { name: 'Lenza Confectionery' }
    );
    const otherSettings = normalizeCompanySettings(
      { companyName: 'شركة النور' },
      { name: 'شركة النور' }
    );

    expect(lenzaSettings.allowNegativeStock).toBe(true);
    expect(otherSettings.allowNegativeStock).toBe(false);
  });

  it('يحاكي سباق التزامن (Race Condition) عند بيع آخر قطعة متبقية مع قفل صف متشائم (FOR UPDATE)', async () => {
    let stock = 1;
    let lockChain = Promise.resolve();

    const sellWithPessimisticLock = async (qty: number, allowNegative: boolean) => {
      const execute = async () => {
        if (!allowNegative && stock < qty) {
          throw new Error('INSUFFICIENT_STOCK');
        }
        // محاكاة تأخير شبكة/معالجة داخل الـ Transaction أثناء القفل
        await new Promise(resolve => setTimeout(resolve, 10));
        stock -= qty;
        return stock;
      };

      const next = lockChain.then(execute);
      lockChain = next.then(() => undefined, () => undefined);
      return next;
    };

    const results = await Promise.allSettled([
      sellWithPessimisticLock(1, false),
      sellWithPessimisticLock(1, false),
    ]);

    const fulfilled = results.filter(r => r.status === 'fulfilled');
    const rejected = results.filter(r => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(stock).toBe(0);
  });

  it('يمنع RateLimiter الهجمات المتكررة بعد تجاوز الحد المسموح', () => {
    const limiter = new RateLimiter(3, 60000);
    expect(limiter.isAllowed('user-ip-1')).toBe(true);
    expect(limiter.isAllowed('user-ip-1')).toBe(true);
    expect(limiter.isAllowed('user-ip-1')).toBe(true);
    expect(limiter.isAllowed('user-ip-1')).toBe(false);

    limiter.reset('user-ip-1');
    expect(limiter.isAllowed('user-ip-1')).toBe(true);
  });
});
