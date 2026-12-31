-- ==============================================================================
-- TriPro ERP — Harden Year-End Closing (2026) & Safe New Fiscal Year Opening (2027)
-- File: sql_updates/2026-12-31_harden_year_end_closing_and_2027_opening.sql
-- Date: 2026-12-31
-- ==============================================================================
-- الأهداف:
--   1. تحديث fn_check_closed_year للسماح بقيود الإقفال (CLOSE-%) وإجراءات إعادة الفتح
--      الداخلية الآمنة دون تعارض مع درع السنوات المغلقة.
--   2. ترقية close_financial_year(p_year, p_closing_date, p_org_id) لتعمل مع حراس
--      الحصانة المالية (draft -> lines -> posted + app.allow_financial_ledger_mutation)،
--      والتحقق من توازن ميزان السنة قبل الإقفال، وتصفير الإيرادات والمصروفات والتكلفة
--      بدقة 4 خانات عشرية إلى حساب الأرباح المبقاة (32)، ثم قفل فترات السنة المغلقة
--      وفتح فترات وسجل السنة الجديدة (p_year + 1 = 2027) تلقائياً.
--   3. ترقية reopen_financial_year(p_year, p_org_id) لحذف قيد الإقفال بأمان تحت
--      app.allow_financial_ledger_mutation وإعادة فتح فترات السنة وإعادة ضبط الأرصدة.
--   4. التأكد من تهيئة فترات السنة المالية 2027 في accounting_periods و fiscal_years
--      لكل المنظمات النشطة.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. تحديث درع السنوات المغلقة fn_check_closed_year
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_check_closed_year()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_ref        text;
    v_org_id     uuid;
    v_trans_date date;
