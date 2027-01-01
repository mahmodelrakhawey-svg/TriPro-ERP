-- ==============================================================================
-- TriPro ERP — سد ثغرات مدفوعات الكاشير، حماية حساب 511، وإصلاح بيانات وقيود فرع الجمهورية
-- التاريخ: 2027-01-01
-- ==============================================================================
-- ملخص الإصلاحات:
--   1) إصلاح resolve_leaf_account حتى لا تختار حساب خصم المشتريات (5102) أبداً عند فك الحساب الأب (51).
--   2) تحصين complete_pos_sale_atomic:
--      - منع بيع أي صنف بسعر <= 0.
--      - التحقق الصارم من مطابقة مجموع المدفوعات لإجمالي الفاتورة (بحد سماح 0.05 ج.م للتقريب فقط).
--   3) تحصين generate_shift_closing_entry:
--      - استبعاد حساب 5102 / خصم مكتسب والحسابات التجميعية من قيود COGS وتوجيهها لحساب 511.
--      - منع إخفاء اختلالات القيد الكبيرة (> 1.00 ج.م) داخل حساب 441 كـ "فروق تقريب".
--   4) إصلاح بيانات الأصناف والقيود التجريبية (Idempotent):
--      - تصحيح products.cogs_account_id من الحساب الأب (51) أو (5102) إلى (511).
--      - تعطيل الأصناف الموقوفة والتجريبية (is_active = false).
--      - تصحيح المدفوعات المضاعفة/الزائدة في الفواتير الـ 5 (ORD-000084, 000088, 000093, 000156, 000204)
--        وإعادة احتساب الورديات وتوليد قيود الإقفال الصحيحة لأيام 28 و30 و31 ديسمبر 2026.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1️⃣ ترقية resolve_leaf_account لتجنب 5102 عند فك الحساب التجميعي 51
-- ------------------------------------------------------------------------------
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
    WHERE parent_id = p_account_id
      AND (is_group IS FALSE OR is_group IS NULL)
    ORDER BY
        CASE
            WHEN code IN ('511', '311') THEN 0
            WHEN code = '5102' OR name LIKE '%خصم مكتسب%' THEN 9
            ELSE 1
        END,
        code ASC
    LIMIT 1;

    RETURN COALESCE(v_child_id, p_account_id);
END;
$$;

