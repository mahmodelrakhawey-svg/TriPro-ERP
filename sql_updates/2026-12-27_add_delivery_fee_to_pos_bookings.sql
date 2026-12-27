-- ==============================================================================
-- تاريخ التحديث: 2026-12-27
-- الميزة / التعديل: إضافة رسوم الدليفري إلى حجوزات وعربونات الكاشير
-- البيئة: بيئة تطوير معزولة
-- ==============================================================================

BEGIN;

-- 1️⃣ إضافة عمود delivery_fee إلى جدول حركات الدرج والحجوزات
ALTER TABLE public.pos_drawer_transactions
    ADD COLUMN IF NOT EXISTS delivery_fee NUMERIC(15,2) DEFAULT 0;

-- 2️⃣ ترقية record_pos_drawer_transaction لدعم حفظ p_delivery_fee
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON p.pronamespace = n.oid
        WHERE n.nspname = 'public' AND p.proname = 'record_pos_drawer_transaction'
    LOOP
        EXECUTE format('DROP FUNCTION IF EXISTS %s', r.sig);
    END LOOP;
END $$;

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
    p_type             VARCHAR DEFAULT NULL,
    p_reserved_items   JSONB DEFAULT NULL,
    p_delivery_fee     NUMERIC DEFAULT 0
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
    v_reserved_items   JSONB;
    v_delivery_fee     NUMERIC(15,2);
BEGIN
    v_actual_type := UPPER(TRIM(COALESCE(p_transaction_type, p_type, '')));
    IF v_actual_type = '' THEN
        RAISE EXCEPTION 'نوع حركة الدرج مطلوب.';
    END IF;

    IF COALESCE(p_amount, 0) <= 0 THEN
        RAISE EXCEPTION 'مبلغ حركة الدرج يجب أن يكون أكبر من صفر.';
    END IF;

    v_delivery_fee := ROUND(GREATEST(0, COALESCE(p_delivery_fee, 0)), 2);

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

    v_reserved_items := CASE
        WHEN p_reserved_items IS NOT NULL AND jsonb_typeof(p_reserved_items) = 'array' THEN p_reserved_items
        ELSE '[]'::jsonb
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
        booking_status,
        reserved_items,
        delivery_fee
    ) VALUES (
        v_org_id,
        p_shift_id,
        COALESCE(auth.uid(), v_shift.user_id),
        v_actual_type,
        ROUND(p_amount, 2),
        p_reason,
        v_account_id,
        p_custodian_name,
        v_method,
        p_customer_phone,
        v_delivery_date,
        p_booking_notes,
        v_reference_number,
        v_booking_status,
        v_reserved_items,
        v_delivery_fee
    ) RETURNING id INTO v_trans_id;

    BEGIN
        IF v_actual_type IN ('PAID_OUT_EXPENSE', 'SAFE_DROP', 'CUSTODIAN_ADVANCE') THEN
            INSERT INTO public.pos_petty_cash_payouts (
                shift_id, public_shift_id, organization_id, cashier_id, amount,
                payout_type, reason, expense_account_id, target_account_id, custodian_name
            ) VALUES (
                p_shift_id::text, p_shift_id, v_org_id, COALESCE(auth.uid(), v_shift.user_id), ROUND(p_amount, 2),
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
                p_shift_id::text, p_shift_id, v_org_id, COALESCE(auth.uid(), v_shift.user_id), ROUND(p_amount, 2),
                'PAID_IN', p_reason, p_custodian_name
            );
        ELSIF v_actual_type IN ('REFUND_DEPOSIT_CASH', 'REFUND_DEPOSIT_WALLET', 'REFUND_DEPOSIT_INSTAPAY', 'REFUND_DEPOSIT_OUT') THEN
            INSERT INTO public.pos_petty_cash_payouts (
                shift_id, public_shift_id, organization_id, cashier_id, amount,
                payout_type, reason, custodian_name
            ) VALUES (
                p_shift_id::text, p_shift_id, v_org_id, COALESCE(auth.uid(), v_shift.user_id), ROUND(p_amount, 2),
                'SAFE_DROP', p_reason, p_custodian_name
            );
        END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    RETURN v_trans_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_pos_drawer_transaction(UUID, VARCHAR, NUMERIC, TEXT, TEXT, VARCHAR, UUID, VARCHAR, VARCHAR, TEXT, TEXT, VARCHAR, JSONB, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_pos_drawer_transaction(UUID, VARCHAR, NUMERIC, TEXT, TEXT, VARCHAR, UUID, VARCHAR, VARCHAR, TEXT, TEXT, VARCHAR, JSONB, NUMERIC) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
