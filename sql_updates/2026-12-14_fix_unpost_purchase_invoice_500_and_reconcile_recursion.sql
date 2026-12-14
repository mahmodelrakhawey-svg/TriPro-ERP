-- ==============================================================================
-- 🛠️ TriPro ERP — Fix HTTP 500 (57014 Statement Timeout / Recursion) in unpost_purchase_invoice
-- File: sql_updates/2026-12-14_fix_unpost_purchase_invoice_500_and_reconcile_recursion.sql
-- Date: 2026-12-14
-- ==============================================================================
-- السبب الجذري لخطأ 500 (canceling statement due to statement timeout - 57014):
--   1. دالة unpost_purchase_invoice تستدعي recalculate_all_system_balances(v_org_id).
--   2. دالة recalculate_all_system_balances تستدعي auto_reconcile_all_vouchers_with_gl(v_org_id).
--   3. دالة auto_reconcile_all_vouchers_with_gl تقارن سطر القيد بالعملة الأساسية
--      ضد pv.amount (بدون ضرب exchange_rate) ولا تستثني المسودات/المرفوضة، وتستدعي
--      approve_payment_voucher عند أي اختلاف.
--   4. بعد ترقية 2026-12-13، أصبحت approve_payment_voucher تضرب في exchange_rate
--      وتستدعي recalculate_all_system_balances(v_org_id) في نهايتها، مما خلق حلقة
--      تكرار لا نهائية:
--        unpost_purchase_invoice -> recalculate_all_system_balances
--        -> auto_reconcile_all_vouchers_with_gl -> approve_payment_voucher
--        -> recalculate_all_system_balances -> ...
--      ومع ابتلاع EXCEPTION WHEN OTHERS لخطأ 54001 (stack depth limit exceeded) داخل
--      حلقة السندات، يتكرر الاستدعاء حتى انتهاء مهلة الاستعلام (8 ثوانٍ / 57014)
--      فيُرجع PostgREST حالة HTTP 500.
--
-- الحل:
--   1. منع الاستدعاء العودي لـ auto_reconcile_all_vouchers_with_gl عبر علم الجلسة
--      app.in_auto_reconcile، وعدم تشغيل auto_reconcile أثناء العمليات التشغيلية
--      التي تضع app.allow_financial_ledger_mutation='true' أو app.internal_balance_recalc='true'.
--   2. تصحيح مقارنة العملات الأجنبية واستبعاد المسودات/المرفوضات في auto_reconcile_all_vouchers_with_gl.
--   3. تحديث recalculate_all_system_balances لتحديث الحسابات المتغيرة فقط (IS DISTINCT FROM)
--      مع دعم تجاوز فحص الدور للنداء الداخلي (app.internal_balance_recalc).
--   4. تحصين unpost_purchase_invoice ضد القيود العالقة وتكرار مراجع التسوية العكسية.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1️⃣ ترقية recalculate_all_system_balances: كسر التكرار + تسريع التحديث + دعم النداء الداخلي
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.recalculate_all_system_balances(
    p_org_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_org_id uuid;
    v_caller_role text;
    v_caller_id uuid := auth.uid();
    v_is_internal_recalc boolean := (
        COALESCE(current_setting('app.internal_balance_recalc', true), '') = 'true'
        OR COALESCE(current_setting('app.allow_financial_ledger_mutation', true), '') = 'true'
    );
BEGIN
    SET LOCAL statement_timeout = '60s';

    IF v_caller_id IS NOT NULL AND NOT v_is_internal_recalc THEN
        SELECT role INTO v_caller_role FROM public.profiles WHERE id = v_caller_id;
        IF COALESCE(v_caller_role, '') NOT IN ('super_admin', 'admin', 'manager', 'accountant', 'owner') THEN
            RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: إعادة احتساب أرصدة النظام تقتصر على المدراء والمحاسبين المعتمدين.';
        END IF;
    END IF;

    v_org_id := public.validate_tenant_access(p_org_id);
    IF v_org_id IS NULL THEN
        RETURN;
    END IF;

    -- 1. تحديث أرصدة شجرة الحسابات العامة للحسابات التي تغير رصيدها فقط
    UPDATE public.accounts a
    SET balance = COALESCE(b.calculated_balance, 0)
    FROM (
        SELECT
            jl.account_id,
            SUM(
                CASE
                    WHEN acc.type IN ('asset', 'expense') OR acc.code LIKE '1%' OR acc.code LIKE '5%'
                        THEN (COALESCE(jl.debit, 0) - COALESCE(jl.credit, 0))
                    ELSE
                        (COALESCE(jl.credit, 0) - COALESCE(jl.debit, 0))
                END
            ) AS calculated_balance
        FROM public.journal_lines jl
        JOIN public.journal_entries je ON jl.journal_entry_id = je.id
        JOIN public.accounts acc ON jl.account_id = acc.id
        WHERE je.status = 'posted'
          AND je.organization_id = v_org_id
        GROUP BY jl.account_id
    ) b
    WHERE a.id = b.account_id
      AND a.organization_id = v_org_id
      AND a.balance IS DISTINCT FROM COALESCE(b.calculated_balance, 0);

    -- 2. تصفير الحسابات التي لا توجد لها حركات مرحلة
    UPDATE public.accounts a
    SET balance = 0
    WHERE a.organization_id = v_org_id
      AND a.balance <> 0
      AND NOT EXISTS (
          SELECT 1
          FROM public.journal_lines jl
          JOIN public.journal_entries je ON jl.journal_entry_id = je.id
          WHERE jl.account_id = a.id
            AND je.status = 'posted'
            AND je.organization_id = v_org_id
      );

    -- 3. تحديث أرصدة العملاء (Customers)
    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'recalculate_customer_balances' AND pronamespace = 'public'::regnamespace) THEN
        BEGIN
            PERFORM public.recalculate_customer_balances(v_org_id);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;

    -- 4. تحديث أرصدة الموردين (Suppliers)
    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'recalculate_supplier_balances' AND pronamespace = 'public'::regnamespace) THEN
        BEGIN
            PERFORM public.recalculate_supplier_balances(v_org_id);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;

    -- 5. تشغيل المطابقة الذاتية فقط عند الاستدعاء المباشر من شاشة التدقيق وليس أثناء العمليات التشغيلية أو من داخل المطابقة
    IF NOT v_is_internal_recalc
       AND COALESCE(current_setting('app.in_auto_reconcile', true), '') <> 'true'
       AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'auto_reconcile_all_vouchers_with_gl' AND pronamespace = 'public'::regnamespace) THEN
        BEGIN
            PERFORM public.auto_reconcile_all_vouchers_with_gl(v_org_id);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.recalculate_all_system_balances(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalculate_all_system_balances(uuid) TO authenticated, service_role;


-- ==============================================================================
-- 2️⃣ ترقية auto_reconcile_all_vouchers_with_gl: منع التكرار اللانهائي + دعم العملات + استبعاد المرفوض/المسودة
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.auto_reconcile_all_vouchers_with_gl(
    p_org_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_org_id uuid;
    v_pv record;
    v_rv record;
    v_fixed_pv integer := 0;
    v_fixed_rv integer := 0;
    v_mismatched_pv integer := 0;
    v_mismatched_rv integer := 0;
    v_debit_acc_id uuid;
    v_credit_acc_id uuid;
    v_entry_treasury_acc_id uuid;
    v_entry_amount numeric;
    v_expected_amount numeric;
    v_ex_rate numeric;
BEGIN
    IF COALESCE(current_setting('app.in_auto_reconcile', true), '') = 'true' THEN
        RETURN jsonb_build_object('success', true, 'skipped_recursive_call', true);
    END IF;

    v_org_id := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
    IF v_org_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'تعذر تحديد المنظمة.');
    END IF;

    PERFORM set_config('app.in_auto_reconcile', 'true', true);

    -- أ. فحص وإصلاح سندات الصرف المعتمدة فقط (مع مراعاة سعر الصرف)
    FOR v_pv IN
        SELECT pv.*
        FROM public.payment_vouchers pv
        WHERE pv.organization_id = v_org_id
          AND pv.deleted_at IS NULL
          AND (pv.status IS NULL OR LOWER(pv.status) NOT IN ('rejected', 'cancelled', 'draft', 'pending_approval'))
          AND (pv.notes IS NULL OR (pv.notes NOT LIKE '[مرفوض%' AND pv.notes NOT LIKE '[معلق للاعتماد%'))
    LOOP
        v_ex_rate := COALESCE(NULLIF((to_jsonb(v_pv)->>'exchange_rate')::numeric, 0), 1);
        v_expected_amount := ROUND(COALESCE(v_pv.amount, 0) * v_ex_rate, 4);

        SELECT jl.account_id, jl.credit INTO v_entry_treasury_acc_id, v_entry_amount
        FROM public.journal_lines jl
        JOIN public.journal_entries je ON jl.journal_entry_id = je.id
        WHERE je.id = v_pv.related_journal_entry_id
          AND jl.credit > 0
        LIMIT 1;

        IF v_entry_treasury_acc_id IS NULL
           OR v_entry_treasury_acc_id <> v_pv.treasury_account_id
           OR ABS(COALESCE(v_entry_amount, 0) - v_expected_amount) > 0.05 THEN

            v_mismatched_pv := v_mismatched_pv + 1;

            SELECT account_id INTO v_debit_acc_id
            FROM public.journal_lines
            WHERE journal_entry_id = v_pv.related_journal_entry_id AND debit > 0
            LIMIT 1;

            IF v_debit_acc_id IS NULL THEN
                IF v_pv.supplier_id IS NOT NULL THEN
                    SELECT id INTO v_debit_acc_id FROM public.accounts
                    WHERE organization_id = v_pv.organization_id AND is_group = false AND (code = '201' OR code LIKE '201%') LIMIT 1;
                ELSE
                    SELECT id INTO v_debit_acc_id FROM public.accounts
                    WHERE organization_id = v_pv.organization_id AND is_group = false AND (code = '5251' OR code LIKE '5%') LIMIT 1;
                END IF;
            END IF;

            IF v_debit_acc_id IS NOT NULL AND v_pv.treasury_account_id IS NOT NULL THEN
                BEGIN
                    PERFORM public.approve_payment_voucher(v_pv.id, v_debit_acc_id);
                    v_fixed_pv := v_fixed_pv + 1;
                EXCEPTION WHEN OTHERS THEN
                    NULL;
                END;
            END IF;
        END IF;
    END LOOP;

    -- ب. فحص وإصلاح سندات القبض المعتمدة فقط (مع مراعاة سعر الصرف)
    FOR v_rv IN
        SELECT rv.*
        FROM public.receipt_vouchers rv
        WHERE rv.organization_id = v_org_id
          AND rv.deleted_at IS NULL
          AND (rv.status IS NULL OR LOWER(rv.status) NOT IN ('rejected', 'cancelled', 'draft', 'pending_approval'))
          AND (rv.notes IS NULL OR (rv.notes NOT LIKE '[مرفوض%' AND rv.notes NOT LIKE '[معلق للاعتماد%'))
    LOOP
        v_ex_rate := COALESCE(NULLIF((to_jsonb(v_rv)->>'exchange_rate')::numeric, 0), 1);
        v_expected_amount := ROUND(COALESCE(v_rv.amount, 0) * v_ex_rate, 4);

        SELECT jl.account_id, jl.debit INTO v_entry_treasury_acc_id, v_entry_amount
        FROM public.journal_lines jl
        JOIN public.journal_entries je ON jl.journal_entry_id = je.id
        WHERE je.id = v_rv.related_journal_entry_id
          AND jl.debit > 0
        LIMIT 1;

        IF v_entry_treasury_acc_id IS NULL
           OR v_entry_treasury_acc_id <> v_rv.treasury_account_id
           OR ABS(COALESCE(v_entry_amount, 0) - v_expected_amount) > 0.05 THEN

            v_mismatched_rv := v_mismatched_rv + 1;

            SELECT account_id INTO v_credit_acc_id
            FROM public.journal_lines
            WHERE journal_entry_id = v_rv.related_journal_entry_id AND credit > 0
            LIMIT 1;

            IF v_credit_acc_id IS NULL THEN
                SELECT id INTO v_credit_acc_id FROM public.accounts
                WHERE organization_id = v_rv.organization_id AND is_group = false AND (code = '1221' OR code LIKE '1221%') LIMIT 1;
            END IF;

            IF v_credit_acc_id IS NOT NULL AND v_rv.treasury_account_id IS NOT NULL THEN
                BEGIN
                    PERFORM public.approve_receipt_voucher(v_rv.id, v_credit_acc_id);
                    v_fixed_rv := v_fixed_rv + 1;
                EXCEPTION WHEN OTHERS THEN
                    NULL;
                END;
            END IF;
        END IF;
    END LOOP;

    -- ج. تحديث الأرصدة مرة واحدة بعد إصلاح السندات (app.in_auto_reconcile = 'true' يمنع التكرار)
    IF (v_fixed_pv > 0 OR v_fixed_rv > 0) AND EXISTS (
        SELECT 1 FROM pg_proc WHERE proname = 'recalculate_all_system_balances' AND pronamespace = 'public'::regnamespace
    ) THEN
        PERFORM set_config('app.internal_balance_recalc', 'true', true);
        PERFORM public.recalculate_all_system_balances(v_org_id);
        PERFORM set_config('app.internal_balance_recalc', 'false', true);
    END IF;

    PERFORM set_config('app.in_auto_reconcile', 'false', true);

    RETURN jsonb_build_object(
        'success', true,
        'organization_id', v_org_id,
        'mismatched_payment_vouchers', v_mismatched_pv,
        'fixed_payment_vouchers', v_fixed_pv,
        'mismatched_receipt_vouchers', v_mismatched_rv,
        'fixed_receipt_vouchers', v_fixed_rv
    );
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.internal_balance_recalc', 'false', true);
        PERFORM set_config('app.in_auto_reconcile', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_reconcile_all_vouchers_with_gl(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auto_reconcile_all_vouchers_with_gl(uuid) TO authenticated, service_role;


-- ==============================================================================
-- 3️⃣ تحصين unpost_purchase_invoice: منع مهلة 57014 وتنظيف آمن للقيود وفك الارتباط
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.unpost_purchase_invoice(
    p_invoice_id uuid,
    p_org_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_invoice record;
    v_org_id uuid;
    v_item record;
    v_base_qty numeric;
    v_cancel_mode text := 'direct';
    v_orig_journal_id uuid;
    v_reversal_journal_id uuid;
    v_rev_ref text;
    v_line record;
    v_caller_role text;
    v_caller_id uuid := auth.uid();
BEGIN
    SELECT * INTO v_invoice FROM public.purchase_invoices WHERE id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'فاتورة المشتريات غير موجودة (ID: %)', p_invoice_id;
    END IF;

    IF p_org_id IS NOT NULL AND v_invoice.organization_id IS NOT NULL AND p_org_id IS DISTINCT FROM v_invoice.organization_id THEN
        RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: معرف المنشأة لا يطابق فاتورة المشتريات.';
    END IF;

    v_org_id := public.validate_tenant_access(COALESCE(v_invoice.organization_id, p_org_id));

    IF v_caller_id IS NOT NULL THEN
        SELECT role INTO v_caller_role FROM public.profiles WHERE id = v_caller_id;
        IF COALESCE(v_caller_role, '') NOT IN ('super_admin', 'admin', 'manager', 'accountant', 'owner') THEN
            RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: لا تملك الصلاحية المحاسبية اللازمة لإلغاء ترحيل فواتير المشتريات.';
        END IF;
    END IF;

    IF v_invoice.status = 'draft' THEN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);
        IF v_invoice.related_journal_entry_id IS NOT NULL THEN
            UPDATE public.purchase_invoices SET related_journal_entry_id = NULL WHERE id = p_invoice_id AND organization_id = v_org_id;
            UPDATE public.journal_entries SET status = 'draft', is_posted = false WHERE id = v_invoice.related_journal_entry_id AND organization_id = v_org_id;
            DELETE FROM public.journal_lines WHERE journal_entry_id = v_invoice.related_journal_entry_id;
            DELETE FROM public.journal_entries WHERE id = v_invoice.related_journal_entry_id AND organization_id = v_org_id;
        END IF;
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
        RETURN true;
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    BEGIN
        SELECT COALESCE(cancellation_mode, 'direct') INTO v_cancel_mode
        FROM public.company_settings
        WHERE organization_id = v_org_id LIMIT 1;
    EXCEPTION WHEN OTHERS THEN
        v_cancel_mode := 'direct';
    END;
    v_cancel_mode := COALESCE(v_cancel_mode, 'direct');

    FOR v_item IN
        SELECT product_id, quantity, uom_id
        FROM public.purchase_invoice_items
        WHERE purchase_invoice_id = p_invoice_id AND product_id IS NOT NULL AND quantity > 0
    LOOP
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'uom_convert' AND pronamespace = 'public'::regnamespace) THEN
                v_base_qty := public.uom_convert(
                    v_item.quantity,
                    v_item.uom_id,
                    (SELECT base_uom_id FROM public.products WHERE id = v_item.product_id AND organization_id = v_org_id)
                );
            ELSE
                v_base_qty := v_item.quantity;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            v_base_qty := v_item.quantity;
        END;

        IF v_base_qty IS NULL OR v_base_qty <= 0 THEN
            v_base_qty := v_item.quantity;
        END IF;

        IF v_invoice.warehouse_id IS NOT NULL THEN
            UPDATE public.products
            SET stock = GREATEST(0, COALESCE(stock, 0) - v_base_qty),
                warehouse_stock = jsonb_set(
                    COALESCE(warehouse_stock, '{}'::jsonb),
                    ARRAY[v_invoice.warehouse_id::text],
                    to_jsonb(GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(warehouse_stock->>v_invoice.warehouse_id::text, '')), '')::numeric, 0) - v_base_qty))
                )
            WHERE id = v_item.product_id AND organization_id = v_org_id;
        ELSE
            UPDATE public.products
            SET stock = GREATEST(0, COALESCE(stock, 0) - v_base_qty)
            WHERE id = v_item.product_id AND organization_id = v_org_id;
        END IF;
    END LOOP;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stock_ledger') THEN
        DELETE FROM public.stock_ledger WHERE voucher_id = p_invoice_id AND organization_id = v_org_id;
    END IF;

    v_orig_journal_id := v_invoice.related_journal_entry_id;
    IF v_orig_journal_id IS NULL THEN
        SELECT id INTO v_orig_journal_id
        FROM public.journal_entries
        WHERE organization_id = v_org_id
          AND ((related_document_id = p_invoice_id AND related_document_type = 'purchase_invoice')
               OR reference = v_invoice.invoice_number)
        ORDER BY created_at DESC
        LIMIT 1;
    END IF;

    -- فك الارتباط أولاً لضمان عدم تعثر حذف القيد بأي قيد مرجعي (FK)
    IF v_invoice.related_journal_entry_id IS NOT NULL THEN
        UPDATE public.purchase_invoices
        SET related_journal_entry_id = NULL
        WHERE id = p_invoice_id AND organization_id = v_org_id;
    END IF;

    IF v_orig_journal_id IS NOT NULL THEN
        IF v_cancel_mode = 'reversal' THEN
            v_rev_ref := 'REV-PUR-' || COALESCE(v_invoice.invoice_number, '-');
            IF EXISTS (
                SELECT 1 FROM public.journal_entries
                WHERE organization_id = v_org_id AND reference = v_rev_ref
            ) THEN
                v_rev_ref := v_rev_ref || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
            END IF;

            INSERT INTO public.journal_entries (
                transaction_date, description, reference, status, organization_id, is_posted, related_document_id, related_document_type
            ) VALUES (
                CURRENT_DATE,
                'قيد تسوية عكسي لإلغاء فاتورة مشتريات رقم ' || COALESCE(v_invoice.invoice_number, '-'),
                v_rev_ref,
                'draft', v_org_id, false, p_invoice_id, 'purchase_invoice_reversal'
            ) RETURNING id INTO v_reversal_journal_id;

            FOR v_line IN SELECT * FROM public.journal_lines WHERE journal_entry_id = v_orig_journal_id LOOP
                INSERT INTO public.journal_lines (
                    journal_entry_id, account_id, debit, credit, description, organization_id
                ) VALUES (
                    v_reversal_journal_id, v_line.account_id, v_line.credit, v_line.debit,
                    'عكس أثر: ' || COALESCE(v_line.description, ''), v_org_id
                );
            END LOOP;

            UPDATE public.journal_entries SET status = 'posted', is_posted = true WHERE id = v_reversal_journal_id;
            UPDATE public.journal_entries SET status = 'reversed', is_posted = false WHERE id = v_orig_journal_id;
        ELSE
            UPDATE public.journal_entries SET status = 'draft', is_posted = false WHERE id = v_orig_journal_id;
            DELETE FROM public.journal_lines WHERE journal_entry_id = v_orig_journal_id;
            DELETE FROM public.journal_entries WHERE id = v_orig_journal_id;
        END IF;
    END IF;

    IF v_cancel_mode != 'reversal' AND v_invoice.invoice_number IS NOT NULL THEN
        UPDATE public.journal_entries SET status = 'draft', is_posted = false
        WHERE organization_id = v_org_id AND (reference = v_invoice.invoice_number OR related_document_id = p_invoice_id);

        DELETE FROM public.journal_lines
        WHERE journal_entry_id IN (
            SELECT id FROM public.journal_entries
            WHERE organization_id = v_org_id AND (reference = v_invoice.invoice_number OR related_document_id = p_invoice_id)
        );

        DELETE FROM public.journal_entries
        WHERE organization_id = v_org_id AND (reference = v_invoice.invoice_number OR related_document_id = p_invoice_id);
    END IF;

    UPDATE public.purchase_invoices
    SET status = 'draft',
        related_journal_entry_id = NULL
    WHERE id = p_invoice_id AND organization_id = v_org_id;

    IF v_invoice.supplier_id IS NOT NULL THEN
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'update_single_supplier_balance' AND pronamespace = 'public'::regnamespace) THEN
                PERFORM public.update_single_supplier_balance(v_invoice.supplier_id, v_org_id);
            END IF;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'recalculate_all_system_balances' AND pronamespace = 'public'::regnamespace) THEN
        PERFORM set_config('app.internal_balance_recalc', 'true', true);
        PERFORM public.recalculate_all_system_balances(v_org_id);
        PERFORM set_config('app.internal_balance_recalc', 'false', true);
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    RETURN true;
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.internal_balance_recalc', 'false', true);
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.unpost_purchase_invoice(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unpost_purchase_invoice(uuid, uuid) TO authenticated, service_role;


DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_schema_migrations') THEN
        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2026-12-14_fix_unpost_purchase_invoice_500_and_reconcile_recursion',
            '2026-12-14_fix_unpost_purchase_invoice_500_and_reconcile_recursion.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
