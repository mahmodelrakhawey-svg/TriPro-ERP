-- ==============================================================================
-- TriPro ERP — إغلاق وردية كاشير الجمهورية الصباحي (#8a500b) بتاريخ 2026-12-31
-- التاريخ: 2027-01-01
-- البيئة: يُنفّذ يدوياً بعد المراجعة في Supabase SQL Editor (حلواني لينزا)
--
-- الغرض:
--   إغلاق الوردية المفتوحة #8a500b (٣١/١٢/٢٠٢٦ — كاشير صباحى الجمهوريه) التي تعذر
--   إغلاقها بسبب عطل تشغيلي رغم وجود فواتير البيع والحجوزات والمصروفات عليها،
--   مع تثبيت تاريخ الإغلاق في 2026-12-31 حتى يترحل القيد المحاسبي ضمن سنة 2026
--   وليس بتاريخ 2027-01-01.
--
-- ملاحظة:
--   - إذا كان الفعلي بالدرج مطابقاً للمتوقع اترك v_actual_cash_override = NULL.
--   - إذا تم جرد مبلغ فعلي مختلف في الدرج، ضع الرقم مكان NULL قبل التشغيل.
--   - السكربت قابل لإعادة التشغيل بأمان (Idempotent).
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    -- عدّل هذه القيمة فقط إذا كان الجرد الفعلي بالدرج يختلف عن النقدية المتوقعة
    v_actual_cash_override NUMERIC := NULL;

    v_shift_ids            UUID[];
    v_shift_count          INT := 0;
    v_shift                public.shifts%ROWTYPE;
    v_target_end_time      TIMESTAMPTZ;
    v_last_activity_at     TIMESTAMPTZ;
    v_summary              JSONB;
    v_expected_cash        NUMERIC(15,2) := 0;
    v_actual_cash          NUMERIC(15,2) := 0;
    v_difference           NUMERIC(15,2) := 0;
    v_je_id                UUID := NULL;
BEGIN
    -- 1️⃣ تحديد الوردية المفتوحة #8a500b الخاصة بكاشير الجمهورية في حلواني لينزا
    SELECT ARRAY(
        SELECT s.id
        FROM public.shifts s
        JOIN public.organizations o ON o.id = s.organization_id
        LEFT JOIN public.profiles p ON p.id = s.user_id
        LEFT JOIN public.pos_terminals t ON t.id = s.terminal_id
        WHERE o.name ILIKE '%لينزا%'
          AND s.id::text LIKE '8a500b%'
          AND s.status <> 'CLOSED'
          AND s.end_time IS NULL
          AND (
              COALESCE(p.full_name, '') ~* 'الجمهور'
              OR COALESCE(t.name, '') ~* 'الجمهور'
          )
    ) INTO v_shift_ids;

    v_shift_count := COALESCE(array_length(v_shift_ids, 1), 0);

    IF v_shift_count = 0 THEN
        RAISE NOTICE 'ℹ️ الوردية #8a500b مغلقة بالفعل أو غير موجودة كوردية مفتوحة — لم يتم إجراء أي تعديل.';
        RETURN;
    END IF;

    IF v_shift_count > 1 THEN
        RAISE EXCEPTION 'توقف أمان: تم العثور على % ورديات مطابقة لبادئة 8a500b. يرجى المراجعة اليدوية.', v_shift_count;
    END IF;

    SELECT * INTO v_shift
    FROM public.shifts
    WHERE id = v_shift_ids[1]
    FOR UPDATE;

    -- 2️⃣ تحديد وقت إغلاق منطقي ضمن يوم 2026-12-31 يغطي آخر عملية مسجلة على الوردية
    SELECT GREATEST(
        v_shift.start_time,
        COALESCE((SELECT MAX(o.created_at) FROM public.orders o WHERE o.shift_id = v_shift.id), v_shift.start_time),
        COALESCE((SELECT MAX(d.created_at) FROM public.pos_drawer_transactions d WHERE d.shift_id = v_shift.id), v_shift.start_time),
        COALESCE((SELECT MAX(sr.created_at) FROM public.sales_returns sr WHERE sr.shift_id = v_shift.id), v_shift.start_time)
    ) INTO v_last_activity_at;

    v_target_end_time := LEAST(
        TIMESTAMPTZ '2026-12-31 23:59:00+02',
        GREATEST(
            TIMESTAMPTZ '2026-12-31 18:05:00+02',
            v_last_activity_at + INTERVAL '5 minutes'
        )
    );

    -- 3️⃣ تفعيل صلاحية التعديل المحاسبي وتثبيت end_time أولاً قبل احتساب الملخص وتوليد القيد
    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    UPDATE public.shifts
    SET end_time = v_target_end_time
    WHERE id = v_shift.id;

    v_summary       := public.get_shift_summary(v_shift.id);
    v_expected_cash := ROUND(COALESCE((v_summary->>'expected_cash')::numeric, 0), 2);
    v_actual_cash   := ROUND(COALESCE(v_actual_cash_override, v_expected_cash), 2);
    v_difference    := ROUND(v_actual_cash - v_expected_cash, 2);

    -- 4️⃣ تحديث كافة مجاميع الوردية وإغلاقها (مطابق لدالة close_shift)
    UPDATE public.shifts SET
        end_time                       = v_target_end_time,
        actual_cash                    = v_actual_cash,
        closing_balance                = v_actual_cash,
        expected_cash                  = v_expected_cash,
        difference                     = v_difference,
        status                         = 'CLOSED',
        notes                          = COALESCE(NULLIF(BTRIM(notes), ''), 'إغلاق يدوي للوردية #8a500b بتاريخ 2026-12-31 بعد العطل التشغيلي'),
        total_gross_sales              = COALESCE((v_summary->>'total_sales')::numeric, 0),
        total_delivery_fees            = COALESCE((v_summary->>'total_delivery_fees')::numeric, 0),
        total_cash_sales               = COALESCE((v_summary->>'cash_sales')::numeric, 0),
        total_card_sales               = COALESCE((v_summary->>'card_sales')::numeric, 0),
        total_instapay_sales           = COALESCE((v_summary->>'instapay_sales')::numeric, 0),
        total_wallet_sales             = COALESCE((v_summary->>'wallet_sales')::numeric, 0),
        total_redeemed_deposits        = COALESCE((v_summary->>'redeemed_deposits')::numeric, 0),
        total_credit_sales             = COALESCE((v_summary->>'credit_sales')::numeric, 0),
        total_paid_ins                 = COALESCE((v_summary->>'paid_ins')::numeric, 0),
        total_paid_outs                = COALESCE((v_summary->>'paid_outs')::numeric, 0),
        total_safe_drops               = COALESCE((v_summary->>'safe_drops')::numeric, 0),
        total_custodian_advances       = COALESCE((v_summary->>'custodian_advances')::numeric, 0),
        total_cash_returns             = COALESCE((v_summary->>'cash_returns')::numeric, 0),
        total_cash_deposits_in         = COALESCE((v_summary->>'cash_deposits_in')::numeric, 0),
        total_wallet_deposits_in       = COALESCE((v_summary->>'wallet_deposits_in')::numeric, 0),
        total_instapay_deposits_in     = COALESCE((v_summary->>'instapay_deposits_in')::numeric, 0),
        total_card_deposits_in         = COALESCE((v_summary->>'card_deposits_in')::numeric, 0),
        total_cash_deposits_refund     = COALESCE((v_summary->>'cash_deposits_refund')::numeric, 0),
        total_wallet_deposits_refund   = COALESCE((v_summary->>'wallet_deposits_refund')::numeric, 0),
        total_instapay_deposits_refund = COALESCE((v_summary->>'instapay_deposits_refund')::numeric, 0),
        non_cash_reconciliation        = COALESCE(non_cash_reconciliation, '{}'::jsonb)
    WHERE id = v_shift.id;

    -- 5️⃣ توليد وترحيل القيد المحاسبي لإقفال الوردية بتاريخ 2026-12-31
    v_je_id := public.generate_shift_closing_entry(v_shift.id, v_shift.organization_id);

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);

    RAISE NOTICE '✅ تم إغلاق الوردية % بنجاح | القيد المحاسبي: % | وقت الإغلاق: % | إجمالي المبيعات: % | المتوقع بالدرج: % | الفعلي: % | الفارق: %',
        v_shift.id,
        v_je_id,
        v_target_end_time,
        COALESCE((v_summary->>'total_sales')::numeric, 0),
        v_expected_cash,
        v_actual_cash,
        v_difference;
EXCEPTION WHEN OTHERS THEN
    BEGIN
        PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE;
END $$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_schema_migrations') THEN
        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2027-01-01_close_gomhoria_shift_8a500b',
            '2027-01-01_close_gomhoria_shift_8a500b.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;
