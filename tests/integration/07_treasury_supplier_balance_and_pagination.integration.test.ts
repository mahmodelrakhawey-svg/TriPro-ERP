/**
 * ⚡ Integration Test Suite #7: Treasury Transfers, Supplier Balance Parity & Server Pagination
 *
 * يختبر التحسينات الحرجة على قاعدة بيانات Staging الحقيقية (pjvphxfschfllpawfewn):
 * 1. تنفيذ `add_treasury_transfer` + `recalculate_account_balances_subset` دون Timeout (< 8s) مع قيد متوازن
 * 2. مطابقة `recalculate_supplier_balances` مع `get_all_supplier_balances_fast` و `get_supplier_balance`
 * 3. كفاءة `get_account_opening_balance_rpc` واستعلامات الصفحات الخادمية (`journal_lines` و `mfg_material_requests`)
 * 4. التحقق من حظر `anon` ومنع تمرير `organization_id` أجنبي (validate_tenant_access)
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  checkIntegrationEnv,
  createAnonClient,
  createAuthenticatedClient,
  createServiceClient,
  testId,
  ADMIN_EMAIL,
  ADMIN_PASSWORD
} from './helpers/supabaseIntegrationClient';

const HAS_ENV = checkIntegrationEnv();
const runIf = HAS_ENV ? it : it.skip;

let adminClient: Awaited<ReturnType<typeof createAuthenticatedClient>>;
let serviceClient: ReturnType<typeof createServiceClient>;

const createdAccountIds: string[] = [];
const createdJournalEntryIds: string[] = [];

beforeAll(async () => {
  if (!HAS_ENV) return;
  serviceClient = createServiceClient();
  adminClient = await createAuthenticatedClient(ADMIN_EMAIL!, ADMIN_PASSWORD!);
  console.log(`\n⚡ اختبار الخزينة وتوحيد أرصدة الموردين والصفحات — org: ${adminClient.orgId}`);
});

afterAll(async () => {
  if (!HAS_ENV || !serviceClient) return;

  if (adminClient?.orgId) {
    for (const jeId of createdJournalEntryIds) {
      await serviceClient.rpc('delete_journal_entry_safe', {
        p_entry_id: jeId,
        p_org_id: adminClient.orgId,
      });
    }
  }

  for (const accId of createdAccountIds) {
    await serviceClient.from('accounts').delete().eq('id', accId);
  }

  if (adminClient?.client) {
    await adminClient.client.auth.signOut();
  }
  console.log('\n🧹 تم تنظيف حسابات وقيود الاختبار المؤقتة');
});

describe('⚡ [Integration] Treasury, Supplier Balance Parity & Pagination — قاعدة بيانات حقيقية', () => {
  runIf('1. ينفذ add_treasury_transfer بأمان دون 57014 timeout ويولد قيداً متوازناً ويحدث الحسابين', async () => {
    const orgId = adminClient.orgId!;
    const suffix = Date.now().toString().slice(-6);

    const { data: tempAccounts, error: createAccErr } = await serviceClient
      .from('accounts')
      .insert([
        {
          organization_id: orgId,
          code: `1298${suffix}A`,
          name: testId('INT_CASH_SRC'),
          type: 'asset',
          is_group: false,
          is_active: true,
          balance: 0,
        },
        {
          organization_id: orgId,
          code: `1298${suffix}B`,
          name: testId('INT_CASH_DST'),
          type: 'asset',
          is_group: false,
          is_active: true,
          balance: 0,
        },
      ])
      .select('id, name, balance');

    expect(createAccErr).toBeNull();
    expect(tempAccounts).toHaveLength(2);
    const fromAccId = tempAccounts![0].id;
    const toAccId = tempAccounts![1].id;
    createdAccountIds.push(fromAccId, toAccId);

    const transferAmount = 250;
    const today = new Date().toISOString().split('T')[0];

    const startedAt = Date.now();
    const { data: entryId, error: transferErr } = await adminClient.client.rpc('add_treasury_transfer', {
      p_from_account_id: fromAccId,
      p_to_account_id: toAccId,
      p_amount: transferAmount,
      p_transfer_date: today,
      p_notes: 'اختبار تكامل لتحويل الخزينة السريع',
      p_org_id: orgId,
      p_user_id: adminClient.userId,
    });
    const elapsedMs = Date.now() - startedAt;

    expect(transferErr).toBeNull();
    expect(entryId).toBeTruthy();
    expect(elapsedMs).toBeLessThan(8000);
    createdJournalEntryIds.push(entryId as string);

    const { data: lines, error: linesErr } = await adminClient.client
      .from('journal_lines')
      .select('account_id, debit, credit')
      .eq('journal_entry_id', entryId as string);

    expect(linesErr).toBeNull();
    expect(lines).toHaveLength(2);

    const totalDebit = (lines ?? []).reduce((s, l) => s + Number(l.debit ?? 0), 0);
    const totalCredit = (lines ?? []).reduce((s, l) => s + Number(l.credit ?? 0), 0);
    expect(totalDebit).toBe(transferAmount);
    expect(totalCredit).toBe(transferAmount);

    const { data: updatedAccs, error: accReadErr } = await adminClient.client
      .from('accounts')
      .select('id, balance')
      .in('id', [fromAccId, toAccId]);

    expect(accReadErr).toBeNull();
    const srcBal = Number(updatedAccs?.find(a => a.id === fromAccId)?.balance ?? 0);
    const dstBal = Number(updatedAccs?.find(a => a.id === toAccId)?.balance ?? 0);
    expect(dstBal - srcBal).toBeCloseTo(transferAmount * 2, 2);

    console.log(`   ✅ add_treasury_transfer اكتمل في ${elapsedMs}ms | قيد: ${entryId}`);
  });

  runIf('2. يطابق recalculate_supplier_balances (Set-Based) نواتج get_all_supplier_balances_fast و get_supplier_balance', async () => {
    const orgId = adminClient.orgId!;

    const startedAt = Date.now();
    const { error: recalcErr } = await adminClient.client.rpc('recalculate_supplier_balances', {
      p_org_id: orgId,
    });
    const elapsedMs = Date.now() - startedAt;

    expect(recalcErr).toBeNull();
    expect(elapsedMs).toBeLessThan(8000);

    const { data: fastRows, error: fastErr } = await adminClient.client.rpc('get_all_supplier_balances_fast', {
      p_org_id: orgId,
      p_search: null,
      p_limit: 50,
      p_offset: 0,
    });

    expect(fastErr).toBeNull();

    const { data: tableSuppliers, error: supErr } = await adminClient.client
      .from('suppliers')
      .select('id, name, balance')
      .eq('organization_id', orgId)
      .is('deleted_at', null)
      .limit(20);

    expect(supErr).toBeNull();

    for (const sup of tableSuppliers ?? []) {
      const fastMatch = (fastRows as Array<{ supplier_id: string; balance: number }> | null)?.find(
        r => r.supplier_id === sup.id
      );
      if (fastMatch) {
        expect(Math.abs(Number(sup.balance ?? 0) - Number(fastMatch.balance ?? 0))).toBeLessThanOrEqual(0.01);
      }

      const { data: singleBal, error: singleErr } = await adminClient.client.rpc('get_supplier_balance', {
        p_supplier_id: sup.id,
        p_org_id: orgId,
      });
      expect(singleErr).toBeNull();
      expect(Math.abs(Number(sup.balance ?? 0) - Number(singleBal ?? 0))).toBeLessThanOrEqual(0.01);
    }

    console.log(
      `   ✅ recalculate_supplier_balances في ${elapsedMs}ms متطابق 100% على ${(tableSuppliers ?? []).length} مورد`
    );
  });

  runIf('3. يعمل get_account_opening_balance_rpc واستعلامات الترقيم الخادمي (.range + exact count) دون أخطاء', async () => {
    const orgId = adminClient.orgId!;
    const today = new Date().toISOString().split('T')[0];

    const { data: anyAcc } = await adminClient.client
      .from('accounts')
      .select('id')
      .eq('organization_id', orgId)
      .eq('is_group', false)
      .limit(1)
      .single();

    if (anyAcc?.id) {
      const { data: openBal, error: rpcErr } = await adminClient.client.rpc('get_account_opening_balance_rpc', {
        p_org_id: orgId,
        p_account_ids: [anyAcc.id],
        p_start_date: today,
      });
      expect(rpcErr).toBeNull();
      expect(Number.isFinite(Number(openBal ?? 0))).toBe(true);
    }

    const { data: glRows, count: glCount, error: glErr } = await adminClient.client
      .from('journal_lines')
      .select('id, debit, credit, journal_entries!inner(id, transaction_date, status)', { count: 'exact' })
      .eq('organization_id', orgId)
      .eq('journal_entries.status', 'posted')
      .range(0, 19);

    expect(glErr).toBeNull();
    expect(Array.isArray(glRows)).toBe(true);
    expect(typeof glCount).toBe('number');

    const { data: mrRows, count: mrCount, error: mrErr } = await adminClient.client
      .from('mfg_material_requests')
      .select('id, request_number, status', { count: 'exact' })
      .eq('organization_id', orgId)
      .order('created_at', { ascending: false })
      .range(0, 19);

    expect(mrErr).toBeNull();
    expect(Array.isArray(mrRows)).toBe(true);
    expect(typeof mrCount).toBe('number');

    console.log(`   ✅ Server Pagination: GL=${glCount ?? 0} سطر | MaterialRequests=${mrCount ?? 0} طلب`);
  });

  runIf('4. يحظر مستخدم anon ويرفض تمرير organization_id أجنبي في الدوال المحاسبية والمالية', async () => {
    const anon = createAnonClient();
    const fakeId = '00000000-0000-0000-0000-000000000999';

    const { error: anonRecalcErr } = await anon.rpc('recalculate_supplier_balances', {
      p_org_id: fakeId,
    });
    expect(anonRecalcErr).not.toBeNull();

    const { error: anonFastErr } = await anon.rpc('get_all_supplier_balances_fast', {
      p_org_id: fakeId,
    });
    expect(anonFastErr).not.toBeNull();

    const { error: anonUnpostErr } = await anon.rpc('unpost_purchase_invoice', {
      p_invoice_id: fakeId,
      p_org_id: fakeId,
    });
    expect(anonUnpostErr).not.toBeNull();

    const { error: foreignRecalcErr } = await adminClient.client.rpc('recalculate_supplier_balances', {
      p_org_id: fakeId,
    });
    expect(foreignRecalcErr).not.toBeNull();
  });
});
