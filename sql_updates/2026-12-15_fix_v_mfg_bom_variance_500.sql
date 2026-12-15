-- ==============================================================================
-- TriPro ERP Migration: Fix HTTP 500 on v_mfg_bom_variance (BOM Variance View)
-- Date: 2026-12-15
-- Prevents:
--   1. Statement timeouts (57014 -> HTTP 500) by adding composite indexes on
--      mfg_actual_material_usage and mfg_order_progress and optimizing RLS policy
--   2. Division-by-zero (22012) or ROUND(double precision, int) mismatches (42883)
--      by explicit ::numeric casts and NULLIF guards
--   3. Missing SELECT privileges / security_invoker drift on v_mfg_bom_variance
-- ==============================================================================

BEGIN;

-- 1. فهارس تسريع الاستعلامات والربط على جداول استهلاك المواد الخام والمراحل
CREATE INDEX IF NOT EXISTS idx_mfg_actual_material_usage_org_prog
    ON public.mfg_actual_material_usage (organization_id, order_progress_id, raw_material_id);

CREATE INDEX IF NOT EXISTS idx_mfg_order_progress_id_order
    ON public.mfg_order_progress (id, production_order_id);

-- 2. ضمان صلاحيات القراءة وتبسيط سياسة RLS على mfg_actual_material_usage لتفادي الاستعلامات المتكررة لكل صف
GRANT SELECT, INSERT, UPDATE, DELETE ON public.mfg_actual_material_usage TO authenticated;
GRANT ALL ON public.mfg_actual_material_usage TO service_role;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_tables
        WHERE schemaname = 'public' AND tablename = 'mfg_actual_material_usage' AND rowsecurity = true
    ) THEN
        DROP POLICY IF EXISTS "p_mfg_actual_material_usage_org_isolation" ON public.mfg_actual_material_usage;
        CREATE POLICY "p_mfg_actual_material_usage_org_isolation"
            ON public.mfg_actual_material_usage
            FOR ALL TO authenticated
            USING (
                organization_id = public.get_my_org()
                OR public.get_my_role() = 'super_admin'
            )
            WITH CHECK (
                organization_id = public.get_my_org()
                OR public.get_my_role() = 'super_admin'
            );
    END IF;
END $$;

-- 3. إعادة بناء رؤيتي انحراف المواد مع حماية القسمة على صفر وتحويل القيم إلى numeric صراحة
DROP VIEW IF EXISTS public.v_mfg_material_variance CASCADE;
DROP VIEW IF EXISTS public.v_mfg_bom_variance CASCADE;

CREATE OR REPLACE VIEW public.v_mfg_bom_variance WITH (security_invoker = true) AS
SELECT
    COALESCE(po.order_number, '')::text AS order_number,
    COALESCE(p.name, '')::text AS product_name,
    COALESCE(rm.name, '')::text AS material_name,
    SUM(COALESCE(amu.standard_quantity, 0))::numeric AS standard_quantity,
    SUM(COALESCE(amu.actual_quantity, 0))::numeric AS actual_quantity,
    SUM(COALESCE(amu.actual_quantity, 0) - COALESCE(amu.standard_quantity, 0))::numeric AS variance_qty,
    CASE
        WHEN SUM(COALESCE(amu.standard_quantity, 0))::numeric > 0
        THEN ROUND(
            (
                SUM(COALESCE(amu.actual_quantity, 0) - COALESCE(amu.standard_quantity, 0))::numeric
                / NULLIF(SUM(COALESCE(amu.standard_quantity, 0))::numeric, 0)
            ) * 100,
            2
        )
        ELSE 0::numeric
    END AS variance_percentage,
    po.organization_id
FROM public.mfg_actual_material_usage amu
JOIN public.mfg_order_progress op ON amu.order_progress_id = op.id
JOIN public.mfg_production_orders po ON op.production_order_id = po.id
JOIN public.products p ON po.product_id = p.id
JOIN public.products rm ON amu.raw_material_id = rm.id
GROUP BY po.id, po.order_number, p.name, rm.id, rm.name, po.organization_id;

CREATE OR REPLACE VIEW public.v_mfg_material_variance WITH (security_invoker = true) AS
SELECT * FROM public.v_mfg_bom_variance;

GRANT SELECT ON public.v_mfg_bom_variance TO authenticated, service_role;
GRANT SELECT ON public.v_mfg_material_variance TO authenticated, service_role;

ANALYZE public.mfg_actual_material_usage;
ANALYZE public.mfg_order_progress;

COMMIT;

NOTIFY pgrst, 'reload schema';
