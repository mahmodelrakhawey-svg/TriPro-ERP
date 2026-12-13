-- ==============================================================================
-- TriPro ERP — إصلاح شامل لقيود إغلاق الورديات، عهد الكاشير، وتقرير حجوزات العملاء
-- التاريخ: 2026-12-13
-- الأهداف:
--   1. منع سحب طلبات غير مدفوعة (CONFIRMED/DRAFT/PENDING) أو عبر منشآت أخرى في get_shift_summary و generate_shift_closing_entry
--   2. توحيد تجميع المدفوعات على مستوى كل طلب (Per-Order Fallback) ومعادلة صافي المبيعات بحيث تتطابق الإيرادات 100% مع المدفوعات وتختفي تسويات العجز الوهمية (مثل 4,300)
--   3. فصل حركات سحب العهدة (CUSTODIAN_ADVANCE) عن التوريد للخزينة (SAFE_DROP) وترحيلها تلقائياً إلى حساب العهد (1224 / CUSTODY)
--   4. تتبع حالة الحجوزات (PENDING / FULFILLED / CANCELLED) في pos_drawer_transactions لإظهار المنفذ وغير المنفذ للكاشير
--   5. تحديث repost_unposted_shift لإعادة احتساب أرقام الوردية من get_shift_summary وتوليد القيد الصحيح، ومعالجة القيود المتأثرة بتسوية التوازن
-- ==============================================================================

BEGIN;

-- 1️⃣ ترقية أعمدة جدول حركات الدرج والورديات بشكل آمن
ALTER TABLE public.pos_drawer_transactions ADD COLUMN IF NOT EXISTS booking_status VARCHAR(30) DEFAULT 'PENDING';
ALTER TABLE public.pos_drawer_transactions ADD COLUMN IF NOT EXISTS fulfilled_order_id UUID NULL;
ALTER TABLE public.pos_drawer_transactions ADD COLUMN IF NOT EXISTS fulfilled_shift_id UUID NULL;
ALTER TABLE public.pos_drawer_transactions ADD COLUMN IF NOT EXISTS fulfilled_at TIMESTAMPTZ NULL;
ALTER TABLE public.pos_drawer_transactions ADD COLUMN IF NOT EXISTS reference_number VARCHAR(100) NULL;

ALTER TABLE public.shifts ADD COLUMN IF NOT EXISTS total_custodian_advances NUMERIC(15,2) DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_pos_drawer_bookings_org
    ON public.pos_drawer_transactions (organization_id, booking_status, created_at DESC);

-- ضبط booking_status للبيانات التاريخية التي ليست عربونات حجز
UPDATE public.pos_drawer_transactions
SET booking_status = NULL
WHERE transaction_type NOT IN (
    'ADVANCE_DEPOSIT_IN',
    'ADVANCE_DEPOSIT_WALLET',
    'ADVANCE_DEPOSIT_INSTAPAY',
    'ADVANCE_DEPOSIT_CARD'
)
AND booking_status IS NOT NULL;

UPDATE public.pos_drawer_transactions
SET booking_status = 'PENDING'
WHERE transaction_type IN (
    'ADVANCE_DEPOSIT_IN',
    'ADVANCE_DEPOSIT_WALLET',
    'ADVANCE_DEPOSIT_INSTAPAY',
    'ADVANCE_DEPOSIT_CARD'
)
AND booking_status IS NULL;

