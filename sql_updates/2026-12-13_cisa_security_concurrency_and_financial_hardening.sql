-- ==============================================================================
-- 🛡️ TriPro ERP — Consolidated CISA Security, Concurrency & Financial Hardening
-- File: sql_updates/2026-12-13_cisa_security_concurrency_and_financial_hardening.sql
-- Date: 2026-12-13
-- ==============================================================================
-- الأهداف:
--   1. منع القيم السالبة والتلاعب بالأسعار والكميات والخصومات والضرائب في نقاط البيع والدرج.
--   2. فرض قفل الصفوف (FOR UPDATE) على المنتجات والفواتير والسندات لمنع سباق التزامن.
--   3. الحفاظ الكامل على إعداد البيع بالسالب (allow_negative_stock) لشركة لينزا دون تعطيل.
--   4. فرض عزل المنشآت (validate_tenant_access) والتحقق من تبعية الحسابات والأصناف والمستودعات.
--   5. حماية القيود الآلية والمرحّلة من التعديل غير المصرح به في update_journal_entry_atomic.
--   6. الحفاظ على مرونة أدوار التشغيل في لينزا (مثل cashier / treasury / user) في العمليات التشغيلية.
--   7. سحب صلاحيات anon عن fn_check_approval_requirement وإغلاق ثغرات سياسات organizations و hr_shifts.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1️⃣ ترقية complete_pos_sale_atomic: قفل الصفوف + عزل الأصناف + منع القيم السالبة + احترام allow_negative_stock
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.complete_pos_sale_atomic(
    p_items jsonb,
    p_org_id uuid,
    p_user_id uuid,
    p_warehouse_id uuid DEFAULT NULL,
    p_customer_id uuid DEFAULT NULL,
    p_payment_method text DEFAULT 'CASH',
    p_payment_amount numeric DEFAULT 0,
    p_shift_id uuid DEFAULT NULL,
    p_terminal_id uuid DEFAULT NULL,
    p_total_discount numeric DEFAULT 0,
    p_notes text DEFAULT NULL,
    p_cash_account_id uuid DEFAULT NULL,
    p_tax numeric DEFAULT 0,
    p_payments jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order_id uuid;
    v_order_number text;
    v_wh_id uuid;
    v_subtotal numeric := 0;
    v_item jsonb;
    v_pmt jsonb;
    v_prod_id uuid;
    v_qty numeric;
    v_price numeric;
    v_uom_id uuid;
    v_cost numeric;
    v_base_qty numeric;
    v_tax numeric := 0;
    v_grand_total numeric := 0;
    v_locked_stock numeric;
    v_locked_wh_stock jsonb;
    v_prod_type text;
    v_min_sales_price numeric := 0;
    v_base_uom_id uuid;
    v_allow_negative_stock boolean := false;
    v_available_wh_stock numeric := 0;
    v_effective_base_price numeric := 0;
    v_pmt_amount numeric;
    v_effective_user_id uuid;
BEGIN
    IF p_org_id IS NULL THEN
        p_org_id := public.get_my_org();
    END IF;
    p_org_id := public.validate_tenant_access(p_org_id);

    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'يجب إضافة صنف واحد على الأقل لإتمام عملية البيع.';
    END IF;

    IF COALESCE(p_total_discount, 0) < 0 OR COALESCE(p_tax, 0) < 0 OR COALESCE(p_payment_amount, 0) < 0 THEN
        RAISE EXCEPTION 'الخصم والضريبة والمبلغ المدفوع لا يمكن أن تكون قيماً سالبة.';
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
        'TAKEAWAY',
        'PAID',
        p_payment_method,
        0, 0, 0,
        COALESCE(p_total_discount, 0),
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

        IF v_qty <= 0 OR v_price < 0 THEN
            RAISE EXCEPTION 'كمية الصنف يجب أن تكون أكبر من صفر والسعر لا يقبل القيم السالبة.';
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

        v_subtotal := v_subtotal + (v_qty * v_price);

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

    v_subtotal := GREATEST(0, v_subtotal - COALESCE(p_total_discount, 0));
    v_tax := COALESCE(p_tax, 0);
    v_grand_total := v_subtotal + v_tax;

    UPDATE public.orders
    SET subtotal = v_subtotal,
        total_tax = v_tax,
        grand_total = v_grand_total
    WHERE id = v_order_id
      AND organization_id = p_org_id;

    IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
        FOR v_pmt IN SELECT * FROM jsonb_array_elements(p_payments) LOOP
            v_pmt_amount := COALESCE((v_pmt->>'amount')::numeric, 0);
            IF v_pmt_amount < 0 THEN
                RAISE EXCEPTION 'مبلغ الدفع لا يمكن أن يكون سالباً.';
            END IF;
            IF v_pmt_amount > 0 THEN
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
    ELSE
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
            COALESCE(NULLIF(p_payment_amount, 0), v_grand_total),
            p_payment_method,
            NULL,
            'COMPLETED',
            p_org_id,
            p_cash_account_id,
            p_shift_id
        );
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
        'grand_total', v_grand_total
    );
END;
$$;


