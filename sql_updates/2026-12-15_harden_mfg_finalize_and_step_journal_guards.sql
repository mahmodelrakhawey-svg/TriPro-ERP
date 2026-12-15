-- ==============================================================================
-- TriPro ERP Migration: Harden mfg_finalize_order, mfg_complete_step & Product Trigger
-- Date: 2026-12-15
-- Fixes 400 Bad Request on POST /rest/v1/rpc/mfg_finalize_order caused by:
--   1. Potential legacy 3-arg vs 4-arg function overload ambiguity (PGRST203)
--   2. Missing total_cost_snapshot / unit_cost_snapshot columns if 2026-11-06 was not applied
--   3. Journal immutability & draft-before-posted triggers when deleting/inserting posted entries
--   4. Empty-string ('') UUID casts inside company_settings.account_mappings
-- ==============================================================================

BEGIN;

-- 1. ضمان وجود أعمدة لقطة التكلفة في جدول أوامر الإنتاج
ALTER TABLE public.mfg_production_orders ADD COLUMN IF NOT EXISTS total_cost_snapshot numeric DEFAULT 0;
ALTER TABLE public.mfg_production_orders ADD COLUMN IF NOT EXISTS unit_cost_snapshot numeric DEFAULT 0;

-- 2. إسقاط جميع التوقيعات القديمة لدالة mfg_finalize_order لمنع تضارب الـ Overloads (PGRST203)
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS func_sig
        FROM pg_proc p
        JOIN pg_namespace n ON p.pronamespace = n.oid
        WHERE n.nspname = 'public'
          AND p.proname = 'mfg_finalize_order'
    LOOP
        EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE;', r.func_sig);
    END LOOP;
END $$;

-- 3. تحصين دالة resolve_mfg_wip_account ضد القيم النصية الفارغة في account_mappings
CREATE OR REPLACE FUNCTION public.resolve_mfg_wip_account(p_org_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_mappings jsonb;
    v_wip_raw text;
    v_wip_acc uuid;
    v_wip_code text;
    v_mfg_wip_acc uuid;
BEGIN
    SELECT account_mappings INTO v_mappings FROM public.company_settings WHERE organization_id = p_org_id;
    v_wip_raw := NULLIF(trim(COALESCE(v_mappings->>'INVENTORY_WIP', '')), '');
    IF v_wip_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_wip_acc := v_wip_raw::uuid;
    END IF;

    IF v_wip_acc IS NULL THEN
        SELECT id, code INTO v_wip_acc, v_wip_code FROM public.accounts
        WHERE code = '10303' AND organization_id = p_org_id LIMIT 1;
    END IF;

    IF v_wip_acc IS NULL THEN
        SELECT id, code INTO v_wip_acc, v_wip_code FROM public.accounts
        WHERE code = '103' AND organization_id = p_org_id LIMIT 1;
    END IF;

    IF v_wip_acc IS NULL THEN
        RETURN NULL;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = v_wip_acc AND is_group = true) THEN
        RETURN v_wip_acc;
    END IF;

    SELECT id INTO v_mfg_wip_acc FROM public.accounts
    WHERE parent_id = v_wip_acc
      AND is_group = false
      AND name NOT LIKE 'مشروع:%'
      AND name NOT LIKE 'Project:%'
    ORDER BY code LIMIT 1;

    IF v_mfg_wip_acc IS NULL THEN
        SELECT code INTO v_wip_code FROM public.accounts WHERE id = v_wip_acc;
        INSERT INTO public.accounts (organization_id, name, code, parent_id, type, is_active, is_group)
        VALUES (p_org_id, 'مخزون إنتاج تحت التشغيل - تصنيع', v_wip_code || '-mfg', v_wip_acc, 'asset', true, false)
        RETURNING id INTO v_mfg_wip_acc;
    END IF;

    RETURN v_mfg_wip_acc;
END;
$$;

-- 4. تحصين مشغل حسابات الأصناف ضد القيم النصية الفارغة في account_mappings عند تحديث تكلفة المنتج التام
CREATE OR REPLACE FUNCTION public.fn_ensure_product_accounts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_mappings jsonb;
    v_raw_str text;
    v_fg_str text;
    v_raw_acc uuid;
    v_fg_acc uuid;
    v_requested_type text;
