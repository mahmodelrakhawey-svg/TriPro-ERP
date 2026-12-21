-- ==============================================================================
-- TriPro ERP — Critical Foreign Key & Composite Performance Indexes
-- File: sql_updates/2026-12-21_critical_fk_and_composite_indexes.sql
-- Date: 2026-12-21
-- ==============================================================================
-- الهدف:
--   1. سد فجوات فهارس المفاتيح الأجنبية (Foreign Keys) الحرجة في جداول المخزون،
--      القيود المحاسبية، التصنيع، الفواتير، والورديات.
--   2. إضافة فهارس مركّبة وتغطية (Composite & Covering Indexes with INCLUDE)
--      لتسريع الاستعلامات الأبطأ المرصودة في pg_stat_statements.
--   3. استخدام Partial Indexes (WHERE col IS NOT NULL) للأعمدة الاختيارية
--      لتقليل حجم الفهرس وتفادي إبطاء عمليات الإدخال في الكاشير والمصنع.
--   4. تجنب فهرسة الأعمدة منخفضة الأثر على القراءة (مثل updated_by / approver_id / uom_id).
--
-- ⚠️ ملاحظة تشغيلية مهمة لبيئة الإنتاج الحية (Zero-Lock Production Deployment):
--   - ملفات sql_updates/ قد تُجمع عبر (npm run db:bundle) وتُنفذ داخل Transaction،
--     لذلك كُتبت الأوامر القابلة للتنفيذ هنا بصيغة CREATE INDEX IF NOT EXISTS القياسية
--     لتعمل بسلاسة على بيئة الاختبار (Staging) ومع محرك الترحيل.
--   - عند التطبيق على قاعدة الإنتاج الحية أثناء عمل الكاشيرات والمصنع، يُنصح بتشغيل
--     نسخة CONCURRENTLY المرفقة في أسفل الملف (أمر واحد في كل مرة خارج أي Transaction Block)
--     لتجنب قفل الجداول (SHARE lock)، ثم تسجيل الباتش في _schema_migrations:
--       node scripts/db_migrate.mjs --mark-applied 2026-12-21_critical_fk_and_composite_indexes
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. التحويلات المخزنية وبنودها (علاج بطء LEFT JOIN LATERAL ~5.8s)
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer_id
    ON public.stock_transfer_items (stock_transfer_id);

CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_org_prod
    ON public.stock_transfer_items (organization_id, product_id);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_org_date
    ON public.stock_transfers (organization_id, transfer_date DESC);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_from_wh
    ON public.stock_transfers (from_warehouse_id)
    WHERE from_warehouse_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_transfers_to_wh
    ON public.stock_transfers (to_warehouse_id)
    WHERE to_warehouse_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 2. أسطر قيود اليومية (تغطية الاستعلامات المالية + cost_center_id)
-- ------------------------------------------------------------------------------
-- فهرس تغطية (Covering Index) يُفعّل Index-Only Scan لتجميعات الحسابات
CREATE INDEX IF NOT EXISTS idx_journal_lines_org_acc_entry_inc
    ON public.journal_lines (organization_id, account_id, journal_entry_id)
    INCLUDE (debit, credit);

