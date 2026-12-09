-- ==============================================================================
-- تاريخ التحديث: 2026-12-09
-- الميزة / التعديل: دعم شجرة التصنيفات متعددة المستويات (التصنيفات الرئيسية والفرعية)
-- الوصف:
--   1. إضافة عمود parent_id إلى جدولي item_categories و menu_categories لدعم مستويات غير محدودة.
--   2. منع الربط الذاتي أو الحلقات الدائرية في شجرة التصنيفات.
--   3. استبدال قيد التكرار المسطح (organization_id, name) بفهرس فريد على مستوى نفس الأب
--      (organization_id, COALESCE(parent_id, nil_uuid), name) للسماح بتكرار أسماء فرعية تحت آباء مختلفين.
--   4. تحديث دوال المزامنة الثنائية بين item_categories و menu_categories لتشمل parent_id.
-- ==============================================================================

BEGIN;

-- 1. إضافة عمود التصنيف الأب (parent_id) إلى item_categories و menu_categories
ALTER TABLE public.item_categories
    ADD COLUMN IF NOT EXISTS parent_id UUID REFERENCES public.item_categories(id) ON DELETE SET NULL;

ALTER TABLE public.menu_categories
    ADD COLUMN IF NOT EXISTS parent_id UUID REFERENCES public.menu_categories(id) ON DELETE SET NULL;

-- 2. منع تعيين التصنيف كأب لنفسه مباشرة
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_item_categories_no_self_parent'
          AND conrelid = 'public.item_categories'::regclass
    ) THEN
        ALTER TABLE public.item_categories
            ADD CONSTRAINT chk_item_categories_no_self_parent CHECK (parent_id IS DISTINCT FROM id);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_menu_categories_no_self_parent'
          AND conrelid = 'public.menu_categories'::regclass
    ) THEN
        ALTER TABLE public.menu_categories
            ADD CONSTRAINT chk_menu_categories_no_self_parent CHECK (parent_id IS DISTINCT FROM id);
    END IF;
END $$;

-- 3. فهارس الأداء للبحث والاستعلام عن التصنيفات الفرعية
CREATE INDEX IF NOT EXISTS idx_item_categories_parent_id
    ON public.item_categories (organization_id, parent_id);

CREATE INDEX IF NOT EXISTS idx_menu_categories_parent_id
    ON public.menu_categories (organization_id, parent_id);

-- 4. تحديث قيد الفرادة ليصبح على مستوى نفس المنشأة ونفس التصنيف الأب
--    (مثال: السماح بوجود "هاف" تحت "تورت مقاس 18" وتحت "تورت مقاس 24")
DO $$
DECLARE
    v_con_name text;
BEGIN
    FOR v_con_name IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'public.item_categories'::regclass
          AND c.contype = 'u'
          AND (
              SELECT array_agg(a.attname::text ORDER BY a.attname::text)
              FROM unnest(c.conkey) AS k(attnum)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
          ) = ARRAY['name', 'organization_id']
    LOOP
        EXECUTE format('ALTER TABLE public.item_categories DROP CONSTRAINT IF EXISTS %I', v_con_name);
    END LOOP;
END $$;

ALTER TABLE public.item_categories DROP CONSTRAINT IF EXISTS item_categories_name_org_unique;
ALTER TABLE public.item_categories DROP CONSTRAINT IF EXISTS item_categories_organization_id_name_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_item_categories_org_parent_name_unique
    ON public.item_categories (
        organization_id,
        COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
        name
    );

-- 5. دالة ومشغل لمنع الحلقات الدائرية متعددة المستويات (A -> B -> C -> A) وضمان وحدة المنشأة
CREATE OR REPLACE FUNCTION public.fn_prevent_item_category_cycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_parent_org uuid;
    v_has_cycle boolean := false;
BEGIN
    IF NEW.parent_id IS NULL THEN
        RETURN NEW;
    END IF;

    IF NEW.parent_id = NEW.id THEN
        RAISE EXCEPTION 'لا يمكن أن يكون التصنيف أباً لنفسه';
    END IF;

    SELECT organization_id INTO v_parent_org
    FROM public.item_categories
    WHERE id = NEW.parent_id;

    IF v_parent_org IS NOT NULL AND NEW.organization_id IS NOT NULL AND v_parent_org IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'لا يمكن ربط تصنيف فرعي بتصنيف أب من منشأة أخرى';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        WITH RECURSIVE ancestors AS (
            SELECT id, parent_id
            FROM public.item_categories
            WHERE id = NEW.parent_id
            UNION ALL
            SELECT c.id, c.parent_id
            FROM public.item_categories c
            INNER JOIN ancestors a ON c.id = a.parent_id
            WHERE a.parent_id IS NOT NULL
        )
        SELECT EXISTS (SELECT 1 FROM ancestors WHERE id = NEW.id) INTO v_has_cycle;

        IF v_has_cycle THEN
            RAISE EXCEPTION 'تم اكتشاف حلقة دائرية في شجرة التصنيفات';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_item_category_cycle ON public.item_categories;
CREATE TRIGGER trg_prevent_item_category_cycle
    BEFORE INSERT OR UPDATE OF parent_id, organization_id
    ON public.item_categories
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_prevent_item_category_cycle();

-- 6. مزامنة بيانات parent_id الحالية وتحديث دوال المزامنة الثنائية بين item_categories و menu_categories
INSERT INTO public.menu_categories (id, name, organization_id, display_order)
SELECT id, name, organization_id, display_order
FROM public.item_categories
ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    display_order = EXCLUDED.display_order;

UPDATE public.menu_categories mc
SET parent_id = ic.parent_id
FROM public.item_categories ic
WHERE mc.id = ic.id
  AND mc.parent_id IS DISTINCT FROM ic.parent_id;

CREATE OR REPLACE FUNCTION public.fn_sync_item_to_menu_category()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_parent_id uuid;
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    v_parent_id := CASE
        WHEN NEW.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.menu_categories WHERE id = NEW.parent_id)
            THEN NEW.parent_id
        ELSE NULL
    END;

    INSERT INTO public.menu_categories (id, name, organization_id, display_order, parent_id)
    VALUES (NEW.id, NEW.name, NEW.organization_id, NEW.display_order, v_parent_id)
    ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        display_order = EXCLUDED.display_order,
        parent_id = EXCLUDED.parent_id
    WHERE (
        public.menu_categories.name IS DISTINCT FROM EXCLUDED.name OR
        public.menu_categories.display_order IS DISTINCT FROM EXCLUDED.display_order OR
        public.menu_categories.parent_id IS DISTINCT FROM EXCLUDED.parent_id
    );

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_sync_menu_to_item_category()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_parent_id uuid;
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    v_parent_id := CASE
        WHEN NEW.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.item_categories WHERE id = NEW.parent_id)
            THEN NEW.parent_id
        ELSE NULL
    END;

    INSERT INTO public.item_categories (id, name, organization_id, display_order, parent_id)
    VALUES (NEW.id, NEW.name, NEW.organization_id, NEW.display_order, v_parent_id)
    ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        display_order = EXCLUDED.display_order,
        parent_id = EXCLUDED.parent_id
    WHERE (
        public.item_categories.name IS DISTINCT FROM EXCLUDED.name OR
        public.item_categories.display_order IS DISTINCT FROM EXCLUDED.display_order OR
        public.item_categories.parent_id IS DISTINCT FROM EXCLUDED.parent_id
    );

    RETURN NEW;
END;
$$;

COMMIT;
