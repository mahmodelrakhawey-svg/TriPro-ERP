/**
 * 🔒 Integration Test Suite #6: HR, Finance RLS & Cross-Tenant RPC Isolation
 *
 * يختبر على قاعدة بيانات Staging حقيقية:
 * 1. حجب دور anon عن جداول الموارد البشرية والسندات المالية
 * 2. عزل بيانات الموظفين (employees) حسب organization_id
 * 3. عزل بيانات سندات القبض والصرف (receipt_vouchers & payment_vouchers)
 * 4. رفض استدعاء update_journal_entry_atomic عند تمرير organization_id أجنبي
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  checkIntegrationEnv,
  createAnonClient,
  createAuthenticatedClient,
  ADMIN_EMAIL,
  ADMIN_PASSWORD
} from './helpers/supabaseIntegrationClient';

const HAS_ENV = checkIntegrationEnv();
const runIf = HAS_ENV ? it : it.skip;

let adminClient: Awaited<ReturnType<typeof createAuthenticatedClient>>;

beforeAll(async () => {
  if (!HAS_ENV) return;
  adminClient = await createAuthenticatedClient(ADMIN_EMAIL!, ADMIN_PASSWORD!);
});

afterAll(async () => {
  if (!HAS_ENV || !adminClient?.client) return;
  await adminClient.client.auth.signOut();
});

describe('🔒 [Integration] HR, Finance RLS & Cross-Tenant Protection — قاعدة بيانات حقيقية', () => {
  runIf('1. يحجب مستخدم anon غير المسجل عن قراءة الموظفين والسلف والسندات', async () => {
    const anon = createAnonClient();
    const tables = ['employees', 'employee_advances', 'receipt_vouchers', 'payment_vouchers'];

    for (const tbl of tables) {
      const { data, error } = await anon.from(tbl).select('id').limit(5);
      expect(error !== null || (data ?? []).length === 0).toBe(true);
    }
  });

  runIf('2. يعزل بيانات الموظفين (employees) للمنظمة الحالية فقط', async () => {
    const { data, error } = await adminClient.client
      .from('employees')
      .select('id, organization_id')
      .limit(20);

    expect(error).toBeNull();
    for (const row of data ?? []) {
      expect(row.organization_id).toBe(adminClient.orgId);
    }
  });

  runIf('3. يعزل سندات القبض والصرف (receipt_vouchers & payment_vouchers) للمنظمة الحالية فقط', async () => {
    const { data: receipts, error: recErr } = await adminClient.client
      .from('receipt_vouchers')
      .select('id, organization_id')
      .limit(20);

    expect(recErr).toBeNull();
    for (const r of receipts ?? []) {
      expect(r.organization_id).toBe(adminClient.orgId);
    }

    const { data: payments, error: payErr } = await adminClient.client
      .from('payment_vouchers')
      .select('id, organization_id')
      .limit(20);

    expect(payErr).toBeNull();
    for (const p of payments ?? []) {
      expect(p.organization_id).toBe(adminClient.orgId);
    }
  });

  runIf('4. يرفض استدعاء update_journal_entry_atomic عند تمرير معرف منظمة أجنبية', async () => {
    const foreignOrgId = '00000000-0000-0000-0000-000000000999';
    const fakeEntryId = '00000000-0000-0000-0000-000000000888';

    const { error } = await adminClient.client.rpc('update_journal_entry_atomic', {
      p_entry_id: fakeEntryId,
      p_org_id: foreignOrgId,
      p_date: '2026-12-01',
      p_reference: 'SPOOF-TEST',
      p_description: 'محاولة اختراق منظمة أخرى',
      p_status: 'posted',
      p_lines: [],
    });

    expect(error).not.toBeNull();
  });

  runIf('5. يرفض cancel_stock_transfer أي تحويل غير موجود أو تابع لمنظمة أخرى', async () => {
    const fakeTransferId = '00000000-0000-0000-0000-000000000777';
    const { error } = await adminClient.client.rpc('cancel_stock_transfer', {
      p_transfer_id: fakeTransferId,
    });
    expect(error).not.toBeNull();
  });
});
