-- ==============================================================================
-- TriPro ERP — تأمين وإحكام كاشير الحلواني (لينزا) ومزامنة الأوفلاين وتقارير الأصناف
-- التاريخ: 2026-12-11
-- الأهداف:
--   1. سحب صلاحية anon عن جميع دوال نقاط البيع والورديات والدرج وحصرها على authenticated / service_role
--   2. فرض فحص عزل المنشآت validate_tenant_access في دوال الكاشير والإغلاق والأوفلاين
--   3. اعتماد حساب order_items.total_price كعمود مولّد (Generated Column) وعدم تمريره في INSERT، وتعبئة unit_cost وBackfill آمن
--   4. إصلاح تكلفة المبيعات (COGS) وملاحظات التورتة والدفع المتعدد في sync_offline_pos_order
--   5. منع تسرب العربونات غير النقدية وخصم رصيد العميل (STORE_CREDIT) في get_shift_summary
--   6. إضافة دالة آمنة restock_pos_return_item لتحديث رصيد الصنف والمستودع عند المرتجع
-- ==============================================================================

BEGIN;

-- 1️⃣ دالة إعادة تخزين مرتجع الكاشير مع تحديث رصيد المخزن العام ومخزن الفرع بأمان
CREATE OR REPLACE FUNCTION public.restock_pos_return_item(
    p_product_id uuid,
    p_quantity numeric,
    p_warehouse_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_org_id uuid;
    v_wh_stock jsonb;
BEGIN
    IF p_product_id IS NULL OR COALESCE(p_quantity, 0) <= 0 THEN
        RETURN;
    END IF;

    SELECT organization_id, COALESCE(warehouse_stock, '{}'::jsonb)
    INTO v_org_id, v_wh_stock
    FROM public.products
    WHERE id = p_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    PERFORM public.validate_tenant_access(v_org_id);

    IF p_warehouse_id IS NOT NULL THEN
        UPDATE public.products
        SET stock = COALESCE(stock, 0) + p_quantity,
            warehouse_stock = jsonb_set(
                v_wh_stock,
                ARRAY[p_warehouse_id::text],
                to_jsonb(COALESCE((v_wh_stock->>p_warehouse_id::text)::numeric, 0) + p_quantity)
            ),
            updated_at = now()
        WHERE id = p_product_id;
    ELSE
        UPDATE public.products
        SET stock = COALESCE(stock, 0) + p_quantity,
            updated_at = now()
        WHERE id = p_product_id;
    END IF;
END;
$$;

-- 2️⃣ ترقية complete_pos_sale_atomic: فرض عزل المنشآت + حفظ payment_method + unit_cost (مع ترك total_price ليُحسب تلقائياً كعمود مولّد)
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
SET search_path = public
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
BEGIN
    IF p_org_id IS NULL THEN
        p_org_id := public.get_my_org();
    END IF;

    p_org_id := public.validate_tenant_access(p_org_id);

    v_wh_id := COALESCE(
        p_warehouse_id,
        (SELECT id FROM public.warehouses WHERE organization_id = p_org_id AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1)
    );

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
        COALESCE(p_user_id, auth.uid()),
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
        v_qty := COALESCE((v_item->>'quantity')::numeric, 1);
        v_price := COALESCE((v_item->>'unit_price')::numeric, 0);
        v_uom_id := NULLIF(v_item->>'uom_id', '')::uuid;

        SELECT COALESCE(
            NULLIF(weighted_average_cost, 0),
            NULLIF(cost, 0),
            NULLIF(purchase_price, 0),
            NULLIF(manufacturing_cost, 0),
            NULLIF((v_item->>'unit_cost')::numeric, 0),
            0
        )
        INTO v_cost
        FROM public.products
        WHERE id = v_prod_id;

        IF COALESCE(v_cost, 0) <= 0 THEN
            SELECT COALESCE(SUM(
                COALESCE(public.uom_convert(bom.quantity_required, bom.uom_id, rm.base_uom_id), bom.quantity_required)
                * COALESCE(NULLIF(rm.weighted_average_cost, 0), NULLIF(rm.cost, 0), NULLIF(rm.purchase_price, 0), 0)
            ), 0)
            INTO v_cost
            FROM public.bill_of_materials bom
            JOIN public.products rm ON bom.raw_material_id = rm.id
            WHERE bom.product_id = v_prod_id;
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

        BEGIN
            IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'uom_convert' AND pronamespace = 'public'::regnamespace) THEN
                v_base_qty := public.uom_convert(v_qty, v_uom_id, (SELECT base_uom_id FROM public.products WHERE id = v_prod_id));
            ELSE
                v_base_qty := v_qty;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            v_base_qty := v_qty;
        END;

        IF v_base_qty IS NULL OR v_base_qty <= 0 THEN
            v_base_qty := v_qty;
        END IF;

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
            WHERE id = v_prod_id;
        ELSE
            UPDATE public.products
            SET stock = COALESCE(stock, 0) - v_base_qty
            WHERE id = v_prod_id;
        END IF;
    END LOOP;

    v_subtotal := GREATEST(0, v_subtotal - COALESCE(p_total_discount, 0));
    v_tax := COALESCE(p_tax, 0);
    v_grand_total := v_subtotal + v_tax;

    UPDATE public.orders
    SET subtotal = v_subtotal,
        total_tax = v_tax,
        grand_total = v_grand_total
    WHERE id = v_order_id;

    IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
        FOR v_pmt IN SELECT * FROM jsonb_array_elements(p_payments) LOOP
            IF COALESCE((v_pmt->>'amount')::numeric, 0) > 0 THEN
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
                    (v_pmt->>'amount')::numeric,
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

