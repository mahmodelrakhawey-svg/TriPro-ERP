-- ==============================================================================
-- 🛡️ TriPro ERP — Fix Invalid UUID Cast ("acc-supp") on Invoice Posting
-- File: sql_updates/2026-12-27_fix_purchase_invoice_acc_supp_uuid_cast.sql
-- Date: 2026-12-27
-- ==============================================================================
-- المشكلة:
--   1. تسرب معرفات حسابات الأوفلاين الوهمية (مثل "acc-supp", "acc-cash", "acc-cust"...)
--      إلى company_settings.account_mappings عند تعذر جلب شجرة الحسابات.
--   2. قيام approve_purchase_invoice و approve_invoice بتحويل v_mappings->>'...'
--      مباشرة إلى ::uuid بدلاً من public.safe_cast_uuid(...)، مما يسبب خطأ:
--      invalid input syntax for type uuid: "acc-supp" عند ترحيل فاتورة المشتريات.
-- الإصلاح:
--   1. تنظيف أي معرفات أوفلاين وهمية (acc-*) من company_settings.account_mappings.
--   2. تحديث approve_purchase_invoice و approve_invoice لاستخدام safe_cast_uuid
--      مع التحقق من تبعية الحساب للمنشأة وحل الحساب الفرعي (resolve_leaf_account).
-- ==============================================================================

BEGIN;

