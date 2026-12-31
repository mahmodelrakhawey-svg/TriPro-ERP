-- ==============================================================================
-- TriPro ERP — Route Factory Direct Labor Payroll to 513 & Harden Payroll RPCs
-- File: sql_updates/2026-12-31_route_factory_payroll_to_513_and_harden_payroll_rpcs.sql
-- Date: 2026-12-31
-- ==============================================================================
-- الأهداف:
--   1. توجيه الرواتب الأساسية لعمال الإنتاج (قسم المصنع/الإنتاج) في run_payroll_accrual_rpc
--      مباشرةً إلى حساب أجور عمال الإنتاج المباشرة (513 / LABOR_COST_ALLOCATED)،
--      بينما تستمر رواتب الإدارة والفروع على حساب الرواتب والأجور (531 / SALARIES_EXPENSE)،
--      مع الحفاظ الكامل على نفس أسماء الأعمدة والأنواع وتوقيع الدوال وتوازن القيد 100%.
--   2. منع تعارض حساب 513 مع خصومات المشتريات (PURCHASE_DISCOUNT): ربط الخصم المكتسب
--      على المشتريات بحساب 5102 في company_settings.account_mappings للمنشآت التي
--      تستخدم 513 كأجور عمال الإنتاج المباشرة.
--   3. تحصين run_payroll_accrual_rpc و pay_accrued_payroll_rpc ضد أخطاء تحويل UUID الفارغ،
--      وضمان عزل المنظمة، وتمرير القيود بنمط (draft -> lines -> posted) مع الحصانة المالية.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. فصل حساب 513 (أجور عمال الإنتاج المباشرة) عن الخصم المكتسب على المشتريات (5102)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_org               record;
    v_acc_513_id        uuid;
    v_acc_513_name      text;
    v_acc_51_id         uuid;
    v_acc_51_type       text;
    v_disc_acc_id       uuid;
    v_mappings          jsonb;
    v_cur_purchase_disc text;
    v_cur_labor_map     text;