BEGIN
    v_requested_type := UPPER(TRIM(COALESCE(NEW.product_type, NEW.item_type, 'STOCK')));

    SELECT account_mappings INTO v_mappings
    FROM public.company_settings
    WHERE organization_id = NEW.organization_id;

    IF v_mappings IS NOT NULL THEN
        v_raw_str := NULLIF(trim(COALESCE(v_mappings->>'INVENTORY_RAW_MATERIALS', '')), '');
        v_fg_str  := NULLIF(trim(COALESCE(v_mappings->>'INVENTORY_FINISHED_GOODS', '')), '');
        IF v_raw_str ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            v_raw_acc := v_raw_str::uuid;
        END IF;
        IF v_fg_str ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            v_fg_acc := v_fg_str::uuid;
        END IF;
    END IF;

    IF v_requested_type = 'RAW_MATERIAL' OR LOWER(TRIM(COALESCE(NEW.mfg_type, ''))) IN ('raw', 'raw_material') THEN
        NEW.product_type := 'RAW_MATERIAL';
        NEW.item_type := 'STOCK';
        NEW.mfg_type := 'raw';
        IF NEW.inventory_account_id IS NULL AND v_raw_acc IS NOT NULL THEN
            NEW.inventory_account_id := v_raw_acc;
        END IF;

    ELSIF v_requested_type = 'MANUFACTURED' OR LOWER(TRIM(COALESCE(NEW.mfg_type, ''))) IN ('standard', 'finished_goods', 'standard_product') THEN
        NEW.product_type := 'MANUFACTURED';
        NEW.item_type := 'STOCK';
        NEW.mfg_type := 'standard';
        IF NEW.inventory_account_id IS NULL AND v_fg_acc IS NOT NULL THEN
            NEW.inventory_account_id := v_fg_acc;
        END IF;

    ELSIF v_requested_type IN ('INTERMEDIATE_PRODUCT', 'INTERMEDIATE', 'SUBASSEMBLY')
          OR LOWER(TRIM(COALESCE(NEW.mfg_type, ''))) IN ('intermediate', 'intermediate_product', 'subassembly') THEN
        NEW.product_type := 'INTERMEDIATE_PRODUCT';
        NEW.item_type := 'STOCK';
        NEW.mfg_type := 'intermediate';
        IF NEW.inventory_account_id IS NULL AND v_fg_acc IS NOT NULL THEN
            NEW.inventory_account_id := v_fg_acc;
        END IF;

    ELSIF v_requested_type = 'SERVICE' THEN
        NEW.product_type := 'SERVICE';
        NEW.item_type := 'SERVICE';
        NEW.mfg_type := NULL;
        NEW.inventory_account_id := NULL;
        NEW.cogs_account_id := NULL;

    ELSE
        NEW.product_type := 'STOCK';
        NEW.item_type := 'STOCK';
        NEW.mfg_type := NULL;
        IF NEW.inventory_account_id IS NULL AND v_fg_acc IS NOT NULL THEN
            NEW.inventory_account_id := v_fg_acc;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- 5. تحصين mfg_complete_step: إنشاء القيد كمسودة ثم ترحيله بعد السطور + تحويل آمن للـ UUID
CREATE OR REPLACE FUNCTION public.mfg_complete_step(p_progress_id uuid, p_qty numeric)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_step record;
    v_routing_step record;
    v_mat record;
    v_usage_qty numeric;
    v_already_logged_std numeric;
    v_max_std_qty numeric;
    v_net_mat_qty numeric;
    v_scrap_qty numeric := 0;
    v_mat_total_cost numeric := 0;
    v_labor_cost numeric := 0;
    v_je_id uuid;
    v_je_ref text;
    v_mappings jsonb;
    v_raw_map text;
    v_labor_map text;
    v_wip_acc uuid;
    v_inv_acc uuid;
    v_labor_acc uuid;
    v_org_id uuid;
    v_has_mr boolean;
    v_target_qty numeric;
    v_inv_credit numeric := 0;
    v_labor_credit numeric := 0;
    v_wip_debit_amount numeric := 0;
