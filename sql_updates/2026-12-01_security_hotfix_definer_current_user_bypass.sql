-- ==============================================================================
-- 🚨 TriPro ERP — CRITICAL SECURITY HOTFIX: Fix SECURITY DEFINER Trigger Bypass
-- File: sql_updates/2026-12-01_security_hotfix_definer_current_user_bypass.sql
-- Date: 2026-12-01
-- ==============================================================================
-- الثغرة المكتشفة عبر اختبارات التكامل الحية على PostgreSQL:
--   في كلٍ من 2026-11-24 و 2026-11-25 تم تعريف دوال الحراسة الثلاث:
--     1. fn_guard_profile_role_tampering()
--     2. fn_guard_journal_lines_immutability()
--     3. fn_guard_journal_insert_posted()
--   بصيغة SECURITY DEFINER مع الشرط:
--     IF current_user IN ('postgres', 'service_role', 'supabase_admin')
--   وبما أن current_user داخل أي دالة SECURITY DEFINER يساوي دائماً مالك الدالة
--   ('postgres') وليس المستخدم المتصل ('authenticated')، فقد كان الشرط يتحقق دائماً
--   ويعطل الحراسة كلياً ضد طلبات المتصفح المباشرة!
--
-- الإصلاح الجذري:
--   1. في fn_guard_profile_role_tampering(): إزالة current_user والاكتفاء بـ
--      (auth.uid() IS NULL OR auth.role() = 'service_role').
--   2. في fn_guard_journal_lines_immutability() و fn_guard_journal_insert_posted():
--      تحويلهما إلى SECURITY INVOKER بحيث يعكس current_user هوية المنادي الحقيقية:
--      - متصفح مباشر (authenticated/anon) => يُمنع فوراً.
--      - دالة خادم (SECURITY DEFINER RPC مملوكة لـ postgres) => يُسمح لها.
-- ==============================================================================

BEGIN;

-- 1. تحصين حارس منع تصعيد الرتب وتعديل المنظمة في profiles
CREATE OR REPLACE FUNCTION public.fn_guard_profile_role_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_role TEXT;
    v_caller_org UUID;
    v_caller_id UUID := auth.uid();
BEGIN
    -- السماح فقط لعمليات الخادم/الترحيل الفعلية بدون جلسة مستخدم أو بمفتاح service_role
    IF v_caller_id IS NULL OR auth.role() = 'service_role' THEN
        RETURN NEW;
    END IF;

    SELECT role, organization_id INTO v_caller_role, v_caller_org
    FROM public.profiles WHERE id = v_caller_id;

    IF TG_OP = 'INSERT' THEN
        IF COALESCE(v_caller_role, '') NOT IN ('super_admin') THEN
            IF COALESCE(NEW.role, 'viewer') = 'super_admin' THEN
                RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: غير مصرح لك بتعيين رتبة super_admin.';
            END IF;
            IF COALESCE(v_caller_role, '') = 'admin' THEN
                IF NEW.organization_id IS DISTINCT FROM v_caller_org THEN
                    RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: غير مصرح لك بإضافة مستخدمين لمنشأة أخرى.';
                END IF;
            ELSE
                IF COALESCE(NEW.role, 'viewer') IN ('admin', 'super_admin') THEN
                    RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: غير مصرح لك بتعيين رتبة إدارية عند التسجيل.';
                END IF;
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    -- TG_OP = 'UPDATE'
    IF (NEW.role IS DISTINCT FROM OLD.role
        OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
        OR NEW.role_id IS DISTINCT FROM OLD.role_id
        OR NEW.is_active IS DISTINCT FROM OLD.is_active) THEN

        IF COALESCE(v_caller_role, '') = 'super_admin' THEN
            RETURN NEW;
        ELSIF COALESCE(v_caller_role, '') = 'admin'
              AND OLD.organization_id = v_caller_org
              AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
              AND COALESCE(NEW.role, 'viewer') <> 'super_admin'
              AND COALESCE(OLD.role, 'viewer') <> 'super_admin' THEN
            RETURN NEW;
        ELSE
            RAISE EXCEPTION 'TRIPRO_SECURITY_ALERT: غير مصرح لك بتعديل الرتبة أو المنظمة أو الصلاحيات الإدارية.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- 2. تحويل حارس أسطر القيود المرحلة إلى SECURITY INVOKER لمنع التجاوز من المتصفح
CREATE OR REPLACE FUNCTION public.fn_guard_journal_lines_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_je_id uuid;
    v_je_status text;
BEGIN
    IF current_setting('app.allow_financial_ledger_mutation', true) = 'true'
       OR current_user IN ('postgres', 'service_role', 'supabase_admin')
       OR auth.role() = 'service_role' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    v_je_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.journal_entry_id ELSE OLD.journal_entry_id END;

    SELECT status INTO v_je_status
    FROM public.journal_entries
    WHERE id = v_je_id;

    IF v_je_status = 'posted' THEN
        RAISE EXCEPTION 'TRIPRO_IMMUTABILITY_GUARD: لا يمكن إضافة أو تعديل أو حذف سطور قيد يومية مرحّل (%).', v_je_id;
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$;

-- 3. تحويل حارس منع إدراج قيد بحالة posted مباشرة إلى SECURITY INVOKER
CREATE OR REPLACE FUNCTION public.fn_guard_journal_insert_posted()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF current_setting('app.allow_financial_ledger_mutation', true) = 'true'
       OR current_user IN ('postgres', 'service_role', 'supabase_admin')
       OR auth.role() = 'service_role' THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' AND (NEW.status = 'posted' OR NEW.is_posted = true) THEN
        RAISE EXCEPTION 'TRIPRO_BALANCE_GUARD: لا يمكن إدراج قيد يومية بحالة مرحّل مباشرة؛ يجب إنشاؤه كمسودة أولاً ثم ترحيله بعد اكتمال الأسطر.';
    END IF;

    RETURN NEW;
END;
$$;

COMMIT;

NOTIFY pgrst, 'reload schema';
