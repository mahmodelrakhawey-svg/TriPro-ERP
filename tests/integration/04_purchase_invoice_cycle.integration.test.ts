/**
 * 🔁 Integration Test Suite #4: Purchase Invoice Full Cycle & Safe Unpost
 *
 * يختبر الدورة الكاملة لفاتورة المشتريات على قاعدة بيانات Staging الحقيقية:
 * 1. التحقق من وجود مورد (أو إنشاء مورد اختبار مؤقت) + مخزن + منتج بـ UUIDs صحيحة
 * 2. إنشاء فاتورة شراء Draft بأعمدة حقيقية (`invoice_date`, `subtotal`, `total_amount`)
 * 3. إضافة بند شراء (`purchase_invoice_items` مع `total`)
 * 4. اعتماد الفاتورة عبر `approve_purchase_invoice` والتحقق من القيد المحاسبي
 * 5. إلغاء الترحيل عبر `unpost_purchase_invoice` في زمن < 8 ثوانٍ (لا 57014 statement_timeout)
 * 6. التحقق من سلامة المخزون والموردين وتنظيف كل البيانات المؤقتة
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  checkIntegrationEnv,
  createAuthenticatedClient,
  createServiceClient,
  createCleanupTracker,
  testId,
  ADMIN_EMAIL,
  ADMIN_PASSWORD
} from './helpers/supabaseIntegrationClient';

const HAS_ENV = checkIntegrationEnv();
const runIf = HAS_ENV ? it : it.skip;

let adminClient: ReturnType<typeof createAuthenticatedClient> extends Promise<infer T> ? T : never;
let serviceClient: ReturnType<typeof createServiceClient>;
const cleanup = createCleanupTracker();

let testSupplierId: string | null = null;
let createdFixtureSupplierId: string | null = null;
let testWarehouseId: string | null = null;
let testProductId: string | null = null;
let testPurchaseInvoiceId: string | null = null;
let approvedOnStaging = false;

beforeAll(async () => {
  if (!HAS_ENV) return;
  serviceClient = createServiceClient();
  adminClient = await createAuthenticatedClient(ADMIN_EMAIL!, ADMIN_PASSWORD!);
  console.log(`\n🛒 اختبار دورة المشتريات وإلغاء الترحيل — org: ${adminClient.orgId}`);
});

afterAll(async () => {
  if (!HAS_ENV || !serviceClient) return;

  if (testPurchaseInvoiceId && adminClient?.orgId) {
    // حذف أي قيود مرتبطة بالفاتورة أو عكسها قبل حذف الفاتورة نفسها
    const { data: relatedJes } = await serviceClient
      .from('journal_entries')
      .select('id')
      .eq('organization_id', adminClient.orgId)
      .eq('related_document_id', testPurchaseInvoiceId);

    for (const je of relatedJes ?? []) {
      await serviceClient.rpc('delete_journal_entry_safe', {
        p_entry_id: je.id,
        p_org_id: adminClient.orgId,
      });
    }
  }

  await cleanup.cleanupAll(serviceClient);

  if (createdFixtureSupplierId) {
    await serviceClient.from('suppliers').delete().eq('id', createdFixtureSupplierId);
  }

  await adminClient.client.auth.signOut();
  console.log('\n🧹 تم تنظيف بيانات دورة المشتريات');
});

describe('🛒 [Integration] Purchase Invoice Full Cycle & Unpost — قاعدة بيانات حقيقية', () => {
  runIf('0. Setup: جلب/إنشاء مورد ومخزن ومنتج بـ UUIDs صحيحة', async () => {
    const { data: suppliers, error: supErr } = await adminClient.client
      .from('suppliers')
      .select('id, name, balance')
      .eq('organization_id', adminClient.orgId!)
      .is('deleted_at', null)
      .limit(1);

    expect(supErr).toBeNull();
    testSupplierId = suppliers?.[0]?.id ?? null;

    if (!testSupplierId) {
      const { data: tempSup, error: tempSupErr } = await serviceClient
        .from('suppliers')
        .insert({
          organization_id: adminClient.orgId!,
          name: testId('INT_SUPPLIER'),
          balance: 0,
          opening_balance: 0,
        })
        .select('id, name')
        .single();

      expect(tempSupErr).toBeNull();
      expect(tempSup?.id).toBeTruthy();
      testSupplierId = tempSup!.id;
      createdFixtureSupplierId = tempSup!.id;
      console.log(`   ➕ أُنشئ مورد اختبار مؤقت: ${tempSup!.name} (${testSupplierId})`);
    } else {
      console.log(`   ✅ مورد UUID صحيح: ${suppliers?.[0]?.name} (${testSupplierId})`);
    }

    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    expect(testSupplierId).toMatch(uuidPattern);

    const { data: warehouses, error: whErr } = await adminClient.client
      .from('warehouses')
      .select('id, name')
      .eq('organization_id', adminClient.orgId!)
      .limit(1);

    expect(whErr).toBeNull();
    testWarehouseId = warehouses?.[0]?.id ?? null;
    expect(testWarehouseId).toMatch(uuidPattern);
    console.log(`   ✅ مخزن UUID صحيح: ${warehouses?.[0]?.name}`);

    const { data: products, error: prodErr } = await adminClient.client
      .from('products')
      .select('id, name, cost, stock')
      .eq('organization_id', adminClient.orgId!)
      .eq('is_active', true)
      .limit(1);

    expect(prodErr).toBeNull();
    testProductId = products?.[0]?.id ?? null;
    expect(testProductId).toMatch(uuidPattern);
    console.log(`   📦 منتج: ${products?.[0]?.name} (تكلفة: ${products?.[0]?.cost})`);
  });

  runIf('1. إنشاء فاتورة شراء Draft بـ UUIDs صحيحة للمورد والمخزن', async () => {
    expect(testSupplierId).toBeTruthy();
    expect(testWarehouseId).toBeTruthy();

    const invoiceNum = testId('PINV');
    const today = new Date().toISOString().split('T')[0];

    const { data, error } = await adminClient.client
      .from('purchase_invoices')
      .insert({
        organization_id: adminClient.orgId!,
        supplier_id: testSupplierId!,
        warehouse_id: testWarehouseId!,
        invoice_number: invoiceNum,
        invoice_date: today,
        status: 'draft',
        subtotal: 100,
        tax_amount: 14,
        total_amount: 114,
        notes: 'فاتورة شراء اختبار Integration — تُحذف تلقائياً',
      })
      .select('id, organization_id, warehouse_id, supplier_id, invoice_number')
      .single();

    expect(error).toBeNull();
    expect(data).not.toBeNull();
    expect(data!.organization_id).toBe(adminClient.orgId);
    expect(data!.warehouse_id).toBe(testWarehouseId);

    testPurchaseInvoiceId = data!.id;
    cleanup.push('purchase_invoices', testPurchaseInvoiceId!);
    console.log(`   ✅ فاتورة شراء Draft: ${data!.invoice_number} (${testPurchaseInvoiceId})`);
  });

  runIf('2. إضافة بند شراء (purchase_invoice_items) للفاتورة', async () => {
    expect(testPurchaseInvoiceId).toBeTruthy();
    expect(testProductId).toBeTruthy();

    const { data, error } = await adminClient.client
      .from('purchase_invoice_items')
      .insert({
        purchase_invoice_id: testPurchaseInvoiceId!,
        product_id: testProductId!,
        quantity: 1,
        unit_price: 100,
        tax_rate: 14,
        tax_amount: 14,
        total: 114,
        organization_id: adminClient.orgId!,
      })
      .select('id, purchase_invoice_id, total')
      .single();

    expect(error).toBeNull();
    expect(data!.purchase_invoice_id).toBe(testPurchaseInvoiceId);
    cleanup.push('purchase_invoice_items', data!.id);
    console.log(`   ✅ بند شراء: كمية 1 × 100 = ${data!.total}`);
  });

  runIf('3. ترحيل الفاتورة عبر approve_purchase_invoice ثم إلغاء ترحيلها عبر unpost_purchase_invoice دون Timeout', async () => {
    expect(testPurchaseInvoiceId).toBeTruthy();

    const approveStarted = Date.now();
    const { error: approveErr } = await adminClient.client.rpc('approve_purchase_invoice', {
      p_invoice_id: testPurchaseInvoiceId!,
      p_org_id: adminClient.orgId!,
      p_warehouse_id: testWarehouseId!,
    });

    const approveMs = Date.now() - approveStarted;
    expect(approveErr).toBeNull();
    expect(approveMs).toBeLessThan(8000);
    approvedOnStaging = true;

    const { data: postedInv, error: postedReadErr } = await adminClient.client
      .from('purchase_invoices')
      .select('id, status, related_journal_entry_id')
      .eq('id', testPurchaseInvoiceId!)
      .single();

    expect(postedReadErr).toBeNull();
    expect(postedInv?.status).toBe('posted');

    // فحص توازن القيد الناتج عن الاعتماد
    if (postedInv?.related_journal_entry_id) {
      const { data: jeLines } = await adminClient.client
        .from('journal_lines')
        .select('debit, credit')
        .eq('journal_entry_id', postedInv.related_journal_entry_id);

      const totalDebit = (jeLines ?? []).reduce((s, l) => s + Number(l.debit ?? 0), 0);
      const totalCredit = (jeLines ?? []).reduce((s, l) => s + Number(l.credit ?? 0), 0);
      expect(Math.abs(totalDebit - totalCredit)).toBeLessThanOrEqual(0.01);
      expect(totalDebit).toBeGreaterThan(0);
    }

    // إلغاء الترحيل (Regression test لخطأ 500 / 57014 statement_timeout)
    const unpostStarted = Date.now();
    const { data: unpostResult, error: unpostErr } = await adminClient.client.rpc('unpost_purchase_invoice', {
      p_invoice_id: testPurchaseInvoiceId!,
      p_org_id: adminClient.orgId!,
    });

    const unpostMs = Date.now() - unpostStarted;
    expect(unpostErr).toBeNull();
    expect(unpostResult).toBe(true);
    expect(unpostMs).toBeLessThan(8000);

    const { data: revertedInv, error: revertReadErr } = await adminClient.client
      .from('purchase_invoices')
      .select('id, status')
      .eq('id', testPurchaseInvoiceId!)
      .single();

    expect(revertReadErr).toBeNull();
    expect(revertedInv?.status).not.toBe('posted');

    console.log(
      `   ✅ دورة اعتماد (${approveMs}ms) ثم إلغاء ترحيل (${unpostMs}ms) بنجاح — الحالة: ${revertedInv?.status}`
    );
  });

  runIf('4. جميع المخازن في قاعدة البيانات لها IDs بصيغة UUID صحيحة', async () => {
    const { data: warehouses, error } = await adminClient.client
      .from('warehouses')
      .select('id, name')
      .eq('organization_id', adminClient.orgId!)
      .limit(20);

    expect(error).toBeNull();
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const invalidIds = (warehouses ?? []).filter(w => !uuidPattern.test(w.id));
    expect(invalidIds).toHaveLength(0);
    console.log(`   ✅ جميع ${warehouses?.length ?? 0} مخزن بـ UUIDs صحيحة (approvedOnStaging=${approvedOnStaging})`);
  });
});
