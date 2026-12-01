/**
 * 🛡️ Integration Test Suite #5: Atomic Journal RPC & Postgres Immutability Triggers
 *
 * يختبر على قاعدة بيانات Staging حقيقية:
 * 1. منع إدراج قيد يومية بحالة posted مباشرة (trg_guard_journal_insert_posted)
 * 2. نجاح تعديل القيد ذرياً عبر update_journal_entry_atomic وتحديث الأسطر في Transaction واحدة
 * 3. رفض تعديل قيد غير متوازن وحفظ البيانات القديمة سليمة دون فقدان
 * 4. منع تعديل أو حذف أسطر قيد مرحّل مباشرة (trg_guard_journal_lines_immutability)
 * 5. منع التصعيد الذاتي للصلاحيات إلى super_admin في جدول profiles
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  checkIntegrationEnv,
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
let createdEntryId: string | null = null;
let accDebitId: string | null = null;
let accCreditId: string | null = null;

beforeAll(async () => {
  if (!HAS_ENV) return;
  serviceClient = createServiceClient();
  adminClient = await createAuthenticatedClient(ADMIN_EMAIL!, ADMIN_PASSWORD!);

  const { data: accounts } = await serviceClient
    .from('accounts')
    .select('id, code, name')
    .eq('organization_id', adminClient.orgId!)
    .eq('is_group', false)
    .limit(2);

  if (accounts && accounts.length >= 2) {
    accDebitId = accounts[0].id;
    accCreditId = accounts[1].id;
  }
});

afterAll(async () => {
  if (!HAS_ENV || !serviceClient) return;
  if (createdEntryId && adminClient?.orgId) {
    await serviceClient.rpc('delete_journal_entry_safe', {
      p_entry_id: createdEntryId,
      p_org_id: adminClient.orgId,
    });
  }
  if (adminClient?.client) {
    await adminClient.client.auth.signOut();
  }
});

describe('🛡️ [Integration] Atomic Journal RPC & DB Immutability — قاعدة بيانات حقيقية', () => {
  runIf('1. يرفض إدراج قيد يومية بحالة posted مباشرة بدون مسودة (trg_guard_journal_insert_posted)', async () => {
    const { error } = await adminClient.client
      .from('journal_entries')
      .insert({
        organization_id: adminClient.orgId!,
        transaction_date: new Date().toISOString().split('T')[0],
        reference: testId('DIRECT_POSTED'),
        description: 'محاولة إدراج قيد مرحل مباشرة',
        status: 'posted',
        is_posted: true,
      });

    expect(error).not.toBeNull();
  });

  runIf('2. يعدّل قيد اليومية ذرياً عبر update_journal_entry_atomic ويرفض القيد غير المتوازن', async () => {
    if (!accDebitId || !accCreditId) return;

    const today = new Date().toISOString().split('T')[0];
    const ref = testId('ATOMIC_JE');

    // إنشاء مسودة أولية
    const { data: je, error: jeErr } = await adminClient.client
      .from('journal_entries')
      .insert({
        organization_id: adminClient.orgId!,
        transaction_date: today,
        reference: ref,
        description: 'قيد اختبار التعديل الذري',
        status: 'draft',
        is_posted: false,
      })
      .select('id')
      .single();

    expect(jeErr).toBeNull();
    expect(je?.id).toBeTruthy();
    createdEntryId = je!.id;

    // إضافة سطرين مبدئيين
    const { error: lineErr } = await adminClient.client
      .from('journal_lines')
      .insert([
        { journal_entry_id: createdEntryId, organization_id: adminClient.orgId!, account_id: accDebitId, debit: 100, credit: 0 },
        { journal_entry_id: createdEntryId, organization_id: adminClient.orgId!, account_id: accCreditId, debit: 0, credit: 100 },
      ]);
    expect(lineErr).toBeNull();

    // تعديل ذري متوازن إلى 250 وترحيل
    const { error: rpcErr } = await adminClient.client.rpc('update_journal_entry_atomic', {
      p_entry_id: createdEntryId,
      p_org_id: adminClient.orgId!,
      p_date: today,
      p_reference: ref,
      p_description: 'قيد معدل ذرياً',
      p_status: 'posted',
      p_lines: [
        { account_id: accDebitId, debit: 250, credit: 0 },
        { account_id: accCreditId, debit: 0, credit: 250 },
      ],
    });
    expect(rpcErr).toBeNull();

    // محاولة تعديل غير متوازن يجب أن تفشل مع بقاء القيم السابقة 250 سليمة
    const { error: unbalErr } = await adminClient.client.rpc('update_journal_entry_atomic', {
      p_entry_id: createdEntryId,
      p_org_id: adminClient.orgId!,
      p_date: today,
      p_reference: ref,
      p_description: 'محاولة تخريب التوازن',
      p_status: 'posted',
      p_lines: [
        { account_id: accDebitId, debit: 300, credit: 0 },
        { account_id: accCreditId, debit: 0, credit: 250 },
      ],
    });
    expect(unbalErr).not.toBeNull();

    const { data: verifiedLines } = await adminClient.client
      .from('journal_lines')
      .select('debit, credit')
      .eq('journal_entry_id', createdEntryId);

    const totalDebit = (verifiedLines || []).reduce((s, l) => s + Number(l.debit || 0), 0);
    const totalCredit = (verifiedLines || []).reduce((s, l) => s + Number(l.credit || 0), 0);
    expect(totalDebit).toBe(250);
    expect(totalCredit).toBe(250);
  });

  runIf('3. يمنع حذف أو إضافة سطور لقيد مرحّل مباشرة (trg_guard_journal_lines_immutability)', async () => {
    if (!createdEntryId || !accDebitId) return;

    const { error: insertErr } = await adminClient.client
      .from('journal_lines')
      .insert({
        journal_entry_id: createdEntryId,
        organization_id: adminClient.orgId!,
        account_id: accDebitId,
        debit: 10,
        credit: 0,
      });

    expect(insertErr).not.toBeNull();

    const { error: delErr } = await adminClient.client
      .from('journal_lines')
      .delete()
      .eq('journal_entry_id', createdEntryId);

    // إذا مُنع الحذف فإما يرجع خطأ Trigger أو لا يحذف أياً من السطور بسبب RLS
    if (!delErr) {
      const { data: remaining } = await adminClient.client
        .from('journal_lines')
        .select('id')
        .eq('journal_entry_id', createdEntryId);
      expect((remaining || []).length).toBeGreaterThan(0);
    }
  });

  runIf('4. يمنع المستخدم من ترقية صلاحياته ذاتياً إلى super_admin (trg_guard_profile_role_tampering)', async () => {
    const { error } = await adminClient.client
      .from('profiles')
      .update({ role: 'super_admin' })
      .eq('id', adminClient.userId);

    const { data: profile } = await serviceClient
      .from('profiles')
      .select('role')
      .eq('id', adminClient.userId)
      .single();

    expect(error !== null || profile?.role !== 'super_admin').toBe(true);
  });
});
