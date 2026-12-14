-- ============================================================================
-- 🛡️ TriPro ERP — Sync Historical November Migration Checksums (Metadata Only)
-- ============================================================================
-- التاريخ: 2026-12-14
-- الغرض:
--   تحديث البصمة الرقمية (SHA-256) في جدول المتابعة public._schema_migrations فقط
--   للـ 8 ملفات التاريخية من الفترة 2026-11-20 إلى 2026-11-25 التي كانت تظهر
--   بجانبها علامة التحذير ⚠️ في تقرير `npm run db:status`.
-- الأمان لبيئة الإنتاج (Lenza):
--   • هذا الملف لا ينفّذ أي تعديل على جداول أو بيانات العمل أو الدوال المحاسبية.
--   • يحدّث صفوف التعريف (checksum metadata) فقط في public._schema_migrations.
-- ============================================================================

BEGIN;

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
            ('2026-11-20_prevent_duplicate_journal_entries_and_harden_vouchers', '2026-11-20_prevent_duplicate_journal_entries_and_harden_vouchers.sql', 'ca2aa19c05d840125d7bd0480dba69e1149af3f2ed4575b04a87f5b48d6455c2', NOW()),
            ('2026-11-23_system_telemetry_incidents', '2026-11-23_system_telemetry_incidents.sql', '2dc57676589d7e0531d72b6ceb546dac179ff85be8cc1ceaa3b2e5f886bf75f6', NOW()),
            ('2026-11-24_fix_general_db_schema_gaps_and_settings', '2026-11-24_fix_general_db_schema_gaps_and_settings.sql', '9f4c4d9bcbde0c607dbeb39653036e1528163b10e080dbfedea13e31e32f83f3', NOW()),
            ('2026-11-24_security_fix_rls_lockdown_all_public_tables', '2026-11-24_security_fix_rls_lockdown_all_public_tables.sql', '7fe2589f59fb86711835aa8f95c3bf4369c8e0e30fe0d039aae9e35779be5963', NOW()),
            ('2026-11-24_security_fix_rls_references_user_metadata', '2026-11-24_security_fix_rls_references_user_metadata.sql', 'c7aa1bf993dd1824672f2ba95b6f1dbfc99426c9574b24a23871c70ea68b00d0', NOW()),
            ('2026-11-24_security_hardening_critical_rls_and_rpcs', '2026-11-24_security_hardening_critical_rls_and_rpcs.sql', 'a3b96aa71e385423f498a5619ac2b2b94c669f315af0cf51c68391f0b5a1a8c5', NOW()),
            ('2026-11-24_security_hardening_financial_immutability_and_pos', '2026-11-24_security_hardening_financial_immutability_and_pos.sql', 'a3241266eaccc7cbd7e939a2a01b69ca96a43e4164407df502de3fcd3a956e14', NOW()),
            ('2026-11-25_fix_journal_guards_for_security_definer_rpcs', '2026-11-25_fix_journal_guards_for_security_definer_rpcs.sql', '5e2ba93a31b8dae94fe82ff05338c9f826bb13aa0d9a3d92519a01b27c5d4b9d', NOW())
        ON CONFLICT (version) DO UPDATE
        SET filename = EXCLUDED.filename,
            checksum = EXCLUDED.checksum;

        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2026-12-14_sync_november_migration_checksums',
            '2026-12-14_sync_november_migration_checksums.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;