-- ==============================================================================
-- 2️⃣ ترقية create_restaurant_order: منع القيم السالبة + عزل استعلامات المنتجات والمكونات
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.create_restaurant_order(
    p_session_id    uuid,
    p_user_id       uuid,
    p_order_type    text,
    p_notes         text,
    p_items         jsonb,
    p_customer_id   uuid    DEFAULT NULL,
    p_warehouse_id  uuid    DEFAULT NULL,
    p_delivery_info jsonb   DEFAULT NULL,
    p_org_id        uuid    DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_order_id          uuid;
    v_item              jsonb;
    v_order_num         text;
    v_tax_rate          numeric := 0.14;
    v_tax_enabled       boolean := true;
    v_service_enabled   boolean := false;
    v_service_rate      numeric := 0.12;
    v_service_charge    numeric := 0;
    v_total_tax         numeric := 0;
    v_subtotal          numeric := 0;
    v_final_wh_id       uuid;
    v_org_id            uuid;
    v_order_item_id     uuid;
    v_delivery_fee      numeric := 0;
    v_item_cost         numeric;
    v_active_shift_id   uuid;
    v_qty               numeric;
    v_price             numeric;
    v_prod_id           uuid;
    v_effective_user_id uuid;
BEGIN
    v_org_id := COALESCE(p_org_id, public.get_my_org());
    v_org_id := public.validate_tenant_access(v_org_id);

    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'يجب إضافة صنف واحد على الأقل للطلب.';
    END IF;

    IF p_warehouse_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.warehouses
        WHERE id = p_warehouse_id AND organization_id = v_org_id AND deleted_at IS NULL
    ) THEN
        RAISE EXCEPTION 'المستودع المحدد لا يتبع هذه المنشأة.';
    END IF;

    v_final_wh_id := COALESCE(
        p_warehouse_id,
        (SELECT default_warehouse_id FROM public.company_settings WHERE organization_id = v_org_id LIMIT 1)
    );

    SELECT
        COALESCE(vat_rate, 0.14),
        COALESCE(enable_tax, true),
        COALESCE(enable_service_charge, (account_mappings->>'enable_service_charge')::boolean, false),
        COALESCE(service_charge_rate, (account_mappings->>'service_charge_rate')::numeric, 0.12)
    INTO
        v_tax_rate,
        v_tax_enabled,
        v_service_enabled,
        v_service_rate
    FROM public.company_settings
    WHERE organization_id = v_org_id;

    IF NOT v_tax_enabled THEN
        v_tax_rate := 0;
    END IF;
    IF NOT v_service_enabled THEN
        v_service_rate := 0;
    END IF;

    v_effective_user_id := COALESCE(auth.uid(), p_user_id);

    IF v_effective_user_id IS NOT NULL THEN
        SELECT id INTO v_active_shift_id
        FROM public.shifts
        WHERE user_id         = v_effective_user_id
          AND end_time        IS NULL
          AND organization_id = v_org_id
        ORDER BY start_time DESC
        LIMIT 1;
    END IF;

    v_order_num := 'ORD-' || to_char(now(), 'YYMMDD') || '-'
                   || upper(substring(gen_random_uuid()::text, 1, 4));

    INSERT INTO public.orders (
        session_id, user_id, order_type, notes, status,
        customer_id, order_number, organization_id, warehouse_id, shift_id
    )
    VALUES (
        p_session_id, v_effective_user_id, p_order_type, p_notes, 'CONFIRMED',
        p_customer_id, v_order_num, v_org_id, v_final_wh_id, v_active_shift_id
    )
    RETURNING id INTO v_order_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_prod_id := (v_item->>'product_id')::uuid;
        v_qty := COALESCE((v_item->>'quantity')::numeric, 0);
        v_price := COALESCE((v_item->>'unit_price')::numeric, 0);

        IF v_prod_id IS NULL THEN
            RAISE EXCEPTION 'معرّف الصنف مطلوب في كل بند.';
        END IF;
        IF v_qty <= 0 OR v_price < 0 THEN
            RAISE EXCEPTION 'الكمية يجب أن تكون أكبر من صفر والسعر لا يقبل القيم السالبة.';
        END IF;

        SELECT COALESCE(
            NULLIF(weighted_average_cost, 0),
            NULLIF(cost, 0),
            NULLIF(purchase_price, 0),
            NULLIF(manufacturing_cost, 0),
            NULLIF((v_item->>'unit_cost')::numeric, 0),
            NULLIF((v_item->>'unitCost')::numeric, 0),
            0
        )
        INTO v_item_cost
        FROM public.products
        WHERE id = v_prod_id
          AND organization_id = v_org_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'الصنف المحدد لا يتبع هذه المنشأة.';
        END IF;

        IF COALESCE(v_item_cost, 0) <= 0 THEN
            SELECT COALESCE(SUM(
                COALESCE(public.uom_convert(bom.quantity_required, bom.uom_id, rm.base_uom_id), bom.quantity_required)
                * COALESCE(NULLIF(rm.weighted_average_cost, 0), NULLIF(rm.cost, 0), NULLIF(rm.purchase_price, 0), 0)
            ), 0)
            INTO v_item_cost
            FROM public.bill_of_materials bom
            JOIN public.products rm ON bom.raw_material_id = rm.id
            WHERE bom.product_id = v_prod_id
              AND rm.organization_id = v_org_id;
        END IF;

        INSERT INTO public.order_items (
            order_id, product_id, quantity, unit_price, unit_cost,
            notes, organization_id, modifiers, uom_id
        )
        VALUES (
            v_order_id,
            v_prod_id,
            v_qty,
            v_price,
            COALESCE(v_item_cost, 0),
            NULLIF(TRIM(COALESCE(v_item->>'notes', '')), ''),
            v_org_id,
            COALESCE(v_item->'modifiers', '[]'::jsonb),
            NULLIF(v_item->>'uom_id', '')::uuid
        ) RETURNING id INTO v_order_item_id;

        v_subtotal := v_subtotal + (v_qty * v_price);

        INSERT INTO public.kitchen_orders (order_item_id, status, organization_id)
        VALUES (v_order_item_id, 'NEW', v_org_id);
    END LOOP;

    IF p_delivery_info IS NOT NULL THEN
        v_delivery_fee := COALESCE((p_delivery_info->>'delivery_fee')::numeric, 0);
        IF v_delivery_fee < 0 THEN
            RAISE EXCEPTION 'رسوم التوصيل لا يمكن أن تكون سالبة.';
        END IF;
        INSERT INTO public.delivery_orders (
            order_id, customer_name, customer_phone,
            delivery_address, delivery_fee, organization_id
        )
        VALUES (
            v_order_id,
            p_delivery_info->>'customer_name',
            p_delivery_info->>'customer_phone',
            p_delivery_info->>'delivery_address',
            v_delivery_fee,
            v_org_id
        );
    END IF;

    v_service_charge := v_subtotal * COALESCE(v_service_rate, 0);
    v_total_tax      := (v_subtotal + v_service_charge) * COALESCE(v_tax_rate, 0);

    UPDATE public.orders SET
        subtotal       = v_subtotal,
        service_charge = v_service_charge,
        delivery_fee   = v_delivery_fee,
        total_tax      = v_total_tax,
        grand_total    = v_subtotal + v_service_charge + v_total_tax + v_delivery_fee
    WHERE id = v_order_id
      AND organization_id = v_org_id;

    RETURN v_order_id;