-- 1️⃣ ضمان وجود دوال safe_cast_uuid و resolve_leaf_account
CREATE OR REPLACE FUNCTION public.safe_cast_uuid(p_val text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
    IF p_val IS NULL OR btrim(p_val) = '' THEN
        RETURN NULL;
    END IF;
    RETURN p_val::uuid;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$$;
GRANT EXECUTE ON FUNCTION public.safe_cast_uuid(text) TO authenticated, service_role, anon;

CREATE OR REPLACE FUNCTION public.resolve_leaf_account(p_account_id uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_child_id uuid;
    v_is_group boolean;
BEGIN
    IF p_account_id IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT is_group INTO v_is_group FROM public.accounts WHERE id = p_account_id;
    IF v_is_group IS NOT TRUE THEN
        RETURN p_account_id;
    END IF;

    SELECT id INTO v_child_id
    FROM public.accounts
    WHERE parent_id = p_account_id AND (is_group IS FALSE OR is_group IS NULL)
    ORDER BY code ASC
    LIMIT 1;

    RETURN COALESCE(v_child_id, p_account_id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.resolve_leaf_account(uuid) TO authenticated, service_role, anon;

-- 2️⃣ تنظيف معرفات حسابات الأوفلاين الوهمية المتسربة في company_settings.account_mappings
DO $$
DECLARE
    v_rec record;
    v_cleaned jsonb;
    v_key text;
    v_val text;
    v_changed boolean;
BEGIN
    FOR v_rec IN
        SELECT id, account_mappings
        FROM public.company_settings
        WHERE account_mappings IS NOT NULL
          AND jsonb_typeof(account_mappings) = 'object'
    LOOP
        v_cleaned := v_rec.account_mappings;
        v_changed := false;

        FOR v_key, v_val IN
            SELECT key, value
            FROM jsonb_each_text(v_rec.account_mappings)
        LOOP
            IF v_val IN ('acc-cash', 'acc-bank', 'acc-sales', 'acc-vat', 'acc-cogs', 'acc-cust', 'acc-supp', 'acc-inv') THEN
                v_cleaned := v_cleaned - v_key;
                v_changed := true;
            END IF;
        END LOOP;

        IF v_changed THEN
            UPDATE public.company_settings
            SET account_mappings = v_cleaned,
                updated_at = NOW()
            WHERE id = v_rec.id;
        END IF;
    END LOOP;
END $$;

-- 3️⃣ تحصين approve_invoice ضد القيم غير الصالحة لـ UUID في account_mappings
CREATE OR REPLACE FUNCTION public.approve_invoice(
    p_invoice_id uuid,
    p_org_id uuid DEFAULT NULL,
    p_warehouse_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_invoice record;
    v_item record;
    v_org_id uuid;
    v_wh_id uuid;
    v_base_qty numeric;
    v_inventory_acc_id uuid;
    v_cogs_acc_id uuid;
    v_vat_acc_id uuid;
    v_customer_acc_id uuid;
    v_sales_acc_id uuid;
    v_discount_acc_id uuid;
    v_journal_id uuid;
    v_mappings jsonb;
    v_total_cost numeric := 0;
    v_discount_amount numeric := 0;
    v_sales_credit numeric := 0;
    v_entry_diff numeric := 0;
    v_locked_stock numeric;
    v_locked_wh_stock jsonb;
    v_available_wh_stock numeric;
    v_allow_negative_stock boolean := false;
BEGIN
    SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'فاتورة المبيعات غير موجودة (ID: %)', p_invoice_id;
    END IF;

    IF p_org_id IS NOT NULL AND v_invoice.organization_id IS NOT NULL AND p_org_id IS DISTINCT FROM v_invoice.organization_id THEN
        RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: معرف المنشأة لا يطابق فاتورة المبيعات.';
    END IF;

    v_org_id := public.validate_tenant_access(COALESCE(v_invoice.organization_id, p_org_id));
    IF v_org_id IS NULL THEN
        RAISE EXCEPTION 'تعذر تحديد هوية المنظمة لفاتورة المبيعات.';
    END IF;

    IF v_invoice.status IN ('posted', 'paid') THEN
        RETURN;
    END IF;

    IF COALESCE(v_invoice.total_amount, 0) < 0 OR COALESCE(v_invoice.tax_amount, 0) < 0 OR COALESCE(v_invoice.subtotal, 0) < 0 THEN
        RAISE EXCEPTION 'قيم الفاتورة (الإجمالي/الضريبة/الصافي) لا يمكن أن تكون سالبة.';
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    SELECT COALESCE(allow_negative_stock, false) INTO v_allow_negative_stock
    FROM public.company_settings
    WHERE organization_id = v_org_id LIMIT 1;
    v_allow_negative_stock := COALESCE(v_allow_negative_stock, false);

    v_wh_id := COALESCE(p_warehouse_id, v_invoice.warehouse_id, (SELECT id FROM public.warehouses WHERE organization_id = v_org_id LIMIT 1));
    IF v_wh_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_wh_id AND organization_id = v_org_id) THEN
        RAISE EXCEPTION 'المستودع المحدد لا يتبع هذه المنشأة.';
    END IF;

    SELECT account_mappings INTO v_mappings FROM public.company_settings WHERE organization_id = v_org_id;
    v_inventory_acc_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'INVENTORY_FINISHED_GOODS') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'INVENTORY_RAW_MATERIALS') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'INVENTORY') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('103', '10301', '10302', '1105') AND organization_id = v_org_id AND COALESCE(is_group, false) = false ORDER BY CASE code WHEN '10302' THEN 1 WHEN '103' THEN 2 WHEN '10301' THEN 3 ELSE 4 END LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('103', '10301', '1105') AND organization_id = v_org_id LIMIT 1)
    ));
    v_cogs_acc_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'COGS') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('501', '5101', '511') AND organization_id = v_org_id AND COALESCE(is_group, false) = false ORDER BY code LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('501', '5101', '511') AND organization_id = v_org_id LIMIT 1)
    ));
    v_vat_acc_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'VAT_OUTPUT') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'VAT') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('2231', '202', '2103', '20201') AND organization_id = v_org_id AND COALESCE(is_group, false) = false ORDER BY CASE code WHEN '2231' THEN 1 WHEN '202' THEN 2 WHEN '2103' THEN 3 ELSE 4 END LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('2231', '202', '2103', '20201') AND organization_id = v_org_id LIMIT 1)
    ));
    v_customer_acc_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'CUSTOMERS') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('1221', '102', '1102', '10201') AND organization_id = v_org_id AND COALESCE(is_group, false) = false ORDER BY CASE code WHEN '1221' THEN 1 WHEN '102' THEN 2 WHEN '1102' THEN 3 ELSE 4 END LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('1221', '102', '1102', '10201') AND organization_id = v_org_id LIMIT 1)
    ));
    v_sales_acc_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'SALES_REVENUE') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('411', '401', '4101') AND organization_id = v_org_id AND COALESCE(is_group, false) = false ORDER BY CASE code WHEN '411' THEN 1 WHEN '401' THEN 2 ELSE 3 END LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('411', '401', '4101') AND organization_id = v_org_id LIMIT 1)
    ));

    v_discount_acc_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'SALES_DISCOUNT') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE organization_id = v_org_id AND code = (v_mappings->>'SALES_DISCOUNT') LIMIT 1),
        (SELECT id FROM public.accounts WHERE organization_id = v_org_id AND code IN ('413', '4102') LIMIT 1),
        (SELECT id FROM public.accounts WHERE organization_id = v_org_id AND name LIKE '%خصم مسموح به%' LIMIT 1),
        (SELECT id FROM public.accounts WHERE organization_id = v_org_id AND code = '412' LIMIT 1)
    ));

    IF v_discount_acc_id IS NULL THEN
        INSERT INTO public.accounts (code, name, type, is_group, organization_id)
        VALUES ('413', 'خصم مسموح به وعروض ترويجية', 'revenue', false, v_org_id)
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_discount_acc_id;

        IF v_discount_acc_id IS NULL THEN
            SELECT id INTO v_discount_acc_id FROM public.accounts
            WHERE organization_id = v_org_id AND code = '413' LIMIT 1;
        END IF;
    END IF;

    v_discount_amount := GREATEST(
        (COALESCE(v_invoice.subtotal, 0) + COALESCE(v_invoice.tax_amount, 0)) - COALESCE(v_invoice.total_amount, 0),
        COALESCE(v_invoice.discount_amount, 0),
        COALESCE(v_invoice.promo_discount, 0),
        0
    );

    FOR v_item IN
        SELECT ii.*, p.product_type, p.base_uom_id, p.name AS item_name,
               COALESCE(NULLIF(p.weighted_average_cost, 0), NULLIF(p.cost, 0), p.purchase_price, ii.cost, 0) AS item_cost
        FROM public.invoice_items ii
        JOIN public.products p ON ii.product_id = p.id
        WHERE ii.invoice_id = p_invoice_id
          AND p.organization_id = v_org_id
    LOOP
        IF COALESCE(v_item.quantity, 0) <= 0 OR COALESCE(v_item.unit_price, 0) < 0 THEN
            RAISE EXCEPTION 'بنود الفاتورة تحتوي على كمية أو سعر غير صالح.';
        END IF;

        SELECT stock, warehouse_stock
        INTO v_locked_stock, v_locked_wh_stock
        FROM public.products
        WHERE id = v_item.product_id
          AND organization_id = v_org_id
        FOR UPDATE;

        BEGIN
            IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'uom_convert' AND pronamespace = 'public'::regnamespace) THEN
                v_base_qty := public.uom_convert(v_item.quantity, v_item.uom_id, v_item.base_uom_id);
            ELSE
                v_base_qty := v_item.quantity;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            v_base_qty := v_item.quantity;
        END;

        IF COALESCE(v_base_qty, 0) <= 0 THEN
            v_base_qty := GREATEST(v_item.quantity, 0);
        END IF;

        IF UPPER(COALESCE(v_item.product_type, 'STOCK')) <> 'SERVICE' THEN
            IF NOT v_allow_negative_stock THEN
                IF v_wh_id IS NOT NULL THEN
                    v_available_wh_stock := COALESCE((v_locked_wh_stock->>v_wh_id::text)::numeric, 0);
                    IF v_available_wh_stock < v_base_qty THEN
                        RAISE EXCEPTION 'الرصيد غير كافٍ في المستودع للصنف: % (المطلوب: %, المتوفر: %)',
                            v_item.item_name, v_base_qty, v_available_wh_stock;
                    END IF;
                ELSE
                    IF COALESCE(v_locked_stock, 0) < v_base_qty THEN
                        RAISE EXCEPTION 'الرصيد الإجمالي غير كافٍ للصنف: % (المطلوب: %, المتوفر: %)',
                            v_item.item_name, v_base_qty, COALESCE(v_locked_stock, 0);
                    END IF;
                END IF;
            END IF;

            v_total_cost := v_total_cost + (v_base_qty * COALESCE(v_item.item_cost, 0));
            UPDATE public.invoice_items SET cost = v_item.item_cost WHERE id = v_item.id;

            IF v_wh_id IS NOT NULL THEN
                UPDATE public.products
                SET stock = COALESCE(stock, 0) - v_base_qty,
                    warehouse_stock = jsonb_set(
                        COALESCE(warehouse_stock, '{}'::jsonb),
                        ARRAY[v_wh_id::text],
                        to_jsonb(COALESCE((warehouse_stock->>v_wh_id::text)::numeric, 0) - v_base_qty)
                    )
                WHERE id = v_item.product_id AND organization_id = v_org_id;
            ELSE
                UPDATE public.products
                SET stock = COALESCE(stock, 0) - v_base_qty
                WHERE id = v_item.product_id AND organization_id = v_org_id;
            END IF;
        END IF;
    END LOOP;

    UPDATE public.journal_entries
    SET status = 'draft', is_posted = false
    WHERE organization_id = v_org_id
      AND (
          (related_document_id = p_invoice_id AND related_document_type = 'invoice')
          OR id = v_invoice.related_journal_entry_id
          OR (reference = v_invoice.invoice_number AND reference IS NOT NULL)
      );

    DELETE FROM public.journal_lines
    WHERE journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE organization_id = v_org_id
          AND (
              (related_document_id = p_invoice_id AND related_document_type = 'invoice')
              OR id = v_invoice.related_journal_entry_id
              OR (reference = v_invoice.invoice_number AND reference IS NOT NULL)
          )
    );

    DELETE FROM public.journal_entries
    WHERE organization_id = v_org_id
      AND (
          (related_document_id = p_invoice_id AND related_document_type = 'invoice')
          OR id = v_invoice.related_journal_entry_id
          OR (reference = v_invoice.invoice_number AND reference IS NOT NULL)
      );

    INSERT INTO public.journal_entries (
        transaction_date, description, reference, status,
        organization_id, related_document_id, related_document_type, is_posted
    ) VALUES (
        COALESCE(v_invoice.invoice_date, CURRENT_DATE),
        'فاتورة مبيعات رقم ' || COALESCE(v_invoice.invoice_number, p_invoice_id::text),
        v_invoice.invoice_number,
        'draft', v_org_id, p_invoice_id, 'invoice', false
    ) RETURNING id INTO v_journal_id;

    IF v_customer_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_journal_id, v_customer_acc_id, v_invoice.total_amount, 0,
                'استحقاق فاتورة مبيعات رقم ' || COALESCE(v_invoice.invoice_number, ''), v_org_id);
    END IF;

    IF v_discount_amount > 0 AND v_discount_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_journal_id, v_discount_acc_id, v_discount_amount, 0,
                'خصم مسموح به وعروض ترويجية - فاتورة ' || COALESCE(v_invoice.invoice_number, ''), v_org_id);
    END IF;

    IF v_sales_acc_id IS NOT NULL THEN
        IF v_discount_acc_id IS NOT NULL THEN
            v_sales_credit := COALESCE(v_invoice.subtotal, 0);
        ELSE
            v_sales_credit := GREATEST(COALESCE(v_invoice.subtotal, 0) - v_discount_amount, 0);
        END IF;

        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_journal_id, v_sales_acc_id, 0, v_sales_credit,
                'إيراد مبيعات فاتورة رقم ' || COALESCE(v_invoice.invoice_number, ''), v_org_id);
    END IF;

    IF COALESCE(v_invoice.tax_amount, 0) > 0 AND v_vat_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_journal_id, v_vat_acc_id, 0, v_invoice.tax_amount, 'ضريبة مخرجات مبيعات', v_org_id);
    END IF;

    IF v_total_cost > 0 AND v_cogs_acc_id IS NOT NULL AND v_inventory_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES
            (v_journal_id, v_cogs_acc_id, v_total_cost, 0, 'تكلفة بضاعة مباعة - فاتورة ' || COALESCE(v_invoice.invoice_number, ''), v_org_id),
            (v_journal_id, v_inventory_acc_id, 0, v_total_cost, 'صرف مخزون لمبيعات - فاتورة ' || COALESCE(v_invoice.invoice_number, ''), v_org_id);
    END IF;

    SELECT COALESCE(SUM(debit), 0) - COALESCE(SUM(credit), 0)
    INTO v_entry_diff
    FROM public.journal_lines
    WHERE journal_entry_id = v_journal_id;

    IF ABS(v_entry_diff) > 0 AND ABS(v_entry_diff) <= 0.05 THEN
        UPDATE public.journal_lines
        SET debit = debit - v_entry_diff
        WHERE journal_entry_id = v_journal_id AND account_id = v_customer_acc_id;
    END IF;

    UPDATE public.journal_entries
    SET status = 'posted', is_posted = true
    WHERE id = v_journal_id;

    UPDATE public.invoices
    SET status = 'posted',
        related_journal_entry_id = v_journal_id,
        warehouse_id = v_wh_id
    WHERE id = p_invoice_id AND organization_id = v_org_id;

    IF v_invoice.customer_id IS NOT NULL THEN
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'update_single_customer_balance' AND pronamespace = 'public'::regnamespace) THEN
                PERFORM public.update_single_customer_balance(v_invoice.customer_id, v_org_id);
            END IF;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