-- ------------------------------------------------------------------------------
-- 2️⃣ تحصين complete_pos_sale_atomic ضد الأسعار الصفرية وتضخم المدفوعات
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_pos_sale_atomic(
    p_items                jsonb,
    p_org_id               uuid,
    p_user_id              uuid,
    p_warehouse_id         uuid    DEFAULT NULL,
    p_customer_id          uuid    DEFAULT NULL,
    p_payment_method       text    DEFAULT 'CASH',
    p_payment_amount       numeric DEFAULT 0,
    p_shift_id             uuid    DEFAULT NULL,
    p_terminal_id          uuid    DEFAULT NULL,
    p_total_discount       numeric DEFAULT 0,
    p_notes                text    DEFAULT NULL,
    p_cash_account_id      uuid    DEFAULT NULL,
    p_tax                  numeric DEFAULT 0,
    p_payments             jsonb   DEFAULT NULL,
    p_delivery_fee         numeric DEFAULT 0,
    p_discount_approved_by text    DEFAULT NULL,
    p_discount_percent     numeric DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order_id             uuid;
    v_order_number         text;
    v_wh_id                uuid;
    v_subtotal             numeric := 0;
    v_item                 jsonb;
    v_pmt                  jsonb;
    v_prod_id              uuid;
    v_qty                  numeric;
    v_price                numeric;
    v_line_total           numeric;
    v_uom_id               uuid;
    v_cost                 numeric;
    v_base_qty             numeric;
    v_tax                  numeric := 0;
    v_delivery_fee         numeric := 0;
    v_discount_percent     numeric := 0;
    v_discount_approved_by text;
    v_grand_total          numeric := 0;
    v_locked_stock         numeric;
    v_locked_wh_stock      jsonb;
    v_prod_type            text;
    v_min_sales_price      numeric := 0;
    v_base_uom_id          uuid;
    v_allow_negative_stock boolean := false;
    v_available_wh_stock   numeric := 0;
    v_effective_base_price numeric := 0;
    v_pmt_amount           numeric;
    v_pmt_method           text;
    v_payments_sum         numeric := 0;
    v_effective_user_id    uuid;

    -- متغيرات الولاء
    v_loyalty_enabled      boolean := true;
    v_points_per_100       numeric := 10;
    v_point_value          numeric := 0.10;
    v_min_points_redeem    numeric := 50;
    v_silver_min           numeric := 500;
    v_gold_min             numeric := 1500;
    v_platinum_min         numeric := 3500;
    v_loyalty_paid         numeric := 0;
    v_points_redeemed      numeric := 0;
    v_points_earned        numeric := 0;
    v_cust_points          numeric := 0;
    v_cust_total_earned    numeric := 0;
    v_cust_tier            varchar := 'BRONZE';
    v_earn_base            numeric := 0;
BEGIN
    IF p_org_id IS NULL THEN
        p_org_id := public.get_my_org();
    END IF;
    p_org_id := public.validate_tenant_access(p_org_id);

    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'يجب إضافة صنف واحد على الأقل لإتمام عملية البيع.';
    END IF;

    v_delivery_fee := ROUND(COALESCE(p_delivery_fee, 0), 2);
    v_discount_percent := COALESCE(p_discount_percent, 0);
    v_discount_approved_by := NULLIF(TRIM(COALESCE(p_discount_approved_by, '')), '');

    IF COALESCE(p_total_discount, 0) < 0 OR COALESCE(p_tax, 0) < 0 OR COALESCE(p_payment_amount, 0) < 0 OR v_delivery_fee < 0 THEN
        RAISE EXCEPTION 'الخصم والضريبة ورسوم الدليفري والمبلغ المدفوع لا يمكن أن تكون قيماً سالبة.';
    END IF;

    IF v_discount_percent < 0 OR v_discount_percent > 100 THEN
        RAISE EXCEPTION 'نسبة الخصم غير صالحة.';
    END IF;

    IF p_cash_account_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.accounts WHERE id = p_cash_account_id AND organization_id = p_org_id
    ) THEN
        RAISE EXCEPTION 'حساب النقدية المحدد لا يتبع هذه المنشأة.';
    END IF;

    IF p_warehouse_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.warehouses
            WHERE id = p_warehouse_id AND organization_id = p_org_id AND deleted_at IS NULL
        ) THEN
            RAISE EXCEPTION 'المستودع المحدد لا يتبع هذه المنشأة.';
        END IF;
        v_wh_id := p_warehouse_id;
    ELSE
        SELECT id INTO v_wh_id
        FROM public.warehouses
        WHERE organization_id = p_org_id AND deleted_at IS NULL
        ORDER BY created_at ASC
        LIMIT 1;
    END IF;

    SELECT COALESCE(allow_negative_stock, false)
    INTO v_allow_negative_stock
    FROM public.company_settings
    WHERE organization_id = p_org_id
    LIMIT 1;
    v_allow_negative_stock := COALESCE(v_allow_negative_stock, false);

    v_effective_user_id := COALESCE(auth.uid(), p_user_id);
    v_order_number := public.get_next_document_number(p_org_id, 'order', 'ORD-');

    INSERT INTO public.orders (
        order_number,
        order_type,
        status,
        payment_method,
        subtotal,
        total_tax,
        grand_total,
        total_discount,
        delivery_fee,
        discount_approved_by,
        discount_percent,
        user_id,
        organization_id,
        customer_id,
        shift_id,
        terminal_id,
        warehouse_id,
        notes,
        created_at
    ) VALUES (
        v_order_number,
        CASE WHEN v_delivery_fee > 0 THEN 'DELIVERY' ELSE 'TAKEAWAY' END,
        'PAID',
        p_payment_method,
        0, 0, 0,
        ROUND(COALESCE(p_total_discount, 0), 2),
        v_delivery_fee,
        v_discount_approved_by,
        v_discount_percent,
        v_effective_user_id,
        p_org_id,
        p_customer_id,
        p_shift_id,
        p_terminal_id,
        v_wh_id,
        p_notes,
        now()
    ) RETURNING id INTO v_order_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_prod_id := (v_item->>'product_id')::uuid;
        v_qty := COALESCE((v_item->>'quantity')::numeric, 0);
        v_price := COALESCE((v_item->>'unit_price')::numeric, 0);
        v_uom_id := NULLIF(v_item->>'uom_id', '')::uuid;

        IF v_prod_id IS NULL THEN
            RAISE EXCEPTION 'معرّف الصنف مطلوب في كل بند.';
        END IF;

        IF v_qty <= 0 OR v_price <= 0 THEN
            RAISE EXCEPTION 'كمية الصنف وسعر البيع يجب أن يكونا أكبر من صفر.';
        END IF;

        SELECT
            COALESCE(
                NULLIF(weighted_average_cost, 0),
                NULLIF(cost, 0),
                NULLIF(purchase_price, 0),
                NULLIF(manufacturing_cost, 0),
                NULLIF((v_item->>'unit_cost')::numeric, 0),
                0
            ),
            stock,
            warehouse_stock,
            COALESCE(product_type, 'product'),
            COALESCE(min_sales_price, 0),
            base_uom_id
        INTO
            v_cost,
            v_locked_stock,
            v_locked_wh_stock,
            v_prod_type,
            v_min_sales_price,
            v_base_uom_id
        FROM public.products
        WHERE id = v_prod_id
          AND organization_id = p_org_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'الصنف المحدد غير موجود داخل هذه المنشأة.';
        END IF;

        IF COALESCE(v_cost, 0) <= 0 THEN
            SELECT COALESCE(SUM(
                COALESCE(public.uom_convert(bom.quantity_required, bom.uom_id, rm.base_uom_id), bom.quantity_required)
                * COALESCE(NULLIF(rm.weighted_average_cost, 0), NULLIF(rm.cost, 0), NULLIF(rm.purchase_price, 0), 0)
            ), 0)
            INTO v_cost
            FROM public.bill_of_materials bom
            JOIN public.products rm ON bom.raw_material_id = rm.id
            WHERE bom.product_id = v_prod_id
              AND rm.organization_id = p_org_id;
        END IF;

        BEGIN
            IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'uom_convert' AND pronamespace = 'public'::regnamespace) THEN
                v_base_qty := public.uom_convert(v_qty, v_uom_id, v_base_uom_id);
            ELSE
                v_base_qty := v_qty;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            v_base_qty := v_qty;
        END;

        IF v_base_qty IS NULL OR v_base_qty <= 0 THEN
            v_base_qty := v_qty;
        END IF;

        IF v_min_sales_price > 0 THEN
            v_effective_base_price := (v_price * v_qty) / NULLIF(v_base_qty, 0);
            IF COALESCE(v_effective_base_price, 0) + 0.0001 < v_min_sales_price THEN
                RAISE EXCEPTION 'سعر البيع (%) أقل من الحد الأدنى المعتمد للصنف (%).', v_price, v_min_sales_price;
            END IF;
        END IF;

        IF UPPER(COALESCE(v_prod_type, 'STOCK')) <> 'SERVICE' AND NOT v_allow_negative_stock THEN
            IF v_wh_id IS NOT NULL THEN
                v_available_wh_stock := COALESCE((v_locked_wh_stock->>v_wh_id::text)::numeric, 0);
                IF v_available_wh_stock < v_base_qty THEN
                    RAISE EXCEPTION 'الرصيد غير كافٍ في المستودع للصنف (المطلوب: %, المتاح: %).', v_base_qty, v_available_wh_stock;
                END IF;
            ELSE
                IF COALESCE(v_locked_stock, 0) < v_base_qty THEN
                    RAISE EXCEPTION 'الرصيد الإجمالي غير كافٍ للصنف (المطلوب: %, المتاح: %).', v_base_qty, COALESCE(v_locked_stock, 0);
                END IF;
            END IF;
        END IF;

        INSERT INTO public.order_items (
            order_id,
            product_id,
            quantity,
            unit_price,
            unit_cost,
            uom_id,
            notes,
            organization_id
        ) VALUES (
            v_order_id,
            v_prod_id,
            v_qty,
            v_price,
            COALESCE(v_cost, 0),
            v_uom_id,
            NULLIF(TRIM(COALESCE(v_item->>'notes', '')), ''),
            p_org_id
        );

        v_line_total := ROUND(v_qty * v_price, 2);
        v_subtotal := ROUND(v_subtotal + v_line_total, 2);

        IF UPPER(COALESCE(v_prod_type, 'STOCK')) <> 'SERVICE' THEN
            IF v_wh_id IS NOT NULL THEN
                UPDATE public.products
                SET stock = COALESCE(stock, 0) - v_base_qty,
                    warehouse_stock = jsonb_set(
                        COALESCE(warehouse_stock, '{}'::jsonb),
                        ARRAY[v_wh_id::text],
                        to_jsonb(
                            COALESCE((warehouse_stock->>v_wh_id::text)::numeric, 0) - v_base_qty
                        )
                    )
                WHERE id = v_prod_id
                  AND organization_id = p_org_id;
            ELSE
                UPDATE public.products
                SET stock = COALESCE(stock, 0) - v_base_qty
                WHERE id = v_prod_id
                  AND organization_id = p_org_id;
            END IF;
        END IF;
    END LOOP;

    v_subtotal := ROUND(GREATEST(0, v_subtotal - ROUND(COALESCE(p_total_discount, 0), 2)), 2);
    v_tax := ROUND(COALESCE(p_tax, 0), 2);
    v_grand_total := ROUND(v_subtotal + v_tax + v_delivery_fee, 2);

    UPDATE public.orders
    SET subtotal = v_subtotal,
        total_tax = v_tax,
        grand_total = v_grand_total,
        delivery_fee = v_delivery_fee,
        discount_approved_by = v_discount_approved_by,
        discount_percent = v_discount_percent
    WHERE id = v_order_id
      AND organization_id = p_org_id;

    IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
        FOR v_pmt IN SELECT * FROM jsonb_array_elements(p_payments) LOOP
            v_pmt_amount := ROUND(COALESCE((v_pmt->>'amount')::numeric, 0), 2);
            v_pmt_method := UPPER(TRIM(COALESCE(v_pmt->>'method', p_payment_method)));
            IF v_pmt_amount < 0 THEN
                RAISE EXCEPTION 'مبلغ الدفع لا يمكن أن يكون سالباً.';
            END IF;
            IF v_pmt_amount > 0 THEN
                v_payments_sum := ROUND(v_payments_sum + v_pmt_amount, 2);

                IF v_pmt_method IN ('LOYALTY', 'POINTS', 'نقاط ولاء', 'ولاء') THEN
                    v_loyalty_paid := ROUND(v_loyalty_paid + v_pmt_amount, 2);
                END IF;

                INSERT INTO public.payments (
                    order_id,
                    amount,
                    payment_method,
                    sub_method,
                    status,
                    organization_id,
                    cash_account_id,
                    shift_id,
                    auth_reference
                ) VALUES (
                    v_order_id,
                    v_pmt_amount,
                    COALESCE(v_pmt->>'method', p_payment_method),
                    v_pmt->>'sub_method',
                    'COMPLETED',
                    p_org_id,
                    p_cash_account_id,
                    p_shift_id,
                    v_pmt->>'auth_reference'
                );
            END IF;
        END LOOP;

        IF ABS(ROUND(v_payments_sum - v_grand_total, 2)) > 0.05 THEN
            RAISE EXCEPTION 'مجموع قنوات الدفع (%) لا يطابق إجمالي الفاتورة (%).', v_payments_sum, v_grand_total;
        END IF;
    ELSE
        IF COALESCE(p_payment_amount, 0) > 0 AND ROUND(p_payment_amount, 2) + 0.05 < v_grand_total THEN
            RAISE EXCEPTION 'المبلغ المدفوع (%) أقل من إجمالي الفاتورة (%).', p_payment_amount, v_grand_total;
        END IF;

        IF UPPER(TRIM(COALESCE(p_payment_method, 'CASH'))) IN ('LOYALTY', 'POINTS', 'نقاط ولاء', 'ولاء') THEN
            v_loyalty_paid := ROUND(v_grand_total, 2);
        END IF;

        INSERT INTO public.payments (
            order_id,
            amount,
            payment_method,
            sub_method,
            status,
            organization_id,
            cash_account_id,
            shift_id
        ) VALUES (
            v_order_id,
            ROUND(v_grand_total, 2),
            p_payment_method,
            NULL,
            'COMPLETED',
            p_org_id,
            p_cash_account_id,
            p_shift_id
        );
    END IF;

    -- 🎁 معالجة استبدال واكتساب نقاط الولاء المركزية للعميل
    IF p_customer_id IS NOT NULL THEN
        SELECT
            COALESCE(ls.is_enabled, true),
            COALESCE(ls.points_per_100_currency, 10),
            GREATEST(0.01, COALESCE(ls.point_redemption_value, 0.10)),
            GREATEST(0, COALESCE(ls.min_points_to_redeem, 50)),
            GREATEST(0, COALESCE(ls.tier_silver_min, 500)),
            GREATEST(0, COALESCE(ls.tier_gold_min, 1500)),
            GREATEST(0, COALESCE(ls.tier_platinum_min, 3500))
        INTO
            v_loyalty_enabled,
            v_points_per_100,
            v_point_value,
            v_min_points_redeem,
            v_silver_min,
            v_gold_min,
            v_platinum_min
        FROM public.loyalty_settings ls
        WHERE ls.organization_id = p_org_id
        LIMIT 1;

        SELECT
            COALESCE(c.loyalty_points, 0),
            COALESCE(c.total_loyalty_earned, 0),
            COALESCE(c.loyalty_tier, 'BRONZE')
        INTO
            v_cust_points,
            v_cust_total_earned,
            v_cust_tier
        FROM public.customers c
        WHERE c.id = p_customer_id
          AND c.organization_id = p_org_id
          AND c.deleted_at IS NULL
        FOR UPDATE;

        IF FOUND THEN
            IF v_loyalty_paid > 0 THEN
                v_points_redeemed := ROUND(v_loyalty_paid / v_point_value, 2);

                IF v_cust_points + 0.01 < v_points_redeemed THEN
                    RAISE EXCEPTION 'رصيد نقاط ولاء العميل غير كافٍ (المتاح: % نقطة، المطلوب: % نقطة).', v_cust_points, v_points_redeemed;
                END IF;

                IF v_min_points_redeem > 0 AND v_cust_points < v_min_points_redeem THEN
                    RAISE EXCEPTION 'الحد الأدنى لاستبدال نقاط الولاء هو % نقطة.', v_min_points_redeem;
                END IF;

                v_cust_points := ROUND(GREATEST(0, v_cust_points - v_points_redeemed), 2);

                INSERT INTO public.loyalty_transactions (
                    organization_id, customer_id, order_id, shift_id, tx_type, points, monetary_value, balance_after, description, created_by
                ) VALUES (
                    p_org_id, p_customer_id, v_order_id, p_shift_id, 'POINTS_REDEEMED', -v_points_redeemed, v_loyalty_paid, v_cust_points,
                    'استبدال ' || v_points_redeemed || ' نقطة بخصم ' || v_loyalty_paid || ' في فاتورة ' || v_order_number,
                    v_effective_user_id
                );
            END IF;

            IF v_loyalty_enabled AND v_points_per_100 > 0 THEN
                v_earn_base := ROUND(GREATEST(0, v_grand_total - v_delivery_fee - v_loyalty_paid), 2);
                v_points_earned := FLOOR((v_earn_base / 100.0) * v_points_per_100);

                IF v_points_earned > 0 THEN
                    v_cust_points := ROUND(v_cust_points + v_points_earned, 2);
                    v_cust_total_earned := ROUND(v_cust_total_earned + v_points_earned, 2);
                    v_cust_tier := public.compute_loyalty_tier(v_cust_total_earned, v_silver_min, v_gold_min, v_platinum_min);

                    INSERT INTO public.loyalty_transactions (
                        organization_id, customer_id, order_id, shift_id, tx_type, points, monetary_value, balance_after, description, created_by
                    ) VALUES (
                        p_org_id, p_customer_id, v_order_id, p_shift_id, 'POINTS_EARNED', v_points_earned, v_earn_base, v_cust_points,
                        'اكتساب ' || v_points_earned || ' نقطة عن فاتورة ' || v_order_number,
                        v_effective_user_id
                    );
                END IF;
            END IF;

            UPDATE public.customers
            SET loyalty_points = v_cust_points,
                total_loyalty_earned = v_cust_total_earned,
                loyalty_tier = v_cust_tier
            WHERE id = p_customer_id
              AND organization_id = p_org_id;

            UPDATE public.orders
            SET loyalty_points_earned = v_points_earned,
                loyalty_points_redeemed = v_points_redeemed,
                loyalty_discount_amount = v_loyalty_paid
            WHERE id = v_order_id
              AND organization_id = p_org_id;
        END IF;
    ELSIF v_loyalty_paid > 0 THEN
        RAISE EXCEPTION 'يجب تحديد العميل لاستبدال نقاط الولاء.';
    END IF;

    BEGIN
        IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mfg_deduct_stock_from_order' AND pronamespace = 'public'::regnamespace) THEN
            PERFORM public.mfg_deduct_stock_from_order(v_order_id);
        END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    RETURN jsonb_build_object(
        'success', true,
        'order_id', v_order_id,
        'order_number', v_order_number,
        'subtotal', v_subtotal,
        'tax', v_tax,
        'delivery_fee', v_delivery_fee,
        'grand_total', v_grand_total,
        'loyalty_points_earned', v_points_earned,
        'loyalty_points_redeemed', v_points_redeemed,
        'loyalty_discount_amount', v_loyalty_paid,
        'loyalty_balance', v_cust_points,
        'loyalty_tier', v_cust_tier
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 3️⃣ تحصين generate_shift_closing_entry: منع تسرب 5102 وحماية سقف فروق التقريب
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generate_shift_closing_entry(
    p_shift_id uuid,
    p_org_id   uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_shift                 record;
    v_summary               jsonb;
    v_org_id                uuid;
    v_je_id                 uuid;
    v_mappings              jsonb;

    v_cash_acc_id           uuid;
    v_safe_acc_id           uuid;
    v_custody_acc_id        uuid;
    v_card_acc_id           uuid;
    v_instapay_acc_id       uuid;
    v_wallet_acc_id         uuid;
    v_customer_adv_acc_id   uuid;
    v_sales_acc_id          uuid;
    v_sales_return_acc_id   uuid;
    v_discount_acc_id       uuid;
    v_loyalty_acc_id        uuid;
    v_service_acc_id        uuid;
    v_delivery_acc_id       uuid;
    v_vat_acc_id            uuid;
    v_cash_deficit_acc_id   uuid;
    v_cash_surplus_acc_id   uuid;
    v_credit_ar_acc_id      uuid;
    v_default_exp_acc_id    uuid;
    v_cogs_acc_id           uuid;
    v_inventory_acc_id      uuid;
    v_raw_inventory_acc_id  uuid;
    v_item_cost_record      RECORD;
    v_return_cost_record    RECORD;
    v_custody_row           RECORD;

    v_food_subtotal         numeric := 0;
    v_service_total         numeric := 0;
    v_delivery_total        numeric := 0;
    v_discount_total        numeric := 0;
    v_gross_sales_credit    numeric := 0;
    v_vat_total             numeric := 0;
    v_grand_total_sum       numeric := 0;
    v_actual_cash           numeric := 0;
    v_opening_balance       numeric := 0;
    v_expected_cash         numeric := 0;
    v_diff                  numeric := 0;
    v_net_cash_movement     numeric := 0;

    v_card_sales            numeric := 0;
    v_instapay_sales        numeric := 0;
    v_wallet_sales          numeric := 0;
    v_redeemed_deposits     numeric := 0;
    v_credit_sales          numeric := 0;
    v_loyalty_sales         numeric := 0;
    v_safe_drops            numeric := 0;
    v_custodian_advances    numeric := 0;
    v_cash_returns          numeric := 0;
    v_store_credit_returns  numeric := 0;
    v_paid_ins              numeric := 0;
    v_paid_outs             numeric := 0;

    v_cash_deposits_in         numeric := 0;
    v_wallet_deposits_in       numeric := 0;
    v_instapay_deposits_in     numeric := 0;
    v_card_deposits_in         numeric := 0;
    v_total_deposits_in        numeric := 0;
    v_cash_deposits_refund     numeric := 0;
    v_wallet_deposits_refund   numeric := 0;
    v_instapay_deposits_refund numeric := 0;

    v_total_debit           numeric := 0;
    v_total_credit          numeric := 0;
    v_rounding_delta        numeric := 0;
    v_payout_row            record;
BEGIN
    SELECT * INTO v_shift FROM public.shifts WHERE id::text = p_shift_id::text;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوردية رقم % غير موجودة.', p_shift_id;
    END IF;

    v_org_id := COALESCE(v_shift.organization_id, p_org_id, public.get_my_org());
    v_org_id := public.validate_tenant_access(v_org_id);

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    v_actual_cash     := ROUND(COALESCE(v_shift.actual_cash, 0), 2);
    v_opening_balance := ROUND(COALESCE(v_shift.opening_balance, 0), 2);

    v_summary              := public.get_shift_summary(p_shift_id);
    v_expected_cash        := ROUND(COALESCE((v_summary->>'expected_cash')::numeric, 0), 2);
    v_card_sales           := ROUND(COALESCE((v_summary->>'card_sales')::numeric, 0), 2);
    v_instapay_sales       := ROUND(COALESCE((v_summary->>'instapay_sales')::numeric, 0), 2);
    v_wallet_sales         := ROUND(COALESCE((v_summary->>'wallet_sales')::numeric, 0), 2);
    v_redeemed_deposits    := ROUND(COALESCE((v_summary->>'redeemed_deposits')::numeric, 0), 2);
    v_credit_sales         := ROUND(COALESCE((v_summary->>'credit_sales')::numeric, 0), 2);
    v_loyalty_sales        := ROUND(COALESCE((v_summary->>'loyalty_sales')::numeric, 0), 2);
    v_safe_drops           := ROUND(COALESCE((v_summary->>'safe_drops')::numeric, 0), 2);
    v_custodian_advances   := ROUND(COALESCE((v_summary->>'custodian_advances')::numeric, 0), 2);
    v_cash_returns         := ROUND(COALESCE((v_summary->>'cash_returns')::numeric, 0), 2);
    v_store_credit_returns := ROUND(COALESCE((v_summary->>'store_credit_returns')::numeric, 0), 2);
    v_paid_ins             := ROUND(COALESCE((v_summary->>'paid_ins')::numeric, 0), 2);
    v_paid_outs            := ROUND(COALESCE((v_summary->>'paid_outs')::numeric, 0), 2);

    v_cash_deposits_in         := ROUND(COALESCE((v_summary->>'cash_deposits_in')::numeric, 0), 2);
    v_wallet_deposits_in       := ROUND(COALESCE((v_summary->>'wallet_deposits_in')::numeric, 0), 2);
    v_instapay_deposits_in     := ROUND(COALESCE((v_summary->>'instapay_deposits_in')::numeric, 0), 2);
    v_card_deposits_in         := ROUND(COALESCE((v_summary->>'card_deposits_in')::numeric, 0), 2);
    v_total_deposits_in        := ROUND(COALESCE((v_summary->>'total_deposits_in')::numeric, (v_cash_deposits_in + v_wallet_deposits_in + v_instapay_deposits_in + v_card_deposits_in)), 2);

    v_cash_deposits_refund     := ROUND(COALESCE((v_summary->>'cash_deposits_refund')::numeric, 0), 2);
    v_wallet_deposits_refund   := ROUND(COALESCE((v_summary->>'wallet_deposits_refund')::numeric, 0), 2);
    v_instapay_deposits_refund := ROUND(COALESCE((v_summary->>'instapay_deposits_refund')::numeric, 0), 2);

    v_diff              := ROUND(v_actual_cash - v_expected_cash, 2);
    v_net_cash_movement := ROUND(v_actual_cash - v_opening_balance, 2);

    SELECT account_mappings INTO v_mappings FROM public.company_settings WHERE organization_id = v_org_id;

    v_cash_acc_id := public.resolve_leaf_account(COALESCE(
        v_shift.treasury_account_id,
        public.safe_cast_uuid(v_mappings->>'CASH'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('1231','123101','1101','10101','101') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%صندوق%' OR name LIKE '%درج%' OR name LIKE '%نقدية%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (is_group = false OR is_group IS NULL) ORDER BY code ASC LIMIT 1)
    ));

    v_safe_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'MAIN_TREASURY'),
        public.safe_cast_uuid(v_mappings->>'SAFE'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('1232','1102','10102') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%رئيسي%' OR name LIKE '%خزينة%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_cash_acc_id
    ));

    v_custody_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'CUSTODY'),
        public.safe_cast_uuid(v_mappings->>'EMPLOYEE_CUSTODY'),
        public.safe_cast_uuid(v_mappings->>'ADVANCES'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('1224','122401','1222','1104') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%عهد%' OR name LIKE '%عهدة%' OR name LIKE '%سلف%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_safe_acc_id
    ));

    v_card_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'POS_CARD_CLEARING'),
        public.safe_cast_uuid(v_mappings->>'BANK_POS'),
        public.safe_cast_uuid(v_mappings->>'BANK'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (code LIKE '1232%' OR code LIKE '1214%' OR code LIKE '121%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_cash_acc_id
    ));

    v_instapay_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'INSTAPAY_CLEARING'),
        public.safe_cast_uuid(v_mappings->>'INSTAPAY'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%انستا%' OR name LIKE '%إنستا%' OR code LIKE '123305%' OR code LIKE '1215%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_card_acc_id
    ));

    v_wallet_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'WALLET_CLEARING'),
        public.safe_cast_uuid(v_mappings->>'WALLET'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (code LIKE '1233%' OR code LIKE '1216%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_instapay_acc_id
    ));

    v_customer_adv_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'CUSTOMER_ADVANCES'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code LIKE '226%' AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (code LIKE '20102%' OR code LIKE '2202%' OR code LIKE '2102%' OR code LIKE '221%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%عربون%' OR name LIKE '%دفعات مقدمة%' OR name LIKE '%تأمينات%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
    ));

    v_sales_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'SALES_REVENUE'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('411','4111','4101','41','401') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%مبيعات%' OR name LIKE '%إيراد%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
    ));

    v_service_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'SERVICE_CHARGE_REVENUE'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('41104','414') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_sales_acc_id
    ));

    v_delivery_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'DELIVERY_EXPENSE'),
        public.safe_cast_uuid(v_mappings->>'DELIVERY_FEE'),
        public.safe_cast_uuid(v_mappings->>'DELIVERY_ACCOUNT'),
        (
            SELECT id FROM public.accounts
            WHERE (organization_id = v_org_id OR organization_id IS NULL)
              AND (is_group = false OR is_group IS NULL)
              AND (
                  name LIKE '%مصروف الدليفر%'
                  OR name LIKE '%مصروف دليفر%'
                  OR name LIKE '%مصروف ديلفر%'
                  OR name LIKE '%مصروف التوصيل%'
                  OR name LIKE '%مصروف توصيل%'
                  OR name LIKE '%مصاريف الدليفر%'
                  OR name LIKE '%مصاريف التوصيل%'
              )
            ORDER BY organization_id NULLS LAST, code ASC
            LIMIT 1
        ),
        (
            SELECT id FROM public.accounts
            WHERE (organization_id = v_org_id OR organization_id IS NULL)
              AND (is_group = false OR is_group IS NULL)
              AND (
                  name LIKE '%دليفر%'
                  OR name LIKE '%ديلفر%'
                  OR name LIKE '%توصيل%'
                  OR LOWER(name) LIKE '%delivery%'
              )
            ORDER BY
                CASE WHEN UPPER(COALESCE(type, '')) = 'EXPENSE' OR code LIKE '5%' THEN 0 ELSE 1 END,
                organization_id NULLS LAST,
                code ASC
            LIMIT 1
        ),
        v_service_acc_id,
        v_sales_acc_id
    ));

    v_cogs_acc_id := public.resolve_leaf_account(COALESCE(
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'COGS') AND code <> '5102' AND name NOT LIKE '%خصم مكتسب%' AND (is_group = false OR is_group IS NULL) LIMIT 1),
        (SELECT id FROM public.accounts WHERE id = public.safe_cast_uuid(v_mappings->>'COST_OF_GOODS_SOLD') AND code <> '5102' AND name NOT LIKE '%خصم مكتسب%' AND (is_group = false OR is_group IS NULL) LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('511','5101','501') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST, CASE WHEN code = '511' THEN 0 ELSE 1 END LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%تكلفة المبيعات%' OR name LIKE '%تكلفة البضاعة%' OR name LIKE '%تكلفة مبيعات%') AND code <> '5102' AND name NOT LIKE '%خصم مكتسب%' AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
    ));

    v_inventory_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'INVENTORY_FINISHED_GOODS'),
        public.safe_cast_uuid(v_mappings->>'INVENTORY'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('10302','1213','10301','103') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%مخزون المنتج التام%' OR name LIKE '%مخزون%' OR name LIKE '%بضاعة%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
    ));

    v_raw_inventory_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'INVENTORY_RAW_MATERIALS'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('10301','103','1212') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_inventory_acc_id
    ));

    v_sales_return_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'SALES_RETURNS'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('412','4103') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%مردود%' OR name LIKE '%مرتجع%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_sales_acc_id
    ));

    v_discount_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'SALES_DISCOUNT'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('413','4102') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%خصم مسموح%' OR name LIKE '%خصومات مبيعات%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
    ));

    v_loyalty_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'LOYALTY_EXPENSE'),
        public.safe_cast_uuid(v_mappings->>'LOYALTY_DISCOUNT'),
        v_discount_acc_id,
        v_sales_acc_id
    ));

    v_vat_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'VAT_OUTPUT'),
        public.safe_cast_uuid(v_mappings->>'VAT'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('2231','2103','2105','223') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND name LIKE '%ضريبة%' AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
    ));

    v_default_exp_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'OPERATING_EXPENSES'),
        public.safe_cast_uuid(v_mappings->>'EXPENSE_GENERAL'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('5201','5101','501','523','521') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code LIKE '5%' AND code <> '5102' AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
    ));

    v_credit_ar_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'CUSTOMERS'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (code LIKE '1241%' OR code LIKE '121%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
    ));

    v_cash_deficit_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'CASH_SHORTAGE'),
        public.safe_cast_uuid(v_mappings->>'CASH_DEFICIT'),
        public.safe_cast_uuid(v_mappings->>'CASH_DIFF'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('541','54','551','5219','5109','529') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%عجز%' OR name LIKE '%فروق نقدية مدين%' OR name LIKE '%فروقات%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_default_exp_acc_id
    ));

    v_cash_surplus_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'CASH_SURPLUS_ACC'),
        public.safe_cast_uuid(v_mappings->>'CASH_SURPLUS'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('441','44','451','4219','4209') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%زيادة%' OR name LIKE '%فائض%' OR name LIKE '%فروق نقدية دائن%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        v_sales_acc_id
    ));

    SELECT
        ROUND(COALESCE(SUM(
            CASE
                WHEN ROUND(COALESCE(o.grand_total, o.total_amount, 0), 2) > 0
                    THEN GREATEST(0, ROUND(COALESCE(o.grand_total, o.total_amount, 0), 2) - ROUND(COALESCE(o.service_charge, o.service_fee, 0), 2) - ROUND(COALESCE(o.delivery_fee, 0), 2) - ROUND(COALESCE(o.total_tax, o.tax, 0), 2))
                ELSE ROUND(COALESCE(o.subtotal, 0), 2)
            END
        ), 0), 2),
        ROUND(COALESCE(SUM(ROUND(COALESCE(o.service_charge, o.service_fee, 0), 2)), 0), 2),
        ROUND(COALESCE(SUM(ROUND(COALESCE(o.delivery_fee, 0), 2)), 0), 2),
        ROUND(COALESCE(SUM(ROUND(COALESCE(o.total_discount, 0), 2)), 0), 2),
        ROUND(COALESCE(SUM(ROUND(COALESCE(o.total_tax, o.tax, 0), 2)), 0), 2),
        ROUND(COALESCE(SUM(ROUND(COALESCE(o.grand_total, o.total_amount, 0), 2)), 0), 2)
    INTO v_food_subtotal, v_service_total, v_delivery_total, v_discount_total, v_vat_total, v_grand_total_sum
    FROM public.orders o
    WHERE (o.organization_id = v_org_id OR o.organization_id IS NULL)
      AND (
          o.shift_id::text = p_shift_id::text
          OR (
              o.shift_id IS NULL
              AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
              AND o.created_at >= v_shift.start_time
              AND o.created_at <= COALESCE(v_shift.end_time, NOW())
          )
      )
      AND UPPER(COALESCE(o.status, '')) NOT IN ('CANCELLED', 'VOID', 'REFUNDED', 'DRAFT', 'HELD', 'PENDING')
      AND (
          UPPER(COALESCE(o.status, '')) <> 'CONFIRMED'
          OR EXISTS (
              SELECT 1 FROM public.payments px
              WHERE px.order_id = o.id
                AND COALESCE(px.amount, 0) > 0
                AND UPPER(COALESCE(px.status, 'COMPLETED')) NOT IN ('CANCELLED', 'VOID', 'FAILED')
          )
      );

    IF v_food_subtotal = 0 AND v_delivery_total = 0 AND COALESCE((v_summary->>'total_sales')::numeric, 0) > 0 THEN
        v_food_subtotal := ROUND(COALESCE((v_summary->>'total_sales')::numeric, 0), 2);
    END IF;

    IF v_food_subtotal = 0 AND v_delivery_total = 0 AND v_discount_total = 0 AND v_safe_drops = 0 AND v_custodian_advances = 0 AND v_paid_outs = 0 AND v_paid_ins = 0
       AND v_cash_returns = 0 AND v_store_credit_returns = 0 AND v_diff = 0 AND v_net_cash_movement = 0
       AND v_total_deposits_in = 0 AND v_credit_sales = 0 AND v_loyalty_sales = 0
       AND v_cash_deposits_refund = 0 AND v_wallet_deposits_refund = 0 AND v_instapay_deposits_refund = 0 THEN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
        RETURN NULL;
    END IF;

    IF v_discount_total > 0 AND v_discount_acc_id IS NOT NULL AND v_discount_acc_id <> v_sales_acc_id THEN
        v_gross_sales_credit := ROUND(v_food_subtotal + v_discount_total, 2);
    ELSE
        v_gross_sales_credit := ROUND(v_food_subtotal, 2);
    END IF;

    DELETE FROM public.journal_lines
    WHERE journal_entry_id IN (
        SELECT id FROM public.journal_entries
        WHERE (related_document_id::text = p_shift_id::text AND related_document_type = 'shift')
           OR id::text = v_shift.closing_journal_entry_id::text
    );
    DELETE FROM public.journal_entries
    WHERE (related_document_id::text = p_shift_id::text AND related_document_type = 'shift')
       OR id::text = v_shift.closing_journal_entry_id::text;

    INSERT INTO public.journal_entries (
        transaction_date, description, reference, status,
        organization_id, is_posted, related_document_id, related_document_type,
        user_id, created_by
    ) VALUES (
        COALESCE(v_shift.end_time::date, CURRENT_DATE),
        'قيد إقفال مبيعات وحركة نقدية الوردية (شامل الخصومات ونقاط الولاء والدليفري والحجوزات والعهد)',
        'SHIFT-' || to_char(COALESCE(v_shift.end_time::date, CURRENT_DATE), 'YYMMDD') || '-' || substring(p_shift_id::text, 1, 4),
        'draft', v_org_id, false, p_shift_id, 'shift',
        v_shift.user_id, COALESCE(auth.uid(), v_shift.user_id)
    ) RETURNING id INTO v_je_id;

    -- الدائنة
    IF v_gross_sales_credit > 0 AND v_sales_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (
            v_je_id,
            v_sales_acc_id,
            0,
            v_gross_sales_credit,
            CASE
                WHEN v_discount_total > 0 AND v_discount_acc_id IS NOT NULL AND v_discount_acc_id <> v_sales_acc_id
                    THEN 'إيراد مبيعات الوردية الإجمالي (قبل الخصم المسموح به)'
                ELSE 'إيراد مبيعات الوردية الصافي (Net Sales)'
            END,
            v_org_id
        );
    END IF;

    IF v_service_total > 0 AND v_service_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_service_acc_id, 0, v_service_total, 'إيراد خدمة التوصيل / الصالة', v_org_id);
    END IF;

    IF v_delivery_total > 0 AND v_delivery_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_delivery_acc_id, 0, v_delivery_total, 'رسوم الدليفري المحصلة بالفواتير (إقفال في حساب مصروف الدليفري)', v_org_id);
    END IF;

    IF v_vat_total > 0 AND v_vat_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_vat_acc_id, 0, v_vat_total, 'ضريبة مخرجات مبيعات الوردية', v_org_id);
    END IF;

    IF v_total_deposits_in > 0 AND v_customer_adv_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_customer_adv_acc_id, 0, v_total_deposits_in, 'عربونات حجز استلمها الكاشير (دفعات مقدمة من العملاء)', v_org_id);
    END IF;

    IF v_diff > 0 AND v_cash_surplus_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_cash_surplus_acc_id, 0, v_diff, 'فائض نقدية الدرج (إيراد متنوع)', v_org_id);
    END IF;

    IF v_paid_ins > 0 AND v_safe_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_safe_acc_id, 0, v_paid_ins, 'تزويد فكة لدرج الكاشير من الخزينة الرئيسية', v_org_id);
    END IF;

    IF v_net_cash_movement < 0 AND v_cash_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_cash_acc_id, 0, ABS(v_net_cash_movement), 'صافي سحب نقدية من درج الكاشير', v_org_id);
    END IF;

    IF v_wallet_deposits_refund > 0 AND v_wallet_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_wallet_acc_id, 0, v_wallet_deposits_refund, 'رد عربون حجز محفظة إلكترونية للعميل', v_org_id);
    END IF;

    IF v_instapay_deposits_refund > 0 AND v_instapay_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_instapay_acc_id, 0, v_instapay_deposits_refund, 'رد عربون حجز انستاباي للعميل', v_org_id);
    END IF;

    -- المدينة
    IF v_discount_total > 0 AND v_discount_acc_id IS NOT NULL AND v_discount_acc_id <> v_sales_acc_id THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_discount_acc_id, v_discount_total, 0, 'الخصم المسموح به وخصومات مبيعات الوردية (حساب 413)', v_org_id);
    END IF;

    IF v_loyalty_sales > 0 AND v_loyalty_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_loyalty_acc_id, v_loyalty_sales, 0, 'استبدال نقاط ولاء العملاء بالفواتير (خصم نقاط الولاء)', v_org_id);
    END IF;

    IF v_net_cash_movement > 0 AND v_cash_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_cash_acc_id, v_net_cash_movement, 0, 'صافي النقدية الموردة لدرج الكاشير', v_org_id);
    END IF;

    IF (v_card_sales + v_card_deposits_in) > 0 AND v_card_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_card_acc_id, ROUND(v_card_sales + v_card_deposits_in, 2), 0, 'حساب وسيط شبكة وبطاقات (مبيعات + عربون)', v_org_id);
    END IF;

    IF (v_instapay_sales + v_instapay_deposits_in) > 0 AND v_instapay_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_instapay_acc_id, ROUND(v_instapay_sales + v_instapay_deposits_in, 2), 0, 'حساب انستاباي (مبيعات + عربون حجز)', v_org_id);
    END IF;

    IF (v_wallet_sales + v_wallet_deposits_in) > 0 AND v_wallet_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_wallet_acc_id, ROUND(v_wallet_sales + v_wallet_deposits_in, 2), 0, 'حساب المحافظ الإلكترونية (فودافون كاش)', v_org_id);
    END IF;

    IF v_credit_sales > 0 AND v_credit_ar_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_credit_ar_acc_id, v_credit_sales, 0, 'مبيعات الوردية الآجلة (ذمم عملاء)', v_org_id);
    END IF;

    IF v_redeemed_deposits > 0 AND v_customer_adv_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_customer_adv_acc_id, v_redeemed_deposits, 0, 'تنفيذ حجز مسبق مستهلك في الفاتورة (تسوية دفعات مقدمة)', v_org_id);
    END IF;

    IF (v_cash_deposits_refund + v_wallet_deposits_refund + v_instapay_deposits_refund) > 0 AND v_customer_adv_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_customer_adv_acc_id, ROUND(v_cash_deposits_refund + v_wallet_deposits_refund + v_instapay_deposits_refund, 2), 0, 'إلغاء حجز ورد عربون للعميل (تخفيض الدفعة المقدمة)', v_org_id);
    END IF;

    IF v_safe_drops > 0 AND v_safe_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_safe_acc_id, v_safe_drops, 0, 'توريد نقدية من الدرج إلى الخزينة الرئيسية', v_org_id);
    END IF;

    FOR v_custody_row IN (
        SELECT
            COALESCE(public.resolve_leaf_account(public.safe_cast_uuid(account_id::text)), v_custody_acc_id) AS cust_acc,
            ROUND(SUM(amount), 2) AS total_amt,
            COALESCE(custodian_or_payer_name, '') AS receiver_name,
            COALESCE(reason, '') AS notes
        FROM public.pos_drawer_transactions
        WHERE shift_id::text = p_shift_id::text
          AND transaction_type IN ('CUSTODIAN_ADVANCE', 'CUSTODIAN')
        GROUP BY 1, 3, 4
    ) LOOP
        IF v_custody_row.total_amt > 0 AND v_custody_row.cust_acc IS NOT NULL THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (
                v_je_id,
                v_custody_row.cust_acc,
                v_custody_row.total_amt,
                0,
                'سحب عهدة نقدية من الدرج'
                || CASE WHEN v_custody_row.receiver_name <> '' THEN ' للمستلم: ' || v_custody_row.receiver_name ELSE '' END
                || CASE WHEN v_custody_row.notes <> '' THEN ' — ' || v_custody_row.notes ELSE '' END,
                v_org_id
            );
        END IF;
    END LOOP;

    IF NOT EXISTS (SELECT 1 FROM public.pos_drawer_transactions WHERE shift_id::text = p_shift_id::text) AND v_custodian_advances > 0 AND v_custody_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_custody_acc_id, v_custodian_advances, 0, 'سحب عهدة نقدية من درج الكاشير', v_org_id);
    END IF;

    FOR v_payout_row IN (
        SELECT COALESCE(public.resolve_leaf_account(public.safe_cast_uuid(account_id::text)), v_default_exp_acc_id) as exp_acc,
               ROUND(SUM(amount), 2) as total_amt, reason
        FROM public.pos_drawer_transactions
        WHERE shift_id::text = p_shift_id::text AND transaction_type = 'PAID_OUT_EXPENSE'
        GROUP BY 1, 3
    ) LOOP
        IF v_payout_row.total_amt > 0 AND v_payout_row.exp_acc IS NOT NULL THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_payout_row.exp_acc, v_payout_row.total_amt, 0, 'مصروف نثري من الدرج: ' || COALESCE(v_payout_row.reason, 'مصروفات تشغيلية'), v_org_id);
        END IF;
    END LOOP;

    BEGIN
        FOR v_payout_row IN (
            SELECT
                COALESCE(
                    public.resolve_leaf_account(public.safe_cast_uuid(expense_account_id::text)),
                    public.resolve_leaf_account(public.safe_cast_uuid(v_mappings->>'EXPENSE_GENERAL')),
                    v_default_exp_acc_id
                ) AS exp_acc,
                ROUND(SUM(amount), 2) AS total_amt,
                reason
            FROM public.pos_petty_cash_payouts
            WHERE (public_shift_id::text = p_shift_id::text OR shift_id::text = p_shift_id::text)
              AND payout_type = 'EXPENSE'
              AND reason NOT ILIKE '%رد عربون%' AND reason NOT ILIKE '%إلغاء حجز%'
              AND NOT EXISTS (SELECT 1 FROM public.pos_drawer_transactions WHERE shift_id::text = p_shift_id::text AND transaction_type = 'PAID_OUT_EXPENSE')
            GROUP BY 1, 3
        ) LOOP
            IF v_payout_row.total_amt > 0 AND v_payout_row.exp_acc IS NOT NULL THEN
                INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
                VALUES (v_je_id, v_payout_row.exp_acc, v_payout_row.total_amt, 0, 'صرف نثري من الدرج: ' || COALESCE(v_payout_row.reason, 'مصروفات تشغيلية'), v_org_id);
            END IF;
        END LOOP;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    IF v_cash_returns > 0 AND v_sales_return_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_sales_return_acc_id, v_cash_returns, 0, 'مرتجع مبيعات نقدية من الدرج', v_org_id);
    END IF;

    IF v_store_credit_returns > 0
       AND v_sales_return_acc_id IS NOT NULL
       AND COALESCE(v_customer_adv_acc_id, v_credit_ar_acc_id) IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_sales_return_acc_id, v_store_credit_returns, 0, 'مرتجع مبيعات الكاشير كرصيد للعميل', v_org_id);
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, COALESCE(v_customer_adv_acc_id, v_credit_ar_acc_id), 0, v_store_credit_returns, 'رصيد عميل دائن من مرتجع الكاشير', v_org_id);
    END IF;

    IF v_diff < 0 AND v_cash_deficit_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_cash_deficit_acc_id, ABS(v_diff), 0, 'عجز نقدية في عهدة الكاشير (تسوية عجز الصندوق)', v_org_id);
    END IF;

    -- تكلفة البضاعة المباعة COGS للطلبات المؤهلة فقط (مع منع توجيهها لحساب 5102 أو حساب تجميعي)
    FOR v_item_cost_record IN (
        SELECT
            public.resolve_leaf_account(cogs_acc) AS cogs_acc,
            public.resolve_leaf_account(inv_acc)  AS inv_acc,
            ROUND(SUM(line_cost), 2) AS total_cost
        FROM (
            SELECT
                CASE
                    WHEN pr.cogs_account_id IS NULL THEN v_cogs_acc_id
                    WHEN EXISTS (
                        SELECT 1 FROM public.accounts ax
                        WHERE ax.id = pr.cogs_account_id
                          AND (COALESCE(ax.is_group, false) = true OR ax.code = '5102' OR ax.name LIKE '%خصم مكتسب%')
                    ) THEN v_cogs_acc_id
                    ELSE pr.cogs_account_id
                END AS cogs_acc,
                COALESCE(pr.inventory_account_id, v_inventory_acc_id) AS inv_acc,
                COALESCE(public.uom_convert(oi.quantity, oi.uom_id, pr.base_uom_id), oi.quantity)
                * COALESCE(
                    NULLIF(oi.unit_cost, 0),
                    NULLIF(pr.weighted_average_cost, 0),
                    NULLIF(pr.cost, 0),
                    NULLIF(pr.purchase_price, 0),
                    NULLIF(pr.manufacturing_cost, 0),
                    (
                        SELECT NULLIF(SUM(
                            COALESCE(public.uom_convert(b2.quantity_required, b2.uom_id, rm2.base_uom_id), b2.quantity_required)
                            * COALESCE(NULLIF(rm2.weighted_average_cost, 0), NULLIF(rm2.cost, 0), NULLIF(rm2.purchase_price, 0), 0)
                        ), 0)
                        FROM public.bill_of_materials b2
                        JOIN public.products rm2 ON b2.raw_material_id = rm2.id
                        WHERE b2.product_id = pr.id
                    ),
                    0
                ) AS line_cost
            FROM public.order_items oi
            JOIN public.orders o ON oi.order_id = o.id
            JOIN public.products pr ON oi.product_id = pr.id
            WHERE (o.organization_id = v_org_id OR o.organization_id IS NULL)
              AND (
                  o.shift_id::text = p_shift_id::text
                  OR (
                      o.shift_id IS NULL
                      AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
                      AND o.created_at >= v_shift.start_time
                      AND o.created_at <= COALESCE(v_shift.end_time, now())
                  )
              )
              AND UPPER(COALESCE(o.status, '')) NOT IN ('CANCELLED', 'VOID', 'REFUNDED', 'DRAFT', 'HELD', 'PENDING')
              AND (
                  UPPER(COALESCE(o.status, '')) <> 'CONFIRMED'
                  OR EXISTS (
                      SELECT 1 FROM public.payments px
                      WHERE px.order_id = o.id
                        AND COALESCE(px.amount, 0) > 0
                        AND UPPER(COALESCE(px.status, 'COMPLETED')) NOT IN ('CANCELLED', 'VOID', 'FAILED')
                  )
              )
              AND COALESCE(pr.product_type, '') <> 'SERVICE'
              AND COALESCE(pr.item_type, '') <> 'SERVICE'
              AND (
                  pr.product_type = 'MANUFACTURED'
                  OR COALESCE(pr.item_type, '') = 'MANUFACTURED'
                  OR COALESCE(pr.mfg_type, '') = 'standard'
                  OR NOT EXISTS (SELECT 1 FROM public.bill_of_materials bom WHERE bom.product_id = oi.product_id)
              )

            UNION ALL

            SELECT
                CASE
                    WHEN pr.cogs_account_id IS NULL THEN v_cogs_acc_id
                    WHEN EXISTS (
                        SELECT 1 FROM public.accounts ax
                        WHERE ax.id = pr.cogs_account_id
                          AND (COALESCE(ax.is_group, false) = true OR ax.code = '5102' OR ax.name LIKE '%خصم مكتسب%')
                    ) THEN v_cogs_acc_id
                    ELSE pr.cogs_account_id
                END AS cogs_acc,
                COALESCE(rm.inventory_account_id, v_raw_inventory_acc_id) AS inv_acc,
                (
                    COALESCE(public.uom_convert(oi.quantity, oi.uom_id, pr.base_uom_id), oi.quantity)
                    * COALESCE(public.uom_convert(bom.quantity_required, bom.uom_id, rm.base_uom_id), bom.quantity_required)
                )
                * COALESCE(NULLIF(rm.weighted_average_cost, 0), NULLIF(rm.cost, 0), NULLIF(rm.purchase_price, 0), 0) AS line_cost
            FROM public.order_items oi
            JOIN public.orders o ON oi.order_id = o.id
            JOIN public.bill_of_materials bom ON oi.product_id = bom.product_id
            JOIN public.products rm ON bom.raw_material_id = rm.id
            JOIN public.products pr ON oi.product_id = pr.id
            WHERE (o.organization_id = v_org_id OR o.organization_id IS NULL)
              AND (
                  o.shift_id::text = p_shift_id::text
                  OR (
                      o.shift_id IS NULL
                      AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
                      AND o.created_at >= v_shift.start_time
                      AND o.created_at <= COALESCE(v_shift.end_time, now())
                  )
              )
              AND UPPER(COALESCE(o.status, '')) NOT IN ('CANCELLED', 'VOID', 'REFUNDED', 'DRAFT', 'HELD', 'PENDING')
              AND (
                  UPPER(COALESCE(o.status, '')) <> 'CONFIRMED'
                  OR EXISTS (
                      SELECT 1 FROM public.payments px
                      WHERE px.order_id = o.id
                        AND COALESCE(px.amount, 0) > 0
                        AND UPPER(COALESCE(px.status, 'COMPLETED')) NOT IN ('CANCELLED', 'VOID', 'FAILED')
                  )
              )
              AND COALESCE(pr.product_type, '') <> 'MANUFACTURED'
              AND COALESCE(pr.item_type, '') <> 'MANUFACTURED'
              AND COALESCE(pr.mfg_type, '') <> 'standard'
              AND COALESCE(pr.product_type, '') <> 'SERVICE'
              AND COALESCE(pr.item_type, '') <> 'SERVICE'

            UNION ALL

            SELECT
                CASE
                    WHEN pr.cogs_account_id IS NULL THEN v_cogs_acc_id
                    WHEN EXISTS (
                        SELECT 1 FROM public.accounts ax
                        WHERE ax.id = pr.cogs_account_id
                          AND (COALESCE(ax.is_group, false) = true OR ax.code = '5102' OR ax.name LIKE '%خصم مكتسب%')
                    ) THEN v_cogs_acc_id
                    ELSE pr.cogs_account_id
                END AS cogs_acc,
                COALESCE(pr.inventory_account_id, v_inventory_acc_id) AS inv_acc,
                COALESCE(public.uom_convert(oi.quantity, oi.uom_id, pr.base_uom_id), oi.quantity)
                * COALESCE(NULLIF(oi.unit_cost, 0), NULLIF(pr.weighted_average_cost, 0), NULLIF(pr.cost, 0), NULLIF(pr.purchase_price, 0), NULLIF(pr.manufacturing_cost, 0), 0) AS line_cost
            FROM public.order_items oi
            JOIN public.orders o ON oi.order_id = o.id
            JOIN public.products pr ON oi.product_id = pr.id
            WHERE (o.organization_id = v_org_id OR o.organization_id IS NULL)
              AND (
                  o.shift_id::text = p_shift_id::text
                  OR (
                      o.shift_id IS NULL
                      AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
                      AND o.created_at >= v_shift.start_time
                      AND o.created_at <= COALESCE(v_shift.end_time, now())
                  )
              )
              AND UPPER(COALESCE(o.status, '')) NOT IN ('CANCELLED', 'VOID', 'REFUNDED', 'DRAFT', 'HELD', 'PENDING')
              AND (
                  UPPER(COALESCE(o.status, '')) <> 'CONFIRMED'
                  OR EXISTS (
                      SELECT 1 FROM public.payments px
                      WHERE px.order_id = o.id
                        AND COALESCE(px.amount, 0) > 0
                        AND UPPER(COALESCE(px.status, 'COMPLETED')) NOT IN ('CANCELLED', 'VOID', 'FAILED')
                  )
              )
              AND COALESCE(pr.product_type, '') <> 'MANUFACTURED'
              AND COALESCE(pr.item_type, '') <> 'MANUFACTURED'
              AND COALESCE(pr.mfg_type, '') <> 'standard'
              AND COALESCE(pr.product_type, '') <> 'SERVICE'
              AND COALESCE(pr.item_type, '') <> 'SERVICE'
              AND EXISTS (SELECT 1 FROM public.bill_of_materials bom WHERE bom.product_id = oi.product_id)
              AND COALESCE((
                  SELECT SUM(
                      COALESCE(public.uom_convert(b3.quantity_required, b3.uom_id, rm3.base_uom_id), b3.quantity_required)
                      * COALESCE(NULLIF(rm3.weighted_average_cost, 0), NULLIF(rm3.cost, 0), NULLIF(rm3.purchase_price, 0), 0)
                  )
                  FROM public.bill_of_materials b3
                  JOIN public.products rm3 ON b3.raw_material_id = rm3.id
                  WHERE b3.product_id = oi.product_id
              ), 0) <= 0
        ) expanded_inv
        GROUP BY 1, 2
    ) LOOP
        IF v_item_cost_record.total_cost > 0 AND v_item_cost_record.inv_acc IS NOT NULL AND v_item_cost_record.cogs_acc IS NOT NULL THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_item_cost_record.cogs_acc, v_item_cost_record.total_cost, 0, 'تكلفة مبيعات الوردية الكلية', v_org_id);
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_item_cost_record.inv_acc, 0, v_item_cost_record.total_cost, 'صرف مخزون مبيعات الوردية الكلية', v_org_id);
        END IF;
    END LOOP;

    -- عكس تكلفة مرتجعات مبيعات الوردية
    FOR v_return_cost_record IN (
        SELECT
            public.resolve_leaf_account(cogs_acc) AS cogs_acc,
            public.resolve_leaf_account(inv_acc)  AS inv_acc,
            ROUND(SUM(line_cost), 2) AS total_cost
        FROM (
            SELECT
                CASE
                    WHEN pr.cogs_account_id IS NULL THEN v_cogs_acc_id
                    WHEN EXISTS (
                        SELECT 1 FROM public.accounts ax
                        WHERE ax.id = pr.cogs_account_id
                          AND (COALESCE(ax.is_group, false) = true OR ax.code = '5102' OR ax.name LIKE '%خصم مكتسب%')
                    ) THEN v_cogs_acc_id
                    ELSE pr.cogs_account_id
                END AS cogs_acc,
                COALESCE(pr.inventory_account_id, v_inventory_acc_id) AS inv_acc,
                COALESCE(public.uom_convert(sri.quantity, sri.uom_id, pr.base_uom_id), sri.quantity)
                * COALESCE(
                    NULLIF(pr.weighted_average_cost, 0),
                    NULLIF(pr.cost, 0),
                    NULLIF(pr.purchase_price, 0),
                    NULLIF(pr.manufacturing_cost, 0),
                    (
                        SELECT NULLIF(SUM(
                            COALESCE(public.uom_convert(b_ret.quantity_required, b_ret.uom_id, rm_ret.base_uom_id), b_ret.quantity_required)
                            * COALESCE(NULLIF(rm_ret.weighted_average_cost, 0), NULLIF(rm_ret.cost, 0), NULLIF(rm_ret.purchase_price, 0), 0)
                        ), 0)
                        FROM public.bill_of_materials b_ret
                        JOIN public.products rm_ret ON b_ret.raw_material_id = rm_ret.id
                        WHERE b_ret.product_id = pr.id
                    ),
                    0
                ) AS line_cost
            FROM public.sales_return_items sri
            JOIN public.sales_returns sr ON sri.sales_return_id = sr.id
            JOIN public.products pr ON sri.product_id = pr.id
            WHERE (
                sr.shift_id::text = p_shift_id::text
                OR (
                    sr.shift_id IS NULL
                    AND COALESCE(sr.user_id, sr.cashier_id, sr.created_by)::text = v_shift.user_id::text
                    AND sr.created_at >= v_shift.start_time
                    AND sr.created_at <= COALESCE(v_shift.end_time, now())
                    AND COALESCE(sr.notes, '') ILIKE '%مرتجع كاشير%'
                )
            )
              AND (sr.organization_id = v_org_id OR sr.organization_id IS NULL)
              AND sr.related_journal_entry_id IS NULL
              AND COALESCE(sr.status, 'approved') NOT IN ('cancelled', 'void', 'rejected')
              AND COALESCE(pr.product_type, '') <> 'SERVICE'
              AND COALESCE(pr.item_type, '') <> 'SERVICE'
        ) ret_inv
        GROUP BY 1, 2
    ) LOOP
        IF v_return_cost_record.total_cost > 0 AND v_return_cost_record.inv_acc IS NOT NULL AND v_return_cost_record.cogs_acc IS NOT NULL THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_return_cost_record.inv_acc, v_return_cost_record.total_cost, 0, 'رد مخزون مرتجعات مبيعات الوردية', v_org_id);
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, v_return_cost_record.cogs_acc, 0, v_return_cost_record.total_cost, 'عكس تكلفة مرتجعات مبيعات الوردية', v_org_id);
        END IF;
    END LOOP;

    SELECT ROUND(COALESCE(SUM(debit), 0), 2), ROUND(COALESCE(SUM(credit), 0), 2)
    INTO v_total_debit, v_total_credit
    FROM public.journal_lines
    WHERE journal_entry_id = v_je_id;

    v_rounding_delta := ROUND(v_total_debit - v_total_credit, 2);

    IF ABS(v_rounding_delta) > 1.00 THEN
        RAISE EXCEPTION 'اختلال قيد إقفال الوردية بمبلغ (%) يتجاوز حد فروق التقريب المسموح (1.00). يرجى مراجعة مدفوعات الفواتير وحركات الدرج قبل الترحيل.', v_rounding_delta;
    END IF;

    IF ABS(v_rounding_delta) > 0 THEN
        IF v_rounding_delta > 0 THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, COALESCE(v_cash_surplus_acc_id, v_sales_acc_id), 0, v_rounding_delta, 'تسوية فروق تقريب قيد إقفال الوردية', v_org_id);
        ELSE
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, COALESCE(v_cash_deficit_acc_id, v_default_exp_acc_id, v_sales_acc_id), ABS(v_rounding_delta), 0, 'تسوية فروق تقريب قيد إقفال الوردية', v_org_id);
        END IF;
    END IF;

    UPDATE public.journal_entries SET status = 'posted', is_posted = true WHERE id = v_je_id;
    UPDATE public.shifts SET closing_journal_entry_id = v_je_id WHERE id::text = p_shift_id::text;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);

    RETURN v_je_id;
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