-- 3️⃣ ترقية create_restaurant_order: فرض عزل المنشآت + سحب anon (مع ترك total_price ليُحسب تلقائياً كعمود مولّد)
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
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
BEGIN
    v_org_id := COALESCE(p_org_id, public.get_my_org());
    v_org_id := public.validate_tenant_access(v_org_id);

    v_final_wh_id := COALESCE(p_warehouse_id,
                        (SELECT default_warehouse_id FROM public.company_settings
                         WHERE organization_id = v_org_id LIMIT 1));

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
    FROM   public.company_settings
    WHERE  organization_id = v_org_id;

    IF NOT v_tax_enabled THEN
        v_tax_rate := 0;
    END IF;

    IF NOT v_service_enabled THEN
        v_service_rate := 0;
    END IF;

    IF p_user_id IS NOT NULL THEN
        SELECT id INTO v_active_shift_id
        FROM   public.shifts
        WHERE  user_id         = p_user_id
          AND  end_time        IS NULL
          AND  organization_id = v_org_id
        ORDER  BY start_time DESC
        LIMIT  1;
    END IF;

    v_order_num := 'ORD-' || to_char(now(), 'YYMMDD') || '-'
                   || upper(substring(gen_random_uuid()::text, 1, 4));

    INSERT INTO public.orders (
        session_id, user_id, order_type, notes, status,
        customer_id, order_number, organization_id, warehouse_id, shift_id
    )
    VALUES (
        p_session_id, COALESCE(p_user_id, auth.uid()), p_order_type, p_notes, 'CONFIRMED',
        p_customer_id, v_order_num, v_org_id, v_final_wh_id, v_active_shift_id
    )
    RETURNING id INTO v_order_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_qty := COALESCE((v_item->>'quantity')::numeric, 1);
        v_price := COALESCE((v_item->>'unit_price')::numeric, 0);

        SELECT COALESCE(
            NULLIF(weighted_average_cost, 0),
            NULLIF(cost, 0),
            NULLIF(purchase_price, 0),
            NULLIF(manufacturing_cost, 0),
            NULLIF((v_item->>'unit_cost')::numeric, 0),
            NULLIF((v_item->>'unitCost')::numeric, 0),
            0
        )
        INTO   v_item_cost
        FROM   public.products
        WHERE  id = (v_item->>'product_id')::uuid;

        IF COALESCE(v_item_cost, 0) <= 0 THEN
            SELECT COALESCE(SUM(
                COALESCE(public.uom_convert(bom.quantity_required, bom.uom_id, rm.base_uom_id), bom.quantity_required)
                * COALESCE(NULLIF(rm.weighted_average_cost, 0), NULLIF(rm.cost, 0), NULLIF(rm.purchase_price, 0), 0)
            ), 0)
            INTO v_item_cost
            FROM public.bill_of_materials bom
            JOIN public.products rm ON bom.raw_material_id = rm.id
            WHERE bom.product_id = (v_item->>'product_id')::uuid;
        END IF;

        INSERT INTO public.order_items (
            order_id, product_id, quantity, unit_price, unit_cost,
            notes, organization_id, modifiers, uom_id
        )
        VALUES (
            v_order_id,
            (v_item->>'product_id')::uuid,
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
    WHERE id = v_order_id;

    RETURN v_order_id;
END;
$$;

-- 4️⃣ ترقية دالة مزامنة الأوفلاين sync_offline_pos_order: عزل المنشآت + COGS + notes + الدفع المتعدد (بدون تمرير total_price المولّد)
CREATE OR REPLACE FUNCTION public.sync_offline_pos_order(p_order jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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

    v_subtotal NUMERIC := 0;
    v_total_discount NUMERIC := 0;
    v_tax NUMERIC := 0;
    v_grand_total NUMERIC := 0;

    v_payment_method TEXT;
    v_payment_amount NUMERIC;
    v_cash_account_id UUID;
    v_created_at TIMESTAMPTZ;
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

    -- فرض عزل المنشآت ومنع الربط التلقائي بأول منشأة عند غياب الهوية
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
        SELECT id INTO v_user_id
        FROM public.profiles
        WHERE organization_id = v_org_id
        LIMIT 1;
    END IF;

    v_warehouse_id := public.safe_cast_uuid(COALESCE(p_order->>'warehouseId', p_order->>'warehouse_id', p_order->>'p_warehouse_id'));
    IF v_warehouse_id = '00000000-0000-0000-0000-000000000000'::uuid THEN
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

    v_items := COALESCE(p_order->'items', p_order->'p_items', '[]'::jsonb);
    v_payments := COALESCE(p_order->'payments', p_order->'p_payments');

    -- صمام منع التكرار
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
        offline_ref_id,
        is_offline,
        synced_at,
        created_at
    ) VALUES (
        v_order_number,
        COALESCE(p_order->>'orderType', 'TAKEAWAY'),
        'PAID',
        v_payment_method,
        0, v_tax, 0,
        v_total_discount,
        v_user_id,
        v_org_id,
        v_customer_id,
        v_shift_id,
        v_terminal_id,
        v_warehouse_id,
        v_notes,
        v_offline_ref_id,
        true,
        now(),
        v_created_at
    ) RETURNING id INTO v_order_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
        v_prod_id := public.safe_cast_uuid(v_item->>'product_id');
        v_qty := COALESCE((v_item->>'quantity')::numeric, 1);
        v_price := COALESCE((v_item->>'unit_price')::numeric, (v_item->>'price')::numeric, 0);
        v_uom_id := public.safe_cast_uuid(v_item->>'uom_id');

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
                warehouse_stock
            INTO v_cost, v_locked_stock, v_locked_wh_stock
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
                    WHERE bom.product_id = v_prod_id;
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
                    v_org_id
                );

                v_subtotal := v_subtotal + (v_qty * v_price);

                BEGIN
                    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'uom_convert' AND pronamespace = 'public'::regnamespace) THEN
                        v_base_qty := public.uom_convert(v_qty, v_uom_id, (SELECT base_uom_id FROM public.products WHERE id = v_prod_id));
                    ELSE
                        v_base_qty := v_qty;
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    v_base_qty := v_qty;
                END;

                IF v_base_qty IS NULL OR v_base_qty <= 0 THEN
                    v_base_qty := v_qty;
                END IF;

                IF v_warehouse_id IS NOT NULL THEN
                    UPDATE public.products
                    SET stock = COALESCE(stock, 0) - v_base_qty,
                        warehouse_stock = jsonb_set(
                            COALESCE(warehouse_stock, '{}'::jsonb),
                            ARRAY[v_warehouse_id::text],
                            to_jsonb(COALESCE((warehouse_stock->>v_warehouse_id::text)::numeric, 0) - v_base_qty)
                        )
                    WHERE id = v_prod_id;
                ELSE
                    UPDATE public.products
                    SET stock = COALESCE(stock, 0) - v_base_qty
                    WHERE id = v_prod_id;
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
    WHERE id = v_order_id;

    v_cash_account_id := public.safe_cast_uuid(COALESCE(p_order->>'cash_account_id', p_order->>'p_cash_account_id'));
    IF v_cash_account_id IS NULL AND v_terminal_id IS NOT NULL THEN
        BEGIN
            IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'pos_terminals') THEN
                EXECUTE 'SELECT cash_account_id FROM public.pos_terminals WHERE id = $1' INTO v_cash_account_id USING v_terminal_id;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            v_cash_account_id := NULL;
        END;
    END IF;

    IF v_payments IS NOT NULL AND jsonb_typeof(v_payments) = 'array' AND jsonb_array_length(v_payments) > 0 THEN
        FOR v_pmt IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
            IF COALESCE((v_pmt->>'amount')::numeric, 0) > 0 THEN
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
                    (v_pmt->>'amount')::numeric,
                    COALESCE(v_pmt->>'method', v_payment_method),
                    v_pmt->>'sub_method',
                    'COMPLETED',
                    v_org_id,
                    v_cash_account_id,
                    v_shift_id
                );
            END IF;
        END LOOP;
    ELSE
        INSERT INTO public.payments (
            order_id,
            amount,
            payment_method,
            status,
            organization_id,
            cash_account_id,
            shift_id
        ) VALUES (
            v_order_id,
            v_payment_amount,
            v_payment_method,
            'COMPLETED',
            v_org_id,
            v_cash_account_id,
            v_shift_id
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

-- 5️⃣ ترقية get_shift_summary: منع تسرب العربون غير النقدي وخصم مرتجعات رصيد العميل من نقدية الدرج
CREATE OR REPLACE FUNCTION public.get_shift_summary(p_shift_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_shift RECORD;
    v_start_time timestamptz;
    v_end_time timestamptz;
    v_opening_balance numeric := 0;
    v_total_gross_sales numeric := 0;
    v_total_discounts numeric := 0;
    v_total_order_count integer := 0;

    v_cash_sales numeric := 0;
    v_card_sales numeric := 0;
    v_instapay_sales numeric := 0;
    v_wallet_sales numeric := 0;
    v_redeemed_deposits numeric := 0;
    v_credit_sales numeric := 0;

    v_cash_count integer := 0;
    v_card_count integer := 0;
    v_instapay_count integer := 0;
    v_wallet_count integer := 0;
    v_redeemed_count integer := 0;
    v_credit_count integer := 0;

    v_paid_ins numeric := 0;
    v_paid_outs numeric := 0;
    v_safe_drops numeric := 0;
    v_cash_returns numeric := 0;
    v_store_credit_returns numeric := 0;

    v_cash_deposits_in numeric := 0;
    v_wallet_deposits_in numeric := 0;
    v_instapay_deposits_in numeric := 0;
    v_card_deposits_in numeric := 0;

    v_cash_deposits_refund numeric := 0;
    v_wallet_deposits_refund numeric := 0;
    v_instapay_deposits_refund numeric := 0;

    v_has_drawer_rows boolean := false;
    v_expected_cash numeric := 0;
BEGIN
    SELECT * INTO v_shift FROM public.shifts WHERE id::text = p_shift_id::text;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'الوردية غير موجودة');
    END IF;

    PERFORM public.validate_tenant_access(v_shift.organization_id);

    v_start_time      := v_shift.start_time;
    v_end_time        := COALESCE(v_shift.end_time, NOW());
    v_opening_balance := COALESCE(v_shift.opening_balance, 0);

    SELECT 
        COALESCE(SUM(COALESCE(o.grand_total, o.total_amount, 0)), 0),
        COALESCE(SUM(COALESCE(o.total_discount, 0)), 0),
        COUNT(*)
    INTO v_total_gross_sales, v_total_discounts, v_total_order_count
    FROM public.orders o
    WHERE (
        o.shift_id::text = p_shift_id::text
        OR (
            o.shift_id IS NULL
            AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
            AND o.created_at >= v_start_time
            AND o.created_at <= v_end_time
        )
    )
    AND o.status NOT IN ('CANCELLED', 'VOID', 'REFUNDED');

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'payments') THEN
        BEGIN
            SELECT 
                COALESCE(SUM(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('CASH', 'NAQD', 'نقد', 'كاش') THEN p.amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('CARD', 'VISA', 'MASTERCARD', 'شبكة', 'فيزا', 'بطاقة') THEN p.amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('INSTAPAY', 'INSTA', 'انستاباي', 'إنستاباي') THEN p.amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('WALLET', 'VODAFONE', 'VODAFONE_CASH', 'محفظة', 'فودافون كاش') THEN p.amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('DEPOSIT_REDEEMED', 'DEPOSIT', 'عربون', 'حجز مسبق') THEN p.amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('CREDIT', 'ON_ACCOUNT', 'آجل', 'اجل') THEN p.amount ELSE 0 END), 0),
                COUNT(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('CASH', 'NAQD', 'نقد', 'كاش') THEN 1 END),
                COUNT(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('CARD', 'VISA', 'MASTERCARD', 'شبكة', 'فيزا', 'بطاقة') THEN 1 END),
                COUNT(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('INSTAPAY', 'INSTA', 'انستاباي', 'إنستاباي') THEN 1 END),
                COUNT(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('WALLET', 'VODAFONE', 'VODAFONE_CASH', 'محفظة', 'فودافون كاش') THEN 1 END),
                COUNT(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('DEPOSIT_REDEEMED', 'DEPOSIT', 'عربون', 'حجز مسبق') THEN 1 END),
                COUNT(CASE WHEN UPPER(COALESCE(p.payment_method, p.method, '')) IN ('CREDIT', 'ON_ACCOUNT', 'آجل', 'اجل') THEN 1 END)
            INTO 
                v_cash_sales, v_card_sales, v_instapay_sales, v_wallet_sales, v_redeemed_deposits, v_credit_sales,
                v_cash_count, v_card_count, v_instapay_count, v_wallet_count, v_redeemed_count, v_credit_count
            FROM public.payments p
            WHERE p.order_id IN (
                SELECT o.id FROM public.orders o
                WHERE (
                    o.shift_id::text = p_shift_id::text
                    OR (
                        o.shift_id IS NULL
                        AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
                        AND o.created_at >= v_start_time
                        AND o.created_at <= v_end_time
                    )
                )
                AND o.status NOT IN ('CANCELLED', 'VOID', 'REFUNDED')
            );
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;

    IF (v_cash_sales + v_card_sales + v_instapay_sales + v_wallet_sales + v_redeemed_deposits + v_credit_sales) = 0 THEN
        SELECT 
            COALESCE(SUM(CASE WHEN UPPER(COALESCE(o.payment_method, 'CASH')) IN ('CASH', 'NAQD', 'نقد', 'كاش') THEN COALESCE(o.grand_total, o.total_amount, 0) ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN UPPER(COALESCE(o.payment_method, '')) IN ('CARD', 'VISA', 'MASTERCARD', 'شبكة', 'فيزا', 'بطاقة') THEN COALESCE(o.grand_total, o.total_amount, 0) ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN UPPER(COALESCE(o.payment_method, '')) IN ('INSTAPAY', 'INSTA', 'انستاباي', 'إنستاباي') THEN COALESCE(o.grand_total, o.total_amount, 0) ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN UPPER(COALESCE(o.payment_method, '')) IN ('WALLET', 'VODAFONE', 'محفظة', 'فودافون كاش') THEN COALESCE(o.grand_total, o.total_amount, 0) ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN UPPER(COALESCE(o.payment_method, '')) IN ('CREDIT', 'آجل', 'اجل') THEN COALESCE(o.grand_total, o.total_amount, 0) ELSE 0 END), 0),
            COUNT(CASE WHEN UPPER(COALESCE(o.payment_method, 'CASH')) IN ('CASH', 'NAQD', 'نقد', 'كاش') THEN 1 END),
            COUNT(CASE WHEN UPPER(COALESCE(o.payment_method, '')) IN ('CARD', 'VISA', 'MASTERCARD', 'شبكة', 'فيزا', 'بطاقة') THEN 1 END),
            COUNT(CASE WHEN UPPER(COALESCE(o.payment_method, '')) IN ('INSTAPAY', 'INSTA', 'انستاباي', 'إنستاباي') THEN 1 END),
            COUNT(CASE WHEN UPPER(COALESCE(o.payment_method, '')) IN ('WALLET', 'VODAFONE', 'محفظة', 'فودافون كاش') THEN 1 END),
            COUNT(CASE WHEN UPPER(COALESCE(o.payment_method, '')) IN ('CREDIT', 'آجل', 'اجل') THEN 1 END)
        INTO 
            v_cash_sales, v_card_sales, v_instapay_sales, v_wallet_sales, v_credit_sales,
            v_cash_count, v_card_count, v_instapay_count, v_wallet_count, v_credit_count
        FROM public.orders o
        WHERE (
            o.shift_id::text = p_shift_id::text
            OR (
                o.shift_id IS NULL
                AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
                AND o.created_at >= v_start_time
                AND o.created_at <= v_end_time
            )
        )
        AND o.status NOT IN ('CANCELLED', 'VOID', 'REFUNDED');
    END IF;

    BEGIN
        SELECT EXISTS (
            SELECT 1 FROM public.pos_drawer_transactions WHERE shift_id::text = p_shift_id::text
        ) INTO v_has_drawer_rows;

        IF v_has_drawer_rows THEN
            SELECT
                COALESCE(SUM(CASE WHEN transaction_type = 'PAID_IN' THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN transaction_type = 'PAID_OUT_EXPENSE' THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN transaction_type = 'SAFE_DROP' THEN amount ELSE 0 END), 0),

                COALESCE(SUM(CASE WHEN (transaction_type = 'ADVANCE_DEPOSIT_IN' AND UPPER(COALESCE(payment_method, 'CASH')) = 'CASH') THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'ADVANCE_DEPOSIT_WALLET' OR (transaction_type = 'ADVANCE_DEPOSIT_IN' AND UPPER(COALESCE(payment_method, '')) = 'WALLET')) THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'ADVANCE_DEPOSIT_INSTAPAY' OR (transaction_type = 'ADVANCE_DEPOSIT_IN' AND UPPER(COALESCE(payment_method, '')) = 'INSTAPAY')) THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'ADVANCE_DEPOSIT_CARD' OR (transaction_type = 'ADVANCE_DEPOSIT_IN' AND UPPER(COALESCE(payment_method, '')) = 'CARD')) THEN amount ELSE 0 END), 0),

                COALESCE(SUM(CASE WHEN (transaction_type = 'REFUND_DEPOSIT_CASH' OR (transaction_type = 'REFUND_DEPOSIT_OUT' AND UPPER(COALESCE(payment_method, 'CASH')) = 'CASH')) THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'REFUND_DEPOSIT_WALLET' OR (transaction_type = 'REFUND_DEPOSIT_OUT' AND UPPER(COALESCE(payment_method, '')) = 'WALLET')) THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'REFUND_DEPOSIT_INSTAPAY' OR (transaction_type = 'REFUND_DEPOSIT_OUT' AND UPPER(COALESCE(payment_method, '')) = 'INSTAPAY')) THEN amount ELSE 0 END), 0)
            INTO 
                v_paid_ins, v_paid_outs, v_safe_drops,
                v_cash_deposits_in, v_wallet_deposits_in, v_instapay_deposits_in, v_card_deposits_in,
                v_cash_deposits_refund, v_wallet_deposits_refund, v_instapay_deposits_refund
            FROM public.pos_drawer_transactions
            WHERE shift_id::text = p_shift_id::text;
        END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    -- استخدام جدول pos_petty_cash_payouts كبديل فقط للورديات التي لا تملك سجلات في pos_drawer_transactions
    IF NOT v_has_drawer_rows THEN
        BEGIN
            IF EXISTS (
                SELECT 1 FROM public.pos_petty_cash_payouts 
                WHERE (public_shift_id::text = p_shift_id::text OR shift_id::text = p_shift_id::text)
            ) THEN
                SELECT COALESCE(SUM(amount), 0) INTO v_cash_deposits_in
                FROM public.pos_petty_cash_payouts
                WHERE (public_shift_id::text = p_shift_id::text OR shift_id::text = p_shift_id::text)
                  AND payout_type = 'PAID_IN'
                  AND (reason ILIKE '%عربون%' OR reason ILIKE '%حجز%');

                SELECT COALESCE(SUM(amount), 0) INTO v_cash_deposits_refund
                FROM public.pos_petty_cash_payouts
                WHERE (public_shift_id::text = p_shift_id::text OR shift_id::text = p_shift_id::text)
                  AND (payout_type IN ('SAFE_DROP', 'EXPENSE'))
                  AND (reason ILIKE '%رد عربون%' OR reason ILIKE '%إلغاء حجز%' OR reason ILIKE '%ملغي%');

                SELECT COALESCE(SUM(amount), 0) INTO v_paid_ins
                FROM public.pos_petty_cash_payouts
                WHERE (public_shift_id::text = p_shift_id::text OR shift_id::text = p_shift_id::text)
                  AND payout_type = 'PAID_IN'
                  AND reason NOT ILIKE '%عربون%' 
                  AND reason NOT ILIKE '%حجز%';

                SELECT COALESCE(SUM(amount), 0) INTO v_paid_outs
                FROM public.pos_petty_cash_payouts
                WHERE (public_shift_id::text = p_shift_id::text OR shift_id::text = p_shift_id::text)
                  AND payout_type = 'EXPENSE'
                  AND reason NOT ILIKE '%رد عربون%' 
                  AND reason NOT ILIKE '%إلغاء حجز%';
            END IF;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;

    -- مرتجعات المبيعات النقدية فقط (استبعاد رصيد العميل STORE_CREDIT)
    BEGIN
        SELECT COALESCE(SUM(sr.total_amount), 0) INTO v_cash_returns
        FROM public.sales_returns sr
        WHERE (
            sr.shift_id::text = p_shift_id::text
            OR (sr.shift_id IS NULL AND COALESCE(sr.user_id, sr.cashier_id, sr.created_by)::text = v_shift.user_id::text AND sr.created_at >= v_start_time AND sr.created_at <= v_end_time)
        )
        AND UPPER(COALESCE(sr.refund_method, '')) <> 'STORE_CREDIT'
        AND COALESCE(sr.status, 'approved') NOT IN ('cancelled', 'void', 'rejected')
        AND (
            UPPER(COALESCE(sr.refund_method, 'CASH')) = 'CASH'
            OR sr.notes ILIKE '%كاش%'
            OR sr.notes ILIKE '%CASH%'
            OR sr.notes ILIKE '%نقد%'
            OR sr.notes IS NULL
        );

        SELECT COALESCE(SUM(sr.total_amount), 0) INTO v_store_credit_returns
        FROM public.sales_returns sr
        WHERE (
            sr.shift_id::text = p_shift_id::text
            OR (
                sr.shift_id IS NULL
                AND COALESCE(sr.user_id, sr.cashier_id, sr.created_by)::text = v_shift.user_id::text
                AND sr.created_at >= v_start_time
                AND sr.created_at <= v_end_time
                AND COALESCE(sr.notes, '') ILIKE '%مرتجع كاشير%'
            )
        )
        AND sr.related_journal_entry_id IS NULL
        AND COALESCE(sr.status, 'approved') NOT IN ('cancelled', 'void', 'rejected')
        AND UPPER(COALESCE(sr.refund_method, '')) = 'STORE_CREDIT';
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    v_expected_cash := GREATEST(0, 
        (v_opening_balance + v_cash_sales + v_paid_ins + v_cash_deposits_in) - 
        (v_paid_outs + v_safe_drops + v_cash_returns + v_cash_deposits_refund)
    );

    RETURN jsonb_build_object(
        'opening_balance',          v_opening_balance,
        'total_sales',              v_total_gross_sales,
        'gross_sales',              v_total_gross_sales,
        'total_discounts',          v_total_discounts,
        'order_count',              v_total_order_count,
        'cash_sales',               v_cash_sales,
        'card_sales',               v_card_sales,
        'instapay_sales',           v_instapay_sales,
        'wallet_sales',             v_wallet_sales,
        'redeemed_deposits',        v_redeemed_deposits,
        'credit_sales',             v_credit_sales,
        'paid_ins',                 v_paid_ins,
        'paid_outs',                v_paid_outs,
        'petty_cash',               v_paid_outs,
        'safe_drops',               v_safe_drops,
        'cash_returns',             v_cash_returns,
        'store_credit_returns',     v_store_credit_returns,
        'cash_deposits_in',         v_cash_deposits_in,
        'wallet_deposits_in',       v_wallet_deposits_in,
        'instapay_deposits_in',     v_instapay_deposits_in,
        'card_deposits_in',         v_card_deposits_in,
        'total_deposits_in',        (v_cash_deposits_in + v_wallet_deposits_in + v_instapay_deposits_in + v_card_deposits_in),
        'cash_deposits_refund',     v_cash_deposits_refund,
        'wallet_deposits_refund',   v_wallet_deposits_refund,
        'instapay_deposits_refund', v_instapay_deposits_refund,
        'total_deposits_refund',    (v_cash_deposits_refund + v_wallet_deposits_refund + v_instapay_deposits_refund),
        'expected_cash',            v_expected_cash,
        'counts', jsonb_build_object(
            'orders',   v_total_order_count,
            'cash',     v_cash_count,
            'card',     v_card_count,
            'instapay', v_instapay_count,
            'wallet',   v_wallet_count,
            'redeemed', v_redeemed_count,
            'credit',   v_credit_count
        )
    );
