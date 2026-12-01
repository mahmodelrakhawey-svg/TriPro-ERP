-- ==============================================================================
-- 🛡️ TriPro ERP — Atomic Journal Entry Update RPC (Transaction-Safe)
-- File: sql_updates/2026-12-01_atomic_update_journal_entry_rpc.sql
-- Date: 2026-12-01
-- ==============================================================================
-- يوفر هذا الترحيل دالة RPC ذرية لتعديل قيد اليومية داخل Transaction واحدة
-- لمنع ضياع القيد القديم عند انقطاع الاتصال أو فشل التحقق، مع فرض:
--   1. التحقق من الجلسة وعزل المنظمة (Multi-Tenancy).
--   2. القفل المتشائم (FOR UPDATE) على رأس القيد.
--   3. فحص توازن المدين والدائن قبل الترحيل (عتبة التسامح 0.005).
--   4. قصر التنفيذ على authenticated و service_role فقط.
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.update_journal_entry_atomic(
    p_entry_id uuid,
    p_org_id uuid,
    p_date date,
    p_reference text,
    p_description text,
    p_status text DEFAULT 'posted',
    p_lines jsonb DEFAULT '[]'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_role text;
    v_caller_org uuid;
    v_existing_org uuid;
    v_line jsonb;
    v_total_debit numeric := 0;
    v_total_credit numeric := 0;
    v_debit numeric;
    v_credit numeric;
    v_acc_id uuid;
    v_cc_id uuid;
    v_line_count integer := 0;
    v_target_status text;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'غير مصرح: يجب تسجيل الدخول لتعديل القيود المحاسبية.';
    END IF;

    SELECT role, organization_id
      INTO v_caller_role, v_caller_org
      FROM public.profiles
     WHERE id = auth.uid();

    IF v_caller_role IS DISTINCT FROM 'super_admin'
       AND (v_caller_org IS NULL OR v_caller_org IS DISTINCT FROM p_org_id) THEN
        RAISE EXCEPTION 'غير مصرح: لا يمكنك تعديل قيود محاسبية تابعة لمنظمة أخرى.';
    END IF;

    IF p_status NOT IN ('draft', 'posted') THEN
        RAISE EXCEPTION 'حالة القيد غير صالحة (%).', p_status;
    END IF;
    v_target_status := p_status;

    -- قفل القيد والتحقق من تبعيته للمنظمة
    SELECT organization_id
      INTO v_existing_org
      FROM public.journal_entries
     WHERE id = p_entry_id
       AND organization_id = p_org_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'لم يتم العثور على قيد اليومية المطلوب داخل هذه المنظمة.';
    END IF;

    -- فحص صحة وتوازن الأسطر
    FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) LOOP
        v_line_count := v_line_count + 1;
        v_debit := COALESCE(NULLIF(v_line->>'debit', '')::numeric, 0);
        v_credit := COALESCE(NULLIF(v_line->>'credit', '')::numeric, 0);

        IF v_debit < 0 OR v_credit < 0 THEN
            RAISE EXCEPTION 'لا يُسمح بقيم سالبة في سطور القيد.';
        END IF;

        v_total_debit := v_total_debit + v_debit;
        v_total_credit := v_total_credit + v_credit;
    END LOOP;

    IF v_line_count < 2 THEN
        RAISE EXCEPTION 'TRIPRO_BALANCE_GUARD: يجب أن يحتوي القيد على سطرين على الأقل.';
    END IF;

    IF ABS(v_total_debit - v_total_credit) > 0.005 THEN
        RAISE EXCEPTION 'TRIPRO_BALANCE_GUARD: القيد غير متوازن (المدين: %, الدائن: %).', v_total_debit, v_total_credit;
    END IF;

    -- فتح قفل التعديل المالي داخل نطاق الـ Transaction الحالية فقط
    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    UPDATE public.journal_entries
       SET status = 'draft',
           is_posted = false
     WHERE id = p_entry_id
       AND organization_id = p_org_id;

    DELETE FROM public.journal_lines
     WHERE journal_entry_id = p_entry_id
       AND organization_id = p_org_id;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
        v_acc_id := NULLIF(COALESCE(v_line->>'account_id', v_line->>'accountId'), '')::uuid;
        v_cc_id := NULLIF(COALESCE(v_line->>'cost_center_id', v_line->>'costCenterId'), '')::uuid;
        v_debit := COALESCE(NULLIF(v_line->>'debit', '')::numeric, 0);
        v_credit := COALESCE(NULLIF(v_line->>'credit', '')::numeric, 0);

        INSERT INTO public.journal_lines (
            journal_entry_id,
            organization_id,
            account_id,
            cost_center_id,
            debit,
            credit,
            description
        ) VALUES (
            p_entry_id,
            p_org_id,
            v_acc_id,
            v_cc_id,
            v_debit,
            v_credit,
            NULLIF(v_line->>'description', '')
        );
    END LOOP;

    UPDATE public.journal_entries
       SET transaction_date = p_date,
           reference = NULLIF(TRIM(p_reference), ''),
           description = p_description,
           status = v_target_status,
           is_posted = (v_target_status = 'posted'),
           updated_by = auth.uid()
     WHERE id = p_entry_id
       AND organization_id = p_org_id;

    BEGIN
        PERFORM public.recalculate_all_system_balances(p_org_id);
    EXCEPTION WHEN OTHERS THEN
        NULL;
    END;

    RETURN p_entry_id;
END;
$$;

REVOKE ALL ON FUNCTION public.update_journal_entry_atomic(uuid, uuid, date, text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_journal_entry_atomic(uuid, uuid, date, text, text, text, jsonb) TO authenticated, service_role;

COMMIT;
