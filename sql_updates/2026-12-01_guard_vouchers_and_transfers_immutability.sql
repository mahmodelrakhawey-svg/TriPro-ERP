-- ==============================================================================
-- 🛡️ TriPro ERP — Vouchers & Stock Transfers Immutability + Safe Cancel RPC
-- File: sql_updates/2026-12-01_guard_vouchers_and_transfers_immutability.sql
-- Date: 2026-12-01
-- ==============================================================================
-- يعزز هذا الترحيل نزاهة السندات المالية والتحويلات المخزنية:
--   1. تحصين دالة cancel_stock_transfer(p_transfer_id) بالتحقق من المنظمة،
--      ودعم إلغاء التحويل المعلق أو المرحّل مع إعادة احتساب المخزون بأمان.
--   2. توسيع محفز منع التراجع المباشر من posted إلى draft/cancelled ليشمل:
--      receipt_vouchers, payment_vouchers, stock_transfers.
-- ==============================================================================

BEGIN;

-- 1. تحصين دالة إلغاء التحويل المخزني
CREATE OR REPLACE FUNCTION public.cancel_stock_transfer(p_transfer_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_org_id uuid;
    v_status text;
    v_caller_role text;
    v_caller_org uuid;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'غير مصرح: يجب تسجيل الدخول لإلغاء التحويل المخزني.';
    END IF;

    SELECT role, organization_id
      INTO v_caller_role, v_caller_org
      FROM public.profiles
     WHERE id = auth.uid();

    SELECT organization_id, status
      INTO v_org_id, v_status
      FROM public.stock_transfers
     WHERE id = p_transfer_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'التحويل المخزني غير موجود (%).', p_transfer_id;
    END IF;

    IF v_caller_role IS DISTINCT FROM 'super_admin'
       AND (v_caller_org IS NULL OR v_caller_org IS DISTINCT FROM v_org_id) THEN
        RAISE EXCEPTION 'غير مصرح: لا يمكنك إلغاء تحويل تابع لمنظمة أخرى.';
    END IF;

    IF v_status = 'cancelled' THEN
        RETURN;
    END IF;

    PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);

    UPDATE public.stock_transfers
       SET status = 'cancelled'
     WHERE id = p_transfer_id
       AND organization_id = v_org_id;

    IF v_status = 'posted' THEN
        PERFORM public.recalculate_stock_rpc(v_org_id);
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_stock_transfer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_stock_transfer(uuid) TO authenticated, service_role;

-- 2. تحديث محفز حماية الحالة ليسمح لدوال الخادم (SECURITY DEFINER / service_role) ويمنع التراجع المباشر من المتصفح
CREATE OR REPLACE FUNCTION public.fn_guard_posted_status_downgrade()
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

    IF OLD.status = 'posted' AND NEW.status IN ('draft', 'cancelled') THEN
        RAISE EXCEPTION 'TRIPRO_IMMUTABILITY_GUARD: لا يمكن تغيير حالة مستند مرحّل إلى (%) مباشرة؛ يجب استخدام الدالة الرسمية في الخادم.', NEW.status;
    END IF;

    RETURN NEW;
END;
$$;

-- 3. تعميم محفز تجميد الحالة على جداول السندات والتحويلات
DO $$
DECLARE
    tbl TEXT;
    doc_tables TEXT[] := ARRAY['receipt_vouchers', 'payment_vouchers', 'stock_transfers'];
BEGIN
    FOREACH tbl IN ARRAY doc_tables LOOP
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
            EXECUTE format('DROP TRIGGER IF EXISTS trg_guard_%I_status_downgrade ON public.%I;', tbl, tbl);
            EXECUTE format('
                CREATE TRIGGER trg_guard_%I_status_downgrade
                BEFORE UPDATE ON public.%I
                FOR EACH ROW
                EXECUTE FUNCTION public.fn_guard_posted_status_downgrade();
            ', tbl, tbl);
        END IF;
    END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