END;
$$;

-- 6️⃣ ترقية generate_shift_closing_entry: فرض عزل المنشآت + ربط حساب الخدمة مع إبقاء كافة بنود التكلفة COGS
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
    v_card_acc_id           uuid;
    v_instapay_acc_id       uuid;
    v_wallet_acc_id         uuid;
    v_customer_adv_acc_id   uuid;
    v_sales_acc_id          uuid;
    v_sales_return_acc_id   uuid;
    v_discount_acc_id       uuid;
    v_service_acc_id        uuid;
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

    v_food_subtotal         numeric := 0;
    v_service_total         numeric := 0;
    v_vat_total             numeric := 0;
    v_total_discount        numeric := 0;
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
    v_safe_drops            numeric := 0;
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
    v_payout_row            record;
BEGIN
    SELECT * INTO v_shift FROM public.shifts WHERE id::text = p_shift_id::text;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوردية رقم % غير موجودة.', p_shift_id;
    END IF;

    v_org_id := COALESCE(v_shift.organization_id, p_org_id, public.get_my_org());
    v_org_id := public.validate_tenant_access(v_org_id);

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    v_actual_cash     := COALESCE(v_shift.actual_cash, 0);
    v_opening_balance := COALESCE(v_shift.opening_balance, 0);

    v_summary           := public.get_shift_summary(p_shift_id);
    v_expected_cash     := COALESCE((v_summary->>'expected_cash')::numeric, 0);
    v_card_sales        := COALESCE((v_summary->>'card_sales')::numeric, 0);
    v_instapay_sales    := COALESCE((v_summary->>'instapay_sales')::numeric, 0);
    v_wallet_sales      := COALESCE((v_summary->>'wallet_sales')::numeric, 0);
    v_redeemed_deposits := COALESCE((v_summary->>'redeemed_deposits')::numeric, 0);
    v_credit_sales      := COALESCE((v_summary->>'credit_sales')::numeric, 0);
    v_safe_drops           := COALESCE((v_summary->>'safe_drops')::numeric, 0);
    v_cash_returns         := COALESCE((v_summary->>'cash_returns')::numeric, 0);
    v_store_credit_returns := COALESCE((v_summary->>'store_credit_returns')::numeric, 0);
    v_paid_ins             := COALESCE((v_summary->>'paid_ins')::numeric, 0);
    v_paid_outs         := COALESCE((v_summary->>'paid_outs')::numeric, 0);

    v_cash_deposits_in         := COALESCE((v_summary->>'cash_deposits_in')::numeric, 0);
    v_wallet_deposits_in       := COALESCE((v_summary->>'wallet_deposits_in')::numeric, 0);
    v_instapay_deposits_in     := COALESCE((v_summary->>'instapay_deposits_in')::numeric, 0);
    v_card_deposits_in         := COALESCE((v_summary->>'card_deposits_in')::numeric, 0);
    v_total_deposits_in        := COALESCE((v_summary->>'total_deposits_in')::numeric, (v_cash_deposits_in + v_wallet_deposits_in + v_instapay_deposits_in + v_card_deposits_in));

    v_cash_deposits_refund     := COALESCE((v_summary->>'cash_deposits_refund')::numeric, 0);
    v_wallet_deposits_refund   := COALESCE((v_summary->>'wallet_deposits_refund')::numeric, 0);
    v_instapay_deposits_refund := COALESCE((v_summary->>'instapay_deposits_refund')::numeric, 0);

    v_diff              := v_actual_cash - v_expected_cash;
    v_net_cash_movement := v_actual_cash - v_opening_balance;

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

    v_cogs_acc_id := public.resolve_leaf_account(COALESCE(
        public.safe_cast_uuid(v_mappings->>'COGS'),
        public.safe_cast_uuid(v_mappings->>'COST_OF_GOODS_SOLD'),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('511','5101','501') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%تكلفة المبيعات%' OR name LIKE '%تكلفة البضاعة%' OR name LIKE '%تكلفة مبيعات%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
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
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code IN ('412','413','4103') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND (name LIKE '%مردود%' OR name LIKE '%مرتجع%') AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1),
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
        (SELECT id FROM public.accounts WHERE (organization_id = v_org_id OR organization_id IS NULL) AND code LIKE '5%' AND (is_group = false OR is_group IS NULL) ORDER BY organization_id NULLS LAST LIMIT 1)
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
        COALESCE(SUM(COALESCE(o.subtotal, 0)), 0),
        COALESCE(SUM(COALESCE(o.service_charge, o.service_fee, 0)), 0),
        COALESCE(SUM(COALESCE(o.total_tax, o.tax, 0)), 0),
        COALESCE(SUM(COALESCE(o.total_discount, 0)), 0),
        COALESCE(SUM(COALESCE(o.grand_total, o.total_amount, 0)), 0)
    INTO v_food_subtotal, v_service_total, v_vat_total, v_total_discount, v_grand_total_sum
    FROM public.orders o
    WHERE (
        o.shift_id::text = p_shift_id::text
        OR (
            o.shift_id IS NULL
            AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
            AND o.created_at >= v_shift.start_time
            AND o.created_at <= COALESCE(v_shift.end_time, NOW())
        )
    )
    AND o.status NOT IN ('CANCELLED', 'VOID', 'REFUNDED');

    IF v_food_subtotal = 0 AND COALESCE((v_summary->>'total_sales')::numeric, 0) > 0 THEN
        v_food_subtotal := COALESCE((v_summary->>'total_sales')::numeric, 0);
    END IF;

    IF v_food_subtotal = 0 AND v_safe_drops = 0 AND v_paid_outs = 0 AND v_paid_ins = 0 
       AND v_cash_returns = 0 AND v_store_credit_returns = 0 AND v_diff = 0 AND v_net_cash_movement = 0
       AND v_total_deposits_in = 0 AND v_credit_sales = 0
       AND v_cash_deposits_refund = 0 AND v_wallet_deposits_refund = 0 AND v_instapay_deposits_refund = 0 THEN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
        RETURN NULL;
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
        'قيد إقفال مبيعات وحركة نقدية الوردية (مع الحجوزات والردود متعددة القنوات)',
        'SHIFT-' || to_char(COALESCE(v_shift.end_time::date, CURRENT_DATE), 'YYMMDD') || '-' || substring(p_shift_id::text, 1, 4),
        'draft', v_org_id, false, p_shift_id, 'shift',
        v_shift.user_id, COALESCE(auth.uid(), v_shift.user_id)
    ) RETURNING id INTO v_je_id;

    IF v_food_subtotal > 0 AND v_sales_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_sales_acc_id, 0, v_food_subtotal, 'إيراد مبيعات الوردية الإجمالي (Gross Sales)', v_org_id);
    END IF;

    IF v_service_total > 0 AND v_service_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_service_acc_id, 0, v_service_total, 'إيراد خدمة التوصيل / الصالة', v_org_id);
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

    IF v_net_cash_movement > 0 AND v_cash_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_cash_acc_id, v_net_cash_movement, 0, 'صافي النقدية الموردة لدرج الكاشير', v_org_id);
    END IF;

    IF (v_card_sales + v_card_deposits_in) > 0 AND v_card_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_card_acc_id, (v_card_sales + v_card_deposits_in), 0, 'حساب وسيط شبكة وبطاقات (مبيعات + عربون)', v_org_id);
    END IF;

    IF (v_instapay_sales + v_instapay_deposits_in) > 0 AND v_instapay_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_instapay_acc_id, (v_instapay_sales + v_instapay_deposits_in), 0, 'حساب انستاباي (مبيعات + عربون حجز)', v_org_id);
    END IF;

    IF (v_wallet_sales + v_wallet_deposits_in) > 0 AND v_wallet_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_wallet_acc_id, (v_wallet_sales + v_wallet_deposits_in), 0, 'حساب المحافظ الإلكترونية (فودافون كاش)', v_org_id);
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
        VALUES (v_je_id, v_customer_adv_acc_id, (v_cash_deposits_refund + v_wallet_deposits_refund + v_instapay_deposits_refund), 0, 'إلغاء حجز ورد عربون للعميل (تخفيض الدفعة المقدمة)', v_org_id);
    END IF;

    IF v_safe_drops > 0 AND v_safe_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_safe_acc_id, v_safe_drops, 0, 'توريد نقدية من الدرج إلى الخزينة الرئيسية', v_org_id);
    END IF;

    FOR v_payout_row IN (
        SELECT COALESCE(public.resolve_leaf_account(public.safe_cast_uuid(account_id::text)), v_default_exp_acc_id) as exp_acc, 
               SUM(amount) as total_amt, reason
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
                SUM(amount) AS total_amt, 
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

    FOR v_item_cost_record IN (
        SELECT
            public.resolve_leaf_account(cogs_acc) AS cogs_acc,
            public.resolve_leaf_account(inv_acc)  AS inv_acc,
            ROUND(SUM(line_cost), 2) AS total_cost
        FROM (
            SELECT
                COALESCE(pr.cogs_account_id, v_cogs_acc_id) AS cogs_acc,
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
            WHERE (
                o.shift_id::text = p_shift_id::text
                OR (
                    o.shift_id IS NULL
                    AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
                    AND o.created_at >= v_shift.start_time
                    AND o.created_at <= COALESCE(v_shift.end_time, now())
                )
            )
              AND o.status NOT IN ('CANCELLED', 'VOID', 'REFUNDED')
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
                COALESCE(pr.cogs_account_id, v_cogs_acc_id) AS cogs_acc,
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
            WHERE (
                o.shift_id::text = p_shift_id::text
                OR (
                    o.shift_id IS NULL
                    AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
                    AND o.created_at >= v_shift.start_time
                    AND o.created_at <= COALESCE(v_shift.end_time, now())
                )
            )
              AND o.status NOT IN ('CANCELLED', 'VOID', 'REFUNDED')
              AND COALESCE(pr.product_type, '') <> 'MANUFACTURED'
              AND COALESCE(pr.item_type, '') <> 'MANUFACTURED'
              AND COALESCE(pr.mfg_type, '') <> 'standard'
              AND COALESCE(pr.product_type, '') <> 'SERVICE'
              AND COALESCE(pr.item_type, '') <> 'SERVICE'

            UNION ALL

            SELECT
                COALESCE(pr.cogs_account_id, v_cogs_acc_id) AS cogs_acc,
                COALESCE(pr.inventory_account_id, v_inventory_acc_id) AS inv_acc,
                COALESCE(public.uom_convert(oi.quantity, oi.uom_id, pr.base_uom_id), oi.quantity)
                * COALESCE(NULLIF(oi.unit_cost, 0), NULLIF(pr.weighted_average_cost, 0), NULLIF(pr.cost, 0), NULLIF(pr.purchase_price, 0), 0) AS line_cost
            FROM public.order_items oi
            JOIN public.orders o ON oi.order_id = o.id
            JOIN public.products pr ON oi.product_id = pr.id
            WHERE (
                o.shift_id::text = p_shift_id::text
                OR (
                    o.shift_id IS NULL
                    AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
                    AND o.created_at >= v_shift.start_time
                    AND o.created_at <= COALESCE(v_shift.end_time, now())
                )
            )
              AND o.status NOT IN ('CANCELLED', 'VOID', 'REFUNDED')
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

    -- 14.ب عكس تكلفة مرتجعات مبيعات الوردية وردها للمخزون (لمرتجعات الكاشير غير المرحلة بقيد مستقل)
    FOR v_return_cost_record IN (
        SELECT
            public.resolve_leaf_account(cogs_acc) AS cogs_acc,
            public.resolve_leaf_account(inv_acc)  AS inv_acc,
            ROUND(SUM(line_cost), 2) AS total_cost
        FROM (
            SELECT
                COALESCE(pr.cogs_account_id, v_cogs_acc_id) AS cogs_acc,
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

    SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0)
    INTO v_total_debit, v_total_credit
    FROM public.journal_lines
    WHERE journal_entry_id = v_je_id;

    IF ABS(v_total_debit - v_total_credit) > 0.001 THEN
        IF v_total_debit > v_total_credit THEN
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, COALESCE(v_cash_surplus_acc_id, v_sales_acc_id), 0, (v_total_debit - v_total_credit), 'تسوية توازن قيد إقفال الوردية (تقريب / فائض)', v_org_id);
        ELSE
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, COALESCE(v_cash_deficit_acc_id, v_default_exp_acc_id, v_sales_acc_id), (v_total_credit - v_total_debit), 0, 'تسوية توازن قيد إقفال الوردية (تقريب / عجز)', v_org_id);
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

CREATE OR REPLACE FUNCTION public.generate_shift_closing_entry(p_shift_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN public.generate_shift_closing_entry(p_shift_id, NULL::uuid);
END;
$$;

-- 7️⃣ سحب صلاحية anon/public عن جميع نسخ دوال الكاشير والمالية والحصر على authenticated و service_role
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
              'generate_shift_closing_entry',
              'get_shift_summary',
              'record_pos_drawer_transaction',
              'sync_offline_pos_order',
              'sync_offline_pos_orders_batch',
              'adjust_product_stock',
              'restock_pos_return_item'
          )
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
    END LOOP;
END $$;

-- 8️⃣ تعبئة تكلفة الوحدة unit_cost المفقودة في بنود الطلبات التاريخية والمنتجات، ومعالجة total_price فقط إذا لم يكن عموداً مولّداً
UPDATE public.products
SET cost = purchase_price
WHERE COALESCE(cost, 0) <= 0
  AND COALESCE(purchase_price, 0) > 0;

DO $backfill$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'order_items'
          AND column_name = 'total_price'
          AND COALESCE(is_generated, 'NEVER') = 'NEVER'
    ) THEN
        EXECUTE '
            UPDATE public.order_items
            SET total_price = ROUND(COALESCE(quantity, 0) * COALESCE(unit_price, 0), 2)
            WHERE COALESCE(total_price, 0) = 0
              AND COALESCE(quantity, 0) * COALESCE(unit_price, 0) > 0
        ';
    END IF;
END $backfill$;

UPDATE public.order_items oi
SET unit_cost = COALESCE(
    NULLIF(p.weighted_average_cost, 0),
    NULLIF(p.cost, 0),
    NULLIF(p.purchase_price, 0),
    NULLIF(p.manufacturing_cost, 0),
    0
)
FROM public.products p
WHERE oi.product_id = p.id
  AND COALESCE(oi.unit_cost, 0) <= 0
  AND COALESCE(
      NULLIF(p.weighted_average_cost, 0),
      NULLIF(p.cost, 0),
      NULLIF(p.purchase_price, 0),
      NULLIF(p.manufacturing_cost, 0),
      0
  ) > 0;

COMMIT;

NOTIFY pgrst, 'reload schema';
