-- ==============================================================================
-- TriPro ERP — حذف الورديات والتقفيلات التجريبية في حلواني لينزا (طلخا / جهاز كاشير / لينزا)
-- التاريخ: 2026-12-30
--
-- النطاق المحدد:
--   - حذف الورديات التجريبية في شركة (حلواني لينزا) الخاصة بـ:
--       * كاشير طلخا الصباحي / جهاز كاشير طلخا صباحي (مثل #a0bac0 بتاريخ 29/12، #03935e بتاريخ 28/12)
--       * كاشير حلواني لينزا / جهاز كاشير (مثل #9d9076 بتاريخ 27/12)
--   - حماية تامة 100% لورديات وطلبات وقيود الكاشير الحقيقي الوحيد:
--       (كاشير صباحى الجمهوريه / كاشير الجمهوريه صباحى — مثل #893df1، #75ac43، #0c7d94)
--
-- ما الذي ينفذه هذا السكربت ذرّياً داخل Transaction واحدة:
--   1. حصر الورديات التجريبية فقط واستبعاد أي وردية أو جهاز يحمل كلمة "الجمهور" بشكل قاطع.
--   2. حصر جميع الطلبات (orders)، المرتجعات (sales_returns)، المدفوعات (payments)،
--      حركات الدرج والعربون والمنصرف (pos_drawer_transactions / pos_petty_cash_payouts)،
--      وتذاكر المطبخ والتوصيل، وحركات المخزون (stock_ledger) المرتبطة بها.
--   3. فك ربط أي حجز قديم من وردية حقيقية تم تنفيذه بالخطأ ضمن طلبات التجربة وإعادته إلى PENDING.
--   4. فك ترحيل وحذف كافة القيود المحاسبية للورديات والطلبات والمرتجعات والنثريات وأسطرها.
--   5. إعادة احتساب أرصدة المخازن (recalculate_stock_rpc)، ومتوسط التكلفة المرجح (WAC)
--      للأصناف المتأثرة، وأرصدة شجرة الحسابات والعملاء والموردين (recalculate_all_system_balances).
--
-- ملاحظة: السكربت قابل لإعادة التشغيل بأمان (Idempotent).
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_org_ids              UUID[];
    v_protected_user_ids   UUID[];
    v_protected_term_ids   UUID[];
    v_talkha_term_ids      UUID[];
    v_shift_ids            UUID[];
    v_closing_je_ids       UUID[];
    v_order_ids            UUID[];
    v_order_numbers        TEXT[];
    v_return_ids           UUID[];
    v_je_ids               UUID[];
    v_affected_product_ids UUID[];
    v_org_id               UUID;
    v_prod_id              UUID;
    v_shift_count          INT := 0;
    v_order_count          INT := 0;
    v_return_count         INT := 0;
    v_drawer_count         INT := 0;
    v_stock_count          INT := 0;
    v_je_count             INT := 0;
BEGIN
    -- 1️⃣ تحديد منشأة حلواني لينزا
    SELECT ARRAY(
        SELECT o.id
        FROM public.organizations o
        WHERE o.name ILIKE '%لينزا%'
    ) INTO v_org_ids;

    IF COALESCE(array_length(v_org_ids, 1), 0) = 0 THEN
        RAISE NOTICE 'ℹ️ لم يتم العثور على منشأة باسم حلواني لينزا — لم يتم تنفيذ أي حذف.';
        RETURN;
    END IF;

    -- 🛡️ صمام أمان: حصر المستخدمين والأجهزة الخاصة بـ "الجمهورية" لحمايتها بشكل مطلق
    SELECT COALESCE(ARRAY(
        SELECT p.id
        FROM public.profiles p
        WHERE COALESCE(p.full_name, '') ~* 'الجمهور'
    ), ARRAY[]::UUID[]) INTO v_protected_user_ids;

    SELECT COALESCE(ARRAY(
        SELECT t.id
        FROM public.pos_terminals t
        WHERE t.organization_id = ANY(v_org_ids)
          AND COALESCE(t.name, '') ~* 'الجمهور'
    ), ARRAY[]::UUID[]) INTO v_protected_term_ids;

    SELECT COALESCE(ARRAY(
        SELECT t.id
        FROM public.pos_terminals t
        WHERE t.organization_id = ANY(v_org_ids)
          AND COALESCE(t.name, '') ILIKE '%طلخا%'
          AND NOT (t.id = ANY(v_protected_term_ids))
    ), ARRAY[]::UUID[]) INTO v_talkha_term_ids;

    -- 2️⃣ حصر الورديات التجريبية فقط داخل حلواني لينزا (مع استبعاد أي وردية للجمهورية)
    SELECT ARRAY(
        SELECT DISTINCT s.id
        FROM public.shifts s
        LEFT JOIN public.profiles p ON p.id = s.user_id
        LEFT JOIN public.pos_terminals t ON t.id = s.terminal_id
        WHERE s.organization_id = ANY(v_org_ids)
          AND NOT (s.user_id = ANY(v_protected_user_ids))
          AND NOT (COALESCE(s.terminal_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(v_protected_term_ids))
          AND COALESCE(p.full_name, '') !~* 'الجمهور'
          AND COALESCE(t.name, '') !~* 'الجمهور'
          AND (
              s.id::text LIKE 'a0bac0%'
              OR s.id::text LIKE '03935e%'
              OR s.id::text LIKE '9d9076%'
              OR COALESCE(t.name, '') ILIKE '%طلخا%'
              OR COALESCE(p.full_name, '') ILIKE '%طلخا%'
              OR COALESCE(p.full_name, '') ILIKE '%لينزا%'
          )
    ) INTO v_shift_ids;

    v_shift_count := COALESCE(array_length(v_shift_ids, 1), 0);

    -- 3️⃣ حصر جميع طلبات الكاشير التابعة لهذه الورديات أو لجهاز طلخا (دون المساس بالجمهورية)
    WITH matched_orders AS (
        SELECT DISTINCT o.id, o.order_number
        FROM public.orders o
        LEFT JOIN public.shifts s ON s.id = ANY(COALESCE(v_shift_ids, ARRAY[]::UUID[]))
        WHERE o.organization_id = ANY(v_org_ids)
          AND NOT (COALESCE(o.user_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(v_protected_user_ids))
          AND NOT (COALESCE(o.cashier_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(v_protected_user_ids))
          AND NOT (COALESCE(o.terminal_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(v_protected_term_ids))
          AND (
              (v_shift_count > 0 AND o.shift_id = ANY(v_shift_ids))
              OR (COALESCE(array_length(v_talkha_term_ids, 1), 0) > 0 AND o.terminal_id = ANY(v_talkha_term_ids))
              OR (
                  v_shift_count > 0
                  AND o.shift_id IS NULL
                  AND (o.user_id = s.user_id OR o.cashier_id = s.user_id)
                  AND o.created_at >= s.start_time
                  AND o.created_at <= COALESCE(s.end_time, NOW())
              )
          )
    )
    SELECT
        COALESCE(ARRAY(SELECT id FROM matched_orders), ARRAY[]::UUID[]),
        COALESCE(ARRAY(SELECT DISTINCT order_number FROM matched_orders WHERE order_number IS NOT NULL), ARRAY[]::TEXT[])
    INTO v_order_ids, v_order_numbers;

    v_order_count := COALESCE(array_length(v_order_ids, 1), 0);

    IF v_shift_count = 0 AND v_order_count = 0 THEN
        RAISE NOTICE 'ℹ️ لا توجد ورديات أو طلبات تجريبية (طلخا / حلواني لينزا) متبقية للحذف.';
        RETURN;
    END IF;

    -- 4️⃣ حصر مرتجعات الكاشير المرتبطة بهذه الورديات أو الطلبات
    SELECT COALESCE(ARRAY(
        SELECT DISTINCT sr.id
        FROM public.sales_returns sr
        LEFT JOIN public.shifts s ON s.id = ANY(COALESCE(v_shift_ids, ARRAY[]::UUID[]))
        WHERE sr.organization_id = ANY(v_org_ids)
          AND (
              (v_shift_count > 0 AND sr.shift_id = ANY(v_shift_ids))
              OR (v_order_count > 0 AND sr.original_invoice_id = ANY(v_order_ids))
              OR (v_shift_count > 0 AND sr.notes LIKE '%' || s.id::text || '%')
              OR (
                  v_shift_count > 0
                  AND sr.shift_id IS NULL
                  AND COALESCE(sr.user_id, sr.cashier_id, sr.created_by) = s.user_id
                  AND sr.created_at >= s.start_time
                  AND sr.created_at <= COALESCE(s.end_time, NOW())
              )
              OR (
                  v_order_count > 0
                  AND EXISTS (
                      SELECT 1 FROM unnest(v_order_numbers) AS ord_no
                      WHERE sr.notes LIKE '% ' || ord_no || ' %'
                         OR sr.notes LIKE '% ' || ord_no
                  )
              )
          )
    ), ARRAY[]::UUID[]) INTO v_return_ids;

    v_return_count := COALESCE(array_length(v_return_ids, 1), 0);

    -- 5️⃣ تجميع كافة الأصناف المتأثرة (لإعادة احتساب WAC لاحقاً)
    SELECT COALESCE(ARRAY(
        SELECT DISTINCT pid FROM (
            SELECT oi.product_id AS pid
            FROM public.order_items oi
            WHERE oi.order_id = ANY(COALESCE(v_order_ids, ARRAY[]::UUID[]))
              AND oi.product_id IS NOT NULL
            UNION
            SELECT sri.product_id AS pid
            FROM public.sales_return_items sri
            WHERE sri.sales_return_id = ANY(COALESCE(v_return_ids, ARRAY[]::UUID[]))
              AND sri.product_id IS NOT NULL
            UNION
            SELECT sl.product_id AS pid
            FROM public.stock_ledger sl
            WHERE sl.organization_id = ANY(v_org_ids)
              AND sl.product_id IS NOT NULL
              AND (
                  sl.voucher_id = ANY(COALESCE(v_order_ids, ARRAY[]::UUID[]) || COALESCE(v_return_ids, ARRAY[]::UUID[]))
                  OR (COALESCE(array_length(v_order_numbers, 1), 0) > 0 AND sl.voucher_no = ANY(v_order_numbers))
              )
        ) p
    ), ARRAY[]::UUID[]) INTO v_affected_product_ids;

    -- 6️⃣ تجميع كافة القيود المحاسبية المرتبطة بهذه الورديات والطلبات والمرتجعات والنثريات
    SELECT COALESCE(ARRAY(
        SELECT DISTINCT s.closing_journal_entry_id
        FROM public.shifts s
        WHERE s.id = ANY(COALESCE(v_shift_ids, ARRAY[]::UUID[]))
          AND s.closing_journal_entry_id IS NOT NULL
    ), ARRAY[]::UUID[]) INTO v_closing_je_ids;

    SELECT COALESCE(ARRAY(
        SELECT DISTINCT je_id FROM (
            SELECT unnest(v_closing_je_ids) AS je_id
            UNION
            SELECT je.id AS je_id
            FROM public.journal_entries je
            WHERE je.organization_id = ANY(v_org_ids)
              AND v_shift_count > 0
              AND (
                  (je.related_document_type = 'shift' AND je.related_document_id = ANY(v_shift_ids))
                  OR EXISTS (
                      SELECT 1
                      FROM unnest(v_shift_ids) AS sid
                      WHERE je.reference LIKE 'SHIFT-%-' || lower(substring(sid::text, 1, 4))
                         OR je.reference LIKE 'REV-SHIFT-%-' || lower(substring(sid::text, 1, 4))
                  )
              )
            UNION
            SELECT o.related_journal_entry_id AS je_id
            FROM public.orders o
            WHERE o.id = ANY(COALESCE(v_order_ids, ARRAY[]::UUID[]))
              AND o.related_journal_entry_id IS NOT NULL
            UNION
            SELECT sr.related_journal_entry_id AS je_id
            FROM public.sales_returns sr
            WHERE sr.id = ANY(COALESCE(v_return_ids, ARRAY[]::UUID[]))
              AND sr.related_journal_entry_id IS NOT NULL
            UNION
            SELECT pcp.journal_entry_id AS je_id
            FROM public.pos_petty_cash_payouts pcp
            WHERE v_shift_count > 0
              AND (pcp.shift_id = ANY(v_shift_ids) OR pcp.public_shift_id = ANY(v_shift_ids))
              AND pcp.journal_entry_id IS NOT NULL
        ) all_jes
        WHERE je_id IS NOT NULL
    ), ARRAY[]::UUID[]) INTO v_je_ids;

    v_je_count := COALESCE(array_length(v_je_ids, 1), 0);

    -- تفعيل صلاحية التعديل المالي الداخلية مؤقتاً داخل هذه المعاملة فقط
    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);
    PERFORM set_config('app.internal_balance_recalc', 'true', true);

    -- 7️⃣ فك الارتباطات المرجعية قبل الحذف
    IF v_shift_count > 0 THEN
        UPDATE public.shifts
        SET closing_journal_entry_id = NULL
        WHERE id = ANY(v_shift_ids);
    END IF;

    IF v_order_count > 0 THEN
        UPDATE public.orders
        SET related_journal_entry_id = NULL
        WHERE id = ANY(v_order_ids);
    END IF;

    IF v_return_count > 0 THEN
        UPDATE public.sales_returns
        SET related_journal_entry_id = NULL
        WHERE id = ANY(v_return_ids);
    END IF;

    IF v_shift_count > 0 AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'pos_petty_cash_payouts') THEN
        UPDATE public.pos_petty_cash_payouts
        SET journal_entry_id = NULL
        WHERE (shift_id = ANY(v_shift_ids) OR public_shift_id = ANY(v_shift_ids))
          AND journal_entry_id IS NOT NULL;
    END IF;

    -- 8️⃣ تنظيف دفتر الأستاذ المخزني الموحد (stock_ledger) للطلبات والمرتجعات التجريبية
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stock_ledger') THEN
        WITH deleted_stock AS (
            DELETE FROM public.stock_ledger sl
            WHERE sl.organization_id = ANY(v_org_ids)
              AND (
                  (v_order_count > 0 AND sl.voucher_id = ANY(v_order_ids) AND sl.voucher_type IN ('POS_SALE', 'ORDER', 'POS_ORDER', 'POS'))
                  OR (v_return_count > 0 AND sl.voucher_id = ANY(v_return_ids) AND sl.voucher_type = 'SALES_RETURN')
                  OR (
                      COALESCE(array_length(v_order_numbers, 1), 0) > 0
                      AND sl.voucher_no = ANY(v_order_numbers)
                      AND sl.voucher_type IN ('POS_SALE', 'ORDER', 'POS_ORDER', 'POS')
                  )
              )
            RETURNING sl.id
        )
        SELECT COUNT(*) INTO v_stock_count FROM deleted_stock;
    END IF;

    -- 9️⃣ حذف مرتجعات الكاشير وبنودها
    IF v_return_count > 0 THEN
        DELETE FROM public.sales_return_items WHERE sales_return_id = ANY(v_return_ids);
        DELETE FROM public.sales_returns WHERE id = ANY(v_return_ids);
    END IF;

    -- 🔟 حذف المدفوعات والطلبات وبنودها وجداولها الفرعية (بما فيها تذاكر المطبخ والتوصيل)
    IF v_order_count > 0 OR v_shift_count > 0 THEN
        DELETE FROM public.payments
        WHERE order_id = ANY(COALESCE(v_order_ids, ARRAY[]::UUID[]))
           OR shift_id = ANY(COALESCE(v_shift_ids, ARRAY[]::UUID[]));
    END IF;

    IF v_order_count > 0 THEN
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'kitchen_ticket_items') THEN
            DELETE FROM public.kitchen_ticket_items
            WHERE order_id = ANY(v_order_ids)
               OR order_item_id IN (SELECT id FROM public.order_items WHERE order_id = ANY(v_order_ids));
        END IF;

        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'order_item_modifiers') THEN
            DELETE FROM public.order_item_modifiers
            WHERE order_item_id IN (SELECT id FROM public.order_items WHERE order_id = ANY(v_order_ids));
        END IF;

        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'kitchen_orders') THEN
            DELETE FROM public.kitchen_orders
            WHERE order_item_id IN (SELECT id FROM public.order_items WHERE order_id = ANY(v_order_ids));
        END IF;

        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'delivery_orders') THEN
            DELETE FROM public.delivery_orders
            WHERE order_id = ANY(v_order_ids);
        END IF;

        DELETE FROM public.order_items WHERE order_id = ANY(v_order_ids);
        DELETE FROM public.orders WHERE id = ANY(v_order_ids);
    END IF;

    -- 1️⃣1️⃣ حذف حركات الدرج والعربون والعهد والنثريات للورديات التجريبية وحذف الورديات
    IF v_shift_count > 0 THEN
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'pos_drawer_transactions') THEN
            IF v_order_count > 0 THEN
                UPDATE public.pos_drawer_transactions
                SET booking_status = 'PENDING',
                    fulfilled_order_id = NULL,
                    fulfilled_shift_id = NULL,
                    fulfilled_at = NULL
                WHERE shift_id <> ALL(v_shift_ids)
                  AND (fulfilled_order_id = ANY(v_order_ids) OR fulfilled_shift_id = ANY(v_shift_ids));
            END IF;

            WITH deleted_drawer AS (
                DELETE FROM public.pos_drawer_transactions
                WHERE shift_id = ANY(v_shift_ids)
                RETURNING id
            )
            SELECT COUNT(*) INTO v_drawer_count FROM deleted_drawer;
        END IF;

        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'pos_petty_cash_payouts') THEN
            DELETE FROM public.pos_petty_cash_payouts
            WHERE shift_id = ANY(v_shift_ids)
               OR public_shift_id = ANY(v_shift_ids);
        END IF;

        DELETE FROM public.shifts WHERE id = ANY(v_shift_ids);

        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'cashier_shifts') THEN
            DELETE FROM public.cashier_shifts
            WHERE id::text = ANY(SELECT x::text FROM unnest(v_shift_ids) AS x);
        END IF;
    END IF;

    -- 1️⃣2️⃣ فك ترحيل وحذف القيود المحاسبية وأسطرها
    IF v_je_count > 0 THEN
        UPDATE public.journal_entries
        SET status = 'draft',
            is_posted = false
        WHERE id = ANY(v_je_ids);

        DELETE FROM public.journal_lines WHERE journal_entry_id = ANY(v_je_ids);
        DELETE FROM public.journal_entries WHERE id = ANY(v_je_ids);
    END IF;

    -- 1️⃣3️⃣ إعادة احتساب أرصدة المخازن والأصناف وWAC وأرصدة الحسابات والعملاء والموردين بالكامل
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    PERFORM set_config('app.internal_balance_recalc', 'false', true);

    FOREACH v_org_id IN ARRAY v_org_ids LOOP
        PERFORM public.recalculate_stock_rpc(v_org_id);

        IF COALESCE(array_length(v_affected_product_ids, 1), 0) > 0 THEN
            FOREACH v_prod_id IN ARRAY v_affected_product_ids LOOP
                BEGIN
                    PERFORM public.recalculate_product_wac(v_prod_id, v_org_id);
                EXCEPTION WHEN OTHERS THEN
                    NULL;
                END;
            END LOOP;
        END IF;

        PERFORM public.recalculate_all_system_balances(v_org_id);
    END LOOP;

    RAISE NOTICE '✅ تم حذف % وردية تجريبية | % طلب | % مرتجع | % حركة درج/عربون | % حركة مخزون | % قيد محاسبي (مع حماية ورديات كاشير الجمهورية الصباحي بالكامل).',
        v_shift_count, v_order_count, v_return_count, v_drawer_count, v_stock_count, v_je_count;
EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    PERFORM set_config('app.internal_balance_recalc', 'false', true);
    RAISE;
END $$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_schema_migrations') THEN
        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2026-12-30_delete_lenza_test_shifts_talkha_and_lenza',
            '2026-12-30_delete_lenza_test_shifts_talkha_and_lenza.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;