END;
$$;


-- ==============================================================================
-- 3️⃣ ترقية sync_offline_pos_order: رفض القيم السالبة مع الإبقاء على آلية الأوفلاين والـ FOR UPDATE
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.sync_offline_pos_order(p_order jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_offline_ref_id TEXT;
    v_existing_id UUID;
    v_existing_number TEXT;

    v_order_id UUID;
    v_order_number TEXT;
    v_org_id UUID;
    v_user_id UUID;
    v_warehouse_id UUID;
    v_customer_id UUID;
    v_shift_id UUID;
    v_terminal_id UUID;
    v_notes TEXT;

    v_items JSONB;
    v_item JSONB;
    v_payments JSONB;
    v_pmt JSONB;
    v_prod_id UUID;
    v_qty NUMERIC;
    v_price NUMERIC;
    v_uom_id UUID;
    v_cost NUMERIC;
    v_base_qty NUMERIC;
    v_locked_stock NUMERIC;
    v_locked_wh_stock JSONB;
    v_prod_type TEXT;

    v_subtotal NUMERIC := 0;
    v_total_discount NUMERIC := 0;
    v_tax NUMERIC := 0;
    v_grand_total NUMERIC := 0;

    v_payment_method TEXT;
    v_payment_amount NUMERIC;
    v_cash_account_id UUID;
    v_created_at TIMESTAMPTZ;
    v_pmt_amount NUMERIC;
BEGIN
    v_offline_ref_id := NULLIF(TRIM(p_order->>'offline_ref_id'), '');
    IF v_offline_ref_id IS NULL THEN
        v_offline_ref_id := NULLIF(TRIM(p_order->>'id'), '');
    END IF;

    v_org_id := COALESCE(
        public.safe_cast_uuid(p_order->>'orgId'),
        public.safe_cast_uuid(p_order->>'organization_id'),
        public.safe_cast_uuid(p_order->>'p_org_id'),
        public.get_my_org()
    );
    v_org_id := public.validate_tenant_access(v_org_id);
    IF v_org_id IS NULL THEN
        RAISE EXCEPTION 'معرف المنشأة غير صالح أو غير مصرح به للمزامنة.';
    END IF;

    v_user_id := COALESCE(
        auth.uid(),
        public.safe_cast_uuid(p_order->>'userId'),
        public.safe_cast_uuid(p_order->>'user_id'),
        public.safe_cast_uuid(p_order->>'p_user_id')
    );

    IF v_user_id IS NULL THEN
        SELECT id INTO v_user_id FROM public.profiles WHERE organization_id = v_org_id LIMIT 1;
    END IF;

    v_warehouse_id := public.safe_cast_uuid(COALESCE(p_order->>'warehouseId', p_order->>'warehouse_id', p_order->>'p_warehouse_id'));
    IF v_warehouse_id = '00000000-0000-0000-0000-000000000000'::uuid THEN
        v_warehouse_id := NULL;
    END IF;
    IF v_warehouse_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.warehouses WHERE id = v_warehouse_id AND organization_id = v_org_id AND deleted_at IS NULL
    ) THEN
        v_warehouse_id := NULL;
    END IF;
    IF v_warehouse_id IS NULL THEN
        SELECT id INTO v_warehouse_id
        FROM public.warehouses
        WHERE organization_id = v_org_id AND deleted_at IS NULL
        ORDER BY created_at ASC
        LIMIT 1;
    END IF;

    v_customer_id := public.safe_cast_uuid(COALESCE(p_order->>'customerId', p_order->>'customer_id'));
    v_shift_id := public.safe_cast_uuid(COALESCE(p_order->>'shift_id', p_order->>'shiftId'));
    v_terminal_id := public.safe_cast_uuid(COALESCE(p_order->>'terminal_id', p_order->>'terminalId'));
    v_notes := COALESCE(p_order->>'notes', 'مبيعات كاشير أوفلاين تمت مزامنتها تلقائياً');

    v_total_discount := COALESCE((p_order->>'totalDiscount')::numeric, (p_order->>'total_discount')::numeric, 0);
    v_tax := COALESCE((p_order->>'tax')::numeric, (p_order->>'total_tax')::numeric, 0);
    v_payment_method := COALESCE(p_order->>'paymentMethod', p_order->>'payment_method', 'CASH');
    v_payment_amount := COALESCE((p_order->>'paymentAmount')::numeric, (p_order->>'payment_amount')::numeric, (p_order->>'total')::numeric, (p_order->>'grand_total')::numeric, 0);
    v_created_at := COALESCE((p_order->>'createdAt')::timestamptz, (p_order->>'created_at')::timestamptz, now());

    IF v_total_discount < 0 OR v_tax < 0 OR v_payment_amount < 0 THEN
        RAISE EXCEPTION 'الخصم والضريبة ومبلغ الدفع لا يمكن أن تكون قيماً سالبة.';
    END IF;

    v_items := COALESCE(p_order->'items', p_order->'p_items', '[]'::jsonb);
    v_payments := COALESCE(p_order->'payments', p_order->'p_payments');

    IF v_offline_ref_id IS NOT NULL THEN
        SELECT id, order_number INTO v_existing_id, v_existing_number
        FROM public.orders
        WHERE organization_id = v_org_id AND offline_ref_id = v_offline_ref_id
        LIMIT 1;

        IF v_existing_id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'success', true,
                'already_synced', true,
                'order_id', v_existing_id,
                'order_number', v_existing_number
            );
        END IF;
    END IF;

    v_order_number := public.get_next_document_number(v_org_id, 'order', 'ORD-');

    INSERT INTO public.orders (
        order_number, order_type, status, payment_method, subtotal, total_tax, grand_total,
        total_discount, user_id, organization_id, customer_id, shift_id, terminal_id,
        warehouse_id, notes, offline_ref_id, is_offline, synced_at, created_at
    ) VALUES (
        v_order_number, COALESCE(p_order->>'orderType', 'TAKEAWAY'), 'PAID', v_payment_method,
        0, v_tax, 0, v_total_discount, v_user_id, v_org_id, v_customer_id, v_shift_id,
        v_terminal_id, v_warehouse_id, v_notes, v_offline_ref_id, true, now(), v_created_at
    ) RETURNING id INTO v_order_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
        v_prod_id := public.safe_cast_uuid(v_item->>'product_id');
        v_qty := COALESCE((v_item->>'quantity')::numeric, 0);
        v_price := COALESCE((v_item->>'unit_price')::numeric, (v_item->>'price')::numeric, 0);
        v_uom_id := public.safe_cast_uuid(v_item->>'uom_id');

        IF v_qty <= 0 OR v_price < 0 THEN
            RAISE EXCEPTION 'الكمية يجب أن تكون أكبر من صفر والسعر لا يقبل القيم السالبة.';
        END IF;

        IF v_prod_id IS NULL THEN
            SELECT id INTO v_prod_id FROM public.products
            WHERE organization_id = v_org_id
              AND (barcode = v_item->>'barcode' OR name = v_item->>'name')
            LIMIT 1;
        END IF;

        IF v_prod_id IS NOT NULL THEN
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
                COALESCE(product_type, 'STOCK')
            INTO v_cost, v_locked_stock, v_locked_wh_stock, v_prod_type
            FROM public.products
            WHERE id = v_prod_id AND organization_id = v_org_id
            FOR UPDATE;

            IF FOUND THEN
                IF COALESCE(v_cost, 0) <= 0 THEN
                    SELECT COALESCE(SUM(
                        COALESCE(public.uom_convert(bom.quantity_required, bom.uom_id, rm.base_uom_id), bom.quantity_required)
                        * COALESCE(NULLIF(rm.weighted_average_cost, 0), NULLIF(rm.cost, 0), NULLIF(rm.purchase_price, 0), 0)
                    ), 0)
                    INTO v_cost
                    FROM public.bill_of_materials bom
                    JOIN public.products rm ON bom.raw_material_id = rm.id
                    WHERE bom.product_id = v_prod_id
                      AND rm.organization_id = v_org_id;
                END IF;

                INSERT INTO public.order_items (
                    order_id, product_id, quantity, unit_price, unit_cost, uom_id, notes, organization_id
                ) VALUES (
                    v_order_id, v_prod_id, v_qty, v_price, COALESCE(v_cost, 0), v_uom_id,
                    NULLIF(TRIM(COALESCE(v_item->>'notes', '')), ''), v_org_id
                );

                v_subtotal := v_subtotal + (v_qty * v_price);

                BEGIN
                    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'uom_convert' AND pronamespace = 'public'::regnamespace) THEN
                        v_base_qty := public.uom_convert(v_qty, v_uom_id, (SELECT base_uom_id FROM public.products WHERE id = v_prod_id AND organization_id = v_org_id));
                    ELSE
                        v_base_qty := v_qty;
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    v_base_qty := v_qty;
                END;

                IF v_base_qty IS NULL OR v_base_qty <= 0 THEN
                    v_base_qty := v_qty;
                END IF;

                IF UPPER(COALESCE(v_prod_type, 'STOCK')) <> 'SERVICE' THEN
                    IF v_warehouse_id IS NOT NULL THEN
                        UPDATE public.products
                        SET stock = COALESCE(stock, 0) - v_base_qty,
                            warehouse_stock = jsonb_set(
                                COALESCE(warehouse_stock, '{}'::jsonb),
                                ARRAY[v_warehouse_id::text],
                                to_jsonb(COALESCE((warehouse_stock->>v_warehouse_id::text)::numeric, 0) - v_base_qty)
                            )
                        WHERE id = v_prod_id AND organization_id = v_org_id;
                    ELSE
                        UPDATE public.products
                        SET stock = COALESCE(stock, 0) - v_base_qty
                        WHERE id = v_prod_id AND organization_id = v_org_id;
                    END IF;
                END IF;
            END IF;
        END IF;
    END LOOP;

    v_subtotal := GREATEST(0, v_subtotal - v_total_discount);
    v_grand_total := v_subtotal + v_tax;
    IF v_payment_amount <= 0 THEN
        v_payment_amount := v_grand_total;
    END IF;

    UPDATE public.orders
    SET subtotal = v_subtotal,
        total_tax = v_tax,
        grand_total = v_grand_total
    WHERE id = v_order_id AND organization_id = v_org_id;

    v_cash_account_id := public.safe_cast_uuid(COALESCE(p_order->>'cash_account_id', p_order->>'p_cash_account_id'));
    IF v_cash_account_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.accounts WHERE id = v_cash_account_id AND organization_id = v_org_id
    ) THEN
        v_cash_account_id := NULL;
    END IF;
    IF v_cash_account_id IS NULL AND v_terminal_id IS NOT NULL THEN
        BEGIN
            IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'pos_terminals') THEN
                EXECUTE 'SELECT cash_account_id FROM public.pos_terminals WHERE id = $1 AND organization_id = $2' INTO v_cash_account_id USING v_terminal_id, v_org_id;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            v_cash_account_id := NULL;
        END;
    END IF;

    IF v_payments IS NOT NULL AND jsonb_typeof(v_payments) = 'array' AND jsonb_array_length(v_payments) > 0 THEN
        FOR v_pmt IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
            v_pmt_amount := COALESCE((v_pmt->>'amount')::numeric, 0);
            IF v_pmt_amount < 0 THEN
                RAISE EXCEPTION 'مبلغ الدفع لا يمكن أن يكون سالباً.';
            END IF;
            IF v_pmt_amount > 0 THEN
                INSERT INTO public.payments (
                    order_id, amount, payment_method, sub_method, status, organization_id, cash_account_id, shift_id
                ) VALUES (
                    v_order_id, v_pmt_amount, COALESCE(v_pmt->>'method', v_payment_method),
                    v_pmt->>'sub_method', 'COMPLETED', v_org_id, v_cash_account_id, v_shift_id
                );
            END IF;
        END LOOP;
    ELSE
        INSERT INTO public.payments (
            order_id, amount, payment_method, status, organization_id, cash_account_id, shift_id
        ) VALUES (
            v_order_id, v_payment_amount, v_payment_method, 'COMPLETED', v_org_id, v_cash_account_id, v_shift_id
        );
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
        'grand_total', v_grand_total
    );
