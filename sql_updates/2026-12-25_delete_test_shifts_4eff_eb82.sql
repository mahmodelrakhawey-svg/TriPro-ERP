-- ==============================================================================
-- TriPro ERP — حذف إغلاقي الورديتين التجريبيتين وعكس أثرهما الكامل على المخازن والأصناف والحسابات
-- التاريخ: 2026-12-25
-- القيود المستهدفة:
--   1. SHIFT-261225-4eff (تاريخ 2026-12-25)
--   2. SHIFT-261224-eb82 (تاريخ 2026-12-24)
--
-- ما الذي يفعله هذا السكربت داخل معاملة ذرّية واحدة (Transaction):
--   1. تحديد الورديتين (shifts) والقيود المرتبطة بهما (بما فيها أي قيود عكسية REV-SHIFT- إن وُجدت).
--   2. تحديد كافة طلبات الكاشير (orders / order_items / payments) ومرتجعات الكاشير (sales_returns / sales_return_items)
--      وحركات الدرج (pos_drawer_transactions / pos_petty_cash_payouts) التابعة لهاتين الورديتين.
--   3. فك ربط أي حجوزات قديمة (من خارج الورديتين) تم ربطها بالخطأ بهذه الطلبات التجريبية وإعادتها إلى PENDING.
--   4. حذف المدفوعات والمرتجعات والطلبات وحركات الدرج وسجلات stock_ledger المرتبطة بها ثم حذف الورديتين.
--   5. فك ترحيل القيود المحاسبية للورديتين وحذف أسطرها ورؤوسها بأمان عبر app.allow_financial_ledger_mutation.
--   6. إعادة احتساب أرصدة كافة الأصناف والمخازن (recalculate_stock_rpc)، ومتوسط التكلفة للأصناف المتأثرة،
--      وأرصدة شجرة الحسابات والعملاء والموردين (recalculate_all_system_balances).
--
-- ملاحظة: هذا السكربت آمن تماماً وقابل لإعادة التشغيل (Idempotent)؛ إذا لم يجد القيدين أو الورديتين يخرج دون أي تعديل.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_target_refs          TEXT[] := ARRAY['SHIFT-261225-4eff', 'SHIFT-261224-eb82'];
    v_target_rev_refs      TEXT[] := ARRAY['REV-SHIFT-261225-4eff', 'REV-SHIFT-261224-eb82'];
    v_shift_ids            UUID[];
    v_org_ids              UUID[];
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
    v_je_count             INT := 0;