-- 4️⃣ تحصين approve_purchase_invoice ضد القيم غير الصالحة لـ UUID في account_mappings
CREATE OR REPLACE FUNCTION public.approve_purchase_invoice(
    p_invoice_id uuid,
    p_org_id uuid DEFAULT NULL,
    p_warehouse_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_invoice record;
    v_item record;
    v_org_id uuid;
    v_wh_id uuid;
    v_base_qty numeric;
    v_unit_cost_base numeric;
    v_inventory_acc_id uuid;
    v_vat_in_id uuid;
    v_supplier_acc_id uuid;
    v_purchase_discount_acc_id uuid;
    v_treasury_acc_id uuid;
    v_journal_id uuid;
    v_mappings jsonb;
    v_cur_stock numeric;
    v_cur_cost numeric;
    v_new_wac numeric;
    v_discount_amount numeric := 0;
    v_tax_amount numeric := 0;
    v_total_amount numeric := 0;
    v_paid_amount numeric := 0;
    v_inv_debit_amount numeric := 0;
    v_entry_diff numeric := 0;
    v_raw_price numeric := 0;
BEGIN
    SELECT * INTO v_invoice FROM public.purchase_invoices WHERE id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'فاتورة المشتريات غير موجودة (ID: %)', p_invoice_id;
    END IF;

    IF p_org_id IS NOT NULL AND v_invoice.organization_id IS NOT NULL AND p_org_id IS DISTINCT FROM v_invoice.organization_id THEN
        RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: معرف المنشأة لا يطابق فاتورة المشتريات.';
    END IF;

    v_org_id := public.validate_tenant_access(COALESCE(v_invoice.organization_id, p_org_id));
    IF v_org_id IS NULL THEN
        RAISE EXCEPTION 'تعذر تحديد هوية المنظمة لفاتورة المشتريات.';
    END IF;

    IF v_invoice.status IN ('posted', 'paid') THEN
        RETURN;
    END IF;

    v_discount_amount := COALESCE((to_jsonb(v_invoice)->>'discount_amount')::numeric, 0);
    v_total_amount := COALESCE(v_invoice.total_amount, 0);
    v_tax_amount := COALESCE(v_invoice.tax_amount, 0);
    v_paid_amount := COALESCE(v_invoice.paid_amount, 0);
    v_treasury_acc_id := v_invoice.treasury_account_id;

    IF v_total_amount < 0 OR v_discount_amount < 0 OR v_tax_amount < 0 OR v_paid_amount < 0 THEN
        RAISE EXCEPTION 'قيم فاتورة المشتريات لا يمكن أن تكون سالبة.';
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    v_wh_id := COALESCE(p_warehouse_id, v_invoice.warehouse_id, (SELECT id FROM public.warehouses WHERE organization_id = v_org_id LIMIT 1));
    IF v_wh_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_wh_id AND organization_id = v_org_id) THEN
        RAISE EXCEPTION 'المستودع المحدد لا يتبع هذه المنشأة.';
    END IF;

    v_inv_debit_amount := v_total_amount + v_discount_amount - v_tax_amount;

    SELECT account_mappings INTO v_mappings FROM public.company_settings WHERE organization_id = v_org_id;
    v_inventory_acc_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'INVENTORY_RAW_MATERIALS') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'INVENTORY') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('10301', '103', '1105') AND organization_id = v_org_id AND COALESCE(is_group, false) = false ORDER BY CASE code WHEN '10301' THEN 1 WHEN '103' THEN 2 ELSE 3 END LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('10301', '103', '1105') AND organization_id = v_org_id LIMIT 1)
    ));
    v_vat_in_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'VAT_INPUT') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'VAT') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('1241', '10204', '202', '2103', '2231') AND organization_id = v_org_id AND COALESCE(is_group, false) = false ORDER BY CASE code WHEN '1241' THEN 1 WHEN '10204' THEN 2 WHEN '202' THEN 3 WHEN '2103' THEN 4 ELSE 5 END LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('1241', '10204', '202', '2103', '2231') AND organization_id = v_org_id LIMIT 1)
    ));
    v_supplier_acc_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'SUPPLIERS') AND organization_id = v_org_id LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('20101', '201', '2101', '221', '2201') AND organization_id = v_org_id AND COALESCE(is_group, false) = false ORDER BY CASE code WHEN '20101' THEN 1 WHEN '201' THEN 2 WHEN '2101' THEN 3 WHEN '221' THEN 4 ELSE 5 END LIMIT 1),
        (SELECT id FROM public.accounts WHERE code IN ('20101', '201', '2101') AND organization_id = v_org_id LIMIT 1)
    ));

    IF v_inventory_acc_id IS NULL OR v_supplier_acc_id IS NULL THEN
        RAISE EXCEPTION 'تعذر تحديد حساب المخزون أو حساب الموردين في الدليل المحاسبي للمنشأة.';
    END IF;
    IF v_tax_amount > 0 AND v_vat_in_id IS NULL THEN
        RAISE EXCEPTION 'تعذر تحديد حساب ضريبة القيمة المضافة للمشتريات في الدليل المحاسبي للمنشأة.';
    END IF;

    IF v_discount_amount > 0 THEN
        v_purchase_discount_acc_id := public.resolve_leaf_account(COALESCE(
            (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'PURCHASE_DISCOUNT') AND organization_id = v_org_id LIMIT 1),
            (SELECT id FROM public.accounts WHERE organization_id = v_org_id AND code = (v_mappings->>'PURCHASE_DISCOUNT') LIMIT 1),
            (SELECT id FROM public.accounts WHERE organization_id = v_org_id AND code IN ('513', '5102') LIMIT 1),
            (SELECT id FROM public.accounts WHERE organization_id = v_org_id AND name LIKE '%خصم مكتسب%' LIMIT 1)
        ));

        IF v_purchase_discount_acc_id IS NULL THEN
            INSERT INTO public.accounts (code, name, type, is_group, organization_id)
            VALUES ('513', 'خصم مكتسب على المشتريات', 'cogs', false, v_org_id)
            ON CONFLICT DO NOTHING
            RETURNING id INTO v_purchase_discount_acc_id;

            IF v_purchase_discount_acc_id IS NULL THEN
                SELECT id INTO v_purchase_discount_acc_id FROM public.accounts
                WHERE organization_id = v_org_id AND code = '513' LIMIT 1;
            END IF;
        END IF;
    END IF;

    FOR v_item IN
        SELECT pii.*, p.stock as prod_stock, p.weighted_average_cost, p.cost, p.purchase_price, p.base_uom_id, p.inventory_account_id
        FROM public.purchase_invoice_items pii
        JOIN public.products p ON pii.product_id = p.id
        WHERE pii.purchase_invoice_id = p_invoice_id
          AND p.organization_id = v_org_id
    LOOP
        IF COALESCE(v_item.quantity, 0) <= 0 THEN
            RAISE EXCEPTION 'كمية بند المشتريات يجب أن تكون أكبر من صفر.';
        END IF;

        PERFORM 1 FROM public.products
        WHERE id = v_item.product_id AND organization_id = v_org_id
        FOR UPDATE;

        BEGIN
            IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'uom_convert' AND pronamespace = 'public'::regnamespace) THEN
                v_base_qty := public.uom_convert(v_item.quantity, v_item.uom_id, v_item.base_uom_id);
            ELSE
                v_base_qty := v_item.quantity;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            v_base_qty := v_item.quantity;
        END;

        IF v_base_qty IS NULL OR v_base_qty <= 0 THEN
            v_base_qty := v_item.quantity;
        END IF;

        v_raw_price := COALESCE(
            (to_jsonb(v_item)->>'unit_price')::numeric,
            (to_jsonb(v_item)->>'price')::numeric,
            0
        );
        IF v_raw_price < 0 THEN
            RAISE EXCEPTION 'سعر الشراء لا يمكن أن يكون سالباً.';
        END IF;
        v_unit_cost_base := (v_raw_price * v_item.quantity) / NULLIF(v_base_qty, 0);

        v_cur_stock := COALESCE(v_item.prod_stock, 0);
        v_cur_cost := COALESCE(NULLIF(v_item.weighted_average_cost, 0), NULLIF(v_item.cost, 0), v_item.purchase_price, v_unit_cost_base);

        IF (v_cur_stock + v_base_qty) > 0 THEN
            v_new_wac := ROUND(((v_cur_stock * v_cur_cost) + (v_base_qty * v_unit_cost_base)) / (v_cur_stock + v_base_qty), 4);
        ELSE
            v_new_wac := v_unit_cost_base;
        END IF;

        IF v_wh_id IS NOT NULL THEN
            UPDATE public.products
            SET stock = COALESCE(stock, 0) + v_base_qty,
                warehouse_stock = jsonb_set(
                    COALESCE(warehouse_stock, '{}'::jsonb),
                    ARRAY[v_wh_id::text],
                    to_jsonb(COALESCE((warehouse_stock->>v_wh_id::text)::numeric, 0) + v_base_qty)
                ),
                purchase_price = v_unit_cost_base,
                cost = v_new_wac,
                weighted_average_cost = v_new_wac
            WHERE id = v_item.product_id AND organization_id = v_org_id;
        ELSE
            UPDATE public.products
            SET stock = COALESCE(stock, 0) + v_base_qty,
                purchase_price = v_unit_cost_base,
                cost = v_new_wac,
                weighted_average_cost = v_new_wac
            WHERE id = v_item.product_id AND organization_id = v_org_id;
        END IF;
    END LOOP;

    UPDATE public.journal_entries
    SET status = 'draft', is_posted = false
    WHERE organization_id = v_org_id
      AND (
          (related_document_id = p_invoice_id AND related_document_type = 'purchase_invoice')
          OR id = v_invoice.related_journal_entry_id
          OR (reference = v_invoice.invoice_number AND reference IS NOT NULL)
      );

    DELETE FROM public.journal_lines
    WHERE journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE organization_id = v_org_id
          AND (
              (related_document_id = p_invoice_id AND related_document_type = 'purchase_invoice')
              OR id = v_invoice.related_journal_entry_id
              OR (reference = v_invoice.invoice_number AND reference IS NOT NULL)
          )
    );

    DELETE FROM public.journal_entries
    WHERE organization_id = v_org_id
      AND (
          (related_document_id = p_invoice_id AND related_document_type = 'purchase_invoice')
          OR id = v_invoice.related_journal_entry_id
          OR (reference = v_invoice.invoice_number AND reference IS NOT NULL)
      );

    INSERT INTO public.journal_entries (
        transaction_date, description, reference, status,
        organization_id, related_document_id, related_document_type, is_posted
    ) VALUES (
        COALESCE(v_invoice.invoice_date, CURRENT_DATE),
        'فاتورة مشتريات رقم ' || COALESCE(v_invoice.invoice_number, '-'),
        v_invoice.invoice_number,
        'draft', v_org_id, p_invoice_id, 'purchase_invoice', false
    ) RETURNING id INTO v_journal_id;

    IF v_inventory_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_journal_id, v_inventory_acc_id, v_inv_debit_amount, 0, 'إثبات مشتريات - مخزون', v_org_id);
    END IF;

    IF v_tax_amount > 0 AND v_vat_in_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_journal_id, v_vat_in_id, v_tax_amount, 0, 'ضريبة مدخلات مشتريات', v_org_id);
    END IF;

    IF v_discount_amount > 0 AND v_purchase_discount_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_journal_id, v_purchase_discount_acc_id, 0, v_discount_amount, 'خصم مكتسب على المشتريات', v_org_id);
    END IF;

    IF v_supplier_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_journal_id, v_supplier_acc_id, 0, v_total_amount, 'استحقاق مورد - فاتورة مشتريات', v_org_id);
    END IF;

    IF v_paid_amount > 0 AND v_treasury_acc_id IS NOT NULL AND v_supplier_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES
            (v_journal_id, v_supplier_acc_id, v_paid_amount, 0, 'سداد فوري - فاتورة مشتريات ' || COALESCE(v_invoice.invoice_number, '-'), v_org_id),
            (v_journal_id, v_treasury_acc_id, 0, v_paid_amount, 'دفع نقدي للمورد', v_org_id);
    END IF;

    SELECT COALESCE(SUM(debit), 0) - COALESCE(SUM(credit), 0)
    INTO v_entry_diff
    FROM public.journal_lines
    WHERE journal_entry_id = v_journal_id;

    IF ABS(v_entry_diff) > 0 AND ABS(v_entry_diff) <= 0.05 THEN
        UPDATE public.journal_lines
        SET debit = debit - v_entry_diff
        WHERE journal_entry_id = v_journal_id AND account_id = v_inventory_acc_id;
    END IF;

    UPDATE public.journal_entries
    SET status = 'posted', is_posted = true
    WHERE id = v_journal_id;

    UPDATE public.purchase_invoices
    SET status = CASE WHEN (v_total_amount - v_paid_amount) <= 0.01 THEN 'paid' ELSE 'posted' END,
        related_journal_entry_id = v_journal_id,
        warehouse_id = v_wh_id
    WHERE id = p_invoice_id AND organization_id = v_org_id;

    IF v_invoice.supplier_id IS NOT NULL THEN
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'update_single_supplier_balance' AND pronamespace = 'public'::regnamespace) THEN
                PERFORM public.update_single_supplier_balance(v_invoice.supplier_id, v_org_id);
            END IF;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_invoice(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_invoice(uuid, uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.approve_purchase_invoice(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_purchase_invoice(uuid, uuid, uuid) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