BEGIN
    IF p_qty IS NULL OR p_qty <= 0 THEN
        RAISE EXCEPTION 'الكمية المنجزة يجب أن تكون أكبر من صفر.';
    END IF;

    SELECT * INTO v_step FROM public.mfg_order_progress WHERE id = p_progress_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'سجل تقدم المرحلة غير موجود.';
    END IF;

    IF v_step.status = 'completed' THEN
        RETURN;
    END IF;

    IF v_step.status <> 'active' THEN
        RAISE EXCEPTION 'يجب بدء المرحلة أولاً قبل إكمالها.';
    END IF;

    v_org_id := v_step.organization_id;

    SELECT quantity_to_produce INTO v_target_qty
    FROM public.mfg_production_orders
    WHERE id = v_step.production_order_id;

    SELECT EXISTS (
        SELECT 1 FROM public.mfg_material_requests
        WHERE production_order_id = v_step.production_order_id
          AND status = 'issued'
          AND id IN (
              SELECT material_request_id
              FROM public.mfg_material_request_items
              WHERE raw_material_id IN (
                  SELECT raw_material_id FROM public.mfg_step_materials WHERE step_id = v_step.step_id
              )
          )
    ) INTO v_has_mr;

    SELECT rs.standard_time_minutes, wc.hourly_rate
    INTO v_routing_step
    FROM public.mfg_routing_steps rs
    LEFT JOIN public.mfg_work_centers wc ON rs.work_center_id = wc.id
    WHERE rs.id = v_step.step_id;

    v_labor_cost := ROUND(
        (COALESCE(v_routing_step.standard_time_minutes, 0) / 60.0) * p_qty * COALESCE(v_routing_step.hourly_rate, 0),
        4
    );

    UPDATE public.mfg_order_progress SET
        status = CASE WHEN (COALESCE(produced_qty, 0) + p_qty) >= COALESCE(v_target_qty, 0) THEN 'completed' ELSE 'active' END,
        actual_end_time = CASE WHEN (COALESCE(produced_qty, 0) + p_qty) >= COALESCE(v_target_qty, 0) THEN now() ELSE actual_end_time END,
        produced_qty = COALESCE(produced_qty, 0) + p_qty,
        labor_cost_actual = COALESCE(labor_cost_actual, 0) + v_labor_cost,
        qc_verified = NULL
    WHERE id = p_progress_id AND status = 'active';

    FOR v_mat IN
        SELECT raw_material_id, quantity_required, uom_id
        FROM public.mfg_step_materials
        WHERE step_id = v_step.step_id
    LOOP
        v_usage_qty := v_mat.quantity_required * p_qty;
        v_max_std_qty := v_mat.quantity_required * COALESCE(v_target_qty, p_qty);

        SELECT COALESCE(SUM(standard_quantity), 0)
        INTO v_already_logged_std
        FROM public.mfg_actual_material_usage
        WHERE order_progress_id = p_progress_id
          AND raw_material_id = v_mat.raw_material_id;

        v_net_mat_qty := LEAST(v_usage_qty, GREATEST(0, v_max_std_qty - v_already_logged_std));

        IF v_net_mat_qty > 0 THEN
            SELECT COALESCE(SUM(quantity), 0)
            INTO v_scrap_qty
            FROM public.mfg_scrap_logs
            WHERE order_progress_id = p_progress_id
              AND product_id = v_mat.raw_material_id
              AND created_at > COALESCE(
                  (SELECT MAX(created_at) FROM public.mfg_actual_material_usage
                   WHERE order_progress_id = p_progress_id AND raw_material_id = v_mat.raw_material_id),
                  '1970-01-01'::timestamptz
              );

            v_mat_total_cost := v_mat_total_cost + (
                public.uom_convert(v_net_mat_qty, v_mat.uom_id, (SELECT base_uom_id FROM public.products WHERE id = v_mat.raw_material_id)) *
                COALESCE(
                    (SELECT NULLIF(weighted_average_cost, 0) FROM public.products WHERE id = v_mat.raw_material_id),
                    (SELECT NULLIF(cost, 0) FROM public.products WHERE id = v_mat.raw_material_id),
                    (SELECT purchase_price FROM public.products WHERE id = v_mat.raw_material_id),
                    0
                )
            );

            INSERT INTO public.mfg_actual_material_usage (
                order_progress_id,
                raw_material_id,
                standard_quantity,
                actual_quantity,
                uom_id,
                organization_id
            )
            VALUES (
                p_progress_id,
                v_mat.raw_material_id,
                v_net_mat_qty,
                v_net_mat_qty + v_scrap_qty,
                v_mat.uom_id,
                v_org_id
            );
        END IF;
    END LOOP;

    SELECT account_mappings INTO v_mappings
    FROM public.company_settings
    WHERE organization_id = v_org_id;

    v_raw_map   := NULLIF(trim(COALESCE(v_mappings->>'INVENTORY_RAW_MATERIALS', '')), '');
    v_labor_map := NULLIF(trim(COALESCE(v_mappings->>'LABOR_COST_ALLOCATED', '')), '');

    v_wip_acc := public.resolve_mfg_wip_account(v_org_id);
    v_inv_acc := public.resolve_leaf_account(COALESCE(
        CASE WHEN v_raw_map ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_raw_map::uuid ELSE NULL END,
        (SELECT id FROM public.accounts WHERE code = '10301' AND organization_id = v_org_id LIMIT 1)
    ));
    v_labor_acc := public.resolve_leaf_account(COALESCE(
        CASE WHEN v_labor_map ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_labor_map::uuid ELSE NULL END,
        (SELECT id FROM public.accounts WHERE code = '513' AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE code = '511' AND organization_id = v_org_id LIMIT 1)
    ));

    IF NOT v_has_mr AND v_mat_total_cost > 0 AND v_inv_acc IS NOT NULL THEN
        v_inv_credit := ROUND(v_mat_total_cost, 4);
    END IF;

    IF v_labor_cost > 0 AND v_labor_acc IS NOT NULL THEN
        v_labor_credit := ROUND(v_labor_cost, 4);
    END IF;

    v_wip_debit_amount := v_inv_credit + v_labor_credit;

    IF v_wip_acc IS NOT NULL AND v_wip_debit_amount > 0 THEN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);
        v_je_ref := 'MFG-STEP-' || substring(p_progress_id::text, 1, 8) || '-' || substring(replace(gen_random_uuid()::text, '-', ''), 1, 6);

        INSERT INTO public.journal_entries (
            transaction_date,
            description,
            reference,
            status,
            organization_id,
            is_posted,
            related_document_id,
            related_document_type,
            user_id,
            created_by
        ) VALUES (
            now()::date,
            'تحميل تكاليف المرحلة: ' || COALESCE((SELECT operation_name FROM public.mfg_routing_steps WHERE id = v_step.step_id), ''),
            v_je_ref,
            'draft',
            v_org_id,
            false,
            p_progress_id,
            'mfg_step',
            auth.uid(),
            auth.uid()
        ) RETURNING id INTO v_je_id;

        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_wip_acc, v_wip_debit_amount, 0, 'تكلفة قيمة مضافة للمرحلة', v_org_id);

        IF v_inv_credit > 0 THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_inv_acc, 0, v_inv_credit, 'صرف مواد خام للمرحلة الإنتاجية', v_org_id);
        END IF;

        IF v_labor_credit > 0 THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_labor_acc, 0, v_labor_credit, 'تحميل تكلفة عمالة المرحلة الإنتاجية', v_org_id);
        END IF;

        UPDATE public.journal_entries
        SET status = 'posted', is_posted = true
        WHERE id = v_je_id;

        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    END IF;

    PERFORM public.recalculate_stock_rpc(v_org_id);
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