END;
$$;


-- ==============================================================================
-- 4️⃣ ترقية record_pos_drawer_transaction: منع المبالغ <= 0 والتحقق من تبعية الحساب والوردية
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.record_pos_drawer_transaction(
    p_shift_id         UUID,
    p_transaction_type VARCHAR DEFAULT NULL,
    p_amount           NUMERIC DEFAULT 0,
    p_reason           TEXT DEFAULT NULL,
    p_account_id       TEXT DEFAULT NULL,
    p_custodian_name   VARCHAR(255) DEFAULT NULL,
    p_org_id           UUID DEFAULT NULL,
    p_payment_method   VARCHAR(50) DEFAULT 'CASH',
    p_customer_phone   VARCHAR(50) DEFAULT NULL,
    p_delivery_date    TEXT DEFAULT NULL,
    p_booking_notes    TEXT DEFAULT NULL,
    p_type             VARCHAR DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_shift            RECORD;
    v_org_id           UUID;
    v_trans_id         UUID;
    v_method           VARCHAR(50);
    v_actual_type      VARCHAR(50);
    v_account_id       UUID;
    v_delivery_date    DATE;
    v_reference_number VARCHAR(100);
    v_booking_status   VARCHAR(30);
    v_prefix           TEXT;
BEGIN
    v_actual_type := UPPER(TRIM(COALESCE(p_transaction_type, p_type, '')));
    IF v_actual_type = '' THEN
        RAISE EXCEPTION 'نوع حركة الدرج مطلوب.';
    END IF;

    IF COALESCE(p_amount, 0) <= 0 THEN
        RAISE EXCEPTION 'مبلغ حركة الدرج يجب أن يكون أكبر من صفر.';
    END IF;

    IF v_actual_type = 'CUSTODIAN' THEN
        v_actual_type := 'CUSTODIAN_ADVANCE';
    END IF;

    SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوردية رقم % غير موجودة.', p_shift_id;
    END IF;

    IF v_shift.end_time IS NOT NULL AND v_shift.status = 'CLOSED' THEN
        RAISE EXCEPTION 'لا يمكن تسجيل حركة على وردية مغلقة ومؤكدة الإقفال.';
    END IF;

    v_org_id := COALESCE(v_shift.organization_id, p_org_id, public.get_my_org());
    IF p_org_id IS NOT NULL AND v_shift.organization_id IS NOT NULL AND p_org_id IS DISTINCT FROM v_shift.organization_id THEN
        RAISE EXCEPTION 'الوردية لا تتبع المنشأة المحددة.';
    END IF;
    v_org_id := public.validate_tenant_access(v_org_id);

    v_method := COALESCE(NULLIF(UPPER(TRIM(p_payment_method)), ''), 'CASH');

    v_account_id := public.safe_cast_uuid(p_account_id);
    IF v_account_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.accounts WHERE id = v_account_id AND organization_id = v_org_id
    ) THEN
        RAISE EXCEPTION 'الحساب المحدد في حركة الدرج لا يتبع هذه المنشأة.';
    END IF;

    IF p_delivery_date IS NOT NULL AND TRIM(p_delivery_date) <> '' THEN
        BEGIN
            v_delivery_date := TRIM(p_delivery_date)::DATE;
        EXCEPTION WHEN OTHERS THEN
            v_delivery_date := NULL;
        END;
    ELSE
        v_delivery_date := NULL;
    END IF;

    v_prefix := CASE
        WHEN v_actual_type IN ('CUSTODIAN_ADVANCE', 'CUSTODIAN') THEN 'CUST-'
        WHEN v_actual_type LIKE 'ADVANCE_DEPOSIT%' THEN 'DEP-'
        WHEN v_actual_type LIKE 'REFUND_DEPOSIT%' THEN 'RDEP-'
        WHEN v_actual_type = 'PAID_OUT_EXPENSE' THEN 'EXP-'
        WHEN v_actual_type = 'PAID_IN' THEN 'IN-'
        ELSE 'DROP-'
    END;

    v_reference_number := v_prefix || to_char(now(), 'YYMMDD') || '-' || upper(substring(gen_random_uuid()::text, 1, 4));
    v_booking_status := CASE
        WHEN v_actual_type IN ('ADVANCE_DEPOSIT_IN', 'ADVANCE_DEPOSIT_WALLET', 'ADVANCE_DEPOSIT_INSTAPAY', 'ADVANCE_DEPOSIT_CARD') THEN 'PENDING'
        ELSE NULL
    END;

    INSERT INTO public.pos_drawer_transactions (
        organization_id, shift_id, cashier_id, transaction_type, amount, reason,
        account_id, custodian_or_payer_name, payment_method, customer_phone,
        delivery_date, booking_notes, reference_number, booking_status
    ) VALUES (
        v_org_id, p_shift_id, COALESCE(auth.uid(), v_shift.user_id), v_actual_type, p_amount, p_reason,
        v_account_id, p_custodian_name, v_method, p_customer_phone,
        v_delivery_date, p_booking_notes, v_reference_number, v_booking_status
    ) RETURNING id INTO v_trans_id;

    BEGIN
        IF v_actual_type IN ('PAID_OUT_EXPENSE', 'SAFE_DROP', 'CUSTODIAN_ADVANCE') THEN
            INSERT INTO public.pos_petty_cash_payouts (
                shift_id, public_shift_id, organization_id, cashier_id, amount,
                payout_type, reason, expense_account_id, target_account_id, custodian_name
            ) VALUES (
                p_shift_id::text, p_shift_id, v_org_id, COALESCE(auth.uid(), v_shift.user_id), p_amount,
                CASE WHEN v_actual_type = 'PAID_OUT_EXPENSE' THEN 'EXPENSE' ELSE 'SAFE_DROP' END,
                p_reason,
                CASE WHEN v_actual_type = 'PAID_OUT_EXPENSE' THEN v_account_id ELSE NULL END,
                CASE WHEN v_actual_type IN ('SAFE_DROP', 'CUSTODIAN_ADVANCE') THEN v_account_id ELSE NULL END,
                p_custodian_name
            );
        ELSIF v_actual_type IN ('ADVANCE_DEPOSIT_IN', 'ADVANCE_DEPOSIT_WALLET', 'ADVANCE_DEPOSIT_INSTAPAY', 'ADVANCE_DEPOSIT_CARD') THEN
            INSERT INTO public.pos_petty_cash_payouts (
                shift_id, public_shift_id, organization_id, cashier_id, amount,
                payout_type, reason, custodian_name
            ) VALUES (
                p_shift_id::text, p_shift_id, v_org_id, COALESCE(auth.uid(), v_shift.user_id), p_amount,
                'PAID_IN', p_reason, p_custodian_name
            );
        ELSIF v_actual_type IN ('REFUND_DEPOSIT_CASH', 'REFUND_DEPOSIT_WALLET', 'REFUND_DEPOSIT_INSTAPAY', 'REFUND_DEPOSIT_OUT') THEN
            INSERT INTO public.pos_petty_cash_payouts (
                shift_id, public_shift_id, organization_id, cashier_id, amount,
                payout_type, reason, custodian_name
            ) VALUES (
                p_shift_id::text, p_shift_id, v_org_id, COALESCE(auth.uid(), v_shift.user_id), p_amount,
                'SAFE_DROP', p_reason, p_custodian_name
            );
        END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    RETURN v_trans_id;
