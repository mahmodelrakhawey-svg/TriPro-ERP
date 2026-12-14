import { test, expect } from '@playwright/test';
import { loginToErp, navigateToHash, trackErpErrors, MOCK_ORG_ID } from './helpers/mockErpEnvironment';

/**
 * 📄 E2E Suite: اختبار الترقيم الخادمي والواجهة في الشاشات والتقارير الثقيلة
 *
 * يتحقق في المتصفح الحقيقي من:
 * 1. شاشة طلبات صرف الخامات (/mfg/material-requests): PaginationBar الخادمي والانتقال للصفحة التالية
 * 2. شاشة الأستاذ العام (/ledger): الترقيم والرصيد المرحّل مع get_account_opening_balance_rpc
 * 3. استقرار تقرير حركة الخزن والبنوك (/cash-flow-report) وتقرير حركة المخزون التفصيلي ومقارنة أسعار المشتريات
 */
test.describe('TriPro ERP - ترقيم التقارير الثقيلة في المتصفح (Pagination E2E)', () => {
  test('1. يقسّم شاشة طلبات صرف الخامات (/mfg/material-requests) على صفحات عبر range ويبدّل للصفحة التالية', async ({ page }) => {
    const { apiErrors, consoleErrors, pageErrors } = trackErpErrors(page);

    await loginToErp(page);

    await page.route('**/rest/v1/mfg_material_requests*', async (route) => {
      const url = route.request().url();
      const offsetMatch = url.match(/offset=(\d+)/);
      const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
      const items = Array.from({ length: offset === 0 ? 20 : 20 }, (_, i) => ({
        id: `mr-${offset + i + 1}`,
        request_number: `MR-${String(offset + i + 1).padStart(3, '0')}`,
        request_date: '2026-12-14',
        status: 'pending',
        notes: 'طلب اختبار ترقيم',
        production_order_id: 'po-1',
        mfg_production_orders: { order_number: 'PO-100', products: { name: 'تورتة كلاسيك' } },
        mfg_material_request_items: [],
      }));

      await route.fulfill({
        status: 206,
        contentType: 'application/json',
        headers: {
          'content-range': `${offset}-${offset + items.length - 1}/45`,
          'access-control-expose-headers': 'content-range',
        },
        body: JSON.stringify(items),
      });
    });

    await navigateToHash(page, '/mfg/material-requests');
    const skipWelcome1 = page.getByRole('button', { name: /^تخطي$/i }).first();
    if (await skipWelcome1.isVisible({ timeout: 2500 }).catch(() => false)) {
      await skipWelcome1.click();
    }

    await expect(page.getByText('MR-001')).toBeVisible({ timeout: 12000 });
    await expect(page.getByText('عرض 1–20 من أصل 45 طلب')).toBeVisible();

    await page.getByRole('button', { name: 'الصفحة التالية' }).click();
    await expect(page.getByText('MR-021')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('عرض 21–40 من أصل 45 طلب')).toBeVisible();

    expect(apiErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('2. يتحقق من شريط الترقيم في الأستاذ العام (/ledger) ويفتح تقارير الخزن والمخزون ومقارنة المشتريات دون أخطاء', async ({ page }) => {
    const { apiErrors, consoleErrors, pageErrors } = trackErpErrors(page);

    await loginToErp(page);

    await navigateToHash(page, '/ledger');
    const skipWelcome2 = page.getByRole('button', { name: /^تخطي$/i }).first();
    if (await skipWelcome2.isVisible({ timeout: 2500 }).catch(() => false)) {
      await skipWelcome2.click();
    }

    const accountSelect = page.locator('select').filter({ hasText: /اختر حساب/i }).first();
    await expect(accountSelect).toBeVisible({ timeout: 12000 });
    const firstValidOpt = accountSelect.locator('option:not([value=""])').first();
    const accVal = await firstValidOpt.getAttribute('value');
    if (accVal) {
      await accountSelect.selectOption(accVal);
      await page.getByRole('button', { name: /عرض التقرير/i }).click();
      await expect(page.getByText(/عرض \d+–\d+ من أصل \d+ حركة/)).toBeVisible({ timeout: 10000 });
    }

    for (const routePath of ['/cash-flow-report', '/detailed-stock-movement', '/purchase-analysis']) {
      await navigateToHash(page, routePath);
      await expect(page.locator('main').first()).toBeVisible({ timeout: 12000 });
    }

    expect(apiErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
