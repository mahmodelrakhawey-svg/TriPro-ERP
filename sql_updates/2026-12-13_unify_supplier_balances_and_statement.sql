-- ==============================================================================
-- TriPro ERP — توحيد محرك أرصدة الموردين وكشف الحساب (حلواني لينزا + قاعدة الإنتاج)
-- File: sql_updates/2026-12-13_unify_supplier_balances_and_statement.sql
-- Date: 2026-12-13
-- ==============================================================================
-- الأهداف:
--   1. توحيد المعادلة المحاسبية بين:
--      (get_all_supplier_balances_fast) و (get_supplier_balance) وكشف حساب المورد.
--   2. معالجة الأرصدة الافتتاحية السالبة والموجبة دون إسقاط أو ازدواجية.
--   3. تطبيع الحروف العربية (ى/ي، أ/إ/آ/ا، ة/ه) في القيود اليدوية مع منع الالتقاط الخاطئ
--      بإسناد القيد غير المربوط لأطول اسم مورد مطابق فقط، واستبعاد مستندات الأستاذ المساعد
--      ومعكوساتها (REV-PINV-, REV-PV-, POS-, SHIFT-, ...).
--   4. احتساب حسميات البوانص المعتمدة (vendor_rebate_settlements) ومستخلصات المقاولين
--      وفصل الشيكات عن سندات الصرف النقدية/البنكية لمنع أي تكرار.
-- ==============================================================================

BEGIN;

-- 1. دالة تطبيع النصوص العربية للمطابقة الدقيقة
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
                    'أإآٱةى',
                    'ااااهي'
                )
            ),
            '\s+',
            ' ',
            'g'
        )
    );
$$;

-- 2. إسقاط جميع التوقيعات القديمة لمنع تعارض Overloading في PostgREST
DROP FUNCTION IF EXISTS public.get_all_supplier_balances_fast(uuid) CASCADE;
DROP FUNCTION IF EXISTS public.get_all_supplier_balances_fast(uuid, text, int, int) CASCADE;
DROP FUNCTION IF EXISTS public.get_supplier_balance(uuid, uuid) CASCADE;

-- 3. الدالة الموحدة لأرصدة جميع الموردين (تدعم الاستدعاء بـ 1 معامل أو 4 معاملات)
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
            public.normalize_arabic_for_matching(COALESCE(je.description, '') || ' ' || COALESCE(je.reference, '')) AS norm_haystack,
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
    matched_je_to_supplier AS (
        SELECT DISTINCT ON (cje.je_id)
            cje.je_id,
            sl.id AS supplier_id,
            cje.is_opening
        FROM candidate_journal_entries cje
        JOIN supp_list sl ON (
            (cje.related_document_id IS NOT NULL AND cje.related_document_id = sl.id)
            OR (cje.related_document_id IS NULL AND POSITION(LOWER(sl.id::text) IN LOWER(COALESCE(cje.reference, ''))) > 0)
            OR (
                cje.related_document_id IS NULL
                AND LENGTH(sl.norm_name) >= 2
                AND cje.norm_haystack LIKE '%' || sl.norm_name || '%'
            )
        )
        WHERE NOT EXISTS (
            SELECT 1 FROM doc_refs_per_supplier dr
            WHERE dr.supplier_id = sl.id
              AND dr.clean_ref != ''
              AND dr.clean_ref = cje.clean_ref
        )
        ORDER BY
            cje.je_id,
            CASE WHEN cje.related_document_id = sl.id THEN 0 ELSE 1 END,
            LENGTH(sl.norm_name) DESC
    ),
    journal_agg AS (
        SELECT
            m.supplier_id,
            BOOL_OR(m.is_opening) AS has_gl_opening,
            COALESCE(SUM(CASE WHEN m.is_opening THEN (COALESCE(jl.credit, 0) - COALESCE(jl.debit, 0)) ELSE 0 END), 0)::numeric AS gl_opening_net,
            COALESCE(SUM(CASE WHEN NOT m.is_opening THEN (COALESCE(jl.credit, 0) - COALESCE(jl.debit, 0)) ELSE 0 END), 0)::numeric AS manual_net
        FROM matched_je_to_supplier m
        JOIN public.journal_lines jl ON jl.journal_entry_id = m.je_id
        JOIN supplier_accounts sa ON sa.account_id = jl.account_id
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

-- 4. دالة رصيد المورد الفردي تستند إلى نفس المحرك الموحد بلا أي ازدواجية
CREATE OR REPLACE FUNCTION public.get_supplier_balance(
    p_supplier_id uuid,
    p_org_id uuid DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_org_id uuid;
    v_balance numeric := 0;
BEGIN
    v_org_id := p_org_id;
    IF v_org_id IS NULL THEN
        SELECT organization_id INTO v_org_id
        FROM public.suppliers
        WHERE id = p_supplier_id
        LIMIT 1;
    END IF;
    v_org_id := public.validate_tenant_access(v_org_id);

    SELECT COALESCE(f.balance, 0)
    INTO v_balance
    FROM public.get_all_supplier_balances_fast(v_org_id, NULL, 10000, 0) f
    WHERE f.supplier_id = p_supplier_id
    LIMIT 1;

    RETURN COALESCE(v_balance, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.get_all_supplier_balances_fast(uuid, text, int, int) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_all_supplier_balances_fast(uuid, text, int, int) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_supplier_balance(uuid, uuid) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_supplier_balance(uuid, uuid) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
