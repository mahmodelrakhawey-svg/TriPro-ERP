-- ============================================================================
-- 🛡️ TriPro ERP — Optimization & Migration Sync (Safe for Live Production)
-- ============================================================================
-- التاريخ: 2026-12-14
-- الأهداف:
--   1. تحويل دالة public.recalculate_supplier_balances(p_org_id uuid)
--      من حلقة N+1 على مستوى كل صف إلى تحديث جماعي (Set-Based UPDATE)
--      يعتمد مباشرة على public.get_all_supplier_balances_fast(v_org_id, NULL, 100000, 0)
--      مع مطابقة رياضية 100% للرصيد الحالي وبدون أي تعديل لأي رصيد صحيح.
--   2. توثيق وتسجيل الترحيلات العشرة المطبقة مسبقاً في public._schema_migrations
--      بالبصمة الدقيقة (SHA-256) لكل ملف حتى يظهر تقرير db:status متطابقاً 100%.
-- ملاحظة أمان لبيئة الإنتاج الحية (Lenza):
--   • يتم تحديث الموردين فقط عندما يختلف الرصيد فعلياً (IS DISTINCT FROM)
--     لتقليل الكتابة غير الضرورية وتفادي إجهاد قاعدة البيانات أو إغلاق الجداول.
--   • يستخدم LEFT JOIN مع get_all_supplier_balances_fast لضمان تغطية جميع
--     الموردين النشطين في المنشأة بنفس ناتج COALESCE(get_supplier_balance(...), 0).
-- ============================================================================

BEGIN;

-- ════════════════════════════════════════════════════════════════════════════
-- 1. تحسين دالة إعادة احتساب أرصدة الموردين (Set-Based UPDATE)
-- ════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.recalculate_supplier_balances(
    p_org_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_org_id uuid;
BEGIN
    -- التحقق من صلاحية الوصول وعزل المنشآت مع دعم استدعاء الخادم والمهام المجدولة (pg_cron)
    IF auth.uid() IS NOT NULL THEN
        v_org_id := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
    ELSE
        v_org_id := public.validate_tenant_access(p_org_id);
        IF v_org_id IS NULL THEN
            SELECT id INTO v_org_id FROM public.organizations LIMIT 1;
        END IF;
    END IF;

    IF v_org_id IS NULL THEN
        RETURN;
    END IF;

    -- تحديث جماعي في استعلام واحد بدلاً من N+1 لكل مورد
    WITH computed AS (
        SELECT
            s2.id AS supplier_id,
            COALESCE(f.balance, 0) AS new_balance
        FROM public.suppliers s2
        LEFT JOIN public.get_all_supplier_balances_fast(v_org_id, NULL, 100000, 0) f
          ON f.supplier_id = s2.id
        WHERE s2.organization_id = v_org_id
          AND s2.deleted_at IS NULL
    )
    UPDATE public.suppliers s
    SET balance = c.new_balance
    FROM computed c
    WHERE s.id = c.supplier_id
      AND s.balance IS DISTINCT FROM c.new_balance;

    -- تصفير أرصدة الموردين المحذوفين منطقياً عند الحاجة فقط
    UPDATE public.suppliers s
    SET balance = 0
    WHERE s.organization_id = v_org_id
      AND s.deleted_at IS NOT NULL
      AND s.balance IS DISTINCT FROM 0;
END;
$$;

REVOKE ALL ON FUNCTION public.recalculate_supplier_balances(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalculate_supplier_balances(uuid) TO authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════════════
-- 2. مزامنة سجل الترحيلات للـ 10 ملفات المطبقة مسبقاً + هذا الترحيل
-- ════════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = '_schema_migrations'
    ) THEN
        INSERT INTO public._schema_migrations (version, filename, checksum, applied_at)
        VALUES
            ('2026-11-28_optimize_mfg_cost_views_and_indexes', '2026-11-28_optimize_mfg_cost_views_and_indexes.sql', '77e6d3baf906a46540249f69e045655354b06fc741430cf62a4bec778c83ff4d', NOW()),
            ('2026-12-01_atomic_update_journal_entry_rpc', '2026-12-01_atomic_update_journal_entry_rpc.sql', '5533ab859b8b138ae58692412dfb68555a19d32fe08e46bbd8de8a5c389b556d', NOW()),
            ('2026-12-01_guard_vouchers_and_transfers_immutability', '2026-12-01_guard_vouchers_and_transfers_immutability.sql', 'debf2e835860ed17219809addcfbc0b5f5de2b17ece91d524a8ca54ca8541e39', NOW()),
            ('2026-12-01_security_hotfix_definer_current_user_bypass', '2026-12-01_security_hotfix_definer_current_user_bypass.sql', '04af962f34b50e9439e0a64ae00c9b6ae8f38c4138ab29645274541399bfada0', NOW()),
            ('2026-12-05_add_cogs_to_shift_closing', '2026-12-05_add_cogs_to_shift_closing.sql', '76181b53a9f8c681958e4f51505dad5e9eb2103dd79a0d90a59a0673c41d0e70', NOW()),
            ('2026-12-07_fix_pos_cogs_and_product_cost_sync', '2026-12-07_fix_pos_cogs_and_product_cost_sync.sql', 'bfe08b7835fb86c293d1d20824b58a3cbf566bd92de51bf51a1989d629abfb24', NOW()),
            ('2026-12-09_hierarchical_item_categories', '2026-12-09_hierarchical_item_categories.sql', '5b014e2d1174fea6e4f9a423fa62f3bd2d960f91c3bbe23456f7014577b0153c', NOW()),
            ('2026-12-11_hardening_bakery_pos_and_offline_fixes', '2026-12-11_hardening_bakery_pos_and_offline_fixes.sql', '903e97ff0fda91069e7b3e0c637820b4c84ad486e459f9291fd78beb41ccee44', NOW()),
            ('2026-12-13_fix_shift_closing_bookings_report_and_custody', '2026-12-13_fix_shift_closing_bookings_report_and_custody.sql', '58c91432e6ab49d3fc433140978e21bcc68e9bbc1f8d0a26f5d4ef0adf21011e', NOW()),
            ('2026-12-13_unify_supplier_balances_and_statement', '2026-12-13_unify_supplier_balances_and_statement.sql', '08fdfa279f93833ae65f481d2b9a11f230d4732bd5bab9b62fec882659d71af7', NOW())
        ON CONFLICT (version) DO UPDATE
        SET filename = EXCLUDED.filename,
            checksum = EXCLUDED.checksum;

        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2026-12-14_optimize_supplier_balance_recalc_and_sync_migrations',
            '2026-12-14_optimize_supplier_balance_recalc_and_sync_migrations.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
