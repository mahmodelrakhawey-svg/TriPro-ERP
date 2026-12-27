import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

const root = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('🛡️ Security & Performance Regression Guards', () => {
  it('reset-password edge function enforces is_active check and avoids wildcard CORS', () => {
    const src = read('supabase/functions/reset-password/index.ts');
    expect(src).not.toMatch(/'Access-Control-Allow-Origin'\s*:\s*'\*'/);
    expect(src).toContain('is_active');
    expect(src).toContain('callerProfile.is_active === false');
    expect(src).toContain('tri-?pro-erp');
  });

  it('CustomerStatement fetchInChunks uses bounded parallel concurrency', () => {
    const src = read('modules/sales/CustomerStatement.tsx');
    expect(src).toContain('const CONCURRENCY =');
    expect(src).toContain('Promise.all');
  });

  it('FiscalPeriodManager fetches accounting_periods and journal_entries in parallel', () => {
    const src = read('modules/accounting/FiscalPeriodManager.tsx');
    expect(src).toContain('await Promise.all([');
    expect(src).toContain("from('accounting_periods')");
    expect(src).toContain("from('journal_entries')");
  });

  it('TrialBalanceAdvanced deduplicates posted journal_lines pagination into fetchPostedJournalLines', () => {
    const src = read('modules/accounting/TrialBalanceAdvanced.tsx');
    const matches = src.match(/const fetchPostedJournalLines\s*=/g) || [];
    expect(matches.length).toBe(1);
    const usages = src.match(/fetchPostedJournalLines\(userOrgId\)/g) || [];
    expect(usages.length).toBeGreaterThanOrEqual(2);
  });

  it('BatchOrderManager batches invoice/sales_order item lookups and stock checks with Promise.all', () => {
    const src = read('modules/manufacturing/components/BatchOrderManager.tsx');
    expect(src).toContain(".in('invoice_id', selectedIds)");
    expect(src).toContain(".in('sales_order_id', selectedIds)");
    expect(src).toContain('Promise.all(');
  });

  it('voucherAttachmentService uploads attachments in parallel and batch-inserts metadata', () => {
    const svc = read('services/voucherAttachmentService.ts');
    expect(svc).toContain('Promise.all(');
    expect(svc).toContain('.insert(rowsToInsert)');
    expect(read('modules/finance/components/PaymentVoucherForm.tsx')).toContain('uploadVoucherAttachments');
    expect(read('modules/finance/components/ReceiptVoucherForm.tsx')).toContain('uploadVoucherAttachments');
    expect(read('modules/finance/components/ExpenseVoucherForm.tsx')).toContain('uploadVoucherAttachments');
  });

  it('construction reports and daily image uploads run independent queries in parallel', () => {
    expect(read('modules/construction/components/ProjectComprehensiveReport.tsx')).toContain('await Promise.all([');
    expect(read('modules/construction/components/ConstructionDashboard.tsx')).toContain('await Promise.all([');
    expect(read('modules/construction/components/DailyReportForm.tsx')).toContain('await Promise.all(');
  });

  it('Batch 5 & 6 trim select(*) in heavy reports and parallelize StadiumDashboard & AttendanceManager', () => {
    expect(read('modules/inventory/WastageReport.tsx')).not.toContain(".select('*')");
    expect(read('modules/construction/components/MaterialWasteAnalytics.tsx')).toContain('await Promise.all([');
    expect(read('modules/construction/components/MaterialWasteAnalytics.tsx')).not.toContain(".select('*')");
    expect(read('modules/stadium/components/StadiumDashboard.tsx')).toContain('monthOffsets.map');
    expect(read('modules/hr/components/AttendanceManager.tsx')).toContain('UPDATE_CONCURRENCY');
  });

  it('CISA Security Hardening: barcode print XSS escaping, upload validation, ETA server settings, and consolidated SQL guards', () => {
    const barcodeUtils = read('modules/inventory/utils/productBarcodeUtils.ts');
    expect(barcodeUtils).not.toContain('${item.name}');
    expect(barcodeUtils).not.toContain("${item.sku || ''}");
    expect(barcodeUtils).toContain('escapeHtml(item.sku');

    expect(read('services/voucherAttachmentService.ts')).toContain('validateFileUpload');
    expect(read('services/voucherAttachmentService.ts')).toContain('insertError');
    expect(read('components/Settings.tsx')).toContain('validateFileUpload');
    expect(read('components/UserProfile.tsx')).toContain('validateFileUpload');
    expect(read('modules/stadium/stadiumHelpers.ts')).toContain('validateFileUpload');

    const etaApi = read('api/eta-submit.ts');
    expect(etaApi).not.toContain('...clientSettings');
    expect(etaApi).not.toMatch(/'Access-Control-Allow-Origin'\s*,\s*'\*'/);

    const approvalSvc = read('services/approvalWorkflowService.ts');
    expect(approvalSvc).not.toMatch(/getLocalRequests\(params\.orgId\);\s*const isLocallyApproved/);

    const sqlPatch = read('sql_updates/2026-12-13_cisa_security_concurrency_and_financial_hardening.sql');
    expect(sqlPatch).toContain('allow_negative_stock');
    expect(sqlPatch).toContain('FOR UPDATE');
    expect(sqlPatch).toContain('validate_tenant_access');
  });

  it('unpost_purchase_invoice & auto_reconcile recursion guard prevents 57014 statement timeout', () => {
    const fixSql = read('sql_updates/2026-12-14_fix_unpost_purchase_invoice_500_and_reconcile_recursion.sql');
    expect(fixSql).toContain("app.in_auto_reconcile");
    expect(fixSql).toContain("app.internal_balance_recalc");
    expect(fixSql).toContain('IF NOT v_is_internal_recalc');
    expect(fixSql).toContain('a.balance IS DISTINCT FROM COALESCE(b.calculated_balance, 0)');
    expect(fixSql).toContain('exchange_rate');
    expect(fixSql).toContain('REVOKE ALL ON FUNCTION public.auto_reconcile_all_vouchers_with_gl(uuid) FROM PUBLIC, anon;');
    expect(fixSql).toContain('REVOKE ALL ON FUNCTION public.unpost_purchase_invoice(uuid, uuid) FROM PUBLIC, anon;');
  });

  it('add_treasury_transfer, unpost_purchase_invoice, and approve_payment_voucher use fast subset account recalc instead of N+1 full-org scan', () => {
    const fastSql = read('sql_updates/2026-12-14_fix_treasury_transfer_and_recalc_timeout.sql');
    expect(fastSql).toContain('recalculate_account_balances_subset');
    expect(fastSql).toContain('PERFORM public.recalculate_account_balances_subset(v_org_id, ARRAY[p_from_account_id, p_to_account_id])');
    expect(fastSql).toContain('PERFORM public.recalculate_account_balances_subset(v_org_id, v_affected_account_ids)');
    expect(fastSql).toContain('IF NOT v_is_internal_recalc THEN');
    expect(fastSql).toContain("AND je.status = 'posted'");
  });

  it('recalculate_supplier_balances uses Set-based LEFT JOIN on get_all_supplier_balances_fast and syncs the 10 pending migrations', () => {
    const supSql = read('sql_updates/2026-12-14_optimize_supplier_balance_recalc_and_sync_migrations.sql');
    expect(supSql).toContain('LEFT JOIN public.get_all_supplier_balances_fast(v_org_id, NULL, 100000, 0)');
    expect(supSql).toContain('s.balance IS DISTINCT FROM c.new_balance');
    expect(supSql).toContain('public.validate_tenant_access');
    expect(supSql).toContain('REVOKE ALL ON FUNCTION public.recalculate_supplier_balances(uuid) FROM PUBLIC, anon;');
    expect(supSql).toContain('2026-11-28_optimize_mfg_cost_views_and_indexes.sql');
    expect(supSql).toContain('2026-12-13_unify_supplier_balances_and_statement.sql');

    expect(read('modules/inventory/DetailedStockMovementReport.tsx')).toContain('<PaginationBar');
    expect(read('modules/inventory/DailyTransferVelocityReport.tsx')).toContain('<PaginationBar');
    expect(read('modules/purchases/PurchaseAnalysisReport.tsx')).toContain('<PaginationBar');
  });

  it('CI runs Playwright E2E, shifts/audit logs are paginated, key select(*) trimmed, and November checksums sync safely', () => {
    expect(read('.github/workflows/ci.yml')).toContain('npm run test:e2e');

    const shiftsHistory = read('modules/retail/components/POS/CashierShiftsHistory.tsx');
    expect(shiftsHistory).toContain('<PaginationBar');
    expect(shiftsHistory).not.toContain(".from('shifts')\n        .select('*')");

    const auditViewer = read('modules/admin/AuditTrailViewer.tsx');
    expect(auditViewer).toContain('<PaginationBar');
    expect(auditViewer).not.toContain(".select('*')");

    expect(read('components/ProductStockViewer.tsx')).not.toContain(".select('*')");
    expect(read('components/SecurityLogs.tsx')).not.toContain(".select('*')");
    expect(read('services/uomService.ts')).not.toContain(".select('*')");
    expect(read('services/accountService.ts')).not.toContain(".select('*')");

    const novSql = read('sql_updates/2026-12-14_sync_november_migration_checksums.sql');
    expect(novSql).toContain('2026-11-20_prevent_duplicate_journal_entries_and_harden_vouchers.sql');
    expect(novSql).toContain('2026-11-25_fix_journal_guards_for_security_definer_rpcs.sql');
    expect(novSql).toContain('2026-12-14_sync_november_migration_checksums');
  });

  it('approve_purchase_invoice & approve_invoice use safe_cast_uuid and AccountingContext never persists offline acc-* IDs', () => {
    const fixSql = read('sql_updates/2026-12-27_fix_purchase_invoice_acc_supp_uuid_cast.sql');
    expect(fixSql).toContain("public.safe_cast_uuid(v_mappings->>'SUPPLIERS')");
    expect(fixSql).toContain("public.safe_cast_uuid(v_mappings->>'INVENTORY_RAW_MATERIALS')");
    expect(fixSql).toContain("public.safe_cast_uuid(v_mappings->>'VAT_INPUT')");
    expect(fixSql).toContain("public.safe_cast_uuid(v_mappings->>'CUSTOMERS')");
    expect(fixSql).toContain("'acc-supp'");
    expect(fixSql).toContain('REVOKE ALL ON FUNCTION public.approve_purchase_invoice(uuid, uuid, uuid) FROM PUBLIC, anon;');
    expect(fixSql).toContain('REVOKE ALL ON FUNCTION public.approve_invoice(uuid, uuid, uuid) FROM PUBLIC, anon;');

    const accCtx = read('context/AccountingContext.tsx');
    expect(accCtx).toContain('hasRealAccounts');
    expect(accCtx).toContain('OFFLINE_PLACEHOLDER_ACCOUNT_IDS');
  });
});
