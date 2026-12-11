import { test, expect, Page } from '@playwright/test';
import { trackErpErrors } from './helpers/mockErpEnvironment';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const USER_ID = '22222222-2222-2222-2222-222222222299';
const ROLE_ID = '33333333-3333-3333-3333-333333333399';
const GOMHOURIA_TREASURY_ID = '44444444-4444-4444-4444-444444444401';
const MAADI_TREASURY_ID = '44444444-4444-4444-4444-444444444402';
const GOMHOURIA_WH_ID = '55555555-5555-5555-5555-555555555501';
const GOMHOURIA_TERM_ID = '66666666-6666-6666-6666-666666666601';
const MAADI_TERM_ID = '66666666-6666-6666-6666-666666666602';
const SHIFT_ID = '77777777-7777-7777-7777-777777777701';
const PROD_1_ID = '88888888-8888-8888-8888-888888888801';

async function setupBakeryCashierMocks(page: Page) {
  let activeShiftOpen = false;
  let shiftClosedRpcCalled = false;

  const cashierProfile = {
    id: USER_ID,
    email: 'cashier@lenza.test',
    full_name: 'كاشير الجمهوريه صباحى',
    role: 'bakery_cashier',
    role_id: null,
    organization_id: ORG_ID,
    is_active: true,
    // Intentionally true to verify guard strips dashboard access for bakery_cashier
    can_view_dashboard: true,
    can_access_mobile: false,
    dashboard_view_mode: 'both',
    allowed_treasury_ids: [GOMHOURIA_TREASURY_ID],
  };

  const replyJson = (route: Parameters<Parameters<Page['route']>[1]>[0], data: unknown, status = 200) => {
    const accept = route.request().headers()['accept'] || '';
    const isSingleObject = accept.includes('application/vnd.pgrst.object+json');
    const body = isSingleObject && Array.isArray(data) ? (data[0] ?? null) : data;
    return route.fulfill({
      status: isSingleObject && body === null ? 406 : status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  };

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();

    if (!url.includes('supabase.co')) {
      return route.continue();
    }

    if (url.includes('/auth/v1/token') && method === 'POST') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: 'mock-cashier-jwt',
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'mock-cashier-refresh',
          user: {
            id: USER_ID,
            aud: 'authenticated',
            role: 'authenticated',
            email: 'cashier@lenza.test',
            user_metadata: { full_name: 'كاشير الجمهوريه صباحى', role: 'bakery_cashier', org_id: ORG_ID },
          },
        }),
      });
    }

    if (url.includes('/auth/v1/user')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: USER_ID,
          aud: 'authenticated',
          email: 'cashier@lenza.test',
          user_metadata: { full_name: 'كاشير الجمهوريه صباحى', role: 'bakery_cashier', org_id: ORG_ID },
        }),
      });
    }

    if (url.includes('/rest/v1/profiles')) {
      return replyJson(route, [cashierProfile]);
    }

    if (url.includes('/rest/v1/roles')) {
      return replyJson(route, [{ id: ROLE_ID, name: 'bakery_cashier', organization_id: ORG_ID }]);
    }

    if (url.includes('/rest/v1/role_permissions')) {
      return replyJson(route, []);
    }

    if (url.includes('/rest/v1/user_permissions')) {
      return replyJson(route, [
        { permission_id: 'p-open', permissions: { module: 'pos', action: 'open_shift' } },
        { permission_id: 'p-close', permissions: { module: 'pos', action: 'close_shift' } },
      ]);
    }

    if (url.includes('/rest/v1/organizations')) {
      return replyJson(route, [{
        id: ORG_ID,
        name: 'حلواني لينزا',
        plan: 'enterprise',
        activity_type: 'confectionery',
        allowed_modules: ['accounting', 'sales', 'inventory', 'retail', 'pos', 'restaurant'],
        is_active: true,
      }]);
    }

    if (url.includes('/rest/v1/pos_terminals')) {
      return replyJson(route, [
        {
          id: GOMHOURIA_TERM_ID,
          name: 'كاشير الجمهوريه الصباحى',
          cash_account_id: GOMHOURIA_TREASURY_ID,
          warehouse_id: GOMHOURIA_WH_ID,
          organization_id: ORG_ID,
          status: 'ACTIVE',
        },
        {
          id: MAADI_TERM_ID,
          name: 'كاشير المعادى',
          cash_account_id: MAADI_TREASURY_ID,
          warehouse_id: GOMHOURIA_WH_ID,
          organization_id: ORG_ID,
          status: 'ACTIVE',
        },
      ]);
    }

    if (url.includes('/rest/v1/shifts')) {
      if (!activeShiftOpen) {
        return replyJson(route, []);
      }
      return replyJson(route, [{
        id: SHIFT_ID,
        user_id: USER_ID,
        organization_id: ORG_ID,
        opening_balance: 500,
        start_time: new Date().toISOString(),
        end_time: null,
        status: 'OPEN',
        terminal_id: GOMHOURIA_TERM_ID,
        treasury_account_id: GOMHOURIA_TREASURY_ID,
        pos_terminals: {
          id: GOMHOURIA_TERM_ID,
          name: 'كاشير الجمهوريه الصباحى',
          cash_account_id: GOMHOURIA_TREASURY_ID,
          warehouse_id: GOMHOURIA_WH_ID,
        },
      }]);
    }

    if (url.includes('/rpc/start_pos_shift')) {
      activeShiftOpen = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: SHIFT_ID,
          user_id: USER_ID,
          organization_id: ORG_ID,
          opening_balance: 500,
          start_time: new Date().toISOString(),
          status: 'OPEN',
          terminal_id: GOMHOURIA_TERM_ID,
          treasury_account_id: GOMHOURIA_TREASURY_ID,
        }),
      });
    }

    if (url.includes('/rpc/get_shift_summary')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          opening_balance: 500,
          total_sales: 364.8,
          cash_sales: 364.8,
          card_sales: 0,
          instapay_sales: 0,
          wallet_sales: 0,
          redeemed_deposits: 0,
          paid_ins: 0,
          paid_outs: 0,
          safe_drops: 0,
          cash_returns: 0,
          expected_cash: 864.8,
          order_count: 1,
        }),
      });
    }

    if (url.includes('/rpc/complete_pos_sale_atomic')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          order_id: '99999999-9999-9999-9999-999999999901',
          order_number: 'ORD-GOM-001',
        }),
      });
    }

    if (url.includes('/rpc/close_shift')) {
      shiftClosedRpcCalled = true;
      activeShiftOpen = false;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
    }

    if (url.includes('/rpc/get_current_company_settings') || url.includes('/rest/v1/company_settings')) {
      return replyJson(route, [{
        id: 'cfg-lenza',
        organization_id: ORG_ID,
        company_name: 'حلواني لينزا',
        currency: 'ج.م',
        vat_rate: 0.14,
        enable_tax: true,
        account_mappings: { CASH: GOMHOURIA_TREASURY_ID },
      }]);
    }

    if (url.includes('/rest/v1/products')) {
      return replyJson(route, [{
        id: PROD_1_ID,
        name: 'تورتة شوكولاتة لينزا',
        barcode: '622111100001',
        sales_price: 320,
        stock: 25,
        cost: 160,
        organization_id: ORG_ID,
        is_active: true,
      }]);
    }

    if (url.includes('/rest/v1/warehouses')) {
      return replyJson(route, [{
        id: GOMHOURIA_WH_ID,
        name: 'مستودع فرع الجمهورية',
        organization_id: ORG_ID,
      }]);
    }

    if (url.includes('/rest/v1/')) {
      return replyJson(route, []);
    }

    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  return {
    wasShiftClosedCalled: () => shiftClosedRpcCalled,
  };
}

