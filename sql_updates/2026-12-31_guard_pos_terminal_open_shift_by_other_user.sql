-- ==============================================================================
-- TriPro ERP — Guard POS Terminal Against Opening Active Shift By Another User
-- File: sql_updates/2026-12-31_guard_pos_terminal_open_shift_by_other_user.sql
-- Date: 2026-12-31
-- ==============================================================================
-- الأهداف:
--   1. منع فتح أو استخدام نفس نقطة البيع (terminal_id) من قِبل مستخدم آخر إذا كانت
--      نقطة البيع مفتوحة بالفعل بوردية نشطة (end_time IS NULL) لمستخدم مختلف،
--      وإظهار رسالة واضحة باسم المستخدم ووقت الفتح بدلاً من إرجاع ورديته بصمت.
--   2. منع فتح نقطة بيع أخرى لنفس المستخدم إذا كان لديه وردية مفتوحة بالفعل
--      على نقطة بيع مختلفة، وإرشاده لإغلاقها أو استئنافها أولاً.
--   3. الحفاظ الكامل على آلية استئناف الكاشير لورديته المفتوحة على نفس نقطة البيع
--      (لا يؤثر على أي وردية مفتوحة حالياً) وعلى استدعاءات المطعم (p_terminal_id = NULL).
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.start_pos_shift(
    p_opening_balance numeric DEFAULT 0,
    p_resume_existing boolean DEFAULT true,
    p_treasury_account_id uuid DEFAULT NULL,
    p_user_id uuid DEFAULT NULL,
    p_org_id uuid DEFAULT NULL,
    p_terminal_id uuid DEFAULT NULL
)
RETURNS public.shifts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_term_shift     public.shifts;
    v_user_shift     public.shifts;
    v_new_shift      public.shifts;
    v_org_id         uuid;
    v_actual_user_id uuid;
    v_owner_name     text;
    v_term_name      text;
    v_user_term_name text;