-- ------------------------------------------------------------------------------
-- 4️⃣ إصلاح بيانات الأصناف والقيود التاريخية لفرع الجمهورية (Idempotent)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_org RECORD;
    v_cogs_511_id UUID;
    v_ord RECORD;
    v_shift RECORD;
    v_summary JSONB;
    v_expected_cash NUMERIC(15,2);
    v_je_id UUID;
BEGIN
    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    -- أ) تصحيح products.cogs_account_id من الحساب الأب (51) أو (5102) إلى الحساب الفرعي (511)
    FOR v_org IN
        SELECT DISTINCT organization_id
        FROM public.accounts
        WHERE code = '511'
          AND COALESCE(is_group, false) = false
          AND organization_id IS NOT NULL
    LOOP
        SELECT id INTO v_cogs_511_id
        FROM public.accounts
        WHERE organization_id = v_org.organization_id
          AND code = '511'
          AND COALESCE(is_group, false) = false
        LIMIT 1;

        IF v_cogs_511_id IS NOT NULL THEN
            UPDATE public.products p
            SET cogs_account_id = v_cogs_511_id
            WHERE p.organization_id = v_org.organization_id
              AND COALESCE(p.product_type, '') <> 'SERVICE'
              AND COALESCE(p.item_type, '') <> 'SERVICE'
              AND (
                  p.cogs_account_id IS NULL
                  OR EXISTS (
                      SELECT 1 FROM public.accounts a
                      WHERE a.id = p.cogs_account_id
                        AND (
                            COALESCE(a.is_group, false) = true
                            OR a.code = '5102'
                            OR a.name LIKE '%خصم مكتسب%'
                        )
                  )
              );
        END IF;
    END LOOP;

    -- ب) تعطيل الأصناف الموقوفة والتجريبية في الكتالوج حتى لا تظهر على الكاشير
    UPDATE public.products
    SET is_active = false
    WHERE is_active = true
      AND (name LIKE '%موقوف%' OR name LIKE '%(تجريبي)%');

    -- ج) تصحيح الفواتير الـ 5 ذات المدفوعات الزائدة/المضاعفة في حلواني لينزا
    FOR v_ord IN
        SELECT o.id, o.order_number, o.grand_total, o.organization_id
        FROM public.orders o
        JOIN public.organizations org ON org.id = o.organization_id
        WHERE org.name ILIKE '%لينزا%'
          AND o.order_number IN ('ORD-000084', 'ORD-000088', 'ORD-000093', 'ORD-000156', 'ORD-000204')
    LOOP
        IF v_ord.order_number = 'ORD-000084' AND ROUND(v_ord.grand_total, 2) = 1432.63 THEN
            UPDATE public.payments
            SET amount = 682.63
            WHERE order_id = v_ord.id
              AND UPPER(COALESCE(payment_method, '')) = 'CASH'
              AND ROUND(amount, 2) = 1432.63
              AND EXISTS (
                  SELECT 1 FROM public.payments p2
                  WHERE p2.order_id = v_ord.id
                    AND UPPER(COALESCE(p2.payment_method, '')) = 'INSTAPAY'
                    AND ROUND(p2.amount, 2) = 750.00
              );

        ELSIF v_ord.order_number = 'ORD-000088' AND ROUND(v_ord.grand_total, 2) = 375.00 THEN
            UPDATE public.payments
            SET amount = 0, status = 'VOID'
            WHERE order_id = v_ord.id
              AND UPPER(COALESCE(payment_method, '')) = 'CASH'
              AND ROUND(amount, 2) = 375.00
              AND EXISTS (
                  SELECT 1 FROM public.payments p2
                  WHERE p2.order_id = v_ord.id
                    AND UPPER(COALESCE(p2.payment_method, '')) = 'INSTAPAY'
                    AND ROUND(p2.amount, 2) = 375.00
              );
            IF FOUND THEN
                UPDATE public.orders SET payment_method = 'INSTAPAY' WHERE id = v_ord.id;
            END IF;

        ELSIF v_ord.order_number = 'ORD-000093' AND ROUND(v_ord.grand_total, 2) = 400.00 THEN
            UPDATE public.payments
            SET amount = 0, status = 'VOID'
            WHERE order_id = v_ord.id
              AND UPPER(COALESCE(payment_method, '')) = 'CASH'
              AND ROUND(amount, 2) = 400.00
              AND EXISTS (
                  SELECT 1 FROM public.payments p2
                  WHERE p2.order_id = v_ord.id
                    AND UPPER(COALESCE(p2.payment_method, '')) = 'INSTAPAY'
                    AND ROUND(p2.amount, 2) = 400.00
              );
            IF FOUND THEN
                UPDATE public.orders SET payment_method = 'INSTAPAY' WHERE id = v_ord.id;
            END IF;

        ELSIF v_ord.order_number = 'ORD-000156' AND ROUND(v_ord.grand_total, 2) = 609.55 THEN
            UPDATE public.payments
            SET amount = 609.55
            WHERE order_id = v_ord.id
              AND UPPER(COALESCE(payment_method, '')) = 'INSTAPAY'
              AND ROUND(amount, 2) = 710.00;

        ELSIF v_ord.order_number = 'ORD-000204' AND ROUND(v_ord.grand_total, 2) = 400.00 THEN
            UPDATE public.payments
            SET amount = 400.00
            WHERE order_id = v_ord.id
              AND UPPER(COALESCE(payment_method, '')) = 'WALLET'
              AND ROUND(amount, 2) = 435.00;
        END IF;
    END LOOP;

    -- د) إعادة احتساب ملخص الورديات الثلاث المتأثرة وإعادة توليد قيود إقفالها النظيفة
    FOR v_shift IN
        SELECT s.*
        FROM public.shifts s
        JOIN public.organizations org ON org.id = s.organization_id
        WHERE org.name ILIKE '%لينزا%'
          AND s.status = 'CLOSED'
          AND s.id IN (
              '75ac43e8-494f-412a-8988-e0c07e1d6687'::uuid,
              '893df191-7b0d-4f25-92a2-dc5ec6071324'::uuid,
              '8a500bbf-359d-43a1-b54b-9db47d46f90f'::uuid
          )
    LOOP
        v_summary := public.get_shift_summary(v_shift.id);
        v_expected_cash := ROUND(COALESCE((v_summary->>'expected_cash')::numeric, 0), 2);

        UPDATE public.shifts SET
            expected_cash        = v_expected_cash,
            difference           = ROUND(COALESCE(actual_cash, 0) - v_expected_cash, 2),
            total_gross_sales    = COALESCE((v_summary->>'total_sales')::numeric, 0),
            total_cash_sales     = COALESCE((v_summary->>'cash_sales')::numeric, 0),
            total_card_sales     = COALESCE((v_summary->>'card_sales')::numeric, 0),
            total_instapay_sales = COALESCE((v_summary->>'instapay_sales')::numeric, 0),
            total_wallet_sales   = COALESCE((v_summary->>'wallet_sales')::numeric, 0)
        WHERE id = v_shift.id;

        v_je_id := public.generate_shift_closing_entry(v_shift.id, v_shift.organization_id);
        RAISE NOTICE '✅ تم تصحيح الوردية % وتحديث القيد % | المتوقع: % | الفعلي: % | الفارق: %',
            v_shift.id, v_je_id, v_expected_cash, v_shift.actual_cash, ROUND(COALESCE(v_shift.actual_cash, 0) - v_expected_cash, 2);
    END LOOP;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END $$;

REVOKE ALL ON FUNCTION public.resolve_leaf_account(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_leaf_account(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.complete_pos_sale_atomic(jsonb, uuid, uuid, uuid, uuid, text, numeric, uuid, uuid, numeric, text, uuid, numeric, jsonb, numeric, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_pos_sale_atomic(jsonb, uuid, uuid, uuid, uuid, text, numeric, uuid, uuid, numeric, text, uuid, numeric, jsonb, numeric, text, numeric) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.generate_shift_closing_entry(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_shift_closing_entry(UUID, UUID) TO authenticated, service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_schema_migrations') THEN
        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2027-01-01_harden_pos_payments_cogs_and_repair_gomhoria',
            '2027-01-01_harden_pos_payments_cogs_and_repair_gomhoria.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
