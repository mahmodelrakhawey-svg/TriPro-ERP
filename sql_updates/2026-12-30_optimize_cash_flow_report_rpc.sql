-- ==============================================================================
-- TriPro ERP — Cash & Banks Movement Report Server-Side Pagination & Index
-- sql_updates/2026-12-30_optimize_cash_flow_report_rpc.sql
-- ==============================================================================
-- الهدف: تسريع تقرير حركة الصندوق والبنوك (CashFlowReport) عند وجود آلاف الحركات:
-- 1. فهرس تغطية على journal_lines (account_id, journal_entry_id) متضمناً (debit, credit, description)
-- 2. دالة get_cash_flow_report_page_rpc لإرجاع الرصيد الافتتاحي وإجماليات الفترة
--    وصفحة واحدة فقط من الحركات مع الرصيد التراكمي المحسوب بدقة على الخادم في طلب واحد.
-- ==============================================================================

BEGIN;

CREATE INDEX IF NOT EXISTS idx_journal_lines_acc_je_inc
    ON public.journal_lines (account_id, journal_entry_id)
    INCLUDE (debit, credit, description);

CREATE OR REPLACE FUNCTION public.get_cash_flow_report_page_rpc(
    p_org_id uuid DEFAULT NULL,
    p_account_ids uuid[] DEFAULT NULL,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT CURRENT_DATE,
    p_search text DEFAULT NULL,
    p_page integer DEFAULT 1,
    p_page_size integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_org_id uuid;
    v_opening_balance numeric(19,4) := 0;
    v_total_in numeric(19,4) := 0;
    v_total_out numeric(19,4) := 0;
    v_unfiltered_count bigint := 0;
    v_total_count bigint := 0;
    v_page integer := GREATEST(1, COALESCE(p_page, 1));
    v_page_size integer := GREATEST(1, LEAST(5000, COALESCE(p_page_size, 50)));
    v_effective_page integer := 1;
    v_offset integer := 0;
    v_search text := NULLIF(TRIM(COALESCE(p_search, '')), '');
    v_escaped_search text;
    v_rows jsonb := '[]'::jsonb;
BEGIN
    v_org_id := public.validate_tenant_access(p_org_id);

    IF p_account_ids IS NULL OR COALESCE(array_length(p_account_ids, 1), 0) = 0 THEN
        RETURN jsonb_build_object(
            'opening_balance', 0,
            'total_in', 0,
            'total_out', 0,
            'closing_balance', 0,
            'unfiltered_count', 0,
            'total_count', 0,
            'page', 1,
            'rows', '[]'::jsonb
        );
    END IF;

    IF v_search IS NOT NULL THEN
        v_escaped_search := replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_');
    END IF;

    IF p_start_date IS NOT NULL THEN
        SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::numeric(19,4)
        INTO v_opening_balance
        FROM public.journal_lines jl
        JOIN public.journal_entries je ON je.id = jl.journal_entry_id
        WHERE jl.account_id = ANY(p_account_ids)
          AND je.organization_id = v_org_id
          AND je.status = 'posted'
          AND je.transaction_date < p_start_date;
    END IF;

    WITH period_raw AS (
        SELECT
            jl.id,
            je.transaction_date::date AS entry_date,
            TO_CHAR(je.transaction_date::date, 'YYYY-MM-DD') AS entry_date_str,
            COALESCE(je.reference, '')::text AS reference,
            jl.account_id,
            COALESCE(a.name, 'حساب نقدية')::text AS account_name,
            COALESCE(NULLIF(jl.description, ''), je.description, '')::text AS description,
            COALESCE(jl.debit, 0)::numeric(19,4) AS debit,
            COALESCE(jl.credit, 0)::numeric(19,4) AS credit
        FROM public.journal_lines jl
        JOIN public.journal_entries je ON je.id = jl.journal_entry_id
        LEFT JOIN public.accounts a ON a.id = jl.account_id
        WHERE jl.account_id = ANY(p_account_ids)
          AND je.organization_id = v_org_id
          AND je.status = 'posted'
          AND (p_start_date IS NULL OR je.transaction_date >= p_start_date)
          AND (p_end_date IS NULL OR je.transaction_date <= p_end_date)
    ),
    period_summary AS (
        SELECT
            COUNT(*)::bigint AS unfiltered_count,
            COALESCE(SUM(debit), 0)::numeric(19,4) AS total_in,
            COALESCE(SUM(credit), 0)::numeric(19,4) AS total_out
        FROM period_raw
    ),
    period_with_balance AS (
        SELECT
            pr.id,
            pr.entry_date_str AS date,
            pr.reference,
            pr.account_id,
            pr.account_name,
            pr.description,
            pr.debit,
            pr.credit,
            ROW_NUMBER() OVER (
                ORDER BY pr.entry_date ASC, pr.reference COLLATE "C" ASC, pr.id::text COLLATE "C" ASC
            ) AS rn,
            (v_opening_balance + SUM(pr.debit - pr.credit) OVER (
                ORDER BY pr.entry_date ASC, pr.reference COLLATE "C" ASC, pr.id::text COLLATE "C" ASC
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            ))::numeric(19,4) AS balance
        FROM period_raw pr
    ),
    filtered AS (
        SELECT *
        FROM period_with_balance pwb
        WHERE v_escaped_search IS NULL
           OR pwb.reference ILIKE '%' || v_escaped_search || '%' ESCAPE '\'
           OR pwb.description ILIKE '%' || v_escaped_search || '%' ESCAPE '\'
           OR pwb.account_name ILIKE '%' || v_escaped_search || '%' ESCAPE '\'
           OR pwb.date ILIKE '%' || v_escaped_search || '%' ESCAPE '\'
    ),
    filtered_meta AS (
        SELECT COUNT(*)::bigint AS total_count
        FROM filtered
    ),
    paged AS (
        SELECT
            f.rn,
            f.id,
            f.date,
            f.reference,
            f.account_id,
            f.account_name,
            f.description,
            f.debit,
            f.credit,
            f.balance
        FROM filtered f
        ORDER BY f.rn ASC
        OFFSET GREATEST(
            0,
            (LEAST(v_page, GREATEST(1, CEIL((SELECT total_count FROM filtered_meta)::numeric / v_page_size)::integer)) - 1) * v_page_size
        )
        LIMIT v_page_size
    )
    SELECT
        ps.unfiltered_count,
        ps.total_in,
        ps.total_out,
        fm.total_count,
        LEAST(v_page, GREATEST(1, CEIL(fm.total_count::numeric / v_page_size)::integer)),
        COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object(
                    'id', p.id,
                    'date', p.date,
                    'reference', p.reference,
                    'account_id', p.account_id,
                    'account_name', p.account_name,
                    'description', p.description,
                    'debit', p.debit,
                    'credit', p.credit,
                    'balance', p.balance
                )
                ORDER BY p.rn ASC
            )
            FROM paged p
        ), '[]'::jsonb)
    INTO
        v_unfiltered_count,
        v_total_in,
        v_total_out,
        v_total_count,
        v_effective_page,
        v_rows
    FROM period_summary ps
    CROSS JOIN filtered_meta fm;

    RETURN jsonb_build_object(
        'opening_balance', COALESCE(v_opening_balance, 0),
        'total_in', COALESCE(v_total_in, 0),
        'total_out', COALESCE(v_total_out, 0),
        'closing_balance', COALESCE(v_opening_balance, 0) + COALESCE(v_total_in, 0) - COALESCE(v_total_out, 0),
        'unfiltered_count', COALESCE(v_unfiltered_count, 0),
        'total_count', COALESCE(v_total_count, 0),
        'page', COALESCE(v_effective_page, 1),
        'rows', COALESCE(v_rows, '[]'::jsonb)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_cash_flow_report_page_rpc(uuid, uuid[], date, date, text, integer, integer) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_cash_flow_report_page_rpc(uuid, uuid[], date, date, text, integer, integer) TO authenticated, service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_schema_migrations') THEN
        INSERT INTO public._schema_migrations (version, filename, applied_at)
        VALUES (
            '2026-12-30_optimize_cash_flow_report_rpc',
            '2026-12-30_optimize_cash_flow_report_rpc.sql',
            NOW()
        )
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
