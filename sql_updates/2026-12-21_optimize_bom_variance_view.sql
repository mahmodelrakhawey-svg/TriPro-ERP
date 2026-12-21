-- ==============================================================================
-- TriPro ERP — Optimize v_mfg_bom_variance View (Anchor on mfg_production_orders + Date Pushdown)
-- File: sql_updates/2026-12-21_optimize_bom_variance_view.sql
-- Date: 2026-12-21
-- ==============================================================================
-- المشكلة المحلولة:
--   كانت الرؤية v_mfg_bom_variance تبدأ المسح من mfg_actual_material_usage وتجمع
--   كامل التاريخ التشغيلي دون إتاحة عمود created_at للتصفية، ما كان يستغرق ~6.5 ثانية.
-- التحسين:
--   1. تثبيت الرؤية على mfg_production_orders po واستخدام JOIN LATERAL لكي يتم دفع
--      فلاتر (organization_id, created_at) مباشرة إلى الفهرس idx_mfg_production_orders_org_created.
--   2. إضافة الأعمدة: production_order_id, created_at, order_status في نهاية الرؤية
--      للتصفية الزمنية دون كسر أي استعلامات قائمة.
-- ==============================================================================

BEGIN;

DROP VIEW IF EXISTS public.v_mfg_material_variance CASCADE;
DROP VIEW IF EXISTS public.v_mfg_bom_variance CASCADE;

CREATE OR REPLACE VIEW public.v_mfg_bom_variance WITH (security_invoker = true) AS
SELECT
    COALESCE(po.order_number, '')::text AS order_number,
    COALESCE(p.name, '')::text AS product_name,
    mat.material_name,
    mat.standard_quantity,
    mat.actual_quantity,
    mat.variance_qty,
    mat.variance_percentage,
    po.organization_id,
    po.id AS production_order_id,
    po.created_at,
    po.status AS order_status
FROM public.mfg_production_orders po
JOIN public.products p ON po.product_id = p.id
JOIN LATERAL (
    SELECT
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
        END AS variance_percentage
    FROM public.mfg_order_progress op
    JOIN public.mfg_actual_material_usage amu
      ON amu.order_progress_id = op.id
     AND amu.organization_id = po.organization_id
    JOIN public.products rm ON amu.raw_material_id = rm.id
    WHERE op.production_order_id = po.id
    GROUP BY rm.id, rm.name
) mat ON true;

CREATE OR REPLACE VIEW public.v_mfg_material_variance WITH (security_invoker = true) AS
SELECT * FROM public.v_mfg_bom_variance;

GRANT SELECT ON public.v_mfg_bom_variance TO authenticated, service_role;
GRANT SELECT ON public.v_mfg_material_variance TO authenticated, service_role;

ANALYZE public.mfg_production_orders;
ANALYZE public.mfg_order_progress;
ANALYZE public.mfg_actual_material_usage;

COMMIT;

NOTIFY pgrst, 'reload schema';