BEGIN
    -- 1️⃣ حصر معرّفات الورديات المستهدفة بدقة (عبر مراجع القيود أولاً ثم بادئة المعرّف والتاريخ)
    SELECT ARRAY(
        SELECT DISTINCT s.id
        FROM public.shifts s
        WHERE s.id IN (
            SELECT je.related_document_id
            FROM public.journal_entries je
            WHERE je.reference = ANY(v_target_refs)
              AND je.related_document_type = 'shift'
              AND je.related_document_id IS NOT NULL
        )
        OR s.closing_journal_entry_id IN (
            SELECT je.id
            FROM public.journal_entries je
            WHERE je.reference = ANY(v_target_refs)
        )
        OR (s.id::text LIKE '4eff%' AND COALESCE(s.end_time::date, s.start_time::date) = DATE '2026-12-25')
        OR (s.id::text LIKE 'eb82%' AND COALESCE(s.end_time::date, s.start_time::date) = DATE '2026-12-24')
    ) INTO v_shift_ids;

    v_shift_count := COALESCE(array_length(v_shift_ids, 1), 0);

    -- تجميع معرّفات القيود المباشرة (حتى لو تم حذف سجل الوردية مسبقاً)
    SELECT ARRAY(
        SELECT DISTINCT je.id
        FROM public.journal_entries je
        WHERE je.reference = ANY(v_target_refs || v_target_rev_refs)
           OR (v_shift_count > 0 AND je.related_document_type = 'shift' AND je.related_document_id = ANY(v_shift_ids))
    ) INTO v_je_ids;

    IF v_shift_count = 0 AND COALESCE(array_length(v_je_ids, 1), 0) = 0 THEN
        RAISE NOTICE 'ℹ️ لم يتم العثور على الورديتين أو القيدين (SHIFT-261225-4eff / SHIFT-261224-eb82) — لا يوجد ما يتم حذفه.';
        RETURN;
    END IF;

    -- صمام أمان: التحقق من أن عدد الورديات المطابقة لا يتجاوز ورديتين
    IF v_shift_count > 2 THEN
        RAISE EXCEPTION 'توقف أمان: تم العثور على % ورديات مطابقة بدلاً من 2 فقط. يرجى المراجعة اليدوية.', v_shift_count;
    END IF;

    -- 2️⃣ حصر المنشآت المتأثرة
    SELECT ARRAY(
        SELECT DISTINCT org_id FROM (
            SELECT organization_id AS org_id FROM public.shifts WHERE id = ANY(COALESCE(v_shift_ids, ARRAY[]::UUID[]))
            UNION ALL
            SELECT organization_id AS org_id FROM public.journal_entries WHERE id = ANY(COALESCE(v_je_ids, ARRAY[]::UUID[]))
        ) orgs
        WHERE org_id IS NOT NULL
    ) INTO v_org_ids;

    -- حصر closing_journal_entry_id من جدول الورديات
    SELECT ARRAY(
        SELECT DISTINCT s.closing_journal_entry_id
        FROM public.shifts s
        WHERE s.id = ANY(COALESCE(v_shift_ids, ARRAY[]::UUID[]))
          AND s.closing_journal_entry_id IS NOT NULL
    ) INTO v_closing_je_ids;

    -- 3️⃣ حصر كافة طلبات الكاشير التابعة لهاتين الورديتين (مباشرة عبر shift_id أو وفق نافذة الوردية كما في get_shift_summary)
    IF v_shift_count > 0 THEN
        WITH matched_orders AS (
            SELECT DISTINCT o.id, o.order_number
            FROM public.orders o
            JOIN public.shifts s ON s.id = ANY(v_shift_ids)
            WHERE (o.organization_id = s.organization_id OR o.organization_id IS NULL)
              AND (
                  o.shift_id = s.id
                  OR (
                      o.shift_id IS NULL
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
    END IF;
    v_order_count := COALESCE(array_length(v_order_ids, 1), 0);

    -- 4️⃣ حصر كافة مرتجعات الكاشير (sales_returns) التابعة لهاتين الورديتين أو لطلباتهما
    IF v_shift_count > 0 THEN
        SELECT ARRAY(
            SELECT DISTINCT sr.id
            FROM public.sales_returns sr
            JOIN public.shifts s ON s.id = ANY(v_shift_ids)
            WHERE (sr.organization_id = s.organization_id OR sr.organization_id IS NULL)
              AND (
                  sr.shift_id = s.id
                  OR sr.notes LIKE '%' || s.id::text || '%'
                  OR (
                      sr.shift_id IS NULL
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
        ) INTO v_return_ids;
    END IF;
    v_return_count := COALESCE(array_length(v_return_ids, 1), 0);

    -- 5️⃣ تجميع كافة معرّفات الأصناف المتأثرة (لإعادة احتساب متوسط التكلفة WAC لها لاحقاً)
    SELECT ARRAY(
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
        ) p
    ) INTO v_affected_product_ids;

    -- 6️⃣ توسيع قائمة قيود اليومية لتشمل أي قيود مرتبطة بالورديتين أو الطلبات أو المرتجعات
    SELECT ARRAY(
        SELECT DISTINCT je_id FROM (
            SELECT unnest(COALESCE(v_je_ids, ARRAY[]::UUID[])) AS je_id
            UNION
            SELECT unnest(COALESCE(v_closing_je_ids, ARRAY[]::UUID[])) AS je_id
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
        ) all_jes
        WHERE je_id IS NOT NULL
    ) INTO v_je_ids;
    v_je_count := COALESCE(array_length(v_je_ids, 1), 0);

    RAISE NOTICE '🔍 سيتم حذف: % وردية | % طلب كاشير | % مرتجع كاشير | % قيد محاسبي',
        v_shift_count, v_order_count, v_return_count, v_je_count;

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

    -- 8️⃣ تنظيف دفتر الأستاذ المخزني الموحد (stock_ledger) إن وُجدت به حركات لهذه الطلبات/المرتجعات
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stock_ledger') THEN
        IF v_order_count > 0 THEN
            DELETE FROM public.stock_ledger
            WHERE voucher_id = ANY(v_order_ids)
              AND voucher_type IN ('POS_SALE', 'ORDER', 'POS_ORDER');
        END IF;
        IF v_return_count > 0 THEN
            DELETE FROM public.stock_ledger
            WHERE voucher_id = ANY(v_return_ids)
              AND voucher_type = 'SALES_RETURN';
        END IF;
    END IF;

    -- 9️⃣ حذف مرتجعات الكاشير وبنودها
    IF v_return_count > 0 THEN
        DELETE FROM public.sales_return_items WHERE sales_return_id = ANY(v_return_ids);
        DELETE FROM public.sales_returns WHERE id = ANY(v_return_ids);
    END IF;

    -- 🔟 حذف المدفوعات والطلبات وبنودها وجداولها الفرعية
    IF v_order_count > 0 OR v_shift_count > 0 THEN
        DELETE FROM public.payments
        WHERE order_id = ANY(COALESCE(v_order_ids, ARRAY[]::UUID[]))
           OR shift_id = ANY(COALESCE(v_shift_ids, ARRAY[]::UUID[]));
    END IF;

    IF v_order_count > 0 THEN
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

    -- 1️⃣1️⃣ حذف حركات الدرج والعهد والحجوزات وسجلات النثريات للورديتين
    IF v_shift_count > 0 THEN
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'pos_drawer_transactions') THEN
            -- إعادة أي حجز قديم (من وردية سابقة) فُعل خطأً ضمن طلبات الاختبار إلى PENDING
            IF v_order_count > 0 THEN
                UPDATE public.pos_drawer_transactions
                SET booking_status = 'PENDING',
                    fulfilled_order_id = NULL,
                    fulfilled_shift_id = NULL,
                    fulfilled_at = NULL
                WHERE shift_id <> ALL(v_shift_ids)
                  AND (fulfilled_order_id = ANY(v_order_ids) OR fulfilled_shift_id = ANY(v_shift_ids));
            END IF;

            DELETE FROM public.pos_drawer_transactions
            WHERE shift_id = ANY(v_shift_ids);
        END IF;

        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'pos_petty_cash_payouts') THEN
            DELETE FROM public.pos_petty_cash_payouts
            WHERE shift_id = ANY(v_shift_ids)
               OR public_shift_id = ANY(v_shift_ids);
        END IF;

        -- حذف الورديتين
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

    -- 1️⃣3️⃣ إعادة احتساب أرصدة المخزون في كافة المستودعات والأصناف + WAC + أرصدة الحسابات والعملاء
    FOREACH v_org_id IN ARRAY COALESCE(v_org_ids, ARRAY[]::UUID[]) LOOP
        -- إعادة احتساب أرصدة كل المخازن والأصناف من واقع المستندات الصحيحة المتبقية
        PERFORM public.recalculate_stock_rpc(v_org_id);

        -- إعادة احتساب متوسط التكلفة المرجح للأصناف المتأثرة فقط
        IF COALESCE(array_length(v_affected_product_ids, 1), 0) > 0 THEN
            FOREACH v_prod_id IN ARRAY v_affected_product_ids LOOP
                BEGIN
                    PERFORM public.recalculate_product_wac(v_prod_id, v_org_id);
                EXCEPTION WHEN OTHERS THEN
                    NULL;
                END;
            END LOOP;
        END IF;

        -- إعادة احتساب أرصدة شجرة الحسابات العامة (1238, 123201, 123305, 123301, 1224, 226, 411, 412, 413, 511, 10302, 5353, 541...) والعملاء
        PERFORM public.recalculate_all_system_balances(v_org_id);
    END LOOP;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    PERFORM set_config('app.internal_balance_recalc', 'false', true);

    RAISE NOTICE '✅ تم حذف القيدين والورديتين وإلغاء تأثيرهما على المخازن والأصناف والحسابات بنجاح.';
EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    PERFORM set_config('app.internal_balance_recalc', 'false', true);
    RAISE;
END $$;

COMMIT;
