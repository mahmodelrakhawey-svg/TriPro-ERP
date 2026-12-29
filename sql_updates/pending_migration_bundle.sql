-- ==============================================================================
-- 🛡️ TriPro ERP — Consolidated Pending Migrations Bundle
-- تاريخ التوليد: 2026-12-29T16:53:04.765Z
-- عدد الملفات المعلقة المجمعة: 1
-- ==============================================================================

-- ==============================================================================
-- TriPro ERP — Migration Version Tracking Table
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public._schema_migrations (
    version text PRIMARY KEY,
    filename text NOT NULL,
    checksum text,
    applied_at timestamptz DEFAULT now()
);

-- تأمين الصلاحيات وتفعيل درع RLS لمنع ثغرات الوصول غير المصرح به
ALTER TABLE public._schema_migrations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public._schema_migrations FROM anon;
REVOKE ALL ON public._schema_migrations FROM public;

GRANT SELECT ON public._schema_migrations TO anon, authenticated;
GRANT ALL ON public._schema_migrations TO service_role;

DROP POLICY IF EXISTS "schema_migrations_read_policy" ON public._schema_migrations;
CREATE POLICY "schema_migrations_read_policy" ON public._schema_migrations
    FOR SELECT TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS "schema_migrations_write_policy" ON public._schema_migrations;
CREATE POLICY "schema_migrations_write_policy" ON public._schema_migrations
    FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);


-- ------------------------------------------------------------------------------
-- [1/1] الملف: 2026-12-29_security_lockdown_anon_and_public_rls.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- 🛡️ TriPro ERP — Comprehensive Lockdown of Anon & Public Permissive Policies
-- File: sql_updates/2026-12-29_security_lockdown_anon_and_public_rls.sql
-- Date: 2026-12-29
-- ==============================================================================
-- يعالج هذا الترحيل كافة الثغرات المكتشفة في فحص pg_policies وفحص anon:
--   1. إغلاق سياسة opening_inventories_anon_policy المفتوحة بالكامل لـ anon.
--   2. إغلاق قراءة anon المباشرة عن orders, order_items, uoms
--      (حيث إن طلب الزوار عبر QR يستخدم دالة create_public_order بنمط SECURITY DEFINER).
--   3. سحب صلاحيات anon و public وحذف سياسات USING (true) / auth.role()='authenticated'
--      من جداول الورديات والتوصيل والمطبخ والمجزرة والعروض والملاعب.
--   4. إنشاء سياسات عزل منشأة صارمة (TO authenticated) لكل جدول متأثر.
--   5. تقييد menu_categories لـ anon على المنظمات التي لديها طاولات QR نشطة فقط.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. تنظيف وإغلاق الجداول الحساسة ذات العمود organization_id
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_item RECORD;
    v_pol TEXT;
    v_has_auth_policy BOOLEAN;
