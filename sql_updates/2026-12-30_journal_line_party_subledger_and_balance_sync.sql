-- ==============================================================================
-- TriPro ERP — Phase 1 & 2: Subledger Party Attribution on Journal Lines + Instant Balance Sync
-- File: sql_updates/2026-12-30_journal_line_party_subledger_and_balance_sync.sql
-- Date: 2026-12-30
-- ==============================================================================
-- الأهداف:
--   1. إضافة بُعد الطرف على مستوى سطر القيد (journal_lines):
--      party_type ('supplier' | 'customer' | 'employee' | 'asset') + party_id (uuid)
--      لضمان ربط مباشر 100% بين قيود اليومية اليدوية والمركبة وكشوف الحسابات دون الاعتماد على التخمين النصي.
--   2. تحديث add_journal_entry و update_journal_entry_atomic لدعم party_type و party_id و description لكل سطر
--      ومزامنة أرصدة الموردين/العملاء المخزنة عند الترحيل.
--   3. تحديث normalize_arabic_for_matching و get_all_supplier_balances_fast و get_all_customer_balances_fast
--      لاعتماد party_id أولاً مع إبقاء المطابقة النصية المحسّنة (تشمل description السطر و ؤ/ئ) للقيود التاريخية.
-- ==============================================================================

BEGIN;

