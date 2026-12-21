-- ==============================================================================
-- TriPro ERP — Fix Payroll Accrual Journal Imbalance & Excel Rounding (400 P0001)
-- File: sql_updates/2026-12-21_fix_payroll_accrual_balance_and_excel_rounding.sql
-- Date: 2026-12-21
-- ==============================================================================
-- المشكلة المحلولة:
--   1. عند استيراد شيت Excel قد تحتوي الخلايا على كسور > 2 رقم عشري (مثل .2767)
--      بينما net_salary يُقرب لمنزلتين، فتتراكم فروق تقريب.
--   2. عند وجود موظف إجمالي خصوماته (غياب/تأخير/جزاءات) أكبر من راتبه المستحق + الإضافي،
--      تقوم الواجهة بقص net_salary إلى 0 (Math.max(0, ...)) بينما ترحل الدالة كامل
--      other_deductions في الدائن، فيصبح إجمالي الدائن > إجمالي المدين ويرفض صمام
--      الأمان trg_guard_journal_lines_balance القيد بخطأ 400 (P0001).
--   3. دعم خصم التأمينات الاجتماعية (social_insurance) في القيد المحاسبي بدلاً من تجاهلها.
--   4. تنظيف أي قيد قديم يحمل نفس المرجع PAYROLL-ACC-M-YYYY لتفادي تعارض الفهرس الفريد،
--      وإنشاء القيد كمسودة ثم ترحيله بعد اكتمال الأسطر المتوازنة 100%.
-- ==============================================================================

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
    v_org_id uuid;
    v_existing_payroll record;
    v_payroll_id uuid;
    v_total_gross numeric := 0;
    v_total_additions numeric := 0;
    v_total_deductions numeric := 0;
    v_total_advances numeric := 0;
    v_total_net numeric := 0;
    v_total_payroll_tax numeric := 0;
    v_total_insurance numeric := 0;
    v_item jsonb;
    v_je_id uuid;
    v_je_ref text;
    v_mappings jsonb;
    v_payroll_item_id uuid;
    v_salaries_acc_id uuid;
    v_bonuses_acc_id uuid;
    v_deductions_acc_id uuid;
    v_advances_acc_id uuid;
    v_payroll_tax_id uuid;
    v_social_ins_acc_id uuid;
    v_accrued_salaries_acc_id uuid;
    v_parent_acc_id uuid;
    v_liab_parent_id uuid;
    v_emp_gross numeric := 0;
    v_emp_add numeric := 0;
    v_emp_ded numeric := 0;
    v_emp_adv numeric := 0;
    v_emp_tax numeric := 0;
    v_emp_ins numeric := 0;
    v_emp_earnings numeric := 0;
    v_emp_net numeric := 0;
    v_month_end_date date;
    v_cutoff_date date;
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
    WHERE payroll_month = p_month AND payroll_year = p_year AND organization_id = v_org_id
    LIMIT 1;

    IF v_existing_payroll.id IS NOT NULL AND v_existing_payroll.status = 'paid' THEN
        RAISE EXCEPTION 'تم اعتماد وصرف مسير الرواتب لشهر (%) سنة (%) مسبقاً ولا يمكن إعادة الاستحقاق.', p_month, p_year;
    END IF;

    -- تنظيف المسير السابق (إن وجد بحالة غير مدفوعة) وأي قيد يتيم بنفس المرجع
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

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);

    -- جلب إعدادات الربط المحاسبي مع بدائل آمنة تمنع ضياع أي طرف من القيد
    SELECT account_mappings INTO v_mappings FROM public.company_settings WHERE organization_id = v_org_id;

    v_salaries_acc_id := COALESCE(
        (v_mappings->>'SALARIES_EXPENSE')::uuid,
        (SELECT id FROM public.accounts WHERE code IN ('531', '5201', '5311') AND organization_id = v_org_id LIMIT 1)
    );
    IF v_salaries_acc_id IS NULL THEN
        RAISE EXCEPTION 'حساب مصروف الرواتب (531) غير معرف في الدليل المحاسبي.';
    END IF;

    v_advances_acc_id := COALESCE(
        (v_mappings->>'EMPLOYEE_ADVANCES')::uuid,
        (SELECT id FROM public.accounts WHERE code IN ('1223', '1209') AND organization_id = v_org_id LIMIT 1)
    );
    IF v_advances_acc_id IS NULL THEN
        RAISE EXCEPTION 'حساب سلف الموظفين (1223) غير معرف في الدليل المحاسبي.';
    END IF;

    v_accrued_salaries_acc_id := COALESCE(
        (v_mappings->>'ACCRUED_SALARIES')::uuid,
        (SELECT id FROM public.accounts WHERE code = '2251' AND organization_id = v_org_id LIMIT 1)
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
        (v_mappings->>'EMPLOYEE_BONUSES')::uuid,
        (SELECT id FROM public.accounts WHERE code IN ('5312', '520102', '5313') AND organization_id = v_org_id LIMIT 1),
        v_salaries_acc_id
    );
    v_deductions_acc_id := COALESCE(
        (v_mappings->>'EMPLOYEE_DEDUCTIONS')::uuid,
        (SELECT id FROM public.accounts WHERE code IN ('422', '223301', '421') AND organization_id = v_org_id LIMIT 1),
        v_salaries_acc_id
    );
    v_payroll_tax_id := COALESCE(
        (v_mappings->>'PAYROLL_TAX')::uuid,
        (SELECT id FROM public.accounts WHERE code = '2233' AND organization_id = v_org_id LIMIT 1),
        v_accrued_salaries_acc_id
    );
    v_social_ins_acc_id := COALESCE(
        (v_mappings->>'SOCIAL_INSURANCE')::uuid,
        (SELECT id FROM public.accounts WHERE code IN ('2234', '2232', '2233') AND organization_id = v_org_id LIMIT 1),
        v_payroll_tax_id,
        v_accrued_salaries_acc_id
    );

    -- 1️⃣ حساب الإجماليات بعد التقريب لمنزلتين وضمان التوازن المحاسبي لكل موظف
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_emp_gross := ROUND(COALESCE((v_item->>'effective_salary')::numeric, (v_item->>'gross_salary')::numeric, 0), 2);
        v_emp_add   := ROUND(COALESCE((v_item->>'additions')::numeric, 0), 2);
        v_emp_ded   := ROUND(COALESCE((v_item->>'other_deductions')::numeric, 0), 2);
        v_emp_adv   := ROUND(COALESCE((v_item->>'advances_deducted')::numeric, 0), 2);
        v_emp_tax   := ROUND(COALESCE((v_item->>'payroll_tax')::numeric, 0), 2);
        v_emp_ins   := ROUND(COALESCE((v_item->>'social_insurance')::numeric, 0), 2);

        v_emp_earnings := ROUND(v_emp_gross + v_emp_add, 2);

        IF (v_emp_adv + v_emp_tax + v_emp_ins) > v_emp_earnings + 0.005 THEN
            RAISE EXCEPTION 'إجمالي السلف والضرائب والتأمينات للموظف (%) يساوي (%) ويتجاوز مستحقاته (%). يرجى مراجعة مبلغ السلفة المستقطعة قبل ترحيل الاستحقاق.',
                COALESCE(NULLIF(TRIM(v_item->>'full_name'), ''), v_item->>'employee_id', 'غير محدد'),
                ROUND(v_emp_adv + v_emp_tax + v_emp_ins, 2),
                v_emp_earnings;
        END IF;

        -- سقف خصومات الغياب/التأخير/الجزاءات هو صافي المستحق المتاح بعد السلف والضرائب والتأمينات
        v_emp_ded := LEAST(v_emp_ded, GREATEST(0, ROUND(v_emp_earnings - v_emp_adv - v_emp_tax - v_emp_ins, 2)));
        v_emp_net := GREATEST(0, ROUND(v_emp_earnings - v_emp_ded - v_emp_adv - v_emp_tax - v_emp_ins, 2));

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

    -- 2️⃣ إدراج رأس سجل المسير بحالة accrued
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

    -- 3️⃣ إدراج بنود الموظفين وتحديث السلف
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_emp_gross := ROUND(COALESCE((v_item->>'effective_salary')::numeric, (v_item->>'gross_salary')::numeric, 0), 2);
        v_emp_add   := ROUND(COALESCE((v_item->>'additions')::numeric, 0), 2);
        v_emp_ded   := ROUND(COALESCE((v_item->>'other_deductions')::numeric, 0), 2);
        v_emp_adv   := ROUND(COALESCE((v_item->>'advances_deducted')::numeric, 0), 2);
        v_emp_tax   := ROUND(COALESCE((v_item->>'payroll_tax')::numeric, 0), 2);
        v_emp_ins   := ROUND(COALESCE((v_item->>'social_insurance')::numeric, 0), 2);

        v_emp_earnings := ROUND(v_emp_gross + v_emp_add, 2);
        v_emp_ded := LEAST(v_emp_ded, GREATEST(0, ROUND(v_emp_earnings - v_emp_adv - v_emp_tax - v_emp_ins, 2)));
        v_emp_net := GREATEST(0, ROUND(v_emp_earnings - v_emp_ded - v_emp_adv - v_emp_tax - v_emp_ins, 2));

        INSERT INTO public.payroll_items (
            payroll_id, employee_id, gross_salary, additions,
            payroll_tax, advances_deducted, other_deductions, net_salary, organization_id
        ) VALUES (
            v_payroll_id,
            (v_item->>'employee_id')::uuid,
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
                WHERE employee_id = (v_item->>'employee_id')::uuid
                  AND status = 'paid'
                  AND COALESCE(request_date, advance_date, created_at::date) <= v_cutoff_date
                  AND organization_id = v_org_id;
            END IF;
        END IF;
    END LOOP;

    UPDATE public.payroll_variables
    SET is_processed = true
    WHERE month = p_month AND year = p_year AND organization_id = v_org_id;

    -- 4️⃣ إنشاء رأس القيد كمسودة أولاً ثم إدراج الأسطر ثم ترحيله لضمان اجتياز حراس التوازن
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

    -- 5️⃣ أسطر قيد الاستحقاق (متوازنة بدقة 0.00)
    IF v_total_gross > 0 THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_salaries_acc_id, v_total_gross, 0, 'استحقاق رواتب شهر ' || p_month || '/' || p_year, v_org_id);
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

    -- 6️⃣ ترحيل القيد بعد اكتمال كافة الأسطر
    UPDATE public.journal_entries
    SET status = 'posted', is_posted = true
    WHERE id = v_je_id;

    RETURN jsonb_build_object(
        'success', true,
        'payroll_id', v_payroll_id,
        'accrual_je_id', v_je_id,
        'net_salary', v_total_net,
        'message', 'تم ترحيل قيد استحقاق الرواتب بنجاح وتوازن تام.'
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.run_payroll_accrual_rpc(integer, integer, date, jsonb, uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