BEGIN
    FOR v_item IN
        SELECT *
        FROM (VALUES
            ('opening_inventories',         ARRAY['opening_inventories_anon_policy', 'opening_inventories_all_authenticated']),
            ('cashier_shifts',              ARRAY['allow_shifts_all']),
            ('orders',                      ARRAY['Public_Orders_Read', 'allow_all_orders']),
            ('order_items',                 ARRAY['Public_Order_Items_Read', 'allow_all_order_items']),
            ('delivery_drivers',            ARRAY['delivery_drivers_org_policy']),
            ('driver_deliveries',           ARRAY['allow_all_driver_deliv']),
            ('driver_settlements',          ARRAY['allow_all_driver_settle', 'allow_all_settlements']),
            ('butchering_orders',           ARRAY['allow_all_orders']),
            ('butchering_templates',        ARRAY['allow_all_templates']),
            ('kitchen_stations',            ARRAY['allow_all_stations']),
            ('kitchen_ticket_items',        ARRAY['allow_all_ticket_items']),
            ('happy_hour_schedules',        ARRAY['allow_all_happy_hours']),
            ('product_channel_prices',      ARRAY['allow_channel_prices_all']),
            ('tips_distribution_records',   ARRAY['allow_tips_all']),
            ('waiter_call_requests',        ARRAY['allow_waiter_calls_all']),
            ('uoms',                        ARRAY['Public_UoM_Read_Policy']),
            ('stadium_bookings',            ARRAY['stadium_bookings_org_isolation', 'strict_org_isolation_stadium_bookings']),
            ('stadium_budgets',             ARRAY['stadium_budgets_policy']),
            ('stadium_coach_payments',      ARRAY['stadium_coach_payments_org_isolation']),
            ('stadium_coaches',             ARRAY['stadium_coaches_org_isolation', 'strict_org_isolation_stadium_coaches']),
            ('stadium_custodies',           ARRAY['stadium_custodies_org_isolation']),
            ('stadium_disbursements',       ARRAY['stadium_disbursements_org_isolation']),
            ('stadium_facilities',          ARRAY['stadium_facilities_org_isolation', 'strict_org_isolation_stadium_facilities']),
            ('stadium_gate_logs',           ARRAY['stadium_gate_logs_policy']),
            ('stadium_maintenance_tickets', ARRAY['stadium_maintenance_tickets_policy']),
            ('stadium_members',             ARRAY['stadium_members_org_isolation', 'strict_org_isolation_stadium_members']),
            ('stadium_program_enrollments', ARRAY['stadium_program_enrollments_org_isolation']),
            ('stadium_rental_contracts',    ARRAY['stadium_rental_contracts_org_isolation']),
            ('stadium_rental_payments',     ARRAY['stadium_rental_payments_org_isolation']),
            ('stadium_subscriptions',       ARRAY['stadium_subscriptions_org_isolation', 'strict_org_isolation_stadium_subscriptions']),
            ('stadium_tournament_teams',    ARRAY['stadium_tournament_teams_policy']),
            ('stadium_tournaments',         ARRAY['stadium_tournaments_policy', 'strict_org_isolation_stadium_tournaments']),
            ('stadium_training_programs',   ARRAY['stadium_training_programs_org_isolation'])
        ) AS t(tbl_name, drop_policies)
    LOOP
        IF EXISTS (
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name = v_item.tbl_name
        ) THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', v_item.tbl_name);
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon;', v_item.tbl_name);
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM public;', v_item.tbl_name);
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated;', v_item.tbl_name);
            EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role;', v_item.tbl_name);

            FOREACH v_pol IN ARRAY v_item.drop_policies LOOP
                EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', v_pol, v_item.tbl_name);
            END LOOP;

            -- إذا لم تعد هناك سياسة خاصة بـ authenticated بعد حذف السياسات المفتوحة، ننشئ سياسة عزل منشأة صارمة
            SELECT EXISTS (
                SELECT 1
                FROM pg_policies
                WHERE schemaname = 'public'
                  AND tablename = v_item.tbl_name
                  AND roles @> ARRAY['authenticated']::name[]
            ) INTO v_has_auth_policy;

            IF NOT v_has_auth_policy THEN
                EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', v_item.tbl_name || '_strict_authenticated_isolation', v_item.tbl_name);
                EXECUTE format(
                    'CREATE POLICY %I ON public.%I FOR ALL TO authenticated ' ||
                    'USING ((organization_id = public.get_my_org()) OR (public.get_my_role() = ''super_admin'')) ' ||
                    'WITH CHECK ((organization_id = public.get_my_org()) OR (public.get_my_role() = ''super_admin''));',
                    v_item.tbl_name || '_strict_authenticated_isolation',
                    v_item.tbl_name
                );
            END IF;
        END IF;
    END LOOP;
END $$;