GRANT EXECUTE ON FUNCTION public.mfg_complete_step(uuid, numeric) TO authenticated, service_role;

-- 6. تحصين mfg_finalize_order بالكامل ضد حراس القيود المحاسبية وتكرار المراجع و"" UUID
CREATE OR REPLACE FUNCTION public.mfg_finalize_order(
    p_order_id uuid,
    p_final_status text DEFAULT 'completed',
    p_qc_notes text DEFAULT NULL,
    p_skip_recalc boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_order record;
    v_accumulated_wip numeric := 0;
    v_wip_acc uuid;
    v_fg_acc uuid;
    v_loss_acc uuid;
    v_wip_variance_acc uuid;
    v_org_id uuid;
    v_mappings jsonb;
    v_fg_map text;
    v_loss_map text;
    v_var_map text;
    v_je_id uuid;
    v_je_ref text;
    v_total_cost numeric := 0;
    v_final_cost numeric := 0;
    v_unit_cost numeric := 0;
    v_old_stock numeric := 0;
    v_old_wac numeric := 0;
    v_new_wac numeric := 0;
    v_target_prog record;
BEGIN
    IF p_final_status NOT IN ('completed', 'rework', 'rejected', 'cancelled') THEN
        RAISE EXCEPTION 'حالة الإغلاق غير صالحة: %', COALESCE(p_final_status, 'NULL');
    END IF;

    SELECT * INTO v_order FROM public.mfg_production_orders WHERE id = p_order_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'أمر الإنتاج غير موجود'; END IF;
    IF v_order.status = 'completed' THEN RETURN; END IF;

    v_org_id := v_order.organization_id;

    IF p_final_status = 'rework' THEN
        FOR v_target_prog IN
            SELECT id
            FROM public.mfg_order_progress
            WHERE production_order_id = p_order_id
              AND (
                  qc_verified = false
                  OR (
                      NOT EXISTS (
                          SELECT 1 FROM public.mfg_order_progress
                          WHERE production_order_id = p_order_id AND qc_verified = false
                      )
                      AND status = 'completed'
                  )
              )
        LOOP
            INSERT INTO public.mfg_qc_inspections (progress_id, inspector_id, status, notes, organization_id)
            VALUES (v_target_prog.id, auth.uid(), 'rework', COALESCE(NULLIF(trim(COALESCE(p_qc_notes, '')), ''), 'إعادة تشغيل من لوحة الإنتاج'), v_org_id);

            UPDATE public.mfg_order_progress
            SET status = 'active',
                qc_verified = NULL,
                produced_qty = 0,
                actual_end_time = NULL
            WHERE id = v_target_prog.id;
        END LOOP;

        UPDATE public.mfg_production_orders
        SET status = 'in_progress',
            notes = COALESCE(notes, '') || E'\nإعادة تشغيل جودة: ' || COALESCE(p_qc_notes, '')
        WHERE id = p_order_id;

        IF NOT COALESCE(p_skip_recalc, false) THEN
            PERFORM public.recalculate_stock_rpc(v_org_id);
        END IF;
        RETURN;
    END IF;

    IF p_final_status = 'completed' AND EXISTS (
        SELECT 1 FROM public.mfg_order_progress
        WHERE production_order_id = p_order_id AND qc_verified = false
    ) THEN
        RAISE EXCEPTION 'لا يمكن اعتماد أمر الإنتاج نهائياً لوجود مراحل مرفوضة في مراقبة الجودة. يرجى إرسالها للإصلاح أو إغلاق الأمر كهالك.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.mfg_order_progress WHERE production_order_id = p_order_id AND status = 'completed')
       AND NOT EXISTS (SELECT 1 FROM public.mfg_material_requests WHERE production_order_id = p_order_id AND status = 'issued') THEN
        RAISE EXCEPTION 'لا يمكن إغلاق أمر إنتاج لم يتم البدء فيه أو صرف مواد له. يرجى إكمال مراحل العمل أو صرف المواد أولاً.';
    END IF;

    IF v_order.warehouse_id IS NULL THEN
        v_order.warehouse_id := (
            SELECT id FROM public.warehouses
            WHERE organization_id = v_org_id AND deleted_at IS NULL
            ORDER BY created_at ASC LIMIT 1
        );
        UPDATE public.mfg_production_orders SET warehouse_id = v_order.warehouse_id WHERE id = p_order_id;
    END IF;

    SELECT account_mappings INTO v_mappings FROM public.company_settings WHERE organization_id = v_org_id;
    v_wip_acc := public.resolve_mfg_wip_account(v_org_id);

    SELECT COALESCE(SUM(jl.debit - jl.credit), 0) INTO v_accumulated_wip
    FROM public.journal_lines jl
    JOIN public.journal_entries je ON jl.journal_entry_id = je.id
    WHERE (
        (je.related_document_id = p_order_id AND je.related_document_type IN ('mfg_order', 'mfg_byproduct'))
        OR (je.related_document_type = 'mfg_step' AND je.related_document_id IN (SELECT id FROM public.mfg_order_progress WHERE production_order_id = p_order_id))
        OR (je.related_document_type = 'mfg_material_request' AND je.related_document_id IN (SELECT id FROM public.mfg_material_requests WHERE production_order_id = p_order_id))
        OR (je.related_document_type = 'mfg_scrap' AND je.related_document_id IN (SELECT id FROM public.mfg_order_progress WHERE production_order_id = p_order_id))
    ) AND jl.account_id = v_wip_acc;

    v_je_ref := 'MFG-FIN-' || COALESCE(NULLIF(trim(COALESCE(v_order.order_number, '')), ''), substring(p_order_id::text, 1, 8));

    -- تفعيل نطاق التعديل المالي المعتمد لتنظيف أي قيد إغلاق سابق لنفس الأمر ثم إنشاء القيد كمسودة أولاً
    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    UPDATE public.journal_entries
    SET status = 'draft', is_posted = false
    WHERE organization_id = v_org_id
      AND (
          (related_document_id = p_order_id AND related_document_type = 'mfg_order')
          OR reference = v_je_ref
      );

    DELETE FROM public.journal_lines
    WHERE journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE organization_id = v_org_id
          AND (
              (related_document_id = p_order_id AND related_document_type = 'mfg_order')
              OR reference = v_je_ref
          )
    );

    DELETE FROM public.journal_entries
    WHERE organization_id = v_org_id
      AND (
          (related_document_id = p_order_id AND related_document_type = 'mfg_order')
          OR reference = v_je_ref
      );

    SELECT COALESCE(SUM(COALESCE(labor_cost_actual, 0)), 0) INTO v_total_cost
    FROM public.mfg_order_progress WHERE production_order_id = p_order_id;

    v_total_cost := v_total_cost + COALESCE((
        SELECT SUM((rs.standard_time_minutes / 60.0) * op.produced_qty * wc.overhead_rate)
        FROM public.mfg_order_progress op
        JOIN public.mfg_routing_steps rs ON op.step_id = rs.id
        JOIN public.mfg_work_centers wc ON rs.work_center_id = wc.id
        WHERE op.production_order_id = p_order_id
    ), 0);

    v_total_cost := v_total_cost + COALESCE((
        SELECT SUM(
            public.uom_convert(amu.actual_quantity, amu.uom_id, p.base_uom_id) *
            COALESCE(NULLIF(p.weighted_average_cost, 0), NULLIF(p.cost, 0), p.purchase_price, 0)
        )
        FROM public.mfg_actual_material_usage amu
        JOIN public.products p ON amu.raw_material_id = p.id
        JOIN public.mfg_order_progress op ON amu.order_progress_id = op.id
        WHERE op.production_order_id = p_order_id
    ), 0);

    v_total_cost := v_total_cost + COALESCE((
        SELECT SUM(
            mri.quantity_issued *
            COALESCE(NULLIF(p.weighted_average_cost, 0), NULLIF(p.cost, 0), p.purchase_price, 0)
        )
        FROM public.mfg_material_request_items mri
        JOIN public.mfg_material_requests mr ON mri.material_request_id = mr.id
        JOIN public.products p ON mri.raw_material_id = p.id
        WHERE mr.production_order_id = p_order_id
          AND mr.status = 'issued'
          AND NOT EXISTS (
              SELECT 1 FROM public.mfg_order_progress op2
              JOIN public.mfg_actual_material_usage amu2 ON op2.id = amu2.order_progress_id
              WHERE op2.production_order_id = p_order_id AND amu2.raw_material_id = mri.raw_material_id
          )
    ), 0);

    v_final_cost := ROUND(COALESCE(NULLIF(v_accumulated_wip, 0), v_total_cost), 4);

    IF p_final_status = 'completed' THEN
        IF v_order.quantity_to_produce > 0 THEN
            v_unit_cost := ROUND(v_final_cost / v_order.quantity_to_produce, 4);

            SELECT stock, weighted_average_cost INTO v_old_stock, v_old_wac
            FROM public.products
            WHERE id = v_order.product_id AND organization_id = v_org_id;

            v_old_stock := GREATEST(COALESCE(v_old_stock, 0), 0);
            IF (v_old_stock + v_order.quantity_to_produce) > 0 THEN
                v_new_wac := ROUND(
                    ((v_old_stock * COALESCE(v_old_wac, 0)) + v_final_cost) / (v_old_stock + v_order.quantity_to_produce),
                    4
                );
                UPDATE public.products
                SET weighted_average_cost = v_new_wac,
                    cost = v_new_wac,
                    purchase_price = CASE WHEN mfg_type = 'standard' THEN v_new_wac ELSE purchase_price END
                WHERE id = v_order.product_id AND organization_id = v_org_id;
            END IF;
        END IF;

        UPDATE public.mfg_production_orders
        SET status = 'completed',
            end_date = now()::date,
            total_cost_snapshot = v_final_cost,
            unit_cost_snapshot = v_unit_cost,
            notes = COALESCE(notes, '') || E'\nاعتماد جودة نهائي: ' || COALESCE(p_qc_notes, '')
        WHERE id = p_order_id;

        IF NULLIF(trim(COALESCE(v_order.batch_number, '')), '') IS NOT NULL THEN
            UPDATE public.sales_orders
            SET status = 'ready'
            WHERE order_number = v_order.batch_number AND organization_id = v_org_id;
        END IF;
    ELSE
        UPDATE public.mfg_production_orders
        SET status = 'cancelled',
            total_cost_snapshot = v_final_cost,
            notes = COALESCE(notes, '') || E'\nمرفوض جودة: ' || COALESCE(p_qc_notes, '')
        WHERE id = p_order_id;
    END IF;

    v_fg_map   := NULLIF(trim(COALESCE(v_mappings->>'INVENTORY_FINISHED_GOODS', '')), '');
    v_loss_map := NULLIF(trim(COALESCE(v_mappings->>'WASTAGE_EXPENSE', '')), '');
    v_var_map  := NULLIF(trim(COALESCE(v_mappings->>'WIP_VARIANCE_ACCOUNT', '')), '');

    v_fg_acc := public.resolve_leaf_account(COALESCE(
        CASE WHEN v_fg_map ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_fg_map::uuid ELSE NULL END,
        (SELECT id FROM public.accounts WHERE code = '10302' AND organization_id = v_org_id LIMIT 1)
    ));
    v_loss_acc := public.resolve_leaf_account(COALESCE(
        CASE WHEN v_loss_map ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_loss_map::uuid ELSE NULL END,
        (SELECT id FROM public.accounts WHERE code = '5121' AND organization_id = v_org_id LIMIT 1)
    ));
    v_wip_variance_acc := public.resolve_leaf_account(COALESCE(
        CASE WHEN v_var_map ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_var_map::uuid ELSE NULL END,
        (SELECT id FROM public.accounts WHERE code = '511' AND organization_id = v_org_id LIMIT 1)
    ));

    IF v_final_cost > 0 AND v_wip_acc IS NOT NULL
       AND ((p_final_status = 'completed' AND v_fg_acc IS NOT NULL)
            OR (p_final_status <> 'completed' AND v_loss_acc IS NOT NULL)) THEN
        INSERT INTO public.journal_entries (
            transaction_date,
            description,
            reference,
            status,
            organization_id,
            is_posted,
            related_document_id,
            related_document_type,
            user_id,
            created_by
        ) VALUES (
            now()::date,
            (CASE WHEN p_final_status = 'completed' THEN 'إغلاق إنتاج: ' ELSE 'خسارة رفض إنتاج: ' END) || COALESCE(v_order.order_number, ''),
            v_je_ref,
            'draft',
            v_org_id,
            false,
            p_order_id,
            'mfg_order',
            auth.uid(),
            auth.uid()
        ) RETURNING id INTO v_je_id;

        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (
            v_je_id,
            CASE WHEN p_final_status = 'completed' THEN v_fg_acc ELSE v_loss_acc END,
            v_final_cost,
            0,
            CASE WHEN p_final_status = 'completed'
                THEN 'إثبات المنتج التام المصنع: ' || COALESCE(v_order.order_number, '')
                ELSE 'إثبات خسارة رفض إنتاج: ' || COALESCE(v_order.order_number, '')
            END,
            v_org_id
        );

        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (
            v_je_id,
            v_wip_acc,
            0,
            v_final_cost,
            'إقفال تكاليف الإنتاج تحت التشغيل: ' || COALESCE(v_order.order_number, ''),
            v_org_id
        );

        UPDATE public.journal_entries
        SET status = 'posted', is_posted = true
        WHERE id = v_je_id;
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);

    BEGIN
        PERFORM public.mfg_calculate_production_variance(p_order_id);
        IF p_final_status = 'completed' THEN
            PERFORM public.mfg_generate_batch_serials(p_order_id);
        END IF;
    EXCEPTION WHEN OTHERS THEN
        INSERT INTO public.system_error_logs (error_message, context, function_name, organization_id, user_id)
        VALUES (SQLERRM, jsonb_build_object('order_id', p_order_id, 'step', 'mfg_finalize_sub_functions'), 'mfg_finalize_order', v_org_id, auth.uid());
    END;

    IF NOT COALESCE(p_skip_recalc, false) THEN
        PERFORM public.recalculate_stock_rpc(v_org_id);
    END IF;
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

GRANT EXECUTE ON FUNCTION public.mfg_finalize_order(uuid, text, text, boolean) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
