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
});