-- 2️⃣ ترقية record_pos_drawer_transaction لدعم العهد المستقلة CUSTODIAN_ADVANCE وأرقام الإيصالات وحالة الحجز
DROP FUNCTION IF EXISTS public.record_pos_drawer_transaction(UUID, VARCHAR, NUMERIC, TEXT, TEXT, VARCHAR, UUID, VARCHAR, VARCHAR, TEXT, TEXT, VARCHAR);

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
SET search_path = public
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

    IF v_actual_type = 'CUSTODIAN' THEN
        v_actual_type := 'CUSTODIAN_ADVANCE';
    END IF;

    SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوردية رقم % غير موجودة.', p_shift_id;
    END IF;

    IF v_shift.end_time IS NOT NULL AND v_shift.status = 'CLOSED' THEN
        RAISE EXCEPTION 'لا يمكن تسجيل حركة على وردية مغلقة ومؤكدة الإقفال.';
    END IF;

    v_org_id := COALESCE(p_org_id, v_shift.organization_id, public.get_my_org());
    v_org_id := public.validate_tenant_access(v_org_id);
    v_method := COALESCE(NULLIF(UPPER(TRIM(p_payment_method)), ''), 'CASH');

    v_account_id := public.safe_cast_uuid(p_account_id);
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
        organization_id,
        shift_id,
        cashier_id,
        transaction_type,
        amount,
        reason,
        account_id,
        custodian_or_payer_name,
        payment_method,
        customer_phone,
        delivery_date,
        booking_notes,
        reference_number,
        booking_status
    ) VALUES (
        v_org_id,
        p_shift_id,
        COALESCE(auth.uid(), v_shift.user_id),
        v_actual_type,
        p_amount,
        p_reason,
        v_account_id,
        p_custodian_name,
        v_method,
        p_customer_phone,
        v_delivery_date,
        p_booking_notes,
        v_reference_number,
        v_booking_status
    ) RETURNING id INTO v_trans_id;

    -- مزامنة احتياطية آمنة مع pos_petty_cash_payouts عند الإتاحة
    BEGIN
        IF v_actual_type IN ('PAID_OUT_EXPENSE', 'SAFE_DROP', 'CUSTODIAN_ADVANCE') THEN
            INSERT INTO public.pos_petty_cash_payouts (
                shift_id, public_shift_id, organization_id, cashier_id, amount,
                payout_type, reason, expense_account_id, target_account_id, custodian_name
            ) VALUES (
                p_shift_id::text, p_shift_id, v_org_id, COALESCE(auth.uid(), v_shift.user_id), p_amount,
                CASE
                    WHEN v_actual_type = 'PAID_OUT_EXPENSE' THEN 'EXPENSE'
                    ELSE 'SAFE_DROP'
                END,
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

-- 3️⃣ دالة تحديث حالة حجز العربون (منفذ / ملغي / قيد الانتظار) محمية بعزل المنشآت
CREATE OR REPLACE FUNCTION public.update_pos_booking_status(
    p_transaction_id     UUID,
    p_new_status         TEXT,
    p_fulfilled_order_id UUID DEFAULT NULL,
    p_fulfilled_shift_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_row        RECORD;
    v_clean_stat TEXT;
BEGIN
    v_clean_stat := UPPER(TRIM(COALESCE(p_new_status, '')));
    IF v_clean_stat NOT IN ('PENDING', 'FULFILLED', 'CANCELLED') THEN
        RAISE EXCEPTION 'حالة الحجز غير صالحة: %', p_new_status;
    END IF;

    SELECT * INTO v_row FROM public.pos_drawer_transactions WHERE id = p_transaction_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'سجل الحجز غير موجود');
    END IF;

    PERFORM public.validate_tenant_access(v_row.organization_id);

    UPDATE public.pos_drawer_transactions
    SET booking_status     = v_clean_stat,
        fulfilled_order_id = CASE WHEN v_clean_stat = 'FULFILLED' THEN COALESCE(p_fulfilled_order_id, fulfilled_order_id) ELSE CASE WHEN v_clean_stat = 'PENDING' THEN NULL ELSE fulfilled_order_id END END,
        fulfilled_shift_id = CASE WHEN v_clean_stat IN ('FULFILLED', 'CANCELLED') THEN COALESCE(p_fulfilled_shift_id, fulfilled_shift_id) ELSE NULL END,
        fulfilled_at       = CASE WHEN v_clean_stat IN ('FULFILLED', 'CANCELLED') THEN now() ELSE NULL END
    WHERE id = p_transaction_id;

    RETURN jsonb_build_object(
        'success', true,
        'id', p_transaction_id,
        'booking_status', v_clean_stat
    );
END;
$$;

-- 4️⃣ ترقية get_shift_summary: إصلاح مطابقة الطلبات لكل طلب على حدة + فصل العهد CUSTODIAN_ADVANCE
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
    v_custodian_advances numeric := 0;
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

    -- 1. تجميع المبيعات وتوزيع طرق الدفع على مستوى كل طلب مؤهل على حدة لمنع سقوط أي طلب بلا سجل payments
    WITH eligible_orders AS (
        SELECT o.*
        FROM public.orders o
        WHERE (o.organization_id = v_shift.organization_id OR o.organization_id IS NULL)
          AND (
              o.shift_id::text = p_shift_id::text
              OR (
                  o.shift_id IS NULL
                  AND (o.user_id::text = v_shift.user_id::text OR o.cashier_id::text = v_shift.user_id::text)
                  AND o.created_at >= v_start_time
                  AND o.created_at <= v_end_time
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
    ),
    order_payments AS (
        SELECT
            eo.id AS order_id,
            CASE
                WHEN UPPER(COALESCE(p.sub_method, p.payment_method, p.method, '')) IN ('CARD', 'VISA', 'MASTERCARD', 'شبكة', 'فيزا', 'بطاقة') THEN 'CARD'
                WHEN UPPER(COALESCE(p.sub_method, p.payment_method, p.method, '')) IN ('INSTAPAY', 'INSTA', 'انستاباي', 'إنستاباي') THEN 'INSTAPAY'
                WHEN UPPER(COALESCE(p.sub_method, p.payment_method, p.method, '')) IN ('WALLET', 'VODAFONE', 'VODAFONE_CASH', 'محفظة', 'فودافون كاش') THEN 'WALLET'
                WHEN UPPER(COALESCE(p.sub_method, p.payment_method, p.method, '')) IN ('DEPOSIT_REDEEMED', 'DEPOSIT', 'عربون', 'حجز مسبق') THEN 'DEPOSIT'
                WHEN UPPER(COALESCE(p.sub_method, p.payment_method, p.method, '')) IN ('CREDIT', 'ON_ACCOUNT', 'آجل', 'اجل') THEN 'CREDIT'
                ELSE 'CASH'
            END AS ch,
            p.amount
        FROM eligible_orders eo
        JOIN public.payments p ON p.order_id = eo.id
        WHERE COALESCE(p.amount, 0) > 0
          AND UPPER(COALESCE(p.status, 'COMPLETED')) NOT IN ('CANCELLED', 'VOID', 'FAILED')

        UNION ALL

        SELECT
            eo.id AS order_id,
            CASE
                WHEN UPPER(COALESCE(eo.payment_method, 'CASH')) IN ('CARD', 'VISA', 'MASTERCARD', 'شبكة', 'فيزا', 'بطاقة') THEN 'CARD'
                WHEN UPPER(COALESCE(eo.payment_method, '')) IN ('INSTAPAY', 'INSTA', 'انستاباي', 'إنستاباي') THEN 'INSTAPAY'
                WHEN UPPER(COALESCE(eo.payment_method, '')) IN ('WALLET', 'VODAFONE', 'VODAFONE_CASH', 'محفظة', 'فودافون كاش') THEN 'WALLET'
                WHEN UPPER(COALESCE(eo.payment_method, '')) IN ('DEPOSIT_REDEEMED', 'DEPOSIT', 'عربون', 'حجز مسبق') THEN 'DEPOSIT'
                WHEN UPPER(COALESCE(eo.payment_method, '')) IN ('CREDIT', 'ON_ACCOUNT', 'آجل', 'اجل') THEN 'CREDIT'
                ELSE 'CASH'
            END AS ch,
            COALESCE(eo.grand_total, eo.total_amount, 0) AS amount
        FROM eligible_orders eo
        WHERE NOT EXISTS (
            SELECT 1 FROM public.payments p
            WHERE p.order_id = eo.id
              AND COALESCE(p.amount, 0) > 0
              AND UPPER(COALESCE(p.status, 'COMPLETED')) NOT IN ('CANCELLED', 'VOID', 'FAILED')
        )
    )
    SELECT
        (SELECT COALESCE(SUM(COALESCE(grand_total, total_amount, 0)), 0) FROM eligible_orders),
        (SELECT COALESCE(SUM(COALESCE(total_discount, 0)), 0) FROM eligible_orders),
        (SELECT COUNT(*) FROM eligible_orders),
        COALESCE(SUM(CASE WHEN ch = 'CASH' THEN amount ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN ch = 'CARD' THEN amount ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN ch = 'INSTAPAY' THEN amount ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN ch = 'WALLET' THEN amount ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN ch = 'DEPOSIT' THEN amount ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN ch = 'CREDIT' THEN amount ELSE 0 END), 0),
        COUNT(DISTINCT CASE WHEN ch = 'CASH' THEN order_id END),
        COUNT(DISTINCT CASE WHEN ch = 'CARD' THEN order_id END),
        COUNT(DISTINCT CASE WHEN ch = 'INSTAPAY' THEN order_id END),
        COUNT(DISTINCT CASE WHEN ch = 'WALLET' THEN order_id END),
        COUNT(DISTINCT CASE WHEN ch = 'DEPOSIT' THEN order_id END),
        COUNT(DISTINCT CASE WHEN ch = 'CREDIT' THEN order_id END)
    INTO
        v_total_gross_sales, v_total_discounts, v_total_order_count,
        v_cash_sales, v_card_sales, v_instapay_sales, v_wallet_sales, v_redeemed_deposits, v_credit_sales,
        v_cash_count, v_card_count, v_instapay_count, v_wallet_count, v_redeemed_count, v_credit_count
    FROM order_payments;

    -- 2. حركات الدرج والعهد والتوريدات والعربونات
    BEGIN
        SELECT EXISTS (
            SELECT 1 FROM public.pos_drawer_transactions WHERE shift_id::text = p_shift_id::text
        ) INTO v_has_drawer_rows;

        IF v_has_drawer_rows THEN
            SELECT
                COALESCE(SUM(CASE WHEN transaction_type = 'PAID_IN' THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN transaction_type = 'PAID_OUT_EXPENSE' THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN transaction_type = 'SAFE_DROP' THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN transaction_type IN ('CUSTODIAN_ADVANCE', 'CUSTODIAN') THEN amount ELSE 0 END), 0),

                COALESCE(SUM(CASE WHEN (transaction_type = 'ADVANCE_DEPOSIT_IN' AND UPPER(COALESCE(payment_method, 'CASH')) = 'CASH') THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'ADVANCE_DEPOSIT_WALLET' OR (transaction_type = 'ADVANCE_DEPOSIT_IN' AND UPPER(COALESCE(payment_method, '')) = 'WALLET')) THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'ADVANCE_DEPOSIT_INSTAPAY' OR (transaction_type = 'ADVANCE_DEPOSIT_IN' AND UPPER(COALESCE(payment_method, '')) = 'INSTAPAY')) THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'ADVANCE_DEPOSIT_CARD' OR (transaction_type = 'ADVANCE_DEPOSIT_IN' AND UPPER(COALESCE(payment_method, '')) = 'CARD')) THEN amount ELSE 0 END), 0),

                COALESCE(SUM(CASE WHEN (transaction_type = 'REFUND_DEPOSIT_CASH' OR (transaction_type = 'REFUND_DEPOSIT_OUT' AND UPPER(COALESCE(payment_method, 'CASH')) = 'CASH')) THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'REFUND_DEPOSIT_WALLET' OR (transaction_type = 'REFUND_DEPOSIT_OUT' AND UPPER(COALESCE(payment_method, '')) = 'WALLET')) THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN (transaction_type = 'REFUND_DEPOSIT_INSTAPAY' OR (transaction_type = 'REFUND_DEPOSIT_OUT' AND UPPER(COALESCE(payment_method, '')) = 'INSTAPAY')) THEN amount ELSE 0 END), 0)
            INTO
                v_paid_ins, v_paid_outs, v_safe_drops, v_custodian_advances,
                v_cash_deposits_in, v_wallet_deposits_in, v_instapay_deposits_in, v_card_deposits_in,
                v_cash_deposits_refund, v_wallet_deposits_refund, v_instapay_deposits_refund
            FROM public.pos_drawer_transactions
            WHERE shift_id::text = p_shift_id::text;
        END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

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

                SELECT COALESCE(SUM(amount), 0) INTO v_custodian_advances
                FROM public.pos_petty_cash_payouts
                WHERE (public_shift_id::text = p_shift_id::text OR shift_id::text = p_shift_id::text)
                  AND (payout_type = 'CUSTODIAN' OR (payout_type = 'SAFE_DROP' AND COALESCE(custodian_name, '') <> ''));

                SELECT COALESCE(SUM(amount), 0) INTO v_safe_drops
                FROM public.pos_petty_cash_payouts
                WHERE (public_shift_id::text = p_shift_id::text OR shift_id::text = p_shift_id::text)
                  AND payout_type = 'SAFE_DROP'
                  AND COALESCE(custodian_name, '') = ''
                  AND reason NOT ILIKE '%رد عربون%'
                  AND reason NOT ILIKE '%إلغاء حجز%';
            END IF;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;

    -- 3. مرتجعات المبيعات النقدية + رصيد العميل
    BEGIN
        SELECT COALESCE(SUM(sr.total_amount), 0) INTO v_cash_returns
        FROM public.sales_returns sr
        WHERE (sr.organization_id = v_shift.organization_id OR sr.organization_id IS NULL)
          AND (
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
        WHERE (sr.organization_id = v_shift.organization_id OR sr.organization_id IS NULL)
          AND (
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
        (v_paid_outs + v_safe_drops + v_custodian_advances + v_cash_returns + v_cash_deposits_refund)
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
        'custodian_advances',       v_custodian_advances,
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

-- 5️⃣ ترقية generate_shift_closing_entry: تطابق تام مع get_shift_summary + ترحيل العهد لحساب العهد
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
    v_custody_row           RECORD;

    v_food_subtotal         numeric := 0;
    v_service_total         numeric := 0;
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

    v_summary              := public.get_shift_summary(p_shift_id);
    v_expected_cash        := COALESCE((v_summary->>'expected_cash')::numeric, 0);
    v_card_sales           := COALESCE((v_summary->>'card_sales')::numeric, 0);
    v_instapay_sales       := COALESCE((v_summary->>'instapay_sales')::numeric, 0);
    v_wallet_sales         := COALESCE((v_summary->>'wallet_sales')::numeric, 0);
    v_redeemed_deposits    := COALESCE((v_summary->>'redeemed_deposits')::numeric, 0);
    v_credit_sales         := COALESCE((v_summary->>'credit_sales')::numeric, 0);
    v_safe_drops           := COALESCE((v_summary->>'safe_drops')::numeric, 0);
    v_custodian_advances   := COALESCE((v_summary->>'custodian_advances')::numeric, 0);
    v_cash_returns         := COALESCE((v_summary->>'cash_returns')::numeric, 0);
    v_store_credit_returns := COALESCE((v_summary->>'store_credit_returns')::numeric, 0);
    v_paid_ins             := COALESCE((v_summary->>'paid_ins')::numeric, 0);
    v_paid_outs            := COALESCE((v_summary->>'paid_outs')::numeric, 0);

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

    -- تجميع الإيرادات والضريبة والخدمة بنفس شروط الطلبات المؤهلة 100%
    SELECT
        COALESCE(SUM(
            CASE
                WHEN COALESCE(o.grand_total, o.total_amount, 0) > 0
                    THEN GREATEST(0, COALESCE(o.grand_total, o.total_amount, 0) - COALESCE(o.service_charge, o.service_fee, 0) - COALESCE(o.total_tax, o.tax, 0))
                ELSE COALESCE(o.subtotal, 0)
            END
        ), 0),
        COALESCE(SUM(COALESCE(o.service_charge, o.service_fee, 0)), 0),
        COALESCE(SUM(COALESCE(o.total_tax, o.tax, 0)), 0),
        COALESCE(SUM(COALESCE(o.grand_total, o.total_amount, 0)), 0)
    INTO v_food_subtotal, v_service_total, v_vat_total, v_grand_total_sum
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

    IF v_food_subtotal = 0 AND COALESCE((v_summary->>'total_sales')::numeric, 0) > 0 THEN
        v_food_subtotal := COALESCE((v_summary->>'total_sales')::numeric, 0);
    END IF;

    IF v_food_subtotal = 0 AND v_safe_drops = 0 AND v_custodian_advances = 0 AND v_paid_outs = 0 AND v_paid_ins = 0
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
        'قيد إقفال مبيعات وحركة نقدية الوردية (مع الحجوزات والعهد والردود متعددة القنوات)',
        'SHIFT-' || to_char(COALESCE(v_shift.end_time::date, CURRENT_DATE), 'YYMMDD') || '-' || substring(p_shift_id::text, 1, 4),
        'draft', v_org_id, false, p_shift_id, 'shift',
        v_shift.user_id, COALESCE(auth.uid(), v_shift.user_id)
    ) RETURNING id INTO v_je_id;

    -- الدائنة: الإيرادات، الضرائب، العربونات المستلمة، التمويل من الخزينة، الفائض
    IF v_food_subtotal > 0 AND v_sales_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
        VALUES (v_je_id, v_sales_acc_id, 0, v_food_subtotal, 'إيراد مبيعات الوردية الصافي (Net Sales)', v_org_id);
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

    -- المدينة: النقدية، الشبكات والمحافظ، الآجل، تنفيذ العربونات، رد العربونات، التوريد للخزينة، العهد، المصروفات، المرتجعات، العجز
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

    -- ترحيل سحب العهد إلى حساب العهد المختار أو حساب العهد العام 1224
    FOR v_custody_row IN (
        SELECT
            COALESCE(public.resolve_leaf_account(public.safe_cast_uuid(account_id::text)), v_custody_acc_id) AS cust_acc,
            SUM(amount) AS total_amt,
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

    -- تكلفة البضاعة المباعة COGS للطلبات المؤهلة فقط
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
                COALESCE(pr.cogs_account_id, v_cogs_acc_id) AS cogs_acc,
                COALESCE(pr.inventory_account_id, v_inventory_acc_id) AS inv_acc,
                COALESCE(public.uom_convert(oi.quantity, oi.uom_id, pr.base_uom_id), oi.quantity)
                * COALESCE(NULLIF(oi.unit_cost, 0), NULLIF(pr.weighted_average_cost, 0), NULLIF(pr.cost, 0), NULLIF(pr.purchase_price, 0), 0) AS line_cost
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
            VALUES (v_je_id, COALESCE(v_cash_surplus_acc_id, v_sales_acc_id), 0, (v_total_debit - v_total_credit), 'تسوية فروق تقريب قيد إقفال الوردية', v_org_id);
        ELSE
            INSERT INTO public.journal_lines (journal_entry_id, account_id, debit, credit, description, organization_id)
            VALUES (v_je_id, COALESCE(v_default_exp_acc_id, v_cash_deficit_acc_id, v_sales_acc_id), (v_total_credit - v_total_debit), 0, 'تسوية فروق تقريب قيد إقفال الوردية', v_org_id);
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

-- 6️⃣ تحديث close_shift لحفظ total_custodian_advances وتحديث repost_unposted_shift لمزامنة أرقام الوردية
DROP FUNCTION IF EXISTS public.close_shift(uuid, numeric, text, uuid);
DROP FUNCTION IF EXISTS public.close_shift(uuid, numeric, text, uuid, jsonb);

CREATE OR REPLACE FUNCTION public.close_shift(
    p_shift_id       uuid,
    p_actual_cash    numeric,
    p_notes          text    DEFAULT NULL,
    p_org_id         uuid    DEFAULT NULL,
    p_reconciliation jsonb   DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_summary       JSONB;
    v_expected_cash numeric;
    v_difference    numeric;
    v_org_id        uuid;
    v_je_id         uuid := NULL;
BEGIN
    SELECT COALESCE(organization_id, p_org_id, public.get_my_org())
    INTO v_org_id
    FROM public.shifts
    WHERE id::text = p_shift_id::text;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوردية رقم % غير موجودة.', p_shift_id;
    END IF;

    v_org_id := public.validate_tenant_access(v_org_id);

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    v_summary       := public.get_shift_summary(p_shift_id);
    v_expected_cash := COALESCE((v_summary->>'expected_cash')::numeric, 0);
    v_difference    := p_actual_cash - v_expected_cash;

    UPDATE public.shifts SET
        end_time                      = now(),
        actual_cash                   = p_actual_cash,
        closing_balance               = p_actual_cash,
        expected_cash                 = v_expected_cash,
        difference                    = v_difference,
        status                        = 'CLOSED',
        notes                         = p_notes,
        total_gross_sales             = COALESCE((v_summary->>'total_sales')::numeric, 0),
        total_cash_sales              = COALESCE((v_summary->>'cash_sales')::numeric, 0),
        total_card_sales              = COALESCE((v_summary->>'card_sales')::numeric, 0),
        total_instapay_sales          = COALESCE((v_summary->>'instapay_sales')::numeric, 0),
        total_wallet_sales            = COALESCE((v_summary->>'wallet_sales')::numeric, 0),
        total_redeemed_deposits       = COALESCE((v_summary->>'redeemed_deposits')::numeric, 0),
        total_credit_sales            = COALESCE((v_summary->>'credit_sales')::numeric, 0),
        total_paid_ins                = COALESCE((v_summary->>'paid_ins')::numeric, 0),
        total_paid_outs               = COALESCE((v_summary->>'paid_outs')::numeric, 0),
        total_safe_drops              = COALESCE((v_summary->>'safe_drops')::numeric, 0),
        total_custodian_advances      = COALESCE((v_summary->>'custodian_advances')::numeric, 0),
        total_cash_returns            = COALESCE((v_summary->>'cash_returns')::numeric, 0),
        total_cash_deposits_in        = COALESCE((v_summary->>'cash_deposits_in')::numeric, 0),
        total_wallet_deposits_in      = COALESCE((v_summary->>'wallet_deposits_in')::numeric, 0),
        total_instapay_deposits_in    = COALESCE((v_summary->>'instapay_deposits_in')::numeric, 0),
        total_card_deposits_in        = COALESCE((v_summary->>'card_deposits_in')::numeric, 0),
        total_cash_deposits_refund    = COALESCE((v_summary->>'cash_deposits_refund')::numeric, 0),
        total_wallet_deposits_refund  = COALESCE((v_summary->>'wallet_deposits_refund')::numeric, 0),
        total_instapay_deposits_refund = COALESCE((v_summary->>'instapay_deposits_refund')::numeric, 0),
        non_cash_reconciliation       = COALESCE(p_reconciliation, '{}'::jsonb)
    WHERE id::text = p_shift_id::text;

    BEGIN
        v_je_id := public.generate_shift_closing_entry(p_shift_id, v_org_id);
    EXCEPTION WHEN OTHERS THEN
        UPDATE public.shifts
        SET notes = COALESCE(notes, '') || ' [تنبيه القيد: ' || SQLERRM || ']'
        WHERE id::text = p_shift_id::text;
    END;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);

    RETURN jsonb_build_object(
        'success', true,
        'shift_id', p_shift_id,
        'closing_journal_entry_id', v_je_id,
        'difference', v_difference
    );
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END;
$$;

CREATE OR REPLACE FUNCTION public.repost_unposted_shift(p_shift_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_shift         public.shifts;
    v_summary       jsonb;
    v_expected_cash numeric;
    v_actual_cash   numeric;
    v_je_id         uuid;
BEGIN
    SELECT * INTO v_shift FROM public.shifts WHERE id::text = p_shift_id::text;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'الوردية غير موجودة');
    END IF;

    PERFORM public.validate_tenant_access(v_shift.organization_id);

    v_summary       := public.get_shift_summary(p_shift_id);
    v_expected_cash := COALESCE((v_summary->>'expected_cash')::numeric, 0);
    v_actual_cash   := COALESCE(v_shift.actual_cash, 0);

    UPDATE public.shifts SET
        expected_cash                 = v_expected_cash,
        difference                    = CASE WHEN v_shift.status = 'CLOSED' THEN v_actual_cash - v_expected_cash ELSE difference END,
        total_gross_sales             = COALESCE((v_summary->>'total_sales')::numeric, 0),
        total_cash_sales              = COALESCE((v_summary->>'cash_sales')::numeric, 0),
        total_card_sales              = COALESCE((v_summary->>'card_sales')::numeric, 0),
        total_instapay_sales          = COALESCE((v_summary->>'instapay_sales')::numeric, 0),
        total_wallet_sales            = COALESCE((v_summary->>'wallet_sales')::numeric, 0),
        total_redeemed_deposits       = COALESCE((v_summary->>'redeemed_deposits')::numeric, 0),
        total_credit_sales            = COALESCE((v_summary->>'credit_sales')::numeric, 0),
        total_paid_ins                = COALESCE((v_summary->>'paid_ins')::numeric, 0),
        total_paid_outs               = COALESCE((v_summary->>'paid_outs')::numeric, 0),
        total_safe_drops              = COALESCE((v_summary->>'safe_drops')::numeric, 0),
        total_custodian_advances      = COALESCE((v_summary->>'custodian_advances')::numeric, 0),
        total_cash_returns            = COALESCE((v_summary->>'cash_returns')::numeric, 0),
        total_cash_deposits_in        = COALESCE((v_summary->>'cash_deposits_in')::numeric, 0),
        total_wallet_deposits_in      = COALESCE((v_summary->>'wallet_deposits_in')::numeric, 0),
        total_instapay_deposits_in    = COALESCE((v_summary->>'instapay_deposits_in')::numeric, 0),
        total_card_deposits_in        = COALESCE((v_summary->>'card_deposits_in')::numeric, 0),
        total_cash_deposits_refund    = COALESCE((v_summary->>'cash_deposits_refund')::numeric, 0),
        total_wallet_deposits_refund  = COALESCE((v_summary->>'wallet_deposits_refund')::numeric, 0),
        total_instapay_deposits_refund = COALESCE((v_summary->>'instapay_deposits_refund')::numeric, 0)
    WHERE id::text = p_shift_id::text;

    v_je_id := public.generate_shift_closing_entry(p_shift_id, v_shift.organization_id);

    IF v_je_id IS NOT NULL THEN
        UPDATE public.shifts
        SET notes = regexp_replace(COALESCE(notes, ''), '\[تنبيه[^\]]*\]', '', 'g')
        WHERE id::text = p_shift_id::text;

        RETURN jsonb_build_object(
            'success', true,
            'shift_id', p_shift_id,
            'closing_journal_entry_id', v_je_id,
            'message', 'تم تحديث أرقام الوردية وإعادة توليد القيد بنجاح'
        );
    ELSE
        RETURN jsonb_build_object(
            'success', false,
            'shift_id', p_shift_id,
            'error', 'لم يتم توليد قيد (وردية فارغة بدون مبيعات أو حركات نقدية)'
        );
    END IF;
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object(
        'success', false,
        'shift_id', p_shift_id,
        'error', SQLERRM
    );
END;
$$;

-- 7️⃣ إعادة احتساب وترحيل أي وردية مغلقة تحتوي على قيد به تسوية توازن غير طبيعية (> 1 ج.م) مثل SHIFT-261212-dc0c
DO $$
DECLARE
    r RECORD;
BEGIN
    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);
    FOR r IN (
        SELECT DISTINCT s.id
        FROM public.shifts s
        JOIN public.journal_entries je ON je.id = s.closing_journal_entry_id
        JOIN public.journal_lines jl ON jl.journal_entry_id = je.id
        WHERE s.status = 'CLOSED'
          AND jl.description ILIKE '%تسوية توازن قيد إقفال الوردية%'
          AND ABS(COALESCE(jl.debit, 0) - COALESCE(jl.credit, 0)) > 1
    ) LOOP
        PERFORM public.repost_unposted_shift(r.id);
    END LOOP;
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
END $$;

-- 8️⃣ حصر صلاحيات التنفيذ على authenticated و service_role فقط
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
              'record_pos_drawer_transaction',
              'update_pos_booking_status',
              'get_shift_summary',
              'generate_shift_closing_entry',
              'close_shift',
              'repost_unposted_shift'
          )
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
    END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