-- 1. إضافة أعمدة الطرف (الأستاذ المساعد) لجدول journal_lines بأمان
ALTER TABLE public.journal_lines
    ADD COLUMN IF NOT EXISTS party_type text,
    ADD COLUMN IF NOT EXISTS party_id uuid;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_journal_lines_party_type'
          AND conrelid = 'public.journal_lines'::regclass
    ) THEN
        ALTER TABLE public.journal_lines
            ADD CONSTRAINT chk_journal_lines_party_type
            CHECK (party_type IS NULL OR party_type IN ('supplier', 'customer', 'employee', 'asset'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_journal_lines_party
    ON public.journal_lines(organization_id, party_type, party_id)
    WHERE party_id IS NOT NULL;

-- 2. ضمان وجود safe_cast_uuid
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

-- 3. ترقية دالة تطبيع النصوص العربية (تشمل ؤ->و و ئ->ي بجانب أ/إ/آ/ا و ة/ه و ى/ي)
CREATE OR REPLACE FUNCTION public.normalize_arabic_for_matching(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT TRIM(
        regexp_replace(
            LOWER(
                translate(
                    regexp_replace(COALESCE(p_text, ''), '[\u064B-\u065F\u0670\u0640]', '', 'g'),
                    'أإآٱةىؤئ',
                    'ااااهيوي'
                )
            ),
            '\s+',
            ' ',
            'g'
        )
    );
$$;

-- 4. ترقية add_journal_entry لدعم party_type / party_id / description لكل سطر ومزامنة الأرصدة عند الترحيل
CREATE OR REPLACE FUNCTION public.add_journal_entry(
    attachments jsonb DEFAULT '[]'::jsonb,
    date date DEFAULT now(),
    description text DEFAULT NULL,
    lines jsonb DEFAULT '[]'::jsonb,
    reference text DEFAULT NULL,
    status text DEFAULT 'draft',
    p_org_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_journal_id uuid;
    v_line jsonb;
    v_attachment jsonb;
    v_org_id uuid;
    v_acc_id uuid;
    v_cc_id uuid;
    v_party_type text;
    v_party_id uuid;
    v_line_desc text;
    v_has_supplier_impact boolean := false;
    v_has_customer_impact boolean := false;
BEGIN
    -- تحديد المنظمة بأمان
    v_org_id := public.validate_tenant_access(COALESCE(p_org_id, public.get_my_org()));
    IF v_org_id IS NULL THEN
        RAISE EXCEPTION 'فشل تحديد المنظمة. يرجى التأكد من تسجيل الدخول.';
    END IF;

    -- 1. إنشاء رأس القيد
    INSERT INTO public.journal_entries (transaction_date, description, reference, status, organization_id, user_id, is_posted)
    VALUES (date, description, reference, status, v_org_id, auth.uid(), (status = 'posted'))
    RETURNING id INTO v_journal_id;

    -- 2. إدراج أسطر القيد مع بُعد الطرف وبيان السطر
    FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(lines, '[]'::jsonb)) LOOP
        v_acc_id := public.safe_cast_uuid(COALESCE(v_line->>'account_id', v_line->>'accountId'));
        v_cc_id := public.safe_cast_uuid(COALESCE(v_line->>'cost_center_id', v_line->>'costCenterId'));
        v_party_id := public.safe_cast_uuid(COALESCE(v_line->>'party_id', v_line->>'partyId'));
        v_party_type := LOWER(NULLIF(TRIM(COALESCE(v_line->>'party_type', v_line->>'partyType')), ''));
        IF v_party_id IS NULL OR v_party_type NOT IN ('supplier', 'customer', 'employee', 'asset') THEN
            v_party_type := NULL;
            IF v_party_id IS NOT NULL AND v_party_type IS NULL THEN
                v_party_id := NULL;
            END IF;
        END IF;

        v_line_desc := COALESCE(NULLIF(TRIM(COALESCE(v_line->>'description', '')), ''), description);

        INSERT INTO public.journal_lines (
            journal_entry_id, account_id, debit, credit, description, organization_id, cost_center_id, party_type, party_id
        ) VALUES (
            v_journal_id,
            v_acc_id,
            COALESCE((v_line->>'debit')::numeric, 0),
            COALESCE((v_line->>'credit')::numeric, 0),
            v_line_desc,
            v_org_id,
            v_cc_id,
            v_party_type,
            v_party_id
        );

        IF v_party_type = 'supplier' THEN
            v_has_supplier_impact := true;
        ELSIF v_party_type = 'customer' THEN
            v_has_customer_impact := true;
        END IF;
    END LOOP;

    -- 3. إدراج المرفقات (إن وجدت)
    IF attachments IS NOT NULL AND jsonb_array_length(attachments) > 0 THEN
        FOR v_attachment IN SELECT * FROM jsonb_array_elements(attachments) LOOP
            INSERT INTO public.journal_attachments (journal_entry_id, file_path, file_name, file_type, file_size, organization_id)
            VALUES (
                v_journal_id,
                v_attachment->>'file_path',
                v_attachment->>'file_name',
                v_attachment->>'file_type',
                (v_attachment->>'file_size')::numeric,
                v_org_id
            );
        END LOOP;
    END IF;

    -- 4. مزامنة أرصدة الموردين/العملاء فوراً عند الترحيل إذا تأثر حسابهم
    IF status = 'posted' THEN
        IF v_has_supplier_impact OR EXISTS (
            SELECT 1
            FROM public.journal_lines jl
            JOIN public.accounts a ON a.id = jl.account_id
            WHERE jl.journal_entry_id = v_journal_id
              AND (a.code LIKE '201%' OR a.code LIKE '221%' OR a.code LIKE '2101%' OR a.code LIKE '2201%' OR a.code = '211'
                   OR a.name ILIKE '%الموردين%' OR a.name ILIKE '%موردين%')
        ) THEN
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'recalculate_supplier_balances' AND pronamespace = 'public'::regnamespace) THEN
                    PERFORM public.recalculate_supplier_balances(v_org_id);
                END IF;
            EXCEPTION WHEN OTHERS THEN NULL;
            END;
        END IF;

        IF v_has_customer_impact OR EXISTS (
            SELECT 1
            FROM public.journal_lines jl
            JOIN public.accounts a ON a.id = jl.account_id
            WHERE jl.journal_entry_id = v_journal_id
              AND (a.code LIKE '1221%' OR a.code = '1241' OR a.name ILIKE '%العملاء%' OR a.name ILIKE '%عملاء%')
        ) THEN
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'recalculate_customer_balances' AND pronamespace = 'public'::regnamespace) THEN
                    PERFORM public.recalculate_customer_balances(v_org_id);
                END IF;
            EXCEPTION WHEN OTHERS THEN NULL;
            END;
        END IF;
    END IF;

    RETURN v_journal_id;
END;
$$;

-- 5. ترقية update_journal_entry_atomic لدعم party_type و party_id لكل سطر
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
    v_party_type text;
    v_party_id uuid;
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
        v_acc_id := public.safe_cast_uuid(COALESCE(v_line->>'account_id', v_line->>'accountId'));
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
        v_acc_id := public.safe_cast_uuid(COALESCE(v_line->>'account_id', v_line->>'accountId'));
        v_cc_id := public.safe_cast_uuid(COALESCE(v_line->>'cost_center_id', v_line->>'costCenterId'));
        v_party_id := public.safe_cast_uuid(COALESCE(v_line->>'party_id', v_line->>'partyId'));
        v_party_type := LOWER(NULLIF(TRIM(COALESCE(v_line->>'party_type', v_line->>'partyType')), ''));
        IF v_party_id IS NULL OR v_party_type NOT IN ('supplier', 'customer', 'employee', 'asset') THEN
            v_party_type := NULL;
            v_party_id := NULL;
        END IF;
        v_debit := COALESCE(NULLIF(v_line->>'debit', '')::numeric, 0);
        v_credit := COALESCE(NULLIF(v_line->>'credit', '')::numeric, 0);

        INSERT INTO public.journal_lines (
            journal_entry_id, organization_id, account_id, cost_center_id, debit, credit, description, party_type, party_id
        ) VALUES (
            p_entry_id, v_org_id, v_acc_id, v_cc_id, v_debit, v_credit,
            COALESCE(NULLIF(TRIM(COALESCE(v_line->>'description', '')), ''), p_description),
            v_party_type, v_party_id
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
        PERFORM set_config('app.internal_balance_recalc', 'true', true);
        PERFORM public.recalculate_all_system_balances(v_org_id);
        PERFORM set_config('app.internal_balance_recalc', 'false', true);
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.internal_balance_recalc', 'false', true);
    END;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    RETURN p_entry_id;
EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.internal_balance_recalc', 'false', true);
    PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.update_journal_entry_atomic(uuid, uuid, date, text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_journal_entry_atomic(uuid, uuid, date, text, text, text, jsonb) TO authenticated, service_role;

-- 6. تحديث محرك أرصدة الموردين لدعم party_id/party_type المباشر على سطر القيد + وصف السطر
CREATE OR REPLACE FUNCTION public.get_all_supplier_balances_fast(
    p_org_id uuid,
    p_search text DEFAULT NULL,
    p_limit int DEFAULT 1000,
    p_offset int DEFAULT 0
)
RETURNS TABLE (
    supplier_id uuid,
    supplier_name text,
    phone text,
    tax_number text,
    opening_balance numeric,
    total_purchases numeric,
    balance numeric,
    last_invoice text,
    total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_search text;
    v_total_rows bigint;
BEGIN
    p_org_id := public.validate_tenant_access(p_org_id);
    v_search := NULLIF(TRIM(p_search), '');

    SELECT COUNT(*) INTO v_total_rows
    FROM public.suppliers s
    WHERE (s.organization_id = p_org_id OR s.organization_id IS NULL)
      AND s.deleted_at IS NULL
      AND (
          v_search IS NULL
          OR s.name ILIKE '%' || v_search || '%'
          OR COALESCE(s.phone, '') ILIKE '%' || v_search || '%'
          OR COALESCE(s.tax_number, '') ILIKE '%' || v_search || '%'
      );

    RETURN QUERY
    WITH
    supp_list AS (
        SELECT
            s.id,
            s.name,
            COALESCE(s.phone, '') AS phone,
            COALESCE(s.tax_number, '') AS tax_number,
            COALESCE(s.opening_balance, 0)::numeric AS op_bal,
            public.normalize_arabic_for_matching(s.name) AS norm_name
        FROM public.suppliers s
        WHERE (s.organization_id = p_org_id OR s.organization_id IS NULL)
          AND s.deleted_at IS NULL
    ),
    supplier_accounts AS (
        SELECT a.id AS account_id
        FROM public.accounts a
        WHERE (a.organization_id = p_org_id OR a.organization_id IS NULL)
          AND (
              a.code LIKE '201%'
              OR a.code LIKE '221%'
              OR a.code LIKE '2101%'
              OR a.code LIKE '2201%'
              OR a.code = '211'
              OR (
                  (a.name ILIKE '%الموردين%' OR a.name ILIKE '%موردين%')
                  AND a.name NOT ILIKE '%أوراق%'
                  AND a.name NOT ILIKE '%اوراق%'
                  AND a.code NOT LIKE '202%'
                  AND a.code != '20'
              )
          )
    ),
    valid_pvs AS (
        SELECT
            pv.supplier_id,
            pv.voucher_number,
            pv.amount,
            pv.notes
        FROM public.payment_vouchers pv
        WHERE (pv.organization_id = p_org_id OR pv.organization_id IS NULL)
          AND pv.supplier_id IS NOT NULL
          AND pv.deleted_at IS NULL
          AND (pv.status IS NULL OR LOWER(pv.status) NOT IN ('rejected', 'cancelled', 'draft', 'pending_approval'))
          AND (pv.notes IS NULL OR (pv.notes NOT LIKE '[مرفوض%' AND pv.notes NOT LIKE '[معلق للاعتماد%'))
          AND COALESCE(LOWER(pv.payment_method), 'cash') != 'cheque'
          AND (pv.voucher_number IS NULL OR UPPER(pv.voucher_number) NOT LIKE 'CHQ-%')
    ),
    agg_invoices AS (
        SELECT
            pi.supplier_id,
            COALESCE(SUM(pi.total_amount), 0)::numeric AS gross_purchases,
            COALESCE(SUM(
                pi.total_amount - GREATEST(0, COALESCE(pi.paid_amount, 0) - COALESCE((
                    SELECT SUM(vp.amount)
                    FROM valid_pvs vp
                    WHERE vp.supplier_id = pi.supplier_id
                      AND pi.invoice_number IS NOT NULL
                      AND vp.notes IS NOT NULL
                      AND vp.notes LIKE '%' || pi.invoice_number || '%'
                ), 0))
            ), 0)::numeric AS total_invoiced,
            MAX(pi.invoice_date::text) AS max_inv_date
        FROM public.purchase_invoices pi
        WHERE (pi.organization_id = p_org_id OR pi.organization_id IS NULL)
          AND pi.supplier_id IS NOT NULL
          AND LOWER(pi.status) IN ('posted', 'paid')
        GROUP BY pi.supplier_id
    ),
    agg_payments AS (
        SELECT
            vp.supplier_id,
            COALESCE(SUM(vp.amount), 0)::numeric AS total_payments
        FROM valid_pvs vp
        GROUP BY vp.supplier_id
    ),
    agg_cheques AS (
        SELECT
            ch.party_id AS supplier_id,
            COALESCE(SUM(ch.amount), 0)::numeric AS total_cheques
        FROM public.cheques ch
        WHERE (ch.organization_id = p_org_id OR ch.organization_id IS NULL)
          AND ch.party_id IS NOT NULL
          AND ch.type = 'outgoing'
          AND ch.deleted_at IS NULL
          AND LOWER(COALESCE(ch.status, '')) NOT IN ('rejected', 'cancelled')
        GROUP BY ch.party_id
    ),
    agg_returns AS (
        SELECT
            pr.supplier_id,
            COALESCE(SUM(pr.total_amount), 0)::numeric AS total_returns
        FROM public.purchase_returns pr
        WHERE (pr.organization_id = p_org_id OR pr.organization_id IS NULL)
          AND pr.supplier_id IS NOT NULL
          AND LOWER(COALESCE(pr.status, '')) NOT IN ('draft', 'cancelled', 'rejected')
        GROUP BY pr.supplier_id
    ),
    agg_debit_notes AS (
        SELECT
            dn.supplier_id,
            COALESCE(SUM(dn.total_amount), 0)::numeric AS total_debit_notes
        FROM public.debit_notes dn
        WHERE (dn.organization_id = p_org_id OR dn.organization_id IS NULL)
          AND dn.supplier_id IS NOT NULL
          AND LOWER(COALESCE(dn.status, '')) = 'posted'
        GROUP BY dn.supplier_id
    ),
    agg_rebates AS (
        SELECT
            vrs.vendor_id AS supplier_id,
            COALESCE(SUM(vrs.total_claim_amount), 0)::numeric AS total_rebates
        FROM public.vendor_rebate_settlements vrs
        WHERE vrs.organization_id = p_org_id
          AND vrs.vendor_id IS NOT NULL
          AND UPPER(COALESCE(vrs.status, '')) IN ('APPROVED', 'SETTLED')
        GROUP BY vrs.vendor_id
    ),
    agg_subcontract_billings AS (
        SELECT
            sl.id AS supplier_id,
            COALESCE(SUM(sb.net_amount), 0)::numeric AS total_billings
        FROM public.subcontractor_billings sb
        JOIN public.subcontractor_contracts sc ON sc.id = sb.contract_id
        JOIN public.subcontractors sub ON sub.id = sc.subcontractor_id
        JOIN supp_list sl ON (
            sub.supplier_id = sl.id
            OR sub.id = sl.id
            OR (
                NULLIF(public.normalize_arabic_for_matching(sub.name), '') IS NOT NULL
                AND (
                    sl.norm_name = public.normalize_arabic_for_matching(sub.name)
                    OR sl.norm_name LIKE '%' || public.normalize_arabic_for_matching(sub.name) || '%'
                    OR public.normalize_arabic_for_matching(sub.name) LIKE '%' || sl.norm_name || '%'
                )
            )
        )
        WHERE sb.organization_id = p_org_id
          AND LOWER(COALESCE(sb.status, '')) NOT IN ('draft', 'cancelled')
        GROUP BY sl.id
    ),
    doc_refs_per_supplier AS (
        SELECT supplier_id, regexp_replace(regexp_replace(UPPER(TRIM(ref_val)), '^(REV-)+', ''), '^(CHQ-|PV-|PAY-|PINV-|PUR-|PI-|PRET-|PR-|DN-|JV-|SUB-BILL-|SUB-|REB-|OP-SUPP-|OP-|OB-)', '') AS clean_ref
        FROM (
            SELECT pi.supplier_id, pi.invoice_number AS ref_val FROM public.purchase_invoices pi
            WHERE (pi.organization_id = p_org_id OR pi.organization_id IS NULL) AND pi.supplier_id IS NOT NULL AND LOWER(pi.status) IN ('posted', 'paid')
            UNION ALL
            SELECT pr.supplier_id, pr.return_number FROM public.purchase_returns pr
            WHERE (pr.organization_id = p_org_id OR pr.organization_id IS NULL) AND pr.supplier_id IS NOT NULL AND LOWER(COALESCE(pr.status, '')) NOT IN ('draft', 'cancelled', 'rejected')
            UNION ALL
            SELECT pv.supplier_id, pv.voucher_number FROM public.payment_vouchers pv
            WHERE (pv.organization_id = p_org_id OR pv.organization_id IS NULL) AND pv.supplier_id IS NOT NULL AND pv.deleted_at IS NULL
            UNION ALL
            SELECT dn.supplier_id, dn.debit_note_number FROM public.debit_notes dn
            WHERE (dn.organization_id = p_org_id OR dn.organization_id IS NULL) AND dn.supplier_id IS NOT NULL AND LOWER(COALESCE(dn.status, '')) = 'posted'
            UNION ALL
            SELECT ch.party_id, ch.cheque_number FROM public.cheques ch
            WHERE (ch.organization_id = p_org_id OR ch.organization_id IS NULL) AND ch.party_id IS NOT NULL AND ch.type = 'outgoing' AND ch.deleted_at IS NULL
        ) raw_refs
        WHERE NULLIF(TRIM(ref_val), '') IS NOT NULL
    ),
    candidate_journal_entries AS (
        SELECT
            je.id AS je_id,
            je.reference,
            je.description,
            je.related_document_id,
            je.related_document_type,
            UPPER(TRIM(COALESCE(je.reference, ''))) AS upper_ref,
            regexp_replace(regexp_replace(UPPER(TRIM(COALESCE(je.reference, ''))), '^(REV-)+', ''), '^(CHQ-|PV-|PAY-|PINV-|PUR-|PI-|PRET-|PR-|DN-|JV-|SUB-BILL-|SUB-|REB-|OP-SUPP-|OP-|OB-)', '') AS clean_ref,
            (
                LOWER(COALESCE(je.related_document_type, '')) = 'opening_balance'
                OR UPPER(TRIM(COALESCE(je.reference, ''))) LIKE 'OP-SUPP-%'
                OR UPPER(TRIM(COALESCE(je.reference, ''))) LIKE 'OP-%'
                OR UPPER(TRIM(COALESCE(je.reference, ''))) LIKE 'OB-%'
                OR public.normalize_arabic_for_matching(je.description) LIKE '%رصيد افتتاحي%'
            ) AS is_opening
        FROM public.journal_entries je
        WHERE (je.organization_id = p_org_id OR je.organization_id IS NULL)
          AND LOWER(COALESCE(je.status, '')) = 'posted'
          AND LOWER(COALESCE(je.related_document_type, '')) NOT IN (
              'purchase_invoice', 'payment_voucher', 'purchase_return', 'debit_note', 'cheque',
              'subcontractor_billing', 'rebate_settlement', 'vendor_rebate', 'pos_order',
              'shift_closing', 'petty_cash', 'drawer_transaction', 'expense', 'receipt_voucher',
              'sales_invoice', 'sales_return', 'credit_note', 'payroll', 'employee_advance',
              'stock_transfer', 'stock_adjustment', 'inventory_count', 'fixed_asset',
              'depreciation', 'treasury_transfer'
          )
          AND regexp_replace(UPPER(TRIM(COALESCE(je.reference, ''))), '^(REV-)+', '') !~ '^(PINV-|PUR-|PI-|PV-|PAY-|PRET-|PR-|DN-|CHQ-|REJ-CHQ-|REJ-OUT-|SUB-BILL-|SUB-|REB-|POS-|SHIFT-|REC-|INV-|SR-|RET-|CN-|DEPR-|ASSET-|TRF-|ADJ-|SAL-|ADV-)'
    ),
    -- المسار أ: سطور مربوطة صراحةً بـ party_type='supplier' و party_id (تدعم القيود المركبة)
    direct_party_lines AS (
        SELECT
            jl.party_id AS supplier_id,
            cje.is_opening,
            (COALESCE(jl.credit, 0) - COALESCE(jl.debit, 0))::numeric AS net_amount
        FROM candidate_journal_entries cje
        JOIN public.journal_lines jl ON jl.journal_entry_id = cje.je_id
        JOIN supplier_accounts sa ON sa.account_id = jl.account_id
        JOIN supp_list sl ON sl.id = jl.party_id
        WHERE jl.party_type = 'supplier'
          AND jl.party_id IS NOT NULL
          AND NOT EXISTS (
              SELECT 1 FROM doc_refs_per_supplier dr
              WHERE dr.supplier_id = sl.id
                AND dr.clean_ref != ''
                AND dr.clean_ref = cje.clean_ref
          )
    ),
    -- المسار ب: سطور قديمة غير مربوطة بـ party_id (مطابقة بالمعرف أو أطول اسم في الوصف/السطر/المرجع)
    unlinked_lines_matched AS (
        SELECT DISTINCT ON (jl.id)
            jl.id AS jl_id,
            sl.id AS supplier_id,
            cje.is_opening,
            (COALESCE(jl.credit, 0) - COALESCE(jl.debit, 0))::numeric AS net_amount
        FROM candidate_journal_entries cje
        JOIN public.journal_lines jl ON jl.journal_entry_id = cje.je_id
        JOIN supplier_accounts sa ON sa.account_id = jl.account_id
        JOIN supp_list sl ON (
            (cje.related_document_id IS NOT NULL AND cje.related_document_id = sl.id)
            OR (cje.related_document_id IS NULL AND POSITION(LOWER(sl.id::text) IN LOWER(COALESCE(cje.reference, ''))) > 0)
            OR (
                cje.related_document_id IS NULL
                AND LENGTH(sl.norm_name) >= 2
                AND public.normalize_arabic_for_matching(
                    COALESCE(cje.description, '') || ' ' || COALESCE(jl.description, '') || ' ' || COALESCE(cje.reference, '')
                ) LIKE '%' || sl.norm_name || '%'
            )
        )
        WHERE (jl.party_id IS NULL OR jl.party_type IS DISTINCT FROM 'supplier')
          AND NOT EXISTS (
              SELECT 1 FROM doc_refs_per_supplier dr
              WHERE dr.supplier_id = sl.id
                AND dr.clean_ref != ''
                AND dr.clean_ref = cje.clean_ref
          )
        ORDER BY
            jl.id,
            CASE WHEN cje.related_document_id = sl.id THEN 0 ELSE 1 END,
            LENGTH(sl.norm_name) DESC
    ),
    all_matched_journal_lines AS (
        SELECT supplier_id, is_opening, net_amount FROM direct_party_lines
        UNION ALL
        SELECT supplier_id, is_opening, net_amount FROM unlinked_lines_matched
    ),
    journal_agg AS (
        SELECT
            m.supplier_id,
            BOOL_OR(m.is_opening) AS has_gl_opening,
            COALESCE(SUM(CASE WHEN m.is_opening THEN m.net_amount ELSE 0 END), 0)::numeric AS gl_opening_net,
            COALESCE(SUM(CASE WHEN NOT m.is_opening THEN m.net_amount ELSE 0 END), 0)::numeric AS manual_net
        FROM all_matched_journal_lines m
        GROUP BY m.supplier_id
    )
    SELECT
        sl.id AS supplier_id,
        sl.name::text AS supplier_name,
        sl.phone::text AS phone,
        sl.tax_number::text AS tax_number,
        sl.op_bal AS opening_balance,
        (COALESCE(inv.gross_purchases, 0) + COALESCE(sb.total_billings, 0))::numeric AS total_purchases,
        ROUND(
            (CASE WHEN COALESCE(ja.has_gl_opening, false) THEN ja.gl_opening_net ELSE sl.op_bal END)
            + COALESCE(inv.total_invoiced, 0)
            + COALESCE(sb.total_billings, 0)
            + COALESCE(ja.manual_net, 0)
            - (
                COALESCE(pay.total_payments, 0)
                + COALESCE(chq.total_cheques, 0)
                + COALESCE(ret.total_returns, 0)
                + COALESCE(dn.total_debit_notes, 0)
                + COALESCE(reb.total_rebates, 0)
            )
        , 2)::numeric AS balance,
        inv.max_inv_date AS last_invoice,
        v_total_rows AS total_count
    FROM supp_list sl
    LEFT JOIN agg_invoices inv ON inv.supplier_id = sl.id
    LEFT JOIN agg_payments pay ON pay.supplier_id = sl.id
    LEFT JOIN agg_cheques chq ON chq.supplier_id = sl.id
    LEFT JOIN agg_returns ret ON ret.supplier_id = sl.id
    LEFT JOIN agg_debit_notes dn ON dn.supplier_id = sl.id
    LEFT JOIN agg_rebates reb ON reb.supplier_id = sl.id
    LEFT JOIN agg_subcontract_billings sb ON sb.supplier_id = sl.id
    LEFT JOIN journal_agg ja ON ja.supplier_id = sl.id
    WHERE (
        v_search IS NULL
        OR sl.name ILIKE '%' || v_search || '%'
        OR sl.phone ILIKE '%' || v_search || '%'
        OR sl.tax_number ILIKE '%' || v_search || '%'
    )
    ORDER BY sl.name ASC
    LIMIT p_limit
    OFFSET p_offset;
END;
$$;

-- 7. تحديث محرك أرصدة العملاء لدعم party_type='customer' و party_id على سطر القيد
DROP FUNCTION IF EXISTS public.get_all_customer_balances_fast(uuid, text, int, int) CASCADE;

CREATE OR REPLACE FUNCTION public.get_all_customer_balances_fast(
    p_org_id uuid,
    p_search text DEFAULT NULL,
    p_limit int DEFAULT 1000,
    p_offset int DEFAULT 0
)
RETURNS TABLE (
    customer_id uuid,
    customer_name text,
    phone text,
    tax_number text,
    opening_balance numeric,
    total_sales numeric,
    balance numeric,
    last_invoice text,
    total_count bigint,
    pricing_tier text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_search text;
    v_total_rows bigint;
BEGIN
    p_org_id := public.validate_tenant_access(p_org_id);
    v_search := NULLIF(TRIM(p_search), '');

    SELECT COUNT(*) INTO v_total_rows
    FROM public.customers c
    WHERE c.organization_id = p_org_id
      AND c.deleted_at IS NULL
      AND (
          v_search IS NULL
          OR c.name ILIKE '%' || v_search || '%'
          OR c.phone ILIKE '%' || v_search || '%'
          OR c.tax_number ILIKE '%' || v_search || '%'
      );

    RETURN QUERY
    WITH
    customer_accounts AS (
        SELECT a.id AS account_id
        FROM public.accounts a
        WHERE (a.organization_id = p_org_id OR a.organization_id IS NULL)
          AND (
              a.code = '1221'
              OR a.code LIKE '1221%'
              OR (
                  (a.name ILIKE '%العملاء%' OR a.name ILIKE '%عملاء%')
                  AND a.name NOT ILIKE '%أوراق%'
                  AND a.name NOT ILIKE '%اوراق%'
                  AND a.code NOT LIKE '1222%'
                  AND a.code != '122'
              )
          )
    ),
    entry_to_customer AS (
        SELECT i.related_journal_entry_id AS je_id, i.customer_id
        FROM public.invoices i
        WHERE i.organization_id = p_org_id AND i.related_journal_entry_id IS NOT NULL AND i.customer_id IS NOT NULL
        UNION ALL
        SELECT ppb.related_journal_entry_id AS je_id, p.customer_id
        FROM public.project_progress_billings ppb
        JOIN public.projects p ON p.id = ppb.project_id
        WHERE ppb.organization_id = p_org_id AND ppb.related_journal_entry_id IS NOT NULL AND p.customer_id IS NOT NULL
        UNION ALL
        SELECT rv.related_journal_entry_id AS je_id, rv.customer_id
        FROM public.receipt_vouchers rv
        WHERE rv.organization_id = p_org_id AND rv.related_journal_entry_id IS NOT NULL AND rv.customer_id IS NOT NULL
        UNION ALL
        SELECT ch.related_journal_entry_id AS je_id, ch.party_id AS customer_id
        FROM public.cheques ch
        WHERE ch.organization_id = p_org_id AND ch.related_journal_entry_id IS NOT NULL AND ch.party_id IS NOT NULL
        UNION ALL
        SELECT ch.related_journal_entry_id AS je_id, c.id AS customer_id
        FROM public.cheques ch
        JOIN public.customers c
          ON c.organization_id = p_org_id
         AND (
             ch.party_name ILIKE '%' || TRIM(c.name) || '%'
             OR TRIM(c.name) ILIKE '%' || TRIM(ch.party_name) || '%'
         )
        WHERE ch.organization_id = p_org_id AND ch.related_journal_entry_id IS NOT NULL AND (ch.party_id IS NULL OR ch.party_id != c.id)
        UNION ALL
        SELECT cn.related_journal_entry_id AS je_id, cn.customer_id
        FROM public.credit_notes cn
        WHERE cn.organization_id = p_org_id AND cn.related_journal_entry_id IS NOT NULL AND cn.customer_id IS NOT NULL
        UNION ALL
        SELECT sr.related_journal_entry_id AS je_id, sr.customer_id
        FROM public.sales_returns sr
        WHERE sr.organization_id = p_org_id AND sr.related_journal_entry_id IS NOT NULL AND sr.customer_id IS NOT NULL
        UNION ALL
        SELECT o.related_journal_entry_id AS je_id, o.customer_id
        FROM public.orders o
        WHERE o.organization_id = p_org_id AND o.related_journal_entry_id IS NOT NULL AND o.customer_id IS NOT NULL
    ),
    manual_entries AS (
        SELECT je.id AS je_id, c.id AS customer_id
        FROM public.customers c
        JOIN public.journal_entries je
          ON (je.organization_id = p_org_id OR je.organization_id IS NULL)
         AND (je.status IS NULL OR je.status NOT IN ('cancelled', 'rejected'))
         AND (
             public.normalize_arabic_for_matching(je.description) LIKE '%' || public.normalize_arabic_for_matching(c.name) || '%'
             OR je.reference ILIKE '%' || TRIM(c.name) || '%'
             OR je.reference ILIKE '%OP-CUST-' || c.id::text || '%'
             OR je.reference ILIKE '%OB-' || c.id::text || '%'
         )
        WHERE c.organization_id = p_org_id
          AND c.deleted_at IS NULL
          AND c.name IS NOT NULL
          AND LENGTH(TRIM(c.name)) > 1
    ),
    all_customer_entries AS (
        SELECT DISTINCT combined.je_id, combined.customer_id FROM (
            SELECT etc.je_id, etc.customer_id FROM entry_to_customer etc
            UNION ALL
            SELECT me.je_id, me.customer_id FROM manual_entries me
        ) combined
    ),
    direct_party_customer_lines AS (
        SELECT
            jl.id AS jl_id,
            jl.journal_entry_id AS je_id,
            jl.party_id AS customer_id,
            (COALESCE(jl.debit, 0) - COALESCE(jl.credit, 0)) AS net_amount
        FROM public.journal_lines jl
        JOIN public.journal_entries je ON je.id = jl.journal_entry_id
        JOIN customer_accounts ca ON ca.account_id = jl.account_id
        WHERE jl.party_type = 'customer'
          AND jl.party_id IS NOT NULL
          AND (je.organization_id = p_org_id OR je.organization_id IS NULL)
          AND (je.status IS NULL OR je.status NOT IN ('cancelled', 'rejected'))
    ),
    legacy_customer_lines AS (
        SELECT
            jl.id AS jl_id,
            jl.journal_entry_id AS je_id,
            ace.customer_id,
            (COALESCE(jl.debit, 0) - COALESCE(jl.credit, 0)) AS net_amount
        FROM all_customer_entries ace
        JOIN public.journal_lines jl
          ON jl.journal_entry_id = ace.je_id
         AND jl.account_id IN (SELECT ca.account_id FROM customer_accounts ca)
        JOIN public.journal_entries je
          ON je.id = ace.je_id
         AND (je.status IS NULL OR je.status NOT IN ('cancelled', 'rejected'))
        WHERE jl.party_id IS NULL OR jl.party_type IS DISTINCT FROM 'customer'
    ),
    combined_customer_lines AS (
        SELECT jl_id, je_id, customer_id, net_amount FROM direct_party_customer_lines
        UNION ALL
        SELECT jl_id, je_id, customer_id, net_amount FROM legacy_customer_lines
    ),
    ledger_balances AS (
        SELECT
            ccl.customer_id,
            COALESCE(SUM(ccl.net_amount), 0) AS net_balance
        FROM combined_customer_lines ccl
        GROUP BY ccl.customer_id
    ),
    opening_check AS (
        SELECT
            ccl.customer_id,
            COUNT(*) FILTER (
                WHERE je.description ILIKE '%رصيد افتتاحي%'
                   OR je.reference ILIKE 'OP-%'
                   OR je.reference ILIKE 'OB-%'
                   OR je.related_document_type = 'opening_balance'
            ) AS op_count
        FROM combined_customer_lines ccl
        JOIN public.journal_entries je ON je.id = ccl.je_id
        GROUP BY ccl.customer_id
    ),
    unposted_orders AS (
        SELECT o.customer_id, COALESCE(SUM(o.grand_total), 0) AS unposted_total
        FROM public.orders o
        WHERE o.organization_id = p_org_id
          AND o.related_journal_entry_id IS NULL
          AND o.status != 'CANCELLED'
          AND o.customer_id IS NOT NULL
        GROUP BY o.customer_id
    ),
    agg_invoices AS (
        SELECT
            si.customer_id,
            COALESCE(SUM(si.total_amount), 0) AS gross_sales,
            MAX(si.invoice_date::text) AS max_inv_date
        FROM public.invoices si
        WHERE si.organization_id = p_org_id
          AND si.customer_id IS NOT NULL
          AND si.status NOT IN ('draft', 'cancelled')
        GROUP BY si.customer_id
    )
    SELECT
        c.id AS customer_id,
        c.name::text AS customer_name,
        COALESCE(c.phone, '')::text AS phone,
        COALESCE(c.tax_number, '')::text AS tax_number,
        COALESCE(c.opening_balance, 0)::numeric AS opening_balance,
        COALESCE(inv.gross_sales, 0)::numeric AS total_sales,
        ROUND(
            COALESCE(lb.net_balance, 0) +
            CASE WHEN COALESCE(oc.op_count, 0) > 0 THEN 0 ELSE COALESCE(c.opening_balance, 0) END +
            COALESCE(uo.unposted_total, 0)
        , 2)::numeric AS balance,
        inv.max_inv_date AS last_invoice,
        v_total_rows AS total_count,
        COALESCE(c.pricing_tier, 'retail')::text AS pricing_tier
    FROM public.customers c
    LEFT JOIN ledger_balances lb ON lb.customer_id = c.id
    LEFT JOIN opening_check oc ON oc.customer_id = c.id
    LEFT JOIN unposted_orders uo ON uo.customer_id = c.id
    LEFT JOIN agg_invoices inv ON inv.customer_id = c.id
    WHERE c.organization_id = p_org_id
      AND c.deleted_at IS NULL
      AND (
          v_search IS NULL
          OR c.name ILIKE '%' || v_search || '%'
          OR c.phone ILIKE '%' || v_search || '%'
          OR c.tax_number ILIKE '%' || v_search || '%'
      )
    ORDER BY c.name ASC
    LIMIT p_limit
    OFFSET p_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.get_all_supplier_balances_fast(uuid, text, int, int) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_all_supplier_balances_fast(uuid, text, int, int) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_all_customer_balances_fast(uuid, text, int, int) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_all_customer_balances_fast(uuid, text, int, int) TO authenticated, service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_schema_migrations') THEN
        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2026-12-30_journal_line_party_subledger_and_balance_sync',
            '2026-12-30_journal_line_party_subledger_and_balance_sync.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
