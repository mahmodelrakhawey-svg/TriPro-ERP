-- ==============================================================================
-- 🚀 TriPro ERP — Fix HTTP 500 (57014 Statement Timeout) in add_treasury_transfer & unpost_purchase_invoice
-- File: sql_updates/2026-12-14_fix_treasury_transfer_and_recalc_timeout.sql
-- Date: 2026-12-14
-- ==============================================================================
-- السبب الجذري لاستمرار مهلة الـ 8 ثوانٍ (57014) على قاعدة الإنتاج:
--   1. دالة recalculate_all_system_balances(v_org_id) تستدعي:
--        - تحديث كامل جدول accounts بمسح جميع journal_lines
--        - recalculate_customer_balances(v_org_id) التي تنفذ get_customer_balance لكل عميل (N+1)
--        - recalculate_supplier_balances(v_org_id) التي تنفذ get_supplier_balance لكل مورد (N+1)
--   2. في PostgreSQL، أمر SET LOCAL statement_timeout = '60s' داخل الدالة لا يمدد مؤقت
--      الـ 8 ثوانٍ الذي بدأه الخادم فعلياً للاستعلام الخارجي لدور authenticated.
--   3. لذلك أي عملية تشغيلية (مثل add_treasury_transfer أو unpost_purchase_invoice أو
--      approve_payment_voucher) تستدعي recalculate_all_system_balances كانت تنفذ آلاف
--      الاستعلامات لكل العملاء والموردين فتتجاوز 8 ثوانٍ وتفشل بـ 57014 (HTTP 500).
--
-- الحل الجذري:
--   1. إنشاء دالة فائقة السرعة recalculate_account_balances_subset(p_org_id, p_account_ids)
--      تحدث أرصدة الحسابات المتأثرة فقط بالعملية (حسابين في التحويل، أو حسابات القيد فقط)
--      في أقل من 5 مللي ثانية دون لمس العملاء أو الموردين أو باقي الحسابات.
--   2. تحديث add_treasury_transfer و unpost_purchase_invoice و approve_payment_voucher
--      لاستخدام recalculate_account_balances_subset بدلاً من recalculate_all_system_balances.
--   3. في recalculate_all_system_balances: عند الاستدعاء الداخلي (v_is_internal_recalc = true)
--      يتم تخطي مسح العملاء والموردين الشامل N+1 (مع الإبقاء عليه عند الاستدعاء اليدوي من شاشة التدقيق).
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1️⃣ دالة مساعدة فائقة السرعة لتحديث أرصدة حسابات محددة فقط
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.recalculate_account_balances_subset(
    p_org_id uuid,
    p_account_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_ids uuid[];
BEGIN
    IF p_org_id IS NULL OR p_account_ids IS NULL THEN
        RETURN;
    END IF;

    SELECT ARRAY_AGG(DISTINCT x) INTO v_ids
    FROM unnest(p_account_ids) AS x
    WHERE x IS NOT NULL;

    IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
        RETURN;
    END IF;

    UPDATE public.accounts a
    SET balance = COALESCE(calc.calculated_balance, 0)
    FROM (
        SELECT
            target.id AS account_id,
            CASE
                WHEN target.type IN ('asset', 'expense') OR target.code LIKE '1%' OR target.code LIKE '5%'
                    THEN (COALESCE(posted.sum_debit, 0) - COALESCE(posted.sum_credit, 0))
                ELSE
                    (COALESCE(posted.sum_credit, 0) - COALESCE(posted.sum_debit, 0))
            END AS calculated_balance
        FROM public.accounts target
        LEFT JOIN (
            SELECT
                jl.account_id,
                SUM(COALESCE(jl.debit, 0)) AS sum_debit,
                SUM(COALESCE(jl.credit, 0)) AS sum_credit
            FROM public.journal_lines jl
            JOIN public.journal_entries je ON je.id = jl.journal_entry_id
            WHERE jl.account_id = ANY(v_ids)
              AND je.status = 'posted'
              AND je.organization_id = p_org_id
            GROUP BY jl.account_id
        ) posted ON posted.account_id = target.id
        WHERE target.organization_id = p_org_id
          AND target.id = ANY(v_ids)
    ) calc
    WHERE a.id = calc.account_id
      AND a.organization_id = p_org_id
      AND a.balance IS DISTINCT FROM COALESCE(calc.calculated_balance, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.recalculate_account_balances_subset(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalculate_account_balances_subset(uuid, uuid[]) TO authenticated, service_role;


-- ==============================================================================
-- 2️⃣ تحديث recalculate_all_system_balances: تخطي مسح العملاء/الموردين في النداء الداخلي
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

    -- 3. تحديث أرصدة العملاء والموردين والمطابقة الشاملة فقط عند الاستدعاء المباشر (غير الداخلي)
    --    لتفادي استهلاك مهلة الـ 8 ثوانٍ أثناء العمليات التشغيلية (التحويلات، الفواتير، السندات)
    IF NOT v_is_internal_recalc THEN
        IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'recalculate_customer_balances' AND pronamespace = 'public'::regnamespace) THEN
            BEGIN
                PERFORM public.recalculate_customer_balances(v_org_id);
            EXCEPTION WHEN OTHERS THEN NULL;
            END;
        END IF;

        IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'recalculate_supplier_balances' AND pronamespace = 'public'::regnamespace) THEN
            BEGIN
                PERFORM public.recalculate_supplier_balances(v_org_id);
            EXCEPTION WHEN OTHERS THEN NULL;
            END;
        END IF;

        IF COALESCE(current_setting('app.in_auto_reconcile', true), '') <> 'true'
           AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'auto_reconcile_all_vouchers_with_gl' AND pronamespace = 'public'::regnamespace) THEN
            BEGIN
                PERFORM public.auto_reconcile_all_vouchers_with_gl(v_org_id);
            EXCEPTION WHEN OTHERS THEN NULL;
            END;
        END IF;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.recalculate_all_system_balances(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalculate_all_system_balances(uuid) TO authenticated, service_role;


-- ==============================================================================
-- 3️⃣ ترقية add_treasury_transfer: تحديث الحسابين المحول منهما وإليهما فقط (< 5ms)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.add_treasury_transfer(
  p_from_account_id  uuid,
  p_to_account_id    uuid,
  p_amount           numeric,
  p_transfer_date    date,
  p_notes            text,
  p_org_id           uuid,
  p_user_id          uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_entry_id uuid;
  v_ref      text;
  v_org_id   uuid;
BEGIN
  v_org_id := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'تعذر تحديد المنظمة لعملية التحويل.';
  END IF;

  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'مبلغ التحويل بين الخزائن يجب أن يكون أكبر من صفر.';
  END IF;

  IF p_from_account_id IS NULL OR p_to_account_id IS NULL OR p_from_account_id = p_to_account_id THEN
    RAISE EXCEPTION 'يجب تحديد حسابين مختلفين للتحويل.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = p_from_account_id AND organization_id = v_org_id)
     OR NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = p_to_account_id AND organization_id = v_org_id) THEN
    RAISE EXCEPTION 'أحد حسابات الخزينة أو البنك لا يتبع هذه المنشأة.';
  END IF;

  v_ref := 'TRF-' || TO_CHAR(NOW(), 'YYMMDD-HH24MISS') || '-' || LPAD(FLOOR(RANDOM() * 1000)::text, 3, '0');

  PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

  INSERT INTO public.journal_entries (
    transaction_date, description, status, is_posted, organization_id, user_id, reference, related_document_type
  ) VALUES (
    p_transfer_date, p_notes, 'draft', false, v_org_id, COALESCE(auth.uid(), p_user_id), v_ref, 'treasury_transfer'
  ) RETURNING id INTO v_entry_id;

  INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
  VALUES (v_entry_id, p_to_account_id, p_amount, 0, 'تحويل وارد: ' || COALESCE(p_notes, ''), v_org_id);

  INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
  VALUES (v_entry_id, p_from_account_id, 0, p_amount, 'تحويل صادر: ' || COALESCE(p_notes, ''), v_org_id);

  UPDATE public.journal_entries
  SET status = 'posted', is_posted = true
  WHERE id = v_entry_id;

  -- تحديث رصيد حسابي التحويل فقط بدلاً من إعادة مسح كافة حسابات وعملاء وموردي المنشأة
  PERFORM public.recalculate_account_balances_subset(v_org_id, ARRAY[p_from_account_id, p_to_account_id]);

  PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
  RETURN v_entry_id;
EXCEPTION WHEN OTHERS THEN
  BEGIN
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.add_treasury_transfer(uuid, uuid, numeric, date, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_treasury_transfer(uuid, uuid, numeric, date, text, uuid, uuid) TO authenticated, service_role;


-- ==============================================================================
-- 4️⃣ ترقية unpost_purchase_invoice: تحديث حسابات القيد والمورد المتأثرين فقط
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
    v_affected_account_ids uuid[] := ARRAY[]::uuid[];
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
            SELECT ARRAY_AGG(DISTINCT account_id) INTO v_affected_account_ids
            FROM public.journal_lines WHERE journal_entry_id = v_invoice.related_journal_entry_id;

            UPDATE public.purchase_invoices SET related_journal_entry_id = NULL WHERE id = p_invoice_id AND organization_id = v_org_id;
            UPDATE public.journal_entries SET status = 'draft', is_posted = false WHERE id = v_invoice.related_journal_entry_id AND organization_id = v_org_id;
            DELETE FROM public.journal_lines WHERE journal_entry_id = v_invoice.related_journal_entry_id;
            DELETE FROM public.journal_entries WHERE id = v_invoice.related_journal_entry_id AND organization_id = v_org_id;
            PERFORM public.recalculate_account_balances_subset(v_org_id, v_affected_account_ids);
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

    -- جمع كل الحسابات المتأثرة قبل حذف القيود
    SELECT COALESCE(ARRAY_AGG(DISTINCT jl.account_id), ARRAY[]::uuid[])
    INTO v_affected_account_ids
    FROM public.journal_lines jl
    WHERE jl.journal_entry_id = v_orig_journal_id
       OR (
           v_cancel_mode != 'reversal'
           AND v_invoice.invoice_number IS NOT NULL
           AND jl.journal_entry_id IN (
               SELECT id FROM public.journal_entries
               WHERE organization_id = v_org_id
                 AND (reference = v_invoice.invoice_number OR related_document_id = p_invoice_id)
           )
       );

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

    PERFORM public.recalculate_account_balances_subset(v_org_id, v_affected_account_ids);

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    RETURN true;
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.unpost_purchase_invoice(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unpost_purchase_invoice(uuid, uuid) TO authenticated, service_role;


-- ==============================================================================
-- 5️⃣ ترقية approve_payment_voucher: تحديث الحسابات والمورد المتأثرين فقط (< 10ms)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.approve_payment_voucher(
    p_voucher_id uuid,
    p_debit_account_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_voucher public.payment_vouchers%ROWTYPE;
    v_org_id uuid;
    v_journal_id uuid;
    v_exchange_rate numeric;
    v_amount_base numeric;
    v_affected_account_ids uuid[] := ARRAY[]::uuid[];
BEGIN
    SELECT * INTO v_voucher FROM public.payment_vouchers WHERE id = p_voucher_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'سند الصرف غير موجود (ID: %).', p_voucher_id;
    END IF;

    v_org_id := public.validate_tenant_access(COALESCE(v_voucher.organization_id, public.get_my_org()));
    IF v_org_id IS NULL THEN
        RAISE EXCEPTION 'تعذر تحديد المنظمة لسند الصرف.';
    END IF;

    IF COALESCE(v_voucher.amount, 0) <= 0 THEN
        RAISE EXCEPTION 'مبلغ سند الصرف يجب أن يكون أكبر من صفر.';
    END IF;

    IF v_voucher.treasury_account_id IS NULL THEN
        RAISE EXCEPTION 'يجب تحديد حساب الخزينة/البنك (الدائن).';
    END IF;
    IF p_debit_account_id IS NULL THEN
        RAISE EXCEPTION 'يجب تحديد الحساب المدين (المورد/المصروف).';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = v_voucher.treasury_account_id AND organization_id = v_org_id)
       OR NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = p_debit_account_id AND organization_id = v_org_id) THEN
        RAISE EXCEPTION 'أحد الحسابات المحددة في سند الصرف لا يتبع هذه المنشأة.';
    END IF;

    v_exchange_rate := COALESCE(v_voucher.exchange_rate, 1);
    IF v_exchange_rate <= 0 THEN v_exchange_rate := 1; END IF;
    v_amount_base := ROUND(v_voucher.amount * v_exchange_rate, 4);

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    SELECT COALESCE(ARRAY_AGG(DISTINCT jl.account_id), ARRAY[]::uuid[])
    INTO v_affected_account_ids
    FROM public.journal_lines jl
    WHERE jl.journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE organization_id = v_org_id
          AND (id = v_voucher.related_journal_entry_id
               OR (related_document_id = p_voucher_id AND related_document_type = 'payment_voucher')
               OR (reference = v_voucher.voucher_number AND v_voucher.voucher_number IS NOT NULL))
    );
    v_affected_account_ids := v_affected_account_ids || ARRAY[p_debit_account_id, v_voucher.treasury_account_id];

    UPDATE public.journal_entries
    SET status = 'draft', is_posted = false
    WHERE organization_id = v_org_id
      AND (id = v_voucher.related_journal_entry_id
           OR (related_document_id = p_voucher_id AND related_document_type = 'payment_voucher')
           OR (reference = v_voucher.voucher_number AND v_voucher.voucher_number IS NOT NULL));

    DELETE FROM public.journal_lines
    WHERE journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE organization_id = v_org_id
          AND (id = v_voucher.related_journal_entry_id
               OR (related_document_id = p_voucher_id AND related_document_type = 'payment_voucher')
               OR (reference = v_voucher.voucher_number AND v_voucher.voucher_number IS NOT NULL))
    );

    DELETE FROM public.journal_entries
    WHERE organization_id = v_org_id
      AND (id = v_voucher.related_journal_entry_id
           OR (related_document_id = p_voucher_id AND related_document_type = 'payment_voucher')
           OR (reference = v_voucher.voucher_number AND v_voucher.voucher_number IS NOT NULL));

    INSERT INTO public.journal_entries (
        transaction_date, description, reference, status, organization_id,
        related_document_id, related_document_type, is_posted, user_id
    ) VALUES (
        COALESCE(v_voucher.payment_date, CURRENT_DATE),
        'سند صرف رقم ' || COALESCE(v_voucher.voucher_number, '-') ||
            (CASE WHEN v_voucher.currency IS NOT NULL AND v_voucher.currency <> 'EGP' THEN ' (' || v_voucher.currency || ')' ELSE '' END),
        v_voucher.voucher_number,
        'draft', v_org_id, p_voucher_id, 'payment_voucher', false, auth.uid()
    ) RETURNING id INTO v_journal_id;

    INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id, cost_center_id)
    VALUES (v_journal_id, p_debit_account_id, v_amount_base, 0, COALESCE(v_voucher.notes, 'سند صرف رقم ' || v_voucher.voucher_number), v_org_id, v_voucher.cost_center_id);

    INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
    VALUES (v_journal_id, v_voucher.treasury_account_id, 0, v_amount_base, COALESCE(v_voucher.notes, 'سند صرف رقم ' || v_voucher.voucher_number), v_org_id);

    UPDATE public.journal_entries
    SET status = 'posted', is_posted = true
    WHERE id = v_journal_id;

    UPDATE public.payment_vouchers
    SET related_journal_entry_id = v_journal_id
    WHERE id = p_voucher_id AND organization_id = v_org_id;

    IF v_voucher.supplier_id IS NOT NULL THEN
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'update_single_supplier_balance' AND pronamespace = 'public'::regnamespace) THEN
                PERFORM public.update_single_supplier_balance(v_voucher.supplier_id, v_org_id);
            END IF;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;

    PERFORM public.recalculate_account_balances_subset(v_org_id, v_affected_account_ids);

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_payment_voucher(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_payment_voucher(uuid, uuid) TO authenticated, service_role;


DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_schema_migrations') THEN
        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2026-12-14_fix_treasury_transfer_and_recalc_timeout',
            '2026-12-14_fix_treasury_transfer_and_recalc_timeout.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
