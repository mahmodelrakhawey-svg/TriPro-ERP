import { test, expect } from '@playwright/test';

/**
 * 🌐 Live Staging E2E Suite — اختبارات متصفح حقيقية على قاعدة Staging بدون أي Mock
 *
 * يتطلب وجود متغيرات `.env.integration`:
 * - INT_SUPABASE_URL (يجب أن يشير إلى Staging: pjvphxfschfllpawfewn)
 * - INT_TEST_ADMIN_EMAIL
 * - INT_TEST_ADMIN_PASSWORD
 *
 * ⛔ محظور تشغيله ضد قاعدة إنتاج لينزا (jsgmrspnthtlsracbmcq).
 */
const STAGING_URL = process.env.INT_SUPABASE_URL || '';
const ADMIN_EMAIL = process.env.INT_TEST_ADMIN_EMAIL || '';
const ADMIN_PASSWORD = process.env.INT_TEST_ADMIN_PASSWORD || '';
const HAS_STAGING_CREDS = Boolean(STAGING_URL && ADMIN_EMAIL && ADMIN_PASSWORD);

if (STAGING_URL.includes('jsgmrspnthtlsracbmcq')) {
  throw new Error('SAFETY_LOCK: Live Staging E2E cannot run against Lenza production!');
}

test.describe('TriPro ERP - Live Browser E2E against Staging DB (Zero Mocks)', () => {
  test.skip(!HAS_STAGING_CREDS, 'يتطلب إعداد INT_SUPABASE_URL و INT_TEST_ADMIN_EMAIL و INT_TEST_ADMIN_PASSWORD');

  test('يسجل الدخول فعلياً على Staging ويتصفح الشاشات والتقارير الحية دون أخطاء API أو 500 أو كونسول', async ({ page }) => {
    const apiErrors: Array<{ url: string; status: number }> = [];
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('response', (res) => {
      const url = res.url();
      const status = res.status();
      if (status >= 400 && (url.includes('/rest/v1/') || url.includes('/rpc/') || url.includes('/auth/v1/'))) {
        apiErrors.push({ url, status });
      }
    });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!text.includes('Audio context') && !text.includes('favicon')) {
          consoleErrors.push(text);
        }
      }
    });

    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const emailInput = page.locator('form input[type="text"], form input[type="email"]').first();
    const loginTriggerBtn = page.getByRole('button', { name: /تسجيل دخول الموظفين|دخول المشتركين/i }).first();

    // انتظار ظهور صفحة الهبوط أو نموذج الدخول أيهما يظهر أولاً (Cold Vite Hydration قد يستغرق بضع ثوانٍ)
    await expect(loginTriggerBtn.or(emailInput)).toBeVisible({ timeout: 25000 });
    if (await loginTriggerBtn.isVisible().catch(() => false)) {
      await loginTriggerBtn.click();
    }

    const passwordInput = page.locator('form input[type="password"]').first();
    await expect(emailInput).toBeVisible({ timeout: 15000 });

    await emailInput.fill(ADMIN_EMAIL);
    await passwordInput.fill(ADMIN_PASSWORD);
    await page.locator('form button[type="submit"]').first().click();

    // انتظار اكتمال تسجيل الدخول الفعلي على Staging
    const mainArea = page.locator('main, button:has-text("ملف (File)"), h1:has-text("لوحة القيادة")').first();
    await expect(mainArea).toBeVisible({ timeout: 25000 });

    // التنقل عبر الشاشات الحساسة والحقيقية والتحقق من تحميلها بدون أخطاء 4xx/5xx
    const criticalRoutes = [
      '/ledger',
      '/cash-flow-report',
      '/mfg/material-requests',
      '/purchase-invoices-list',
      '/suppliers',
      '/supplier-statement',
      '/customers',
      '/detailed-stock-movement',
      '/purchase-analysis',
      '/transfer',
    ];

    for (const routePath of criticalRoutes) {
      await page.evaluate((hash) => {
        window.location.hash = hash;
      }, routePath);
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(800);
      await expect(page.locator('main').first()).toBeVisible({ timeout: 15000 });
    }

    // التحقق من شاشة طلبات صرف الخامات على Staging بشكل خاص
    await page.evaluate(() => {
      window.location.hash = '/mfg/material-requests';
    });
    await page.waitForTimeout(1500);
    await expect(page.locator('main').first()).toBeVisible({ timeout: 15000 });

    expect(apiErrors, `أخطاء API حية على Staging: ${JSON.stringify(apiErrors)}`).toEqual([]);
    expect(pageErrors, `أخطاء JS غير معالجة: ${JSON.stringify(pageErrors)}`).toEqual([]);
    expect(consoleErrors, `أخطاء Console: ${JSON.stringify(consoleErrors)}`).toEqual([]);
  });

  test('يتفاعل مع شاشات الحسابات والموردين الحية على Staging (جلب الأستاذ العام وكشف حساب الموردين)', async ({ page }) => {
    const apiErrors: Array<{ url: string; status: number }> = [];
    const pageErrors: string[] = [];

    page.on('response', (res) => {
      const url = res.url();
      const status = res.status();
      if (status >= 400 && (url.includes('/rest/v1/') || url.includes('/rpc/') || url.includes('/auth/v1/'))) {
        apiErrors.push({ url, status });
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const emailInput = page.locator('form input[type="text"], form input[type="email"]').first();
    const loginTriggerBtn = page.getByRole('button', { name: /تسجيل دخول الموظفين|دخول المشتركين/i }).first();

    await expect(loginTriggerBtn.or(emailInput)).toBeVisible({ timeout: 25000 });
    if (await loginTriggerBtn.isVisible().catch(() => false)) {
      await loginTriggerBtn.click();
    }

    await expect(emailInput).toBeVisible({ timeout: 15000 });
    await emailInput.fill(ADMIN_EMAIL);
    await page.locator('form input[type="password"]').first().fill(ADMIN_PASSWORD);
    await page.locator('form button[type="submit"]').first().click();
    await expect(page.locator('main, button:has-text("ملف (File)")').first()).toBeVisible({ timeout: 25000 });

    // 1. الأستاذ العام الحي: اختيار أول حساب فعلي والضغط على "عرض التقرير" للتحقق من RPC والترقيم الخادمي
    await page.evaluate(() => {
      window.location.hash = '/ledger';
    });
    const accountSelect = page.locator('main select').filter({ hasText: /اختر حساب/i }).first();
    await expect(accountSelect).toBeVisible({ timeout: 15000 });
    const accountVal = await accountSelect.locator('option:not([value=""])').first().getAttribute('value');
    if (accountVal) {
      await accountSelect.selectOption(accountVal);
      await page.getByRole('button', { name: /عرض التقرير/i }).click();
      await expect(page.locator('main').first()).toBeVisible({ timeout: 15000 });
      await page.waitForLoadState('networkidle').catch(() => {});
    }

    // 2. شاشة أرصدة الموردين الحية: التحقق من تنفيذ get_all_supplier_balances_fast في المتصفح دون أخطاء
    await page.evaluate(() => {
      window.location.hash = '/suppliers';
    });
    await page.waitForLoadState('networkidle').catch(() => {});
    await expect(page.locator('main').first()).toBeVisible({ timeout: 15000 });

    expect(apiErrors, `أخطاء API تفاعلية على Staging: ${JSON.stringify(apiErrors)}`).toEqual([]);
    expect(pageErrors, `أخطاء JS تفاعلية: ${JSON.stringify(pageErrors)}`).toEqual([]);
  });
});