BEGIN
    v_actual_user_id := COALESCE(p_user_id, auth.uid());

    v_org_id := public.validate_tenant_access(
        COALESCE(
            p_org_id,
            public.get_my_org(),
            (SELECT organization_id FROM public.profiles WHERE id = v_actual_user_id)
        )
    );

    IF v_org_id IS NULL AND current_setting('app.restore_mode', true) != 'on' THEN
        RAISE EXCEPTION 'فشل تحديد المنظمة. يرجى التأكد من ربط حسابك بشركة أو تحديد الشركة النشطة.';
    END IF;

    IF p_terminal_id IS NOT NULL THEN
        -- 1. فحص هل نقطة البيع المطلوبة مفتوحة حالياً بأي وردية نشطة
        SELECT s.*
        INTO v_term_shift
        FROM public.shifts s
        WHERE s.terminal_id = p_terminal_id
          AND s.end_time IS NULL
          AND s.organization_id = v_org_id
        ORDER BY s.start_time DESC
        LIMIT 1;

        IF v_term_shift.id IS NOT NULL THEN
            IF v_term_shift.user_id IS DISTINCT FROM v_actual_user_id THEN
                SELECT COALESCE(NULLIF(BTRIM(p.full_name), ''), v_term_shift.user_id::text)
                INTO v_owner_name
                FROM public.profiles p
                WHERE p.id = v_term_shift.user_id
                LIMIT 1;

                SELECT COALESCE(NULLIF(BTRIM(t.name), ''), p_terminal_id::text)
                INTO v_term_name
                FROM public.pos_terminals t
                WHERE t.id = p_terminal_id
                LIMIT 1;

                RAISE EXCEPTION 'SHIFT_TERMINAL_BUSY: نقطة البيع (%) مفتوحة حالياً بوردية نشطة للمستخدم (%) منذ (%). لا يمكن فتحها بمستخدم آخر قبل إغلاق الوردية الحالية.',
                    COALESCE(v_term_name, p_terminal_id::text),
                    COALESCE(v_owner_name, 'مستخدم آخر'),
                    to_char(v_term_shift.start_time AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');
            END IF;

            -- نفس المستخدم ونفس نقطة البيع: استئناف آمن للوردية المفتوحة
            RETURN v_term_shift;
        END IF;

        -- 2. فحص هل لدى نفس المستخدم وردية مفتوحة بالفعل على نقطة بيع أخرى
        SELECT s.*
        INTO v_user_shift
        FROM public.shifts s
        WHERE s.user_id = v_actual_user_id
          AND s.end_time IS NULL
          AND s.organization_id = v_org_id
        ORDER BY s.start_time DESC
        LIMIT 1;

        IF v_user_shift.id IS NOT NULL THEN
            IF v_user_shift.terminal_id IS NOT NULL AND v_user_shift.terminal_id IS DISTINCT FROM p_terminal_id THEN
                SELECT COALESCE(NULLIF(BTRIM(t.name), ''), v_user_shift.terminal_id::text)
                INTO v_user_term_name
                FROM public.pos_terminals t
                WHERE t.id = v_user_shift.terminal_id
                LIMIT 1;

                RAISE EXCEPTION 'SHIFT_USER_BUSY: لديك وردية مفتوحة بالفعل على نقطة البيع (%) منذ (%). يرجى إغلاقها أو استئنافها أولاً قبل فتح نقطة بيع أخرى.',
                    COALESCE(v_user_term_name, v_user_shift.terminal_id::text),
                    to_char(v_user_shift.start_time AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');
            END IF;

            IF p_resume_existing THEN
                RETURN v_user_shift;
            END IF;

            RETURN v_user_shift;
        END IF;
    ELSE
        -- وضع نقاط البيع بدون معرّف جهاز (مثل المطعم): البحث حسب المستخدم فقط
        SELECT s.*
        INTO v_user_shift
        FROM public.shifts s
        WHERE s.user_id = v_actual_user_id
          AND s.end_time IS NULL
          AND s.organization_id = v_org_id
        ORDER BY s.start_time DESC
        LIMIT 1;

        IF p_resume_existing AND v_user_shift.id IS NOT NULL THEN
            RETURN v_user_shift;
        END IF;

        IF p_resume_existing THEN
            RETURN NULL;
        END IF;

        IF v_user_shift.id IS NOT NULL THEN
            RETURN v_user_shift;
        END IF;
    END IF;

    IF p_resume_existing THEN
        RETURN NULL;
    END IF;

    -- إنشاء وردية جديدة
    INSERT INTO public.shifts (
        user_id,
        start_time,
        opening_balance,
        treasury_account_id,
        organization_id,
        status,
        terminal_id
    )
    VALUES (
        v_actual_user_id,
        now(),
        COALESCE(p_opening_balance, 0),
        p_treasury_account_id,
        v_org_id,
        'OPEN',
        p_terminal_id
    )
    RETURNING * INTO v_new_shift;

    RETURN v_new_shift;
END;
$$;

GRANT EXECUTE ON FUNCTION public.start_pos_shift(numeric, boolean, uuid, uuid, uuid, uuid) TO authenticated, service_role, anon;

-- تحديث get_active_pos_shift لعدم إرجاع وردية مستخدم آخر عند تمرير p_terminal_id
CREATE OR REPLACE FUNCTION public.get_active_pos_shift(
    p_user_id uuid DEFAULT NULL,
    p_terminal_id uuid DEFAULT NULL
)
RETURNS public.shifts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_shift  public.shifts;
    v_user   uuid;
    v_org_id uuid;
BEGIN
    v_user   := COALESCE(p_user_id, auth.uid());
    v_org_id := COALESCE(public.get_my_org(), (SELECT organization_id FROM public.profiles WHERE id = v_user));

    SELECT * INTO v_shift
    FROM public.shifts
    WHERE user_id = v_user
      AND end_time IS NULL
      AND (v_org_id IS NULL OR organization_id = v_org_id)
      AND (p_terminal_id IS NULL OR terminal_id = p_terminal_id)
    ORDER BY start_time DESC
    LIMIT 1;

    RETURN v_shift;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_active_pos_shift(uuid, uuid) TO authenticated, service_role, anon;

COMMIT;

NOTIFY pgrst, 'reload schema';
