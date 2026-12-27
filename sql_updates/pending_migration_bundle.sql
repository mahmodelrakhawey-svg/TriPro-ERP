-- ==============================================================================
-- 🛡️ TriPro ERP — Consolidated Pending Migrations Bundle
-- تاريخ التوليد: 2026-12-27T19:29:58.504Z
-- عدد الملفات المعلقة المجمعة: 1
-- ==============================================================================

-- ==============================================================================
-- TriPro ERP — Migration Version Tracking Table
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public._schema_migrations (
    version text PRIMARY KEY,
    filename text NOT NULL,
    checksum text,
    applied_at timestamptz DEFAULT now()
);

-- تأمين الصلاحيات وتفعيل درع RLS لمنع ثغرات الوصول غير المصرح به
ALTER TABLE public._schema_migrations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public._schema_migrations FROM anon;
REVOKE ALL ON public._schema_migrations FROM public;

GRANT SELECT ON public._schema_migrations TO anon, authenticated;
GRANT ALL ON public._schema_migrations TO service_role;

DROP POLICY IF EXISTS "schema_migrations_read_policy" ON public._schema_migrations;
CREATE POLICY "schema_migrations_read_policy" ON public._schema_migrations
    FOR SELECT TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS "schema_migrations_write_policy" ON public._schema_migrations;
CREATE POLICY "schema_migrations_write_policy" ON public._schema_migrations
    FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);


-- ------------------------------------------------------------------------------
-- [1/1] الملف: 2026-12-27_branch_factory_requisitions.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- 🚀 TriPro ERP — Migration: Branch-to-Factory Internal Requisitions Workflow
-- Date: 2026-12-27
-- Purpose:
--   1. Create branch_requisitions & branch_requisition_items tables (isolated, no stock impact)
--   2. Enable strict tenant-isolated RLS (organization_id = public.get_my_org())
--   3. Auto-mark linked branch requisitions as 'received' when in-transit transfer is received
-- ==============================================================================

BEGIN;

-- 1. جدول طلبيات الفروع للمصنع (رأس الطلبية)
CREATE TABLE IF NOT EXISTS public.branch_requisitions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    requisition_number text NOT NULL,
    requisition_date date NOT NULL DEFAULT CURRENT_DATE,
    needed_by_date date,
    branch_warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
    factory_warehouse_id uuid REFERENCES public.warehouses(id),
    status text NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'submitted', 'in_production', 'ready_to_ship', 'dispatched', 'received', 'cancelled')),
    priority text NOT NULL DEFAULT 'normal'
        CHECK (priority IN ('normal', 'urgent')),
    requested_by uuid,
    requested_by_name text,
    production_batch_ref text,
    stock_transfer_id uuid REFERENCES public.stock_transfers(id) ON DELETE SET NULL,
    notes text,
    submitted_at timestamptz,
    production_started_at timestamptz,
    ready_at timestamptz,
    dispatched_at timestamptz,
    received_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, requisition_number)
);

-- 2. جدول بنود طلبية الفرع للمصنع
CREATE TABLE IF NOT EXISTS public.branch_requisition_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    requisition_id uuid NOT NULL REFERENCES public.branch_requisitions(id) ON DELETE CASCADE,
    product_id uuid NOT NULL REFERENCES public.products(id),
    uom_id uuid REFERENCES public.uoms(id),
    requested_qty numeric NOT NULL CHECK (requested_qty > 0),
    produced_qty numeric NOT NULL DEFAULT 0,
    dispatched_qty numeric NOT NULL DEFAULT 0,
    notes text,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. فهارس الأداء
CREATE INDEX IF NOT EXISTS idx_branch_requisitions_org_status_date
    ON public.branch_requisitions(organization_id, status, requisition_date DESC);

CREATE INDEX IF NOT EXISTS idx_branch_requisitions_branch_wh
    ON public.branch_requisitions(branch_warehouse_id);

CREATE INDEX IF NOT EXISTS idx_branch_requisitions_transfer
    ON public.branch_requisitions(stock_transfer_id)
    WHERE stock_transfer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_branch_requisition_items_req_id
    ON public.branch_requisition_items(requisition_id);

CREATE INDEX IF NOT EXISTS idx_branch_requisition_items_org_prod
    ON public.branch_requisition_items(organization_id, product_id);

-- 4. تريجر تحديث updated_at تلقائياً
CREATE OR REPLACE FUNCTION public.fn_touch_branch_requisitions_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_touch_branch_requisitions_updated_at ON public.branch_requisitions;
CREATE TRIGGER trg_touch_branch_requisitions_updated_at
    BEFORE UPDATE ON public.branch_requisitions
    FOR EACH ROW EXECUTE FUNCTION public.fn_touch_branch_requisitions_updated_at();

-- 5. تريجر إغلاق طلبية الفرع تلقائياً عند تأكيد استلام شحنة التحويل المرتبطة
CREATE OR REPLACE FUNCTION public.fn_sync_branch_req_on_transfer_receive()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.in_transit_status IN ('received_full', 'partially_received')
       AND (OLD.in_transit_status IS DISTINCT FROM NEW.in_transit_status) THEN
        UPDATE public.branch_requisitions
        SET status = 'received',
            received_at = COALESCE(NEW.received_at, now()),
            updated_at = now()
        WHERE stock_transfer_id = NEW.id
          AND status IN ('ready_to_ship', 'dispatched');
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_branch_req_on_transfer_receive ON public.stock_transfers;
CREATE TRIGGER trg_sync_branch_req_on_transfer_receive
    AFTER UPDATE OF in_transit_status ON public.stock_transfers
    FOR EACH ROW EXECUTE FUNCTION public.fn_sync_branch_req_on_transfer_receive();

-- 6. تفعيل درع أمان RLS وحصر الصلاحيات على authenticated و service_role فقط
ALTER TABLE public.branch_requisitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branch_requisition_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.branch_requisitions, public.branch_requisition_items FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.branch_requisitions, public.branch_requisition_items TO authenticated;
GRANT ALL ON public.branch_requisitions, public.branch_requisition_items TO service_role;

DROP POLICY IF EXISTS "branch_requisitions_tenant_policy" ON public.branch_requisitions;
CREATE POLICY "branch_requisitions_tenant_policy" ON public.branch_requisitions
    FOR ALL TO authenticated
    USING (organization_id = public.get_my_org())
    WITH CHECK (organization_id = public.get_my_org());

DROP POLICY IF EXISTS "branch_requisition_items_tenant_policy" ON public.branch_requisition_items;
CREATE POLICY "branch_requisition_items_tenant_policy" ON public.branch_requisition_items
    FOR ALL TO authenticated
    USING (organization_id = public.get_my_org())
    WITH CHECK (organization_id = public.get_my_org());

COMMIT;

NOTIFY pgrst, 'reload schema';

INSERT INTO public._schema_migrations (version, filename, checksum, applied_at)
VALUES ('2026-12-27_branch_factory_requisitions', '2026-12-27_branch_factory_requisitions.sql', '37ccafb7a8969b14d97e059cc012d33f35c75dca5eb089bc48390d5ca155bbf0', now())
ON CONFLICT (version) DO UPDATE SET applied_at = now(), checksum = EXCLUDED.checksum;