END;
$$;


-- ==============================================================================
-- 5️⃣ ترقية approve_invoice: قفل الفاتورة FOR UPDATE + validate_tenant_access + احترام allow_negative_stock
-- ==============================================================================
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
    v_inventory_acc_id := COALESCE((v_mappings->>'INVENTORY_FINISHED_GOODS')::uuid, (v_mappings->>'INVENTORY_RAW_MATERIALS')::uuid, (SELECT id FROM public.accounts WHERE code IN ('103', '10301', '1105') AND organization_id = v_org_id LIMIT 1));
    v_cogs_acc_id := COALESCE((v_mappings->>'COGS')::uuid, (SELECT id FROM public.accounts WHERE code IN ('501', '5101', '511') AND organization_id = v_org_id LIMIT 1));
    v_vat_acc_id := COALESCE((v_mappings->>'VAT_OUTPUT')::uuid, (v_mappings->>'VAT')::uuid, (SELECT id FROM public.accounts WHERE code IN ('202', '2103', '20201') AND organization_id = v_org_id LIMIT 1));
    v_customer_acc_id := COALESCE((v_mappings->>'CUSTOMERS')::uuid, (SELECT id FROM public.accounts WHERE code IN ('102', '1102', '10201') AND organization_id = v_org_id LIMIT 1));
    v_sales_acc_id := COALESCE((v_mappings->>'SALES_REVENUE')::uuid, (SELECT id FROM public.accounts WHERE code IN ('401', '4101', '411') AND organization_id = v_org_id LIMIT 1));

    v_discount_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'SALES_DISCOUNT'),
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