BEGIN
    IF current_setting('app.allow_financial_ledger_mutation', true) = 'true'
       OR current_setting('app.restore_mode', true) = 'on' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    IF TG_OP = 'DELETE' THEN
        v_ref        := OLD.reference;
        v_org_id     := OLD.organization_id;
        v_trans_date := OLD.transaction_date;
    ELSE
        v_ref        := NEW.reference;
        v_org_id     := NEW.organization_id;
        v_trans_date := NEW.transaction_date;
    END IF;

    IF COALESCE(v_ref, '') LIKE 'CLOSE-%' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    IF v_org_id IS NOT NULL AND v_trans_date IS NOT NULL THEN
        IF EXISTS (
            SELECT 1
            FROM public.company_settings cs
            WHERE cs.organization_id = v_org_id
              AND cs.last_closed_year IS NOT NULL
              AND cs.last_closed_year >= EXTRACT(YEAR FROM v_trans_date)
        ) THEN
            RAISE EXCEPTION '⚠️ خطأ حماية: لا يمكن إضافة أو تعديل أو حذف بيانات في سنة مالية مغلقة مسبقاً (%).',
                EXTRACT(YEAR FROM v_trans_date)::integer;
        END IF;
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. ترقية دالة إقفال السنة المالية (close_financial_year)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.close_financial_year(
    p_year integer,
    p_closing_date date,
    p_org_id uuid DEFAULT public.get_my_org()
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
    v_target_org             uuid;
    v_caller_role            text;
    v_closing_date           date;
    v_je_id                  uuid;
    v_retained_earnings_acc_id uuid;
    v_row                    record;
    v_ref                    text;
    v_entry_count            integer := 0;
    v_line_debit             numeric := 0;
    v_line_credit            numeric := 0;
    v_sum_debit              numeric := 0;
    v_sum_credit             numeric := 0;
    v_net_income             numeric := 0;
    v_trial_diff             numeric := 0;
    v_next_year              integer;
BEGIN
    v_target_org := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
    IF v_target_org IS NULL THEN
        RAISE EXCEPTION 'فشل تحديد المنظمة، يرجى إعادة تسجيل الدخول.';
    END IF;

    IF auth.uid() IS NOT NULL THEN
        v_caller_role := COALESCE(public.get_my_role(), '');
        IF v_caller_role NOT IN ('super_admin', 'admin', 'general_manager', 'financial_manager') THEN
            RAISE EXCEPTION 'YEAR_END_ACCESS_DENIED: هذه الصلاحية للمدير أو المدير المالي فقط.';
        END IF;
    END IF;

    IF p_year IS NULL OR p_year < 2000 OR p_year > 2099 THEN
        RAISE EXCEPTION 'سنة مالية غير صالحة للإقفال: %', p_year;
    END IF;

    v_closing_date := COALESCE(p_closing_date, MAKE_DATE(p_year, 12, 31));
    v_ref          := 'CLOSE-' || p_year;
    v_next_year    := p_year + 1;

    -- 1. التحقق من وجود حساب الأرباح المبقاة (32) كحساب فرعي
    SELECT id INTO v_retained_earnings_acc_id
    FROM public.accounts
    WHERE organization_id = v_target_org
      AND code = '32'
      AND COALESCE(is_group, false) = false
    LIMIT 1;

    IF v_retained_earnings_acc_id IS NULL THEN
        SELECT id INTO v_retained_earnings_acc_id
        FROM public.accounts
        WHERE organization_id = v_target_org
          AND COALESCE(is_group, false) = false
          AND (name ILIKE '%أرباح مبقاة%' OR name ILIKE '%أرباح مرحلة%' OR name ILIKE '%retained earnings%')
        LIMIT 1;
    END IF;

    IF v_retained_earnings_acc_id IS NULL THEN
        RAISE EXCEPTION 'حساب الأرباح المبقاة (32) مفقود أو حساب رئيسي في دليل الحسابات.';
    END IF;

    -- 2. منع تكرار الإقفال
    IF EXISTS (
        SELECT 1
        FROM public.journal_entries
        WHERE reference = v_ref
          AND organization_id = v_target_org
    ) THEN
        RAISE EXCEPTION 'السنة المالية % مغلقة بالفعل لهذه الشركة.', p_year;
    END IF;

    -- 3. التحقق من توازن ميزان المراجعة التراكمي حتى تاريخ الإقفال قبل إصدار قيد الإقفال
    SELECT ABS(COALESCE(SUM(jl.debit - jl.credit), 0))
    INTO v_trial_diff
    FROM public.journal_lines jl
    JOIN public.journal_entries je ON je.id = jl.journal_entry_id
    WHERE je.organization_id = v_target_org
      AND je.status = 'posted'
      AND je.transaction_date <= v_closing_date;

    IF v_trial_diff > 0.05 THEN
        RAISE EXCEPTION 'لا يمكن إقفال السنة % لوجود عدم توازن في ميزان المراجعة بمقدار (%). يرجى مراجعة القيود أولاً.',
            p_year, ROUND(v_trial_diff, 4);
    END IF;

    -- 4. تفعيل نطاق التعديل المالي المعتمد وإنشاء قيد الإقفال كمسودة أولاً
    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    INSERT INTO public.journal_entries (
        transaction_date, description, reference, status,
        organization_id, is_posted, related_document_type, user_id
    ) VALUES (
        v_closing_date,
        'إقفال حسابات النتيجة للسنة المالية ' || p_year,
        v_ref,
        'draft', v_target_org, false, 'year_end_closing', auth.uid()
    ) RETURNING id INTO v_je_id;

    -- 5. حصر وإقفال الحسابات المؤقتة (الإيرادات والمصروفات وتكلفة المبيعات المرحلة فقط)
    FOR v_row IN
        SELECT
            a.id,
            a.name,
            ROUND(SUM(jl.debit - jl.credit), 4) AS balance
        FROM public.accounts a
        JOIN public.journal_lines jl ON a.id = jl.account_id
        JOIN public.journal_entries je ON jl.journal_entry_id = je.id
        WHERE je.organization_id = v_target_org
          AND je.status = 'posted'
          AND je.transaction_date BETWEEN MAKE_DATE(p_year, 1, 1) AND v_closing_date
          AND COALESCE(je.reference, '') NOT LIKE 'CLOSE-%'
          AND (
              LOWER(COALESCE(a.type, '')) IN ('revenue', 'expense', 'cogs')
              OR a.type ILIKE '%revenue%'
              OR a.type ILIKE '%expense%'
              OR a.code LIKE '4%'
              OR a.code LIKE '5%'
          )
        GROUP BY a.id, a.name
        HAVING ABS(ROUND(SUM(jl.debit - jl.credit), 4)) > 0.0001
    LOOP
        v_line_debit  := CASE WHEN v_row.balance < 0 THEN ABS(v_row.balance) ELSE 0 END;
        v_line_credit := CASE WHEN v_row.balance > 0 THEN v_row.balance ELSE 0 END;

        INSERT INTO public.journal_lines (
            journal_entry_id, account_id, debit, credit, description, organization_id
        ) VALUES (
            v_je_id,
            v_row.id,
            v_line_debit,
            v_line_credit,
            'إقفال رصيد حساب ' || v_row.name,
            v_target_org
        );

        v_sum_debit   := v_sum_debit + v_line_debit;
        v_sum_credit  := v_sum_credit + v_line_credit;
        v_entry_count := v_entry_count + 1;
    END LOOP;

    IF v_entry_count = 0 THEN
        DELETE FROM public.journal_entries WHERE id = v_je_id;
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
        RAISE EXCEPTION 'لا توجد حركات مرحلة في سنة % تتطلب الإقفال.', p_year;
    END IF;

    -- 6. ترحيل صافي الربح/الخسارة بدقة إلى حساب الأرباح المبقاة (32) لضمان توازن 0.0000
    v_net_income := ROUND(v_sum_debit - v_sum_credit, 4);

    IF ABS(v_net_income) > 0 THEN
        INSERT INTO public.journal_lines (
            journal_entry_id, account_id, debit, credit, description, organization_id
        ) VALUES (
            v_je_id,
            v_retained_earnings_acc_id,
            CASE WHEN v_net_income < 0 THEN ABS(v_net_income) ELSE 0 END,
            CASE WHEN v_net_income > 0 THEN v_net_income ELSE 0 END,
            'ترحيل صافي نتيجة نشاط سنة ' || p_year,
            v_target_org
        );
    END IF;

    -- 7. ترحيل قيد الإقفال بعد اكتمال كافة الأسطر المتوازنة
    UPDATE public.journal_entries
    SET status    = 'posted',
        is_posted = true
    WHERE id = v_je_id;

    -- 8. تحديث إعدادات الإغلاق وفترات المحاسبة والسنوات المالية
    UPDATE public.company_settings
    SET last_closed_year = p_year,
        last_closed_date = v_closing_date
    WHERE organization_id = v_target_org;

    IF to_regclass('public.accounting_periods') IS NOT NULL THEN
        IF to_regprocedure('public.initialize_fiscal_year_periods(uuid, integer)') IS NOT NULL THEN
            PERFORM public.initialize_fiscal_year_periods(v_target_org, p_year);
            PERFORM public.initialize_fiscal_year_periods(v_target_org, v_next_year);
        END IF;

        UPDATE public.accounting_periods
        SET status     = 'closed',
            closed_at  = COALESCE(closed_at, NOW()),
            closed_by  = COALESCE(closed_by, auth.uid()),
            updated_at = NOW()
        WHERE organization_id = v_target_org
          AND fiscal_year = p_year
          AND status <> 'closed';
    END IF;

    IF to_regclass('public.fiscal_years') IS NOT NULL THEN
        UPDATE public.fiscal_years
        SET is_closed = true,
            is_active = false
        WHERE organization_id = v_target_org
          AND year = p_year;

        IF NOT FOUND THEN
            INSERT INTO public.fiscal_years (
                organization_id, year, name, start_date, end_date, is_closed, is_active
            ) VALUES (
                v_target_org, p_year, 'السنة المالية ' || p_year,
                MAKE_DATE(p_year, 1, 1), MAKE_DATE(p_year, 12, 31), true, false
            );
        END IF;

        UPDATE public.fiscal_years
        SET is_closed = false,
            is_active = true
        WHERE organization_id = v_target_org
          AND year = v_next_year;

        IF NOT FOUND THEN
            INSERT INTO public.fiscal_years (
                organization_id, year, name, start_date, end_date, is_closed, is_active
            ) VALUES (
                v_target_org, v_next_year, 'السنة المالية ' || v_next_year,
                MAKE_DATE(v_next_year, 1, 1), MAKE_DATE(v_next_year, 12, 31), false, true
            );
        END IF;
    END IF;

    IF to_regprocedure('public.recalculate_all_system_balances(uuid)') IS NOT NULL THEN
        BEGIN
            PERFORM set_config('app.internal_balance_recalc', 'true', true);
            PERFORM public.recalculate_all_system_balances(v_target_org);
            PERFORM set_config('app.internal_balance_recalc', 'false', true);
        EXCEPTION WHEN OTHERS THEN
            PERFORM set_config('app.internal_balance_recalc', 'false', true);
        END;
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);

    RETURN '✅ تم بنجاح إقفال السنة ' || p_year || ' وترحيل صافي النتيجة (' || ROUND(v_net_income, 2) || ') لحساب الأرباح المبقاة (32)، وتجهيز السنة المالية ' || v_next_year || '.';
EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.internal_balance_recalc', 'false', true);
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    RAISE;
END;
$$;

GRANT EXECUTE ON FUNCTION public.close_financial_year(integer, date, uuid) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. ترقية دالة إعادة فتح سنة مالية مغلقة (reopen_financial_year)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reopen_financial_year(
    p_year integer,
    p_org_id uuid DEFAULT public.get_my_org()
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
    v_target_org      uuid;
    v_caller_role     text;
    v_last_closed     integer;
    v_prev_closed     integer;
    v_ref             text := 'CLOSE-' || p_year;
BEGIN
    v_target_org := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
    IF v_target_org IS NULL THEN
        RAISE EXCEPTION 'فشل تحديد المنظمة، يرجى إعادة تسجيل الدخول.';
    END IF;

    IF auth.uid() IS NOT NULL THEN
        v_caller_role := COALESCE(public.get_my_role(), '');
        IF v_caller_role NOT IN ('super_admin', 'admin', 'general_manager', 'financial_manager') THEN
            RAISE EXCEPTION 'YEAR_END_ACCESS_DENIED: هذه الصلاحية للمدير أو المدير المالي فقط.';
        END IF;
    END IF;

    SELECT last_closed_year INTO v_last_closed
    FROM public.company_settings
    WHERE organization_id = v_target_org;

    IF v_last_closed IS NULL OR v_last_closed < p_year THEN
        RETURN '⚠️ هذه السنة ليست مغلقة حالياً في إعدادات المنظمة.';
    END IF;

    IF v_last_closed > p_year THEN
        RAISE EXCEPTION '⚠️ خطأ محاسبي: يجب إعادة فتح السنة % أولاً قبل فتح سنة % لضمان تسلسل الأرصدة.', v_last_closed, p_year;
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);
    PERFORM set_config('app.restore_mode', 'on', true);

    UPDATE public.journal_entries
    SET status = 'draft', is_posted = false
    WHERE reference = v_ref
      AND organization_id = v_target_org;

    DELETE FROM public.journal_lines
    WHERE journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE reference = v_ref
          AND organization_id = v_target_org
    );

    DELETE FROM public.journal_entries
    WHERE reference = v_ref
      AND organization_id = v_target_org;

    -- التحقق هل السنة السابقة (p_year - 1) مغلقة فعلياً أم لا
    IF EXISTS (
        SELECT 1 FROM public.journal_entries
        WHERE reference = 'CLOSE-' || (p_year - 1)
          AND organization_id = v_target_org
    ) THEN
        v_prev_closed := p_year - 1;
        UPDATE public.company_settings
        SET last_closed_year = v_prev_closed,
            last_closed_date = MAKE_DATE(v_prev_closed, 12, 31)
        WHERE organization_id = v_target_org;
    ELSE
        UPDATE public.company_settings
        SET last_closed_year = NULL,
            last_closed_date = NULL
        WHERE organization_id = v_target_org;
    END IF;

    IF to_regclass('public.accounting_periods') IS NOT NULL THEN
        UPDATE public.accounting_periods
        SET status      = 'open',
            reopened_at = NOW(),
            reopened_by = auth.uid(),
            updated_at  = NOW()
        WHERE organization_id = v_target_org
          AND fiscal_year = p_year;
    END IF;

    IF to_regclass('public.fiscal_years') IS NOT NULL THEN
        UPDATE public.fiscal_years
        SET is_closed = false,
            is_active = true
        WHERE organization_id = v_target_org
          AND year = p_year;
    END IF;

    IF to_regprocedure('public.recalculate_all_system_balances(uuid)') IS NOT NULL THEN
        BEGIN
            PERFORM set_config('app.internal_balance_recalc', 'true', true);
            PERFORM public.recalculate_all_system_balances(v_target_org);
            PERFORM set_config('app.internal_balance_recalc', 'false', true);
        EXCEPTION WHEN OTHERS THEN
            PERFORM set_config('app.internal_balance_recalc', 'false', true);
        END;
    END IF;

    PERFORM set_config('app.restore_mode', 'off', true);
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);

    RETURN '🔓 تم فتح السنة المالية ' || p_year || ' بنجاح. يمكنك الآن تعديل الحركات، وتذكر إعادة الإقفال فور الانتهاء.';
EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.internal_balance_recalc', 'false', true);
    PERFORM set_config('app.restore_mode', 'off', true);
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    RAISE;
END;
$$;

GRANT EXECUTE ON FUNCTION public.reopen_financial_year(integer, uuid) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. تهيئة سجل وفترات السنة الجديدة 2027 لكل المنظمات النشطة مسبقاً
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_org record;
BEGIN
    FOR v_org IN SELECT id FROM public.organizations LOOP
        IF to_regclass('public.accounting_periods') IS NOT NULL
           AND to_regprocedure('public.initialize_fiscal_year_periods(uuid, integer)') IS NOT NULL THEN
            PERFORM public.initialize_fiscal_year_periods(v_org.id, 2027);
        END IF;

        IF to_regclass('public.fiscal_years') IS NOT NULL THEN
            IF NOT EXISTS (
                SELECT 1 FROM public.fiscal_years
                WHERE organization_id = v_org.id
                  AND year = 2027
            ) THEN
                INSERT INTO public.fiscal_years (
                    organization_id, year, name, start_date, end_date, is_closed, is_active
                ) VALUES (
                    v_org.id, 2027, 'السنة المالية 2027', DATE '2027-01-01', DATE '2027-12-31', false, true
                );
            END IF;
        END IF;
    END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