CREATE INDEX IF NOT EXISTS idx_journal_lines_cost_center_id
    ON public.journal_lines (cost_center_id)
    WHERE cost_center_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 3. التصنيع وطلبات صرف الخامات وقوائم المكونات (BOM)
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_mfg_material_requests_org_status_created
    ON public.mfg_material_requests (organization_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mfg_material_requests_issued_by
    ON public.mfg_material_requests (issued_by)
    WHERE issued_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mfg_material_requests_requested_by
    ON public.mfg_material_requests (requested_by)
    WHERE requested_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mfg_mat_req_items_org_raw_mat
    ON public.mfg_material_request_items (organization_id, raw_material_id);

CREATE INDEX IF NOT EXISTS idx_mfg_prod_orders_org_prod_status
    ON public.mfg_production_orders (organization_id, product_id, status);

CREATE INDEX IF NOT EXISTS idx_mfg_production_orders_warehouse_id
    ON public.mfg_production_orders (warehouse_id)
    WHERE warehouse_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mfg_production_orders_work_center_id
    ON public.mfg_production_orders (work_center_id)
    WHERE work_center_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bill_of_materials_org_raw_mat
    ON public.bill_of_materials (organization_id, raw_material_id);

-- ------------------------------------------------------------------------------
-- 4. فواتير المبيعات والمشتريات وبنودها
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_invoices_org_status_date
    ON public.invoices (organization_id, status, invoice_date DESC);

CREATE INDEX IF NOT EXISTS idx_invoices_warehouse_id
    ON public.invoices (warehouse_id)
    WHERE warehouse_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_cost_center_id
    ON public.invoices (cost_center_id)
    WHERE cost_center_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_treasury_account_id
    ON public.invoices (treasury_account_id)
    WHERE treasury_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_quotation_id
    ON public.invoices (quotation_id)
    WHERE quotation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_user_id
    ON public.invoices (user_id)
    WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice_id
    ON public.invoice_items (invoice_id);

CREATE INDEX IF NOT EXISTS idx_pinv_org_status_date
    ON public.purchase_invoices (organization_id, status, invoice_date DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_warehouse_id
    ON public.purchase_invoices (warehouse_id)
    WHERE warehouse_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_po_id
    ON public.purchase_invoices (purchase_order_id)
    WHERE purchase_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_treasury_acc_id
    ON public.purchase_invoices (treasury_account_id)
    WHERE treasury_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_user_id
    ON public.purchase_invoices (user_id)
    WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_invoice_items_pinv_id
    ON public.purchase_invoice_items (purchase_invoice_id);

CREATE INDEX IF NOT EXISTS idx_purchase_invoice_items_org_id
    ON public.purchase_invoice_items (organization_id);

-- ------------------------------------------------------------------------------
-- 5. الورديات (POS Shifts & Cashier Shifts)
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_shifts_org_status_start
    ON public.shifts (organization_id, status, start_time DESC);

CREATE INDEX IF NOT EXISTS idx_shifts_closing_je_id
    ON public.shifts (closing_journal_entry_id)
    WHERE closing_journal_entry_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shifts_terminal_id
    ON public.shifts (terminal_id)
    WHERE terminal_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shifts_treasury_account_id
    ON public.shifts (treasury_account_id)
    WHERE treasury_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shifts_user_id
    ON public.shifts (user_id)
    WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cashier_shifts_org_status_opened
    ON public.cashier_shifts (organization_id, status, opened_at DESC);

CREATE INDEX IF NOT EXISTS idx_cashier_shifts_adj_je_id
    ON public.cashier_shifts (adjustment_journal_entry_id)
    WHERE adjustment_journal_entry_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cashier_shifts_cashier_id
    ON public.cashier_shifts (cashier_id)
    WHERE cashier_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 6. تحديث إحصائيات مُحسِّن الاستعلامات (Query Planner Statistics)
-- ------------------------------------------------------------------------------
ANALYZE public.stock_transfer_items;
ANALYZE public.stock_transfers;
ANALYZE public.journal_lines;
ANALYZE public.mfg_material_requests;
ANALYZE public.mfg_material_request_items;
ANALYZE public.mfg_production_orders;
ANALYZE public.bill_of_materials;
ANALYZE public.invoices;
ANALYZE public.invoice_items;
ANALYZE public.purchase_invoices;
ANALYZE public.purchase_invoice_items;
ANALYZE public.shifts;
ANALYZE public.cashier_shifts;


/*
================================================================================
🚀 دليل التنفيذ بدون قفل الجداول على قاعدة الإنتاج الحية (CONCURRENTLY)
================================================================================
ملاحظة صارمة: لا يمكن تنفيذ CREATE INDEX CONCURRENTLY داخل كتلة Transaction
(مثل BEGIN..COMMIT أو لصق جميع الأوامر دفعة واحدة في محرر يفتح Transaction تلقائياً).
نفّذ الأوامر التالية عبر psql (أو أمراً واحداً في كل مرة في Supabase SQL Editor):

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stock_transfer_items_transfer_id ON public.stock_transfer_items (stock_transfer_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stock_transfer_items_org_prod ON public.stock_transfer_items (organization_id, product_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stock_transfers_org_date ON public.stock_transfers (organization_id, transfer_date DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stock_transfers_from_wh ON public.stock_transfers (from_warehouse_id) WHERE from_warehouse_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stock_transfers_to_wh ON public.stock_transfers (to_warehouse_id) WHERE to_warehouse_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_journal_lines_org_acc_entry_inc ON public.journal_lines (organization_id, account_id, journal_entry_id) INCLUDE (debit, credit);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_journal_lines_cost_center_id ON public.journal_lines (cost_center_id) WHERE cost_center_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_mfg_material_requests_org_status_created ON public.mfg_material_requests (organization_id, status, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_mfg_material_requests_issued_by ON public.mfg_material_requests (issued_by) WHERE issued_by IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_mfg_material_requests_requested_by ON public.mfg_material_requests (requested_by) WHERE requested_by IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_mfg_mat_req_items_org_raw_mat ON public.mfg_material_request_items (organization_id, raw_material_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_mfg_prod_orders_org_prod_status ON public.mfg_production_orders (organization_id, product_id, status);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_mfg_production_orders_warehouse_id ON public.mfg_production_orders (warehouse_id) WHERE warehouse_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_mfg_production_orders_work_center_id ON public.mfg_production_orders (work_center_id) WHERE work_center_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_bill_of_materials_org_raw_mat ON public.bill_of_materials (organization_id, raw_material_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_org_status_date ON public.invoices (organization_id, status, invoice_date DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_warehouse_id ON public.invoices (warehouse_id) WHERE warehouse_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_cost_center_id ON public.invoices (cost_center_id) WHERE cost_center_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_treasury_account_id ON public.invoices (treasury_account_id) WHERE treasury_account_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_quotation_id ON public.invoices (quotation_id) WHERE quotation_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_user_id ON public.invoices (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoice_items_invoice_id ON public.invoice_items (invoice_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pinv_org_status_date ON public.purchase_invoices (organization_id, status, invoice_date DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_purchase_invoices_warehouse_id ON public.purchase_invoices (warehouse_id) WHERE warehouse_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_purchase_invoices_po_id ON public.purchase_invoices (purchase_order_id) WHERE purchase_order_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_purchase_invoices_treasury_acc_id ON public.purchase_invoices (treasury_account_id) WHERE treasury_account_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_purchase_invoices_user_id ON public.purchase_invoices (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_purchase_invoice_items_pinv_id ON public.purchase_invoice_items (purchase_invoice_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_purchase_invoice_items_org_id ON public.purchase_invoice_items (organization_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_shifts_org_status_start ON public.shifts (organization_id, status, start_time DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_shifts_closing_je_id ON public.shifts (closing_journal_entry_id) WHERE closing_journal_entry_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_shifts_terminal_id ON public.shifts (terminal_id) WHERE terminal_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_shifts_treasury_account_id ON public.shifts (treasury_account_id) WHERE treasury_account_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_shifts_user_id ON public.shifts (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cashier_shifts_org_status_opened ON public.cashier_shifts (organization_id, status, opened_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cashier_shifts_adj_je_id ON public.cashier_shifts (adjustment_journal_entry_id) WHERE adjustment_journal_entry_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cashier_shifts_cashier_id ON public.cashier_shifts (cashier_id) WHERE cashier_id IS NOT NULL;

ANALYZE public.stock_transfer_items;
ANALYZE public.stock_transfers;
ANALYZE public.journal_lines;
ANALYZE public.mfg_material_requests;
ANALYZE public.mfg_material_request_items;
ANALYZE public.mfg_production_orders;
ANALYZE public.bill_of_materials;
ANALYZE public.invoices;
ANALYZE public.invoice_items;
ANALYZE public.purchase_invoices;
ANALYZE public.purchase_invoice_items;
ANALYZE public.shifts;
ANALYZE public.cashier_shifts;
================================================================================
*/