test.describe('Lenza Bakery Cashier Browser Flow (كاشير الجمهوريه صباحى)', () => {
  test('isolates bakery_cashier from dashboard/settings, auto-links terminal, completes sale, prints Z-report without popup blocker, and closes shift', async ({ page }) => {
    const { apiErrors, consoleErrors, pageErrors } = trackErpErrors(page);
    const { wasShiftClosedCalled } = await setupBakeryCashierMocks(page);

    await page.addInitScript(() => {
      window.print = () => {};
    });

    // 1. Direct POS entry route shows clean legible white Login card (no marketing LandingPage)
    await page.goto('/#/retail-pos', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('button[type="submit"]')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('text=باقة المحترفين')).toHaveCount(0);

    // Sign in via form as Lenza morning cashier
    await page.locator('input[type="text"]').fill('cashier@lenza.test');
    await page.locator('input[type="password"]').fill('CashierPass123!');
    await page.locator('button[type="submit"]').click();

    // 2. Lands directly in Retail POS Shift Open view (no dashboard secrets, no sidebar)
    await expect(page.getByText('بدء وردية الكاشير')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('لوحة القيادة الرئيسية')).toHaveCount(0);

    // Terminal selector filters to Gomhouria terminal linked via allowed_treasury_ids
    const terminalSelect = page.locator('select').first();
    await expect(terminalSelect).toHaveValue(GOMHOURIA_TERM_ID);
    await expect(terminalSelect.locator('option', { hasText: 'كاشير المعادى' })).toHaveCount(0);

    // Even if cashier tries visiting #/, #/dashboard, or #/settings in browser, access is blocked
    await page.evaluate(() => { window.location.hash = '#/dashboard'; });
    await expect(page.getByText('بدء وردية الكاشير')).toBeVisible({ timeout: 10000 });

    await page.evaluate(() => { window.location.hash = '#/settings'; });
    await expect(page.getByText('بدء وردية الكاشير')).toBeVisible({ timeout: 10000 });

    await page.evaluate(() => { window.location.hash = '#/pos/shifts-history'; });
    await expect(page.getByText('بدء وردية الكاشير')).toBeVisible({ timeout: 10000 });

    await page.evaluate(() => { window.location.hash = '#/reports/cashier-sales'; });
    await expect(page.getByText('بدء وردية الكاشير')).toBeVisible({ timeout: 10000 });

    await page.evaluate(() => { window.location.hash = '#/permissions'; });
    await expect(page.getByText('بدء وردية الكاشير')).toBeVisible({ timeout: 10000 });

    // 3. Open shift
    await page.getByRole('button', { name: /فتح الدرج وبدء البيع/i }).click();
    await expect(page.getByPlaceholder('امسح باركود المنتج هنا مباشرة...')).toBeVisible({ timeout: 12000 });

    // Switch-to-restaurant button is hidden for bakery_cashier
    await expect(page.getByRole('button', { name: /كاشير المطعم/i })).toHaveCount(0);

    // 4. Scan product & complete cash checkout
    const barcodeInput = page.getByPlaceholder('امسح باركود المنتج هنا مباشرة...');
    await barcodeInput.fill('622111100001');
    await barcodeInput.press('Enter');
    await expect(page.getByRole('region', { name: 'سلة المشتريات' }).getByText('تورتة شوكولاتة لينزا')).toBeVisible({ timeout: 8000 });

    await page.getByRole('button', { name: /المبلغ بالضبط/i }).click();
    await page.getByRole('button', { name: /دفع وطباعة الفاتورة/i }).click();

    await expect(page.getByText(/تم إتمام العملية بنجاح/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('button', { name: /إعادة طباعة آخر فاتورة/i })).toBeVisible();

    // 5. Open Close Shift modal & print Z-Report without popup-blocker warning
    await page.getByRole('button', { name: /^إغلاق$/i }).click();
    await expect(page.getByText(/إغلاق الوردية وجرد النقدية والقنوات/i)).toBeVisible({ timeout: 8000 });

    await page.getByRole('button', { name: /طباعة ورقة الإغلاق/i }).click();
    await page.waitForTimeout(400);
    await expect(page.getByText('يرجى السماح بالنوافذ المنبثقة للطباعة')).toHaveCount(0);

    await page.getByRole('button', { name: /إغلاق الوردية وترحيل القيد/i }).click();
    await expect(page.getByText('بدء وردية الكاشير')).toBeVisible({ timeout: 10000 });
    expect(wasShiftClosedCalled()).toBe(true);

    expect(apiErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('redirects bakery_cashier from root / browser login directly to /retail-pos without exposing dashboard', async ({ page }) => {
    const { apiErrors, consoleErrors, pageErrors } = trackErpErrors(page);
    await setupBakeryCashierMocks(page);

    await page.goto('/#/', { waitUntil: 'domcontentloaded' });
    const loginTriggerBtn = page.getByRole('button', { name: /تسجيل دخول الموظفين|دخول المشتركين/i }).first();
    await expect(loginTriggerBtn).toBeVisible({ timeout: 15000 });
    await loginTriggerBtn.click();

    await page.locator('input[type="text"]').fill('cashier@lenza.test');
    await page.locator('input[type="password"]').fill('CashierPass123!');
    await page.locator('button[type="submit"]').click();

    await expect(page).toHaveURL(/#\/retail-pos/);
    await expect(page.getByText('بدء وردية الكاشير')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('لوحة القيادة الرئيسية')).toHaveCount(0);

    expect(apiErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