-- ==============================================================================
-- 6️⃣ ترقية approve_purchase_invoice & unpost_purchase_invoice: قفل FOR UPDATE + validate_tenant_access
-- ==============================================================================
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
    v_inventory_acc_id := COALESCE((v_mappings->>'INVENTORY_RAW_MATERIALS')::uuid, (SELECT id FROM public.accounts WHERE code IN ('10301', '103', '1105') AND organization_id = v_org_id LIMIT 1));
    v_vat_in_id := COALESCE((v_mappings->>'VAT_INPUT')::uuid, (v_mappings->>'VAT')::uuid, (SELECT id FROM public.accounts WHERE code IN ('1241', '10204', '202', '2103') AND organization_id = v_org_id LIMIT 1));
    v_supplier_acc_id := COALESCE((v_mappings->>'SUPPLIERS')::uuid, (SELECT id FROM public.accounts WHERE code IN ('201', '2101') AND organization_id = v_org_id LIMIT 1));

    IF v_discount_amount > 0 THEN
        v_purchase_discount_acc_id := public.resolve_leaf_account(COALESCE(
            public.safe_cast_uuid(v_mappings->>'PURCHASE_DISCOUNT'),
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
        IF COALESCE(v_caller_role, '') NOT IN ('super_admin', 'admin', 'manager', 'accountant') THEN
            RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: لا تملك الصلاحية المحاسبية اللازمة لإلغاء ترحيل فواتير المشتريات.';
        END IF;
    END IF;

    IF v_invoice.status = 'draft' THEN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);
        IF v_invoice.related_journal_entry_id IS NOT NULL THEN
            DELETE FROM public.journal_lines WHERE journal_entry_id = v_invoice.related_journal_entry_id;
            DELETE FROM public.journal_entries WHERE id = v_invoice.related_journal_entry_id;
            UPDATE public.purchase_invoices SET related_journal_entry_id = NULL WHERE id = p_invoice_id AND organization_id = v_org_id;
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
                    to_jsonb(GREATEST(0, COALESCE((warehouse_stock->>v_invoice.warehouse_id::text)::numeric, 0) - v_base_qty))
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

    IF v_orig_journal_id IS NOT NULL THEN
        IF v_cancel_mode = 'reversal' THEN
            INSERT INTO public.journal_entries (
                transaction_date, description, reference, status, organization_id, is_posted, related_document_id, related_document_type
            ) VALUES (
                CURRENT_DATE,
                'قيد تسوية عكسي لإلغاء فاتورة مشتريات رقم ' || COALESCE(v_invoice.invoice_number, '-'),
                'REV-PUR-' || COALESCE(v_invoice.invoice_number, '-'),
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
        PERFORM public.recalculate_all_system_balances(v_org_id);
    END IF;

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


-- ==============================================================================
-- 7️⃣ ترقية approve_payment_voucher: FOR UPDATE + validate_tenant_access + منع التكرار + دعم العملة ومزامنة التعديل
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

    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'recalculate_all_system_balances' AND pronamespace = 'public'::regnamespace) THEN
        PERFORM public.recalculate_all_system_balances(v_org_id);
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


-- ==============================================================================
-- 8️⃣ ترقية add_treasury_transfer: عزل المنشآت + تبعية الحسابين + مبلغ > 0 (مع دعم أدوار التشغيل)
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

  PERFORM set_config('app.internal_balance_recalc', 'true', true);
  PERFORM public.recalculate_all_system_balances(v_org_id);
  PERFORM set_config('app.internal_balance_recalc', 'false', true);

  RETURN v_entry_id;
EXCEPTION WHEN OTHERS THEN
  BEGIN
    PERFORM set_config('app.internal_balance_recalc', 'false', true);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  RAISE;
END;
$$;


-- ==============================================================================
-- 9️⃣ ترقية update_journal_entry_atomic: حماية القيود الآلية/المعكوسة وفحص دور المحاسب وتبعية الحسابات
-- ==============================================================================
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
    v_org_id uuid;
    v_existing_status text;
    v_related_doc_id uuid;
    v_related_doc_type text;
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

    v_org_id := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
    SELECT role INTO v_caller_role FROM public.profiles WHERE id = auth.uid();

    IF COALESCE(v_caller_role, '') NOT IN ('super_admin', 'admin', 'manager', 'accountant') THEN
        RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: تعديل قيود اليومية يقتصر على المحاسبين والمدراء المصرح لهم.';
    END IF;

    IF p_status NOT IN ('draft', 'posted') THEN
        RAISE EXCEPTION 'حالة القيد غير صالحة (%).', p_status;
    END IF;
    v_target_status := p_status;

    SELECT status, related_document_id, related_document_type
      INTO v_existing_status, v_related_doc_id, v_related_doc_type
      FROM public.journal_entries
     WHERE id = p_entry_id
       AND organization_id = v_org_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'لم يتم العثور على قيد اليومية المطلوب داخل هذه المنظمة.';
    END IF;

    IF v_existing_status = 'reversed' THEN
        RAISE EXCEPTION 'TRIPRO_IMMUTABILITY_GUARD: لا يمكن تعديل قيد معكوس.';
    END IF;

    IF v_related_doc_id IS NOT NULL OR NULLIF(TRIM(COALESCE(v_related_doc_type, '')), '') IS NOT NULL THEN
        RAISE EXCEPTION 'TRIPRO_IMMUTABILITY_GUARD: لا يمكن تعديل قيد آلي مرتبط بمستند (%)؛ يجب تعديل المستند الأصلي.', COALESCE(v_related_doc_type, 'system');
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) LOOP
        v_line_count := v_line_count + 1;
        v_acc_id := NULLIF(COALESCE(v_line->>'account_id', v_line->>'accountId'), '')::uuid;
        v_debit := COALESCE(NULLIF(v_line->>'debit', '')::numeric, 0);
        v_credit := COALESCE(NULLIF(v_line->>'credit', '')::numeric, 0);

        IF v_debit < 0 OR v_credit < 0 THEN
            RAISE EXCEPTION 'لا يُسمح بقيم سالبة في سطور القيد.';
        END IF;

        IF v_acc_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM public.accounts WHERE id = v_acc_id AND organization_id = v_org_id
        ) THEN
            RAISE EXCEPTION 'أحد الحسابات المحددة في سطور القيد غير موجود أو لا يتبع المنشأة.';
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

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    UPDATE public.journal_entries
       SET status = 'draft',
           is_posted = false
     WHERE id = p_entry_id
       AND organization_id = v_org_id;

    DELETE FROM public.journal_lines
     WHERE journal_entry_id = p_entry_id
       AND organization_id = v_org_id;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
        v_acc_id := NULLIF(COALESCE(v_line->>'account_id', v_line->>'accountId'), '')::uuid;
        v_cc_id := NULLIF(COALESCE(v_line->>'cost_center_id', v_line->>'costCenterId'), '')::uuid;
        v_debit := COALESCE(NULLIF(v_line->>'debit', '')::numeric, 0);
        v_credit := COALESCE(NULLIF(v_line->>'credit', '')::numeric, 0);

        INSERT INTO public.journal_lines (
            journal_entry_id, organization_id, account_id, cost_center_id, debit, credit, description
        ) VALUES (
            p_entry_id, v_org_id, v_acc_id, v_cc_id, v_debit, v_credit, NULLIF(v_line->>'description', '')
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
       AND organization_id = v_org_id;

    BEGIN
        PERFORM public.recalculate_all_system_balances(v_org_id);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    RETURN p_entry_id;
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;


-- ==============================================================================
-- 🔟 ترقية fn_check_approval_requirement: فرض validate_tenant_access ومنع anon
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.fn_check_approval_requirement(
    p_org_id UUID,
    p_doc_type TEXT,
    p_amount NUMERIC,
    p_doc_id UUID,
    p_doc_ref TEXT,
    p_requester_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_final_org UUID;
    v_workflow RECORD;
    v_request_id UUID;
    v_user_id UUID;
BEGIN
    v_final_org := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
    v_user_id := auth.uid();

    IF COALESCE(p_amount, 0) < 0 THEN
        RAISE EXCEPTION 'مبلغ المستند الخاضع للاعتماد لا يمكن أن يكون سالباً.';
    END IF;

    SELECT id INTO v_request_id
    FROM public.approval_requests
    WHERE organization_id = v_final_org
      AND document_id = p_doc_id
      AND status = 'APPROVED';

    IF FOUND THEN
        RETURN jsonb_build_object(
            'requires_approval', false,
            'status', 'AUTO_APPROVED',
            'message', 'المستند معتمد مسبقاً وجاهز للتنفيذ.'
        );
    END IF;

    SELECT * INTO v_workflow
    FROM public.approval_workflows
    WHERE organization_id = v_final_org
      AND document_type = p_doc_type
      AND is_active = true
      AND p_amount >= min_amount
      AND (max_amount IS NULL OR p_amount <= max_amount)
    ORDER BY min_amount DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'requires_approval', false,
            'status', 'AUTO_APPROVED',
            'message', 'لا توجد شروط اعتماد خاصة لهذا المستند، تم الاعتماد المباشر.'
        );
    END IF;

    SELECT id INTO v_request_id
    FROM public.approval_requests
    WHERE organization_id = v_final_org
      AND document_id = p_doc_id
      AND status = 'PENDING';

    IF FOUND THEN
        RETURN jsonb_build_object(
            'requires_approval', true,
            'request_id', v_request_id,
            'status', 'PENDING',
            'workflow_name', v_workflow.name,
            'message', 'المستند قيد المراجعة والاعتماد حالياً.'
        );
    END IF;

    INSERT INTO public.approval_requests (
        organization_id, workflow_id, document_type, document_id, document_reference,
        document_amount, requester_id, requester_name, status, audit_trail
    ) VALUES (
        v_final_org, v_workflow.id, p_doc_type, p_doc_id, p_doc_ref, p_amount,
        v_user_id, p_requester_name, 'PENDING',
        jsonb_build_array(jsonb_build_object(
            'action', 'SUBMITTED',
            'user_id', v_user_id,
            'user_name', p_requester_name,
            'timestamp', now(),
            'notes', 'تم تقديم المستند للاعتماد بموجب مسار: ' || v_workflow.name
        ))
    ) RETURNING id INTO v_request_id;

    RETURN jsonb_build_object(
        'requires_approval', true,
        'request_id', v_request_id,
        'status', 'PENDING',
        'workflow_name', v_workflow.name,
        'message', 'تم إرسال المستند بنجاح لسلسلة الاعتمادات والموافقات.'
    );
END;
$$;


-- ==============================================================================
-- 1️⃣1️⃣ تشديد سياسات organizations_insert_policy و hr_shifts وسحب anon من الدوال الحساسة
-- ==============================================================================
DROP POLICY IF EXISTS "organizations_insert_policy" ON public.organizations;
CREATE POLICY "organizations_insert_policy" ON public.organizations
FOR INSERT TO authenticated
WITH CHECK (public.get_my_role() = 'super_admin');

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'hr_shifts') THEN
        REVOKE ALL ON TABLE public.hr_shifts FROM anon;
        DROP POLICY IF EXISTS "hr_shifts_read_policy" ON public.hr_shifts;
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'hr_shifts' AND column_name = 'organization_id') THEN
            CREATE POLICY "hr_shifts_read_policy" ON public.hr_shifts FOR SELECT TO authenticated
            USING (organization_id = public.get_my_org() OR public.get_my_role() = 'super_admin');
        ELSE
            CREATE POLICY "hr_shifts_read_policy" ON public.hr_shifts FOR SELECT TO authenticated
            USING (auth.uid() IS NOT NULL);
        END IF;
    END IF;
END $$;

DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON p.pronamespace = n.oid
        WHERE n.nspname = 'public'
          AND p.proname IN (
              'complete_pos_sale_atomic',
              'create_restaurant_order',
              'sync_offline_pos_order',
              'record_pos_drawer_transaction',
              'approve_invoice',
              'approve_purchase_invoice',
              'unpost_purchase_invoice',
              'approve_payment_voucher',
              'add_treasury_transfer',
              'update_journal_entry_atomic',
              'fn_check_approval_requirement'
          )
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon;', r.sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role;', r.sig);
    END LOOP;
END $$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_schema_migrations') THEN
        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2026-12-13_cisa_security_concurrency_and_financial_hardening',
            '2026-12-13_cisa_security_concurrency_and_financial_hardening.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
