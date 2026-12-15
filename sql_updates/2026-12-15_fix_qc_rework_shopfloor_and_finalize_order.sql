-- ==============================================================================
-- TriPro ERP Migration: Fix Quality Control (Pass / Fail / Rework),
-- Shop Floor Step Re-completion, Barcode Scanning & Order Finalization
-- Date: 2026-12-15
-- ==============================================================================

BEGIN;

-- 1. إصلاح دالة تسجيل فحص الجودة (mfg_record_qc_inspection)
--    - التحقق من صلاحية الحالة ووجود المرحلة واكتمالها قبل الفحص
--    - استخدام organization_id من سجل المرحلة/الأمر الفعلي مع حماية عزل المنظمات
--    - في حالة الإصلاح (rework): إعادة المرحلة إلى 'active' وتصفير produced_qty و actual_end_time
--      حتى تعود لأرضية المصنع بكمية متبقية قابلة للتنفيذ دون كسر واجهة الإكمال
CREATE OR REPLACE FUNCTION public.mfg_record_qc_inspection(
    p_progress_id uuid,
    p_status text,
    p_notes text,
    p_defect_type text DEFAULT NULL::text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_progress record;
    v_org_id uuid;
    v_caller_org uuid;
BEGIN
    IF p_status NOT IN ('pass', 'fail', 'rework') THEN
        RAISE EXCEPTION 'حالة فحص الجودة غير صالحة: %', COALESCE(p_status, 'NULL');
    END IF;

    SELECT
        op.id,
        op.status AS step_status,
        op.production_order_id,
        op.organization_id AS progress_org_id,
        po.status AS order_status,
        po.organization_id AS order_org_id
    INTO v_progress
    FROM public.mfg_order_progress op
    JOIN public.mfg_production_orders po ON po.id = op.production_order_id
    WHERE op.id = p_progress_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'سجل المرحلة الإنتاجية غير موجود.';
    END IF;

    v_org_id := COALESCE(v_progress.progress_org_id, v_progress.order_org_id, public.get_my_org());
    v_caller_org := public.get_my_org();

    IF v_caller_org IS NOT NULL AND v_org_id IS DISTINCT FROM v_caller_org THEN
        RAISE EXCEPTION 'غير مصرح بتسجيل فحص جودة لمنشأة أخرى.';
    END IF;

    IF v_progress.order_status IN ('completed', 'cancelled') THEN
        RAISE EXCEPTION 'لا يمكن فحص جودة مرحلة تابعة لأمر إنتاج مكتمل أو ملغي.';
    END IF;

    IF v_progress.step_status <> 'completed' THEN
        RAISE EXCEPTION 'يجب إكمال المرحلة في أرضية المصنع أولاً قبل فحص الجودة.';
    END IF;

    INSERT INTO public.mfg_qc_inspections (
        progress_id,
        inspector_id,
        status,
        notes,
        defect_type,
        organization_id
    )
    VALUES (
        p_progress_id,
        auth.uid(),
        p_status,
        NULLIF(trim(COALESCE(p_notes, '')), ''),
        NULLIF(trim(COALESCE(p_defect_type, '')), ''),
        v_org_id
    );

    IF p_status = 'rework' THEN
        UPDATE public.mfg_order_progress
        SET
            qc_verified = NULL,
            status = 'active',
            produced_qty = 0,
            actual_end_time = NULL
        WHERE id = p_progress_id;

        UPDATE public.mfg_production_orders
        SET status = 'in_progress'
        WHERE id = v_progress.production_order_id
          AND status <> 'in_progress';
    ELSIF p_status = 'pass' THEN
        UPDATE public.mfg_order_progress
        SET qc_verified = true
        WHERE id = p_progress_id;
    ELSE
        -- fail
        UPDATE public.mfg_order_progress
        SET qc_verified = false
        WHERE id = p_progress_id;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.mfg_record_qc_inspection(
    p_notes_client text,
    p_progress_id_client uuid,
    p_status_client text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    PERFORM public.mfg_record_qc_inspection(p_progress_id_client, p_status_client, p_notes_client, NULL);
END;
$$;

GRANT EXECUTE ON FUNCTION public.mfg_record_qc_inspection(uuid, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mfg_record_qc_inspection(text, uuid, text) TO authenticated, service_role;

-- 2. إصلاح دالة إكمال المرحلة (mfg_complete_step)
--    - توليد مرجع فريد لكل قيد مرحلة لمنع اصطدام الفهرس الفريد idx_journal_entries_unique_ref عند الإكمال الجزئي أو إعادة الإصلاح
--    - منع تكرار خصم الخامات عند إعادة الإكمال بعد الإصلاح (خصم المتبقي غير المسجل فقط)
--    - ضمان توازن القيد المحاسبي وعدم إنشاء قيد فارغ إذا لم تتوفر حسابات الطرف الدائن أو كانت التكلفة صفراً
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

    v_wip_acc := public.resolve_mfg_wip_account(v_org_id);
    v_inv_acc := public.resolve_leaf_account(COALESCE(
        (v_mappings->>'INVENTORY_RAW_MATERIALS')::uuid,
        (SELECT id FROM public.accounts WHERE code = '10301' AND organization_id = v_org_id LIMIT 1)
    ));
    v_labor_acc := public.resolve_leaf_account(COALESCE(
        (v_mappings->>'LABOR_COST_ALLOCATED')::uuid,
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
        v_je_ref := 'MFG-STEP-' || substring(p_progress_id::text, 1, 8) || '-' || substring(replace(gen_random_uuid()::text, '-', ''), 1, 6);

        INSERT INTO public.journal_entries (
            transaction_date,
            description,
            reference,
            status,
            organization_id,
            is_posted,
            related_document_id,
            related_document_type
        ) VALUES (
            now()::date,
            'تحميل تكاليف المرحلة: ' || COALESCE((SELECT operation_name FROM public.mfg_routing_steps WHERE id = v_step.step_id), ''),
            v_je_ref,
            'posted',
            v_org_id,
            true,
            p_progress_id,
            'mfg_step'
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
    END IF;

    PERFORM public.recalculate_stock_rpc(v_org_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.mfg_complete_step(uuid, numeric) TO authenticated, service_role;

-- 3. إصلاح دالة مسح الباركود في أرضية المصنع (mfg_process_scan)
--    - دعم البادئات START- و DONE- المطبوعة على ملصق التشغيل إلى جانب UUID المباشر
--    - استخدام الكمية المتبقية الفعلية وعزل المنشأة
CREATE OR REPLACE FUNCTION public.mfg_process_scan(p_barcode text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_clean_code text;
    v_action_prefix text := '';
    v_progress_id uuid;
    v_current_status text;
    v_order_qty numeric;
    v_produced_qty numeric;
    v_remaining_qty numeric;
    v_order_status text;
    v_order_org_id uuid;
    v_caller_org uuid;
BEGIN
    v_clean_code := trim(COALESCE(p_barcode, ''));
    IF v_clean_code = '' THEN
        RETURN jsonb_build_object('success', false, 'message', 'يرجى إدخال أو مسح باركود المرحلة.');
    END IF;

    IF v_clean_code ~* '^(START|DONE)-' THEN
        v_action_prefix := upper(split_part(v_clean_code, '-', 1));
        v_clean_code := substring(v_clean_code from 7);
    END IF;

    v_progress_id := v_clean_code::uuid;

    SELECT
        op.status,
        po.quantity_to_produce,
        COALESCE(op.produced_qty, 0),
        po.status,
        po.organization_id
    INTO
        v_current_status,
        v_order_qty,
        v_produced_qty,
        v_order_status,
        v_order_org_id
    FROM public.mfg_order_progress op
    JOIN public.mfg_production_orders po ON op.production_order_id = po.id
    WHERE op.id = v_progress_id;

    IF v_current_status IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'المرحلة غير موجودة.');
    END IF;

    v_caller_org := public.get_my_org();
    IF v_caller_org IS NOT NULL AND v_order_org_id IS DISTINCT FROM v_caller_org THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح بالوصول إلى هذه المرحلة.');
    END IF;

    IF v_order_status <> 'in_progress' THEN
        RETURN jsonb_build_object('success', false, 'message', 'أمر الإنتاج غير قيد التشغيل حالياً.');
    END IF;

    IF v_current_status = 'pending' THEN
        IF v_action_prefix = 'DONE' THEN
            RETURN jsonb_build_object('success', false, 'message', 'يجب بدء المرحلة أولاً قبل مسح باركود الإنهاء.');
        END IF;

        UPDATE public.mfg_order_progress
        SET status = 'active',
            actual_start_time = now()
        WHERE id = v_progress_id AND status = 'pending';

        IF FOUND THEN
            RETURN jsonb_build_object('success', true, 'action', 'started', 'message', 'تم بدء العمل على المرحلة');
        ELSE
            RETURN jsonb_build_object('success', false, 'message', 'حالة المرحلة تغيرت بالفعل. يرجى تحديث الشاشة.');
        END IF;
    ELSIF v_current_status = 'active' THEN
        IF v_action_prefix = 'START' THEN
            RETURN jsonb_build_object('success', false, 'message', 'المرحلة قيد التشغيل بالفعل.');
        END IF;

        v_remaining_qty := GREATEST(COALESCE(v_order_qty, 0) - COALESCE(v_produced_qty, 0), 0);
        IF v_remaining_qty <= 0 THEN
            v_remaining_qty := COALESCE(v_order_qty, 0);
        END IF;

        IF v_remaining_qty <= 0 THEN
            RETURN jsonb_build_object('success', false, 'message', 'لا توجد كمية صالحة لإكمال هذه المرحلة.');
        END IF;

        PERFORM public.mfg_complete_step(v_progress_id, v_remaining_qty);
        RETURN jsonb_build_object('success', true, 'action', 'completed', 'message', 'تم إكمال المرحلة بنجاح');
    ELSIF v_current_status = 'completed' THEN
        RETURN jsonb_build_object('success', false, 'message', 'المرحلة مكتملة بالفعل.');
    ELSE
        RETURN jsonb_build_object('success', false, 'message', 'حالة المرحلة غير صالحة للعملية.');
    END IF;
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'message', 'خطأ في قراءة الباركود: ' || SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION public.mfg_process_scan(text) TO authenticated, service_role;

-- 4. تحديث رؤية لوحة التحكم الصناعية (v_mfg_dashboard)
--    - منع إتاحة الاعتماد النهائي (can_finalize) إذا وُجدت مراحل غير معتمدة أو مرفوضة جودة
CREATE OR REPLACE VIEW public.v_mfg_dashboard WITH (security_invoker = true) AS
WITH progress_stats AS (
    SELECT
        production_order_id,
        count(*) as total_steps,
        count(*) FILTER (WHERE status = 'completed') as completed_steps,
        count(*) FILTER (WHERE qc_verified = true) as qc_passed_steps,
        count(*) FILTER (WHERE qc_verified = false) as qc_failed_steps,
        SUM(labor_cost_actual) as total_labor_cost
    FROM public.mfg_order_progress
    GROUP BY production_order_id
),
serial_stats AS (
    SELECT
        production_order_id,
        count(*) as total_serials
    FROM public.mfg_batch_serials
    GROUP BY production_order_id
)
SELECT
    po.id as order_id,
    COALESCE(po.order_number, '') as order_number,
    COALESCE(po.batch_number, '') as batch_number,
    COALESCE(p.name, '') as product_name,
    po.quantity_to_produce,
    po.status,
    po.start_date,
    po.end_date,
    po.created_at,
    ps.total_steps,
    (
        po.status = 'in_progress'
        AND COALESCE(ps.total_steps, 0) > 0
        AND ps.completed_steps = ps.total_steps
        AND COALESCE(ps.qc_failed_steps, 0) = 0
        AND ps.qc_passed_steps = ps.total_steps
    ) as can_finalize,
    ps.completed_steps,
    COALESCE(ps.qc_passed_steps, 0) as qc_passed_steps,
    CASE WHEN ps.total_steps > 0 THEN ROUND((ps.completed_steps::numeric / ps.total_steps::numeric) * 100, 2) ELSE 0 END as completion_percentage,
    COALESCE(ps.total_labor_cost, 0) as current_labor_cost,
    po.organization_id,
    pv.variance_amount,
    pv.variance_percentage,
    COALESCE(ss.total_serials, 0) as total_serials_generated,
    p.requires_serial
FROM public.mfg_production_orders po
JOIN public.products p ON po.product_id = p.id
LEFT JOIN progress_stats ps ON po.id = ps.production_order_id
LEFT JOIN public.mfg_production_variances pv ON po.id = pv.production_order_id
LEFT JOIN serial_stats ss ON po.id = ss.production_order_id;

GRANT SELECT ON public.v_mfg_dashboard TO authenticated, service_role;

-- 5. إصلاح دالة الإغلاق النهائي لأمر الإنتاج (mfg_finalize_order)
--    - الحفاظ على حقول تجميد التكلفة (total_cost_snapshot, unit_cost_snapshot)
--    - منع الاعتماد النهائي لوجود مراحل مرفوضة جودة (qc_verified = false)
--    - عند 'rework': إعادة المراحل المرفوضة/المكتملة إلى 'active' مع تصفير produced_qty لتظهر مجدداً في أرضية المصنع
--    - استعادة المحرك المحاسبي الختامي (نقل WIP إلى المخزون التام 10302 أو خسارة الهالك 5121)
--    - استعادة حساب الانحرافات وتوليد السيريالات واحتساب المتوسط المرجح (WAC) بالمزج مع المخزون السابق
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
    v_je_id uuid;
    v_total_cost numeric := 0;
    v_final_cost numeric := 0;
    v_unit_cost numeric := 0;
    v_old_stock numeric := 0;
    v_old_wac numeric := 0;
    v_new_wac numeric := 0;
    v_reopened_count integer := 0;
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
        -- إعادة فتح المراحل المرفوضة أولاً، أو جميع المراحل المكتملة في حال عدم وجود مراحل مرفوضة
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

            v_reopened_count := v_reopened_count + 1;
        END LOOP;

        UPDATE public.mfg_production_orders
        SET status = 'in_progress',
            notes = COALESCE(notes, '') || E'\nإعادة تشغيل جودة: ' || COALESCE(p_qc_notes, '')
        WHERE id = p_order_id;

        IF NOT p_skip_recalc THEN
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

    DELETE FROM public.journal_lines
    WHERE journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE organization_id = v_org_id
          AND (
              (related_document_id = p_order_id AND related_document_type = 'mfg_order')
              OR reference = 'MFG-FIN-' || v_order.order_number
          )
    );
    DELETE FROM public.journal_entries
    WHERE organization_id = v_org_id
      AND (
          (related_document_id = p_order_id AND related_document_type = 'mfg_order')
          OR reference = 'MFG-FIN-' || v_order.order_number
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

        UPDATE public.sales_orders
        SET status = 'ready'
        WHERE order_number = v_order.batch_number AND organization_id = v_org_id;
    ELSE
        UPDATE public.mfg_production_orders
        SET status = 'cancelled',
            total_cost_snapshot = v_final_cost,
            notes = COALESCE(notes, '') || E'\nمرفوض جودة: ' || COALESCE(p_qc_notes, '')
        WHERE id = p_order_id;
    END IF;

    v_fg_acc := public.resolve_leaf_account(COALESCE(
        (v_mappings->>'INVENTORY_FINISHED_GOODS')::uuid,
        (SELECT id FROM public.accounts WHERE code = '10302' AND organization_id = v_org_id LIMIT 1)
    ));
    v_loss_acc := public.resolve_leaf_account(COALESCE(
        (v_mappings->>'WASTAGE_EXPENSE')::uuid,
        (SELECT id FROM public.accounts WHERE code = '5121' AND organization_id = v_org_id LIMIT 1)
    ));
    v_wip_variance_acc := public.resolve_leaf_account(COALESCE(
        (v_mappings->>'WIP_VARIANCE_ACCOUNT')::uuid,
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
            related_document_type
        ) VALUES (
            now()::date,
            (CASE WHEN p_final_status = 'completed' THEN 'إغلاق إنتاج: ' ELSE 'خسارة رفض إنتاج: ' END) || v_order.order_number,
            'MFG-FIN-' || v_order.order_number,
            'posted',
            v_org_id,
            true,
            p_order_id,
            'mfg_order'
        ) RETURNING id INTO v_je_id;

        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (
            v_je_id,
            CASE WHEN p_final_status = 'completed' THEN v_fg_acc ELSE v_loss_acc END,
            v_final_cost,
            0,
            CASE WHEN p_final_status = 'completed'
                THEN 'إثبات المنتج التام المصنع: ' || v_order.order_number
                ELSE 'إثبات خسارة رفض إنتاج: ' || v_order.order_number
            END,
            v_org_id
        );

        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (
            v_je_id,
            v_wip_acc,
            0,
            v_final_cost,
            'إقفال تكاليف الإنتاج تحت التشغيل: ' || v_order.order_number,
            v_org_id
        );
    END IF;

    BEGIN
        PERFORM public.mfg_calculate_production_variance(p_order_id);
        IF p_final_status = 'completed' THEN
            PERFORM public.mfg_generate_batch_serials(p_order_id);
        END IF;
    EXCEPTION WHEN OTHERS THEN
        INSERT INTO public.system_error_logs (error_message, context, function_name, organization_id, user_id)
        VALUES (SQLERRM, jsonb_build_object('order_id', p_order_id, 'step', 'mfg_finalize_sub_functions'), 'mfg_finalize_order', v_org_id, auth.uid());
    END;

    IF NOT p_skip_recalc THEN
        PERFORM public.recalculate_stock_rpc(v_org_id);
    END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.mfg_finalize_order(uuid, text, text, boolean) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