-- ------------------------------------------------------------------------------
-- 2. تحصين الجداول الفرعية بدون عمود organization_id عبر الجدول الأب
-- ------------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'butchering_order_items'
    ) THEN
        ALTER TABLE public.butchering_order_items ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON TABLE public.butchering_order_items FROM anon;
        REVOKE ALL ON TABLE public.butchering_order_items FROM public;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.butchering_order_items TO authenticated;
        GRANT ALL ON TABLE public.butchering_order_items TO service_role;

        DROP POLICY IF EXISTS "allow_all_order_items" ON public.butchering_order_items;
        DROP POLICY IF EXISTS "butchering_order_items_strict_authenticated_isolation" ON public.butchering_order_items;
        CREATE POLICY "butchering_order_items_strict_authenticated_isolation"
            ON public.butchering_order_items
            FOR ALL TO authenticated
            USING (
                EXISTS (
                    SELECT 1 FROM public.butchering_orders bo
                    WHERE bo.id = order_id
                      AND (bo.organization_id = public.get_my_org() OR public.get_my_role() = 'super_admin')
                )
            )
            WITH CHECK (
                EXISTS (
                    SELECT 1 FROM public.butchering_orders bo
                    WHERE bo.id = order_id
                      AND (bo.organization_id = public.get_my_org() OR public.get_my_role() = 'super_admin')
                )
            );
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'butchering_template_items'
    ) THEN
        ALTER TABLE public.butchering_template_items ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON TABLE public.butchering_template_items FROM anon;
        REVOKE ALL ON TABLE public.butchering_template_items FROM public;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.butchering_template_items TO authenticated;
        GRANT ALL ON TABLE public.butchering_template_items TO service_role;

        DROP POLICY IF EXISTS "allow_all_template_items" ON public.butchering_template_items;
        DROP POLICY IF EXISTS "butchering_template_items_strict_authenticated_isolation" ON public.butchering_template_items;
        CREATE POLICY "butchering_template_items_strict_authenticated_isolation"
            ON public.butchering_template_items
            FOR ALL TO authenticated
            USING (
                EXISTS (
                    SELECT 1 FROM public.butchering_templates bt
                    WHERE bt.id = template_id
                      AND (bt.organization_id = public.get_my_org() OR public.get_my_role() = 'super_admin')
                )
            )
            WITH CHECK (
                EXISTS (
                    SELECT 1 FROM public.butchering_templates bt
                    WHERE bt.id = template_id
                      AND (bt.organization_id = public.get_my_org() OR public.get_my_role() = 'super_admin')
                )
            );
    END IF;
END $$;


-- ------------------------------------------------------------------------------
-- 3. تقييد قراءة المنيو العام (menu_categories & restaurant_tables) بمنظمات QR النشطة فقط
-- ------------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'menu_categories'
    ) THEN
        ALTER TABLE public.menu_categories ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON TABLE public.menu_categories FROM anon;
        REVOKE ALL ON TABLE public.menu_categories FROM public;
        GRANT SELECT ON TABLE public.menu_categories TO anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.menu_categories TO authenticated;
        GRANT ALL ON TABLE public.menu_categories TO service_role;

        DROP POLICY IF EXISTS "Public_Menu_Category_Read_Policy" ON public.menu_categories;
        DROP POLICY IF EXISTS "Public_Menu_Category_QR_Read" ON public.menu_categories;
        DROP POLICY IF EXISTS "Allow authenticated menu_categories" ON public.menu_categories;
        DROP POLICY IF EXISTS "menu_categories_strict_authenticated_isolation" ON public.menu_categories;

        CREATE POLICY "Public_Menu_Category_QR_Read"
            ON public.menu_categories
            FOR SELECT TO anon
            USING (
                organization_id IN (
                    SELECT DISTINCT organization_id
                    FROM public.restaurant_tables
                    WHERE qr_access_key IS NOT NULL
                      AND qr_access_key::text <> ''
                )
            );

        CREATE POLICY "menu_categories_strict_authenticated_isolation"
            ON public.menu_categories
            FOR ALL TO authenticated
            USING ((organization_id = public.get_my_org()) OR (public.get_my_role() = 'super_admin'))
            WITH CHECK ((organization_id = public.get_my_org()) OR (public.get_my_role() = 'super_admin'));
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'restaurant_tables'
    ) THEN
        ALTER TABLE public.restaurant_tables ENABLE ROW LEVEL SECURITY;
        REVOKE INSERT, UPDATE, DELETE ON TABLE public.restaurant_tables FROM anon;
        GRANT SELECT ON TABLE public.restaurant_tables TO anon;

        DROP POLICY IF EXISTS "Public_Table_Lookup_QR" ON public.restaurant_tables;
        CREATE POLICY "Public_Table_Lookup_QR"
            ON public.restaurant_tables
            FOR SELECT TO anon
            USING (qr_access_key IS NOT NULL AND qr_access_key::text <> '');
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';

INSERT INTO public._schema_migrations (version, filename, checksum, applied_at)
VALUES ('2026-12-29_security_lockdown_anon_and_public_rls', '2026-12-29_security_lockdown_anon_and_public_rls.sql', 'a8d2f3c800f45f0154f2858ff33239c457c96343fab303912d0dfcf10f02dc3e', now())
ON CONFLICT (version) DO UPDATE SET applied_at = now(), checksum = EXCLUDED.checksum;