BEGIN
    FOR v_org IN
        SELECT cs.id AS settings_id, cs.organization_id, COALESCE(cs.account_mappings, '{}'::jsonb) AS account_mappings
        FROM public.company_settings cs
    LOOP
        SELECT a.id, a.name
        INTO v_acc_513_id, v_acc_513_name
        FROM public.accounts a
        WHERE a.organization_id = v_org.organization_id
          AND a.code = '513'
          AND COALESCE(a.is_group, false) = false
        LIMIT 1;

        IF v_acc_513_id IS NULL THEN
            CONTINUE;
        END IF;

        v_mappings := v_org.account_mappings;

        -- ربط LABOR_COST_ALLOCATED بحساب 513 إذا لم يكن مضبوطاً أو كان فارغاً
        v_cur_labor_map := NULLIF(BTRIM(COALESCE(v_mappings->>'LABOR_COST_ALLOCATED', '')), '');
        IF v_cur_labor_map IS NULL AND COALESCE(v_acc_513_name, '') NOT LIKE '%خصم مكتسب%' THEN
            v_mappings := jsonb_set(v_mappings, '{LABOR_COST_ALLOCATED}', to_jsonb(v_acc_513_id::text), true);
        END IF;

        -- إذا كان 513 حساب أجور إنتاج وليس خصم مشتريات، نضمن توجيه PURCHASE_DISCOUNT إلى 5102
        IF COALESCE(v_acc_513_name, '') NOT LIKE '%خصم مكتسب%' THEN
            v_cur_purchase_disc := NULLIF(BTRIM(COALESCE(v_mappings->>'PURCHASE_DISCOUNT', '')), '');

            IF v_cur_purchase_disc IS NULL OR v_cur_purchase_disc = v_acc_513_id::text THEN
                SELECT a.id
                INTO v_disc_acc_id
                FROM public.accounts a
                WHERE a.organization_id = v_org.organization_id
                  AND COALESCE(a.is_group, false) = false
                  AND (a.code = '5102' OR (a.name LIKE '%خصم مكتسب%' AND a.code <> '513'))
                ORDER BY CASE WHEN a.code = '5102' THEN 0 ELSE 1 END
                LIMIT 1;

                IF v_disc_acc_id IS NULL THEN
                    SELECT a.id, COALESCE(NULLIF(BTRIM(a.type), ''), 'expense')
                    INTO v_acc_51_id, v_acc_51_type
                    FROM public.accounts a
                    WHERE a.organization_id = v_org.organization_id
                      AND a.code = '51'
                    LIMIT 1;

                    INSERT INTO public.accounts (code, name, type, is_group, parent_id, organization_id)
                    VALUES ('5102', 'خصم مكتسب على المشتريات', COALESCE(v_acc_51_type, 'expense'), false, v_acc_51_id, v_org.organization_id)
                    ON CONFLICT DO NOTHING
                    RETURNING id INTO v_disc_acc_id;

                    IF v_disc_acc_id IS NULL THEN
                        SELECT a.id INTO v_disc_acc_id
                        FROM public.accounts a
                        WHERE a.organization_id = v_org.organization_id
                          AND a.code = '5102'
                        LIMIT 1;
                    END IF;
                END IF;

                IF v_disc_acc_id IS NOT NULL THEN
                    v_mappings := jsonb_set(v_mappings, '{PURCHASE_DISCOUNT}', to_jsonb(v_disc_acc_id::text), true);
                END IF;
            END IF;
        END IF;

        IF v_mappings IS DISTINCT FROM v_org.account_mappings THEN
            UPDATE public.company_settings
            SET account_mappings = v_mappings
            WHERE id = v_org.settings_id;
        END IF;
    END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 2. تحديث دالة استحقاق الرواتب (run_payroll_accrual_rpc)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.run_payroll_accrual_rpc(
    p_month integer,
    p_year integer,
    p_date date,
    p_items jsonb,
    p_org_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET statement_timeout = '120s'
SET search_path = public, auth, extensions
AS $$
DECLARE
    v_org_id                 uuid;
    v_existing_payroll       record;
    v_payroll_id             uuid;
    v_total_gross            numeric := 0;
    v_admin_gross            numeric := 0;
    v_factory_gross          numeric := 0;
    v_total_additions        numeric := 0;
    v_total_deductions       numeric := 0;
    v_total_advances         numeric := 0;
    v_total_net              numeric := 0;
    v_total_payroll_tax      numeric := 0;
    v_total_insurance        numeric := 0;
    v_item                   jsonb;
    v_je_id                  uuid;
    v_je_ref                 text;
    v_mappings               jsonb;
    v_payroll_item_id        uuid;
    v_salaries_acc_id        uuid;
    v_factory_labor_acc_id   uuid;
    v_bonuses_acc_id         uuid;
    v_deductions_acc_id      uuid;
    v_advances_acc_id        uuid;
    v_payroll_tax_id         uuid;
    v_social_ins_acc_id      uuid;
    v_accrued_salaries_acc_id uuid;
    v_parent_acc_id          uuid;
    v_liab_parent_id         uuid;
    v_emp_id                 uuid;
    v_emp_dept_db            text;
    v_emp_dept_norm          text;
    v_is_factory             boolean := false;
    v_emp_gross              numeric := 0;
    v_emp_add                numeric := 0;
    v_emp_ded                numeric := 0;
    v_emp_adv                numeric := 0;
    v_emp_tax                numeric := 0;
    v_emp_ins                numeric := 0;
    v_emp_earnings           numeric := 0;
    v_emp_net                numeric := 0;
    v_month_end_date         date;
    v_cutoff_date            date;
    v_uuid_regex             constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
    v_org_id := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
    IF v_org_id IS NULL THEN
        RAISE EXCEPTION 'فشل تحديد المنظمة، يرجى إعادة تسجيل الدخول.';
    END IF;

    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_items)) THEN
        RAISE EXCEPTION 'لا توجد بيانات موظفين صالحة في المسير.';
    END IF;

    v_je_ref := 'PAYROLL-ACC-' || p_month || '-' || p_year;
    v_month_end_date := ((p_year || '-' || LPAD(p_month::text, 2, '0') || '-01')::date + INTERVAL '1 month - 1 day')::date;
    v_cutoff_date := LEAST(v_month_end_date, COALESCE(p_date, v_month_end_date));

    -- التحقق من حالة المسير الحالي للشهر والسنة
    SELECT * INTO v_existing_payroll
    FROM public.payrolls
    WHERE payroll_month = p_month
      AND payroll_year = p_year
      AND organization_id = v_org_id
    LIMIT 1;

    IF v_existing_payroll.id IS NOT NULL AND v_existing_payroll.status = 'paid' THEN
        RAISE EXCEPTION 'تم اعتماد وصرف مسير الرواتب لشهر (%) سنة (%) مسبقاً ولا يمكن إعادة الاستحقاق.', p_month, p_year;
    END IF;

    -- جلب إعدادات الربط المحاسبي مع فحص آمن للـ UUID وحسابات فرعية (غير رئيسية)
    SELECT account_mappings INTO v_mappings
    FROM public.company_settings
    WHERE organization_id = v_org_id;

    v_salaries_acc_id := COALESCE(
        (
            SELECT id FROM public.accounts
            WHERE id = CASE
                WHEN NULLIF(BTRIM(COALESCE(v_mappings->>'SALARIES_EXPENSE', '')), '') ~* v_uuid_regex
                THEN BTRIM(v_mappings->>'SALARIES_EXPENSE')::uuid ELSE NULL
            END
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE code IN ('531', '5201', '5311')
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            ORDER BY CASE code WHEN '531' THEN 0 WHEN '5201' THEN 1 ELSE 2 END
            LIMIT 1
        )
    );
    IF v_salaries_acc_id IS NULL THEN
        RAISE EXCEPTION 'حساب مصروف الرواتب (531) غير معرف في الدليل المحاسبي.';
    END IF;

    -- حساب أجور عمال الإنتاج المباشرة (513) — مع عودة آمنة لـ 531 في المنشآت غير الصناعية
    v_factory_labor_acc_id := COALESCE(
        (
            SELECT id FROM public.accounts
            WHERE id = CASE
                WHEN NULLIF(BTRIM(COALESCE(v_mappings->>'LABOR_COST_ALLOCATED', '')), '') ~* v_uuid_regex
                THEN BTRIM(v_mappings->>'LABOR_COST_ALLOCATED')::uuid ELSE NULL
            END
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE code = '513'
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
              AND COALESCE(name, '') NOT LIKE '%خصم مكتسب%'
            LIMIT 1
        ),
        v_salaries_acc_id
    );

    v_advances_acc_id := COALESCE(
        (
            SELECT id FROM public.accounts
            WHERE id = CASE
                WHEN NULLIF(BTRIM(COALESCE(v_mappings->>'EMPLOYEE_ADVANCES', '')), '') ~* v_uuid_regex
                THEN BTRIM(v_mappings->>'EMPLOYEE_ADVANCES')::uuid ELSE NULL
            END
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE code IN ('1223', '1209')
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            ORDER BY CASE code WHEN '1223' THEN 0 ELSE 1 END
            LIMIT 1
        )
    );
    IF v_advances_acc_id IS NULL THEN
        RAISE EXCEPTION 'حساب سلف الموظفين (1223) غير معرف في الدليل المحاسبي.';
    END IF;

    v_accrued_salaries_acc_id := COALESCE(
        (
            SELECT id FROM public.accounts
            WHERE id = CASE
                WHEN NULLIF(BTRIM(COALESCE(v_mappings->>'ACCRUED_SALARIES', '')), '') ~* v_uuid_regex
                THEN BTRIM(v_mappings->>'ACCRUED_SALARIES')::uuid ELSE NULL
            END
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE code = '2251'
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        )
    );

    IF v_accrued_salaries_acc_id IS NULL THEN
        SELECT id INTO v_parent_acc_id FROM public.accounts WHERE code = '225' AND organization_id = v_org_id LIMIT 1;
        IF v_parent_acc_id IS NULL THEN
            SELECT id INTO v_liab_parent_id FROM public.accounts WHERE code = '22' AND organization_id = v_org_id LIMIT 1;
            IF v_liab_parent_id IS NULL THEN
                SELECT id INTO v_liab_parent_id FROM public.accounts WHERE code = '2' AND organization_id = v_org_id LIMIT 1;
            END IF;
            INSERT INTO public.accounts (code, name, type, is_group, parent_id, organization_id)
            VALUES ('225', 'مصروفات مستحقة', 'liability', true, v_liab_parent_id, v_org_id)
            RETURNING id INTO v_parent_acc_id;
        END IF;

        INSERT INTO public.accounts (code, name, type, is_group, parent_id, organization_id)
        VALUES ('2251', 'رواتب وأجور مستحقة', 'liability', false, v_parent_acc_id, v_org_id)
        RETURNING id INTO v_accrued_salaries_acc_id;
    END IF;

    v_bonuses_acc_id := COALESCE(
        (
            SELECT id FROM public.accounts
            WHERE id = CASE
                WHEN NULLIF(BTRIM(COALESCE(v_mappings->>'EMPLOYEE_BONUSES', '')), '') ~* v_uuid_regex
                THEN BTRIM(v_mappings->>'EMPLOYEE_BONUSES')::uuid ELSE NULL
            END
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE code IN ('5312', '520102', '5313')
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            ORDER BY CASE code WHEN '5312' THEN 0 WHEN '520102' THEN 1 ELSE 2 END
            LIMIT 1
        ),
        v_salaries_acc_id
    );

    v_deductions_acc_id := COALESCE(
        (
            SELECT id FROM public.accounts
            WHERE id = CASE
                WHEN NULLIF(BTRIM(COALESCE(v_mappings->>'EMPLOYEE_DEDUCTIONS', '')), '') ~* v_uuid_regex
                THEN BTRIM(v_mappings->>'EMPLOYEE_DEDUCTIONS')::uuid ELSE NULL
            END
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE code IN ('422', '223301', '421')
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            ORDER BY CASE code WHEN '422' THEN 0 WHEN '223301' THEN 1 ELSE 2 END
            LIMIT 1
        ),
        v_salaries_acc_id
    );

    v_payroll_tax_id := COALESCE(
        (
            SELECT id FROM public.accounts
            WHERE id = CASE
                WHEN NULLIF(BTRIM(COALESCE(v_mappings->>'PAYROLL_TAX', '')), '') ~* v_uuid_regex
                THEN BTRIM(v_mappings->>'PAYROLL_TAX')::uuid ELSE NULL
            END
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE code = '2233'
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        v_accrued_salaries_acc_id
    );

    v_social_ins_acc_id := COALESCE(
        (
            SELECT id FROM public.accounts
            WHERE id = CASE
                WHEN NULLIF(BTRIM(COALESCE(v_mappings->>'SOCIAL_INSURANCE', '')), '') ~* v_uuid_regex
                THEN BTRIM(v_mappings->>'SOCIAL_INSURANCE')::uuid ELSE NULL
            END
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE code IN ('224', '2234', '2232', '2233')
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            ORDER BY CASE code WHEN '224' THEN 0 WHEN '2234' THEN 1 WHEN '2232' THEN 2 ELSE 3 END
            LIMIT 1
        ),
        v_payroll_tax_id,
        v_accrued_salaries_acc_id
    );

    -- 1️⃣ حساب الإجماليات والتحقق من التوازن قبل أي حذف أو تعديل على المسير السابق
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_emp_id := CASE
            WHEN NULLIF(BTRIM(COALESCE(v_item->>'employee_id', '')), '') ~* v_uuid_regex
            THEN BTRIM(v_item->>'employee_id')::uuid ELSE NULL
        END;
        IF v_emp_id IS NULL THEN
            RAISE EXCEPTION 'معرف موظف غير صالح في بيانات مسير الرواتب.';
        END IF;

        SELECT e.department
        INTO v_emp_dept_db
        FROM public.employees e
        WHERE e.id = v_emp_id
          AND (e.organization_id = v_org_id OR e.organization_id IS NULL)
        LIMIT 1;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'الموظف (%) غير موجود في دليل الموظفين لهذه المنشأة.',
                COALESCE(NULLIF(BTRIM(v_item->>'full_name'), ''), v_emp_id::text);
        END IF;

        v_emp_dept_norm := LOWER(BTRIM(COALESCE(v_emp_dept_db, v_item->>'department', '')));
        v_is_factory := v_emp_dept_norm IN ('المصنع', 'مصنع', 'factory', 'الانتاج', 'الإنتاج', 'انتاج', 'production');

        v_emp_gross := ROUND(COALESCE(
            NULLIF(BTRIM(COALESCE(v_item->>'effective_salary', '')), '')::numeric,
            NULLIF(BTRIM(COALESCE(v_item->>'gross_salary', '')), '')::numeric,
            0
        ), 2);
        v_emp_add   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'additions', '')), '')::numeric, 0), 2);
        v_emp_ded   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'other_deductions', '')), '')::numeric, 0), 2);
        v_emp_adv   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'advances_deducted', '')), '')::numeric, 0), 2);
        v_emp_tax   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'payroll_tax', '')), '')::numeric, 0), 2);
        v_emp_ins   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'social_insurance', '')), '')::numeric, 0), 2);

        v_emp_earnings := ROUND(v_emp_gross + v_emp_add, 2);

        IF (v_emp_adv + v_emp_tax + v_emp_ins) > v_emp_earnings + 0.005 THEN
            RAISE EXCEPTION 'إجمالي السلف والضرائب والتأمينات للموظف (%) يساوي (%) ويتجاوز مستحقاته (%). يرجى مراجعة مبلغ السلفة المستقطعة قبل ترحيل الاستحقاق.',
                COALESCE(NULLIF(TRIM(v_item->>'full_name'), ''), v_emp_id::text),
                ROUND(v_emp_adv + v_emp_tax + v_emp_ins, 2),
                v_emp_earnings;
        END IF;

        v_emp_ded := LEAST(v_emp_ded, GREATEST(0, ROUND(v_emp_earnings - v_emp_adv - v_emp_tax - v_emp_ins, 2)));
        v_emp_net := GREATEST(0, ROUND(v_emp_earnings - v_emp_ded - v_emp_adv - v_emp_tax - v_emp_ins, 2));

        IF v_is_factory THEN
            v_factory_gross := v_factory_gross + v_emp_gross;
        ELSE
            v_admin_gross   := v_admin_gross + v_emp_gross;
        END IF;

        v_total_gross       := v_total_gross + v_emp_gross;
        v_total_additions   := v_total_additions + v_emp_add;
        v_total_deductions  := v_total_deductions + v_emp_ded;
        v_total_advances    := v_total_advances + v_emp_adv;
        v_total_payroll_tax := v_total_payroll_tax + v_emp_tax;
        v_total_insurance   := v_total_insurance + v_emp_ins;
        v_total_net         := v_total_net + v_emp_net;
    END LOOP;

    IF ROUND(v_total_gross + v_total_additions, 2) <= 0 THEN
        RAISE EXCEPTION 'إجمالي مستحقات مسير الرواتب يساوي صفراً، لا يمكن ترحيل قيد يومية صفري.';
    END IF;

    -- 2️⃣ تفعيل نطاق التعديل المالي لتنظيف أي مسير غير مدفوع وإدراج القيد الجديد بأمان
    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    IF v_existing_payroll.id IS NOT NULL THEN
        UPDATE public.employee_advances
        SET status = 'paid', payroll_item_id = NULL
        WHERE payroll_item_id IN (SELECT id FROM public.payroll_items WHERE payroll_id = v_existing_payroll.id);

        UPDATE public.payroll_variables
        SET is_processed = false
        WHERE month = p_month AND year = p_year AND organization_id = v_org_id;
    END IF;

    UPDATE public.journal_entries
    SET status = 'draft', is_posted = false
    WHERE organization_id = v_org_id
      AND (
          (v_existing_payroll.id IS NOT NULL AND (id = v_existing_payroll.accrual_je_id OR (related_document_id = v_existing_payroll.id AND related_document_type = 'payroll')))
          OR reference = v_je_ref
      );

    DELETE FROM public.journal_lines
    WHERE journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE organization_id = v_org_id
          AND (
              (v_existing_payroll.id IS NOT NULL AND (id = v_existing_payroll.accrual_je_id OR (related_document_id = v_existing_payroll.id AND related_document_type = 'payroll')))
              OR reference = v_je_ref
          )
    );

    DELETE FROM public.journal_entries
    WHERE organization_id = v_org_id
      AND (
          (v_existing_payroll.id IS NOT NULL AND (id = v_existing_payroll.accrual_je_id OR (related_document_id = v_existing_payroll.id AND related_document_type = 'payroll')))
          OR reference = v_je_ref
      );

    IF v_existing_payroll.id IS NOT NULL THEN
        DELETE FROM public.payroll_items WHERE payroll_id = v_existing_payroll.id;
        DELETE FROM public.payrolls WHERE id = v_existing_payroll.id;
    END IF;

    -- 3️⃣ إدراج رأس سجل المسير بحالة accrued
    INSERT INTO public.payrolls (
        payroll_month, payroll_year, accrual_date,
        total_gross_salary, total_additions, total_deductions,
        total_net_salary, status, organization_id
    ) VALUES (
        p_month, p_year, p_date,
        v_total_gross, v_total_additions,
        (v_total_deductions + v_total_advances + v_total_payroll_tax + v_total_insurance),
        v_total_net, 'accrued', v_org_id
    ) RETURNING id INTO v_payroll_id;

    -- 4️⃣ إدراج بنود الموظفين وتحديث السلف
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_emp_id    := BTRIM(v_item->>'employee_id')::uuid;
        v_emp_gross := ROUND(COALESCE(
            NULLIF(BTRIM(COALESCE(v_item->>'effective_salary', '')), '')::numeric,
            NULLIF(BTRIM(COALESCE(v_item->>'gross_salary', '')), '')::numeric,
            0
        ), 2);
        v_emp_add   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'additions', '')), '')::numeric, 0), 2);
        v_emp_ded   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'other_deductions', '')), '')::numeric, 0), 2);
        v_emp_adv   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'advances_deducted', '')), '')::numeric, 0), 2);
        v_emp_tax   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'payroll_tax', '')), '')::numeric, 0), 2);
        v_emp_ins   := ROUND(COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'social_insurance', '')), '')::numeric, 0), 2);

        v_emp_earnings := ROUND(v_emp_gross + v_emp_add, 2);
        v_emp_ded := LEAST(v_emp_ded, GREATEST(0, ROUND(v_emp_earnings - v_emp_adv - v_emp_tax - v_emp_ins, 2)));
        v_emp_net := GREATEST(0, ROUND(v_emp_earnings - v_emp_ded - v_emp_adv - v_emp_tax - v_emp_ins, 2));

        INSERT INTO public.payroll_items (
            payroll_id, employee_id, gross_salary, additions,
            payroll_tax, advances_deducted, other_deductions, net_salary, organization_id
        ) VALUES (
            v_payroll_id,
            v_emp_id,
            v_emp_gross,
            v_emp_add,
            v_emp_tax,
            v_emp_adv,
            v_emp_ded,
            v_emp_net,
            v_org_id
        ) RETURNING id INTO v_payroll_item_id;

        IF v_emp_adv > 0 THEN
            IF v_item->'advances_ids' IS NOT NULL AND jsonb_array_length(v_item->'advances_ids') > 0 THEN
                UPDATE public.employee_advances
                SET status = 'deducted', payroll_item_id = v_payroll_item_id
                WHERE id IN (SELECT (jsonb_array_elements_text(v_item->'advances_ids'))::uuid)
                  AND COALESCE(request_date, advance_date, created_at::date) <= v_cutoff_date
                  AND organization_id = v_org_id;
            ELSE
                UPDATE public.employee_advances
                SET status = 'deducted', payroll_item_id = v_payroll_item_id
                WHERE employee_id = v_emp_id
                  AND status = 'paid'
                  AND COALESCE(request_date, advance_date, created_at::date) <= v_cutoff_date
                  AND organization_id = v_org_id;
            END IF;
        END IF;
    END LOOP;

    UPDATE public.payroll_variables
    SET is_processed = true
    WHERE month = p_month AND year = p_year AND organization_id = v_org_id;

    -- 5️⃣ إنشاء القيد كمسودة أولاً ثم الأسطر المتوازنة ثم ترحيله
    INSERT INTO public.journal_entries (
        transaction_date, description, reference, status,
        organization_id, is_posted, related_document_id, related_document_type, user_id
    ) VALUES (
        p_date,
        'استحقاق مسير رواتب شهر ' || p_month || '/' || p_year,
        v_je_ref,
        'draft', v_org_id, false, v_payroll_id, 'payroll', auth.uid()
    ) RETURNING id INTO v_je_id;

    UPDATE public.payrolls SET accrual_je_id = v_je_id WHERE id = v_payroll_id;

    IF v_factory_labor_acc_id = v_salaries_acc_id THEN
        IF v_total_gross > 0 THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_salaries_acc_id, v_total_gross, 0, 'استحقاق رواتب شهر ' || p_month || '/' || p_year, v_org_id);
        END IF;
    ELSE
        IF v_admin_gross > 0 THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_salaries_acc_id, v_admin_gross, 0, 'استحقاق رواتب الإدارة والفروع شهر ' || p_month || '/' || p_year, v_org_id);
        END IF;

        IF v_factory_gross > 0 THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_factory_labor_acc_id, v_factory_gross, 0, 'استحقاق أجور عمال الإنتاج المباشرة (المصنع) شهر ' || p_month || '/' || p_year, v_org_id);
        END IF;
    END IF;

    IF v_total_additions > 0 THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_bonuses_acc_id, v_total_additions, 0, 'مكافآت وحوافز شهر ' || p_month || '/' || p_year, v_org_id);
    END IF;

    IF v_total_advances > 0 THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_advances_acc_id, 0, v_total_advances, 'استرداد سلف العاملين لشهر ' || p_month || '/' || p_year, v_org_id);
    END IF;

    IF v_total_deductions > 0 THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_deductions_acc_id, 0, v_total_deductions, 'استقطاعات وجزاءات وغياب شهر ' || p_month || '/' || p_year, v_org_id);
    END IF;

    IF v_total_payroll_tax > 0 THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_payroll_tax_id, 0, v_total_payroll_tax, 'ضريبة كسب العمل لشهر ' || p_month || '/' || p_year, v_org_id);
    END IF;

    IF v_total_insurance > 0 THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_social_ins_acc_id, 0, v_total_insurance, 'تأمينات اجتماعية مستقطعة شهر ' || p_month || '/' || p_year, v_org_id);
    END IF;

    IF v_total_net > 0 THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_accrued_salaries_acc_id, 0, v_total_net, 'صافي رواتب وأجور مستحقة غير منصرفة لشهر ' || p_month || '/' || p_year, v_org_id);
    END IF;

    UPDATE public.journal_entries
    SET status = 'posted', is_posted = true
    WHERE id = v_je_id;

    IF to_regprocedure('public.recalculate_all_system_balances(uuid)') IS NOT NULL THEN
        BEGIN
            PERFORM set_config('app.internal_balance_recalc', 'true', true);
            PERFORM public.recalculate_all_system_balances(v_org_id);
            PERFORM set_config('app.internal_balance_recalc', 'false', true);
        EXCEPTION WHEN OTHERS THEN
            PERFORM set_config('app.internal_balance_recalc', 'false', true);
        END;
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);

    RETURN jsonb_build_object(
        'success', true,
        'payroll_id', v_payroll_id,
        'accrual_je_id', v_je_id,
        'net_salary', v_total_net,
        'factory_gross', v_factory_gross,
        'admin_gross', v_admin_gross,
        'message', 'تم ترحيل قيد استحقاق الرواتب بنجاح وتوجيه عمال المصنع (513) والإدارة (531) بتوازن تام.'
    );
EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.internal_balance_recalc', 'false', true);
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    RAISE;
END;
$$;

GRANT EXECUTE ON FUNCTION public.run_payroll_accrual_rpc(integer, integer, date, jsonb, uuid) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. تحصين دالة صرف الرواتب المستحقة (pay_accrued_payroll_rpc)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pay_accrued_payroll_rpc(
    p_payroll_id uuid DEFAULT NULL,
    p_month integer DEFAULT NULL,
    p_year integer DEFAULT NULL,
    p_payment_date date DEFAULT CURRENT_DATE,
    p_treasury_acc uuid DEFAULT NULL,
    p_org_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
    v_org_id                 uuid;
    v_payroll                record;
    v_treasury_name          text;
    v_accrued_salaries_acc_id uuid;
    v_mappings               jsonb;
    v_parent_acc_id          uuid;
    v_liab_parent_id         uuid;
    v_je_id                  uuid;
    v_je_ref                 text;
    v_pay_amount             numeric := 0;
    v_uuid_regex             constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
    v_org_id := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
    IF v_org_id IS NULL THEN
        RAISE EXCEPTION 'فشل تحديد المنظمة، يرجى إعادة تسجيل الدخول.';
    END IF;

    IF p_payroll_id IS NOT NULL THEN
        SELECT * INTO v_payroll
        FROM public.payrolls
        WHERE id = p_payroll_id AND organization_id = v_org_id;
    ELSE
        SELECT * INTO v_payroll
        FROM public.payrolls
        WHERE payroll_month = p_month
          AND payroll_year = p_year
          AND organization_id = v_org_id
        ORDER BY created_at DESC
        LIMIT 1;
    END IF;

    IF v_payroll.id IS NULL THEN
        RAISE EXCEPTION 'لم يتم العثور على مسير رواتب مسجل لهذه الفترة.';
    END IF;

    IF v_payroll.status = 'paid' THEN
        RAISE EXCEPTION 'مسير الرواتب لهذا الشهر تم صرفه مسبقاً.';
    END IF;

    IF p_treasury_acc IS NULL THEN
        RAISE EXCEPTION 'يرجى تحديد حساب الخزينة أو البنك لصرف الرواتب.';
    END IF;

    SELECT name INTO v_treasury_name
    FROM public.accounts
    WHERE id = p_treasury_acc
      AND organization_id = v_org_id
      AND COALESCE(is_group, false) = false;

    IF v_treasury_name IS NULL THEN
        RAISE EXCEPTION 'حساب الخزينة/البنك المختار غير صحيح أو حساب رئيسي أو لا ينتمي لهذه المنظمة.';
    END IF;

    SELECT account_mappings INTO v_mappings
    FROM public.company_settings
    WHERE organization_id = v_org_id;

    v_accrued_salaries_acc_id := COALESCE(
        (
            SELECT id FROM public.accounts
            WHERE id = CASE
                WHEN NULLIF(BTRIM(COALESCE(v_mappings->>'ACCRUED_SALARIES', '')), '') ~* v_uuid_regex
                THEN BTRIM(v_mappings->>'ACCRUED_SALARIES')::uuid ELSE NULL
            END
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE code = '2251'
              AND organization_id = v_org_id
              AND COALESCE(is_group, false) = false
            LIMIT 1
        )
    );

    IF v_accrued_salaries_acc_id IS NULL THEN
        SELECT id INTO v_parent_acc_id FROM public.accounts WHERE code = '225' AND organization_id = v_org_id LIMIT 1;
        IF v_parent_acc_id IS NULL THEN
            SELECT id INTO v_liab_parent_id FROM public.accounts WHERE code = '22' AND organization_id = v_org_id LIMIT 1;
            IF v_liab_parent_id IS NULL THEN
                SELECT id INTO v_liab_parent_id FROM public.accounts WHERE code = '2' AND organization_id = v_org_id LIMIT 1;
            END IF;
            INSERT INTO public.accounts (code, name, type, is_group, parent_id, organization_id)
            VALUES ('225', 'مصروفات مستحقة', 'liability', true, v_liab_parent_id, v_org_id)
            RETURNING id INTO v_parent_acc_id;
        END IF;

        INSERT INTO public.accounts (code, name, type, is_group, parent_id, organization_id)
        VALUES ('2251', 'رواتب وأجور مستحقة', 'liability', false, v_parent_acc_id, v_org_id)
        RETURNING id INTO v_accrued_salaries_acc_id;
    END IF;

    v_pay_amount := ROUND(COALESCE(v_payroll.total_net_salary, 0), 2);
    v_je_ref := 'PAYROLL-PAY-' || v_payroll.payroll_month || '-' || v_payroll.payroll_year;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    -- تنظيف أي قيد صرف قديم لنفس المسير بأمان
    UPDATE public.journal_entries
    SET status = 'draft', is_posted = false
    WHERE organization_id = v_org_id
      AND (
          id = v_payroll.payment_je_id
          OR (related_document_id = v_payroll.id AND related_document_type = 'payroll' AND description LIKE 'صرف مسير رواتب%')
          OR reference = v_je_ref
      );

    DELETE FROM public.journal_lines
    WHERE journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE organization_id = v_org_id
          AND (
              id = v_payroll.payment_je_id
              OR (related_document_id = v_payroll.id AND related_document_type = 'payroll' AND description LIKE 'صرف مسير رواتب%')
              OR reference = v_je_ref
          )
    );

    DELETE FROM public.journal_entries
    WHERE organization_id = v_org_id
      AND (
          id = v_payroll.payment_je_id
          OR (related_document_id = v_payroll.id AND related_document_type = 'payroll' AND description LIKE 'صرف مسير رواتب%')
          OR reference = v_je_ref
      );

    IF v_pay_amount > 0 THEN
        INSERT INTO public.journal_entries (
            transaction_date, description, reference, status,
            organization_id, is_posted, related_document_id, related_document_type, user_id
        ) VALUES (
            p_payment_date,
            'صرف مسير رواتب شهر ' || v_payroll.payroll_month || '/' || v_payroll.payroll_year || ' من: ' || v_treasury_name,
            v_je_ref,
            'draft', v_org_id, false, v_payroll.id, 'payroll', auth.uid()
        ) RETURNING id INTO v_je_id;

        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (
            v_je_id, v_accrued_salaries_acc_id, v_pay_amount, 0,
            'إقفال رواتب مستحقة شهر ' || v_payroll.payroll_month || '/' || v_payroll.payroll_year, v_org_id
        );

        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (
            v_je_id, p_treasury_acc, 0, v_pay_amount,
            'صرف صافي رواتب شهر ' || v_payroll.payroll_month || '/' || v_payroll.payroll_year || ' - ' || v_treasury_name, v_org_id
        );

        UPDATE public.journal_entries
        SET status = 'posted', is_posted = true
        WHERE id = v_je_id;
    END IF;

    UPDATE public.payrolls
    SET status              = 'paid',
        payment_date        = p_payment_date,
        treasury_account_id = p_treasury_acc,
        payment_je_id       = v_je_id
    WHERE id = v_payroll.id;

    IF to_regprocedure('public.recalculate_all_system_balances(uuid)') IS NOT NULL THEN
        BEGIN
            PERFORM set_config('app.internal_balance_recalc', 'true', true);
            PERFORM public.recalculate_all_system_balances(v_org_id);
            PERFORM set_config('app.internal_balance_recalc', 'false', true);
        EXCEPTION WHEN OTHERS THEN
            PERFORM set_config('app.internal_balance_recalc', 'false', true);
        END;
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);

    RETURN jsonb_build_object(
        'success', true,
        'payroll_id', v_payroll.id,
        'payment_je_id', v_je_id,
        'total_net', v_pay_amount,
        'payment_date', p_payment_date
    );
EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.internal_balance_recalc', 'false', true);
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    RAISE;
END;
$$;

GRANT EXECUTE ON FUNCTION public.pay_accrued_payroll_rpc(uuid, integer, integer, date, uuid, uuid) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
