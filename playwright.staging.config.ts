import { defineConfig, devices } from '@playwright/test';
import fs from 'fs';
import path from 'path';

// 🚨 صمام أمان لينزا: حظر تشغيل E2E الحي ضد قاعدة الإنتاج
const LENZA_PROD_PROJECT_ID = 'jsgmrspnthtlsracbmcq';
const STAGING_PROJECT_ID = 'pjvphxfschfllpawfewn';

const envTestPath = path.resolve(process.cwd(), '.env.test');
const envTestContent = fs.existsSync(envTestPath) ? fs.readFileSync(envTestPath, 'utf8') : '';

if (
  (process.env.VITE_SUPABASE_URL && process.env.VITE_SUPABASE_URL.includes(LENZA_PROD_PROJECT_ID)) ||
  (process.env.INT_SUPABASE_URL && process.env.INT_SUPABASE_URL.includes(LENZA_PROD_PROJECT_ID)) ||
  envTestContent.includes(LENZA_PROD_PROJECT_ID)
) {
  throw new Error('SAFETY_LOCK: Live Staging E2E tests are strictly forbidden from targeting Lenza production (jsgmrspnthtlsracbmcq)!');
}

if (envTestContent && !envTestContent.includes(STAGING_PROJECT_ID)) {
  throw new Error('SAFETY_LOCK: .env.test must point explicitly to Staging (pjvphxfschfllpawfewn) for live Staging E2E!');
}

export default defineConfig({
  testDir: './e2e/staging',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  timeout: 60000,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-staging-report', open: 'never' }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:4174',
    serviceWorkers: 'block',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    actionTimeout: 15000,
  },
  projects: [
    {
      name: 'chromium-staging',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1366, height: 768 },
      },
    },
  ],
  webServer: {
    command: 'npx vite --port 4174 --host 127.0.0.1 --mode test',
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: false,
    timeout: 60000,
  },
});
