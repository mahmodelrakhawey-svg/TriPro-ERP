-- ==============================================================================
-- TriPro ERP — تفريد أكواد الأصناف (SKU) المكررة والفارغة ومنع تكرارها مستقبلاً
-- التاريخ: 2027-01-01
-- ==============================================================================
-- آلية العمل (آمن وقابل لإعادة التشغيل Idempotent):
--   1) تنظيف المسافات الزائدة حول أكواد SKU وتحويل النصوص الفارغة إلى NULL.
--   2) داخل كل منشأة (organization_id):
--      - الأصناف ذات الأكواد السليمة الفريدة تبقى كما هي دون أي تغيير.
--      - عند وجود تكرار لنفس الكود (مثل SKU-00001 المكرر على 98 صنفاً):
--        يحتفظ الصنف النشط الأقدم بالكود الأصلي، وتُمنح بقية الأصناف المكررة
--        (وكذلك الأصناف التي بدون SKU) أكواداً تسلسلية جديدة فريدة (SKU-10001، ...)
--        بعد أعلى رقم SKU حالي في نفس المنشأة.
--   3) إنشاء فهرس فريد (UNIQUE INDEX) على (organization_id, UPPER(BTRIM(sku)))
--      للأصناف غير المحذوفة حتى يستحيل تكرار الـ SKU مستقبلاً سواء يدوياً أو عبر Excel.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_org           RECORD;
    v_row           RECORD;
    v_next_seq      BIGINT;
    v_candidate     TEXT;
    v_reassigned    INT := 0;
BEGIN
    -- 1️⃣ تنظيف المسافات الزائدة للأصناف غير المحذوفة
    UPDATE public.products
    SET sku = NULLIF(BTRIM(sku), '')
    WHERE deleted_at IS NULL
      AND sku IS NOT NULL
      AND sku IS DISTINCT FROM NULLIF(BTRIM(sku), '');

    -- 2️⃣ تفريد الأكواد المكررة والفارغة على مستوى كل منشأة
    FOR v_org IN
        SELECT DISTINCT organization_id
        FROM public.products
        WHERE deleted_at IS NULL
    LOOP
        -- البدء بعد أعلى رقم SKU موجود في المنشأة (بحد أدنى 10001 لسهولة التمييز عن القديم)
        SELECT GREATEST(
            10001,
            COALESCE(MAX(
                CASE
                    WHEN UPPER(BTRIM(sku)) ~ '^SKU-[0-9]+$'
                        THEN SUBSTRING(UPPER(BTRIM(sku)) FROM '^SKU-([0-9]+)$')::bigint
                    ELSE 0
                END
            ), 0) + 1
        )
        INTO v_next_seq
        FROM public.products
        WHERE organization_id IS NOT DISTINCT FROM v_org.organization_id
          AND deleted_at IS NULL;

        v_reassigned := 0;

        FOR v_row IN
            WITH ranked AS (
                SELECT
                    id,
                    sku,
                    CASE
                        WHEN sku IS NULL OR BTRIM(sku) = '' THEN 999
                        ELSE ROW_NUMBER() OVER (
                            PARTITION BY UPPER(BTRIM(sku))
                            ORDER BY
                                COALESCE(is_active, true) DESC,
                                created_at ASC NULLS LAST,
                                id ASC
                        )
                    END AS rn
                FROM public.products
                WHERE organization_id IS NOT DISTINCT FROM v_org.organization_id
                  AND deleted_at IS NULL
            )
            SELECT id, sku
            FROM ranked
            WHERE rn > 1
            ORDER BY id
        LOOP
            LOOP
                v_candidate := 'SKU-' || LPAD(v_next_seq::text, 5, '0');
                v_next_seq := v_next_seq + 1;

                EXIT WHEN NOT EXISTS (
                    SELECT 1
                    FROM public.products p2
                    WHERE p2.organization_id IS NOT DISTINCT FROM v_org.organization_id
                      AND p2.deleted_at IS NULL
                      AND p2.sku IS NOT NULL
                      AND UPPER(BTRIM(p2.sku)) = UPPER(v_candidate)
                );
            END LOOP;

            UPDATE public.products
            SET sku = v_candidate
            WHERE id = v_row.id;

            v_reassigned := v_reassigned + 1;
        END LOOP;

        IF v_reassigned > 0 THEN
            RAISE NOTICE '✅ المنشأة %: تم تفريد وتحديث % كود SKU مكرر/فارغ.', COALESCE(v_org.organization_id::text, 'NULL'), v_reassigned;
        END IF;
    END LOOP;
END $$;

-- 3️⃣ فرض عدم تكرار SKU داخل نفس المنشأة مستقبلاً للأصناف غير المحذوفة
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_org_sku_unique
    ON public.products (organization_id, UPPER(BTRIM(sku)))
    WHERE deleted_at IS NULL AND sku IS NOT NULL AND BTRIM(sku) <> '';

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_schema_migrations') THEN
        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2027-01-01_deduplicate_product_skus_and_enforce_unique',
            '2027-01-01_deduplicate_product_skus_and_enforce_unique.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
