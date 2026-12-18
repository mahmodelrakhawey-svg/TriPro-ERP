-- ==============================================================================
-- 🚀 TriPro ERP - Migration: Link Goods Receipt Notes (GRN) to Purchase Invoices
-- Date: 2026-12-18
-- Purpose:
--   1. Add grn_id column to public.purchase_invoices and purchase_invoice_id to public.goods_receipt_notes
--   2. Sync link automatically via trigger when a purchase invoice is created/updated/deleted
--   3. Update save_purchase_invoice_draft to preserve grn_id & purchase_order_id (authenticated/service_role only)
--   4. Add convert_grn_to_invoice(p_grn_id, p_org_id) RPC for server-side conversion
-- ==============================================================================

BEGIN;

-- 1. إضافة عمود grn_id في جدول فواتير المشتريات (purchase_invoices)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'purchase_invoices') THEN
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'purchase_invoices' AND column_name = 'grn_id'
        ) THEN
            ALTER TABLE public.purchase_invoices
            ADD COLUMN grn_id uuid REFERENCES public.goods_receipt_notes(id) ON DELETE SET NULL;
        END IF;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_grn_id
ON public.purchase_invoices(grn_id) WHERE grn_id IS NOT NULL;

-- 2. إضافة عمود purchase_invoice_id في جدول أذون الاستلام المخزني (goods_receipt_notes)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'goods_receipt_notes') THEN
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'goods_receipt_notes' AND column_name = 'purchase_invoice_id'
        ) THEN
            ALTER TABLE public.goods_receipt_notes
            ADD COLUMN purchase_invoice_id uuid REFERENCES public.purchase_invoices(id) ON DELETE SET NULL;
        END IF;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_goods_receipt_notes_invoice_id
ON public.goods_receipt_notes(purchase_invoice_id) WHERE purchase_invoice_id IS NOT NULL;

-- 3. دالة وتريجر مزامنة الربط بين إذن الاستلام وفاتورة المشتريات تلقائياً
CREATE OR REPLACE FUNCTION public.fn_sync_grn_purchase_invoice_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.grn_id IS NOT NULL THEN
            UPDATE public.goods_receipt_notes
            SET purchase_invoice_id = NULL,
                updated_at = now()
            WHERE id = OLD.grn_id
              AND purchase_invoice_id = OLD.id;
        END IF;
        RETURN OLD;
    END IF;

    -- إذا تغير grn_id أو تم إزالته في التحديث، نفك الارتباط القديم
    IF TG_OP = 'UPDATE' AND OLD.grn_id IS NOT NULL AND OLD.grn_id IS DISTINCT FROM NEW.grn_id THEN
        UPDATE public.goods_receipt_notes
        SET purchase_invoice_id = NULL,
            updated_at = now()
        WHERE id = OLD.grn_id
          AND purchase_invoice_id = OLD.id;
    END IF;

    -- ربط إذن الاستلام الجديد بالفاتورة
    IF NEW.grn_id IS NOT NULL THEN
        UPDATE public.goods_receipt_notes
        SET purchase_invoice_id = NEW.id,
            updated_at = now()
        WHERE id = NEW.grn_id;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_grn_purchase_invoice_link ON public.purchase_invoices;
CREATE TRIGGER trg_sync_grn_purchase_invoice_link
AFTER INSERT OR UPDATE OF grn_id OR DELETE ON public.purchase_invoices
FOR EACH ROW EXECUTE FUNCTION public.fn_sync_grn_purchase_invoice_link();

-- 4. تحديث دالة save_purchase_invoice_draft لحفظ grn_id و purchase_order_id مع باقي الحقول
CREATE OR REPLACE FUNCTION public.save_purchase_invoice_draft(
    p_invoice jsonb,
    p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_invoice_id uuid;
    v_org_id uuid;
    v_item jsonb;
    v_att jsonb;
    v_saved_invoice record;
    v_attachments jsonb;
    v_grn_id uuid;
    v_po_id uuid;
BEGIN
    v_invoice_id := NULLIF(p_invoice->>'id', '')::uuid;
    IF v_invoice_id IS NULL THEN
        v_invoice_id := gen_random_uuid();
    END IF;

    v_org_id := NULLIF(p_invoice->>'organization_id', '')::uuid;
    IF v_org_id IS NULL THEN
        v_org_id := public.get_my_org();
    END IF;

    v_attachments := COALESCE(p_invoice->'attachments', '[]'::jsonb);
    v_grn_id := NULLIF(p_invoice->>'grn_id', '')::uuid;
    v_po_id := NULLIF(p_invoice->>'purchase_order_id', '')::uuid;

    -- إذا كانت الفاتورة مرحلة مسبقاً، نلغي ترحيلها قبل إعادة الحفظ كمسودة
    IF EXISTS (SELECT 1 FROM public.purchase_invoices WHERE id = v_invoice_id AND status = 'posted') THEN
        IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'unpost_purchase_invoice' AND pronamespace = 'public'::regnamespace) THEN
            PERFORM public.unpost_purchase_invoice(v_invoice_id, v_org_id);
        END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM public.purchase_invoices WHERE id = v_invoice_id) THEN
        UPDATE public.purchase_invoices
        SET
            organization_id = v_org_id,
            invoice_number = COALESCE(p_invoice->>'invoice_number', invoice_number),
            supplier_id = (p_invoice->>'supplier_id')::uuid,
            warehouse_id = (p_invoice->>'warehouse_id')::uuid,
            invoice_date = (p_invoice->>'invoice_date')::date,
            total_amount = (p_invoice->>'total_amount')::numeric,
            tax_amount = COALESCE((p_invoice->>'tax_amount')::numeric, 0),
            subtotal = COALESCE((p_invoice->>'subtotal')::numeric, 0),
            discount_type = COALESCE(p_invoice->>'discount_type', 'fixed'),
            discount_value = COALESCE((p_invoice->>'discount_value')::numeric, 0),
            discount_amount = COALESCE((p_invoice->>'discount_amount')::numeric, 0),
            items_discount_amount = COALESCE((p_invoice->>'items_discount_amount')::numeric, 0),
            paid_amount = COALESCE((p_invoice->>'paid_amount')::numeric, 0),
            treasury_account_id = NULLIF(p_invoice->>'treasury_account_id', '')::uuid,
            notes = p_invoice->>'notes',
            status = 'draft',
            currency = COALESCE(p_invoice->>'currency', 'EGP'),
            exchange_rate = COALESCE((p_invoice->>'exchange_rate')::numeric, 1),
            attachments = v_attachments,
            grn_id = COALESCE(v_grn_id, grn_id),
            purchase_order_id = COALESCE(v_po_id, purchase_order_id),
            related_journal_entry_id = NULL
        WHERE id = v_invoice_id;
    ELSE
        INSERT INTO public.purchase_invoices (
            id,
            organization_id,
            invoice_number,
            supplier_id,
            warehouse_id,
            invoice_date,
            total_amount,
            tax_amount,
            subtotal,
            discount_type,
            discount_value,
            discount_amount,
            items_discount_amount,
            paid_amount,
            treasury_account_id,
            notes,
            status,
            currency,
            exchange_rate,
            attachments,
            grn_id,
            purchase_order_id,
            created_at
        ) VALUES (
            v_invoice_id,
            v_org_id,
            p_invoice->>'invoice_number',
            (p_invoice->>'supplier_id')::uuid,
            (p_invoice->>'warehouse_id')::uuid,
            COALESCE((p_invoice->>'invoice_date')::date, CURRENT_DATE),
            (p_invoice->>'total_amount')::numeric,
            COALESCE((p_invoice->>'tax_amount')::numeric, 0),
            COALESCE((p_invoice->>'subtotal')::numeric, 0),
            COALESCE(p_invoice->>'discount_type', 'fixed'),
            COALESCE((p_invoice->>'discount_value')::numeric, 0),
            COALESCE((p_invoice->>'discount_amount')::numeric, 0),
            COALESCE((p_invoice->>'items_discount_amount')::numeric, 0),
            COALESCE((p_invoice->>'paid_amount')::numeric, 0),
            NULLIF(p_invoice->>'treasury_account_id', '')::uuid,
            p_invoice->>'notes',
            'draft',
            COALESCE(p_invoice->>'currency', 'EGP'),
            COALESCE((p_invoice->>'exchange_rate')::numeric, 1),
            v_attachments,
            v_grn_id,
            v_po_id,
            NOW()
        );
    END IF;

    -- إعادة إدراج بنود الفاتورة مع الخصومات والضرائب التفصيلية
    DELETE FROM public.purchase_invoice_items WHERE purchase_invoice_id = v_invoice_id;

    IF p_items IS NOT NULL AND jsonb_typeof(p_items) = 'array' AND jsonb_array_length(p_items) > 0 THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
        LOOP
            INSERT INTO public.purchase_invoice_items (
                id,
                organization_id,
                purchase_invoice_id,
                product_id,
                quantity,
                unit_price,
                uom_id,
                discount,
                discount_percent,
                tax_rate,
                tax_amount,
                total,
                batch_number,
                expiry_date
            ) VALUES (
                gen_random_uuid(),
                v_org_id,
                v_invoice_id,
                (v_item->>'product_id')::uuid,
                (v_item->>'quantity')::numeric,
                (v_item->>'unit_price')::numeric,
                NULLIF(v_item->>'uom_id', '')::uuid,
                COALESCE((v_item->>'discount')::numeric, 0),
                COALESCE((v_item->>'discount_percent')::numeric, 0),
                COALESCE((v_item->>'tax_rate')::numeric, 0),
                COALESCE((v_item->>'tax_amount')::numeric, 0),
                (v_item->>'total')::numeric,
                v_item->>'batch_number',
                NULLIF(v_item->>'expiry_date', '')::date
            );
        END LOOP;
    END IF;

    -- مزامنة المرفقات في جدول purchase_invoice_attachments إن وجدت في المصفوفة
    IF jsonb_typeof(v_attachments) = 'array' AND jsonb_array_length(v_attachments) > 0 THEN
        FOR v_att IN SELECT * FROM jsonb_array_elements(v_attachments)
        LOOP
            IF NULLIF(v_att->>'file_path', '') IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM public.purchase_invoice_attachments
                WHERE purchase_invoice_id = v_invoice_id AND file_path = v_att->>'file_path'
            ) THEN
                INSERT INTO public.purchase_invoice_attachments (
                    organization_id,
                    purchase_invoice_id,
                    file_name,
                    file_path,
                    file_type,
                    file_size
                ) VALUES (
                    v_org_id,
                    v_invoice_id,
                    COALESCE(v_att->>'file_name', 'مرفق'),
                    v_att->>'file_path',
                    v_att->>'file_type',
                    NULLIF(v_att->>'file_size', '')::bigint
                );
            END IF;
        END LOOP;
    END IF;

    SELECT * INTO v_saved_invoice FROM public.purchase_invoices WHERE id = v_invoice_id;
    RETURN to_jsonb(v_saved_invoice);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.save_purchase_invoice_draft(jsonb, jsonb) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.save_purchase_invoice_draft(jsonb, jsonb) TO authenticated, service_role;

-- 5. دالة تحويل إذن الاستلام المخزني (GRN) إلى فاتورة مشتريات مسودة مباشرةً من الخادم
CREATE OR REPLACE FUNCTION public.convert_grn_to_invoice(
    p_grn_id uuid,
    p_org_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_grn record;
    v_existing_inv_id uuid;
    v_invoice_id uuid;
    v_target_org_id uuid;
    v_inv_num text;
    v_subtotal numeric := 0;
BEGIN
    SELECT * INTO v_grn FROM public.goods_receipt_notes WHERE id = p_grn_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'إذن الاستلام غير موجود';
    END IF;

    IF v_grn.status <> 'APPROVED' THEN
        RAISE EXCEPTION 'لا يمكن تحويل إذن استلام غير معتمد إلى فاتورة شراء';
    END IF;

    v_target_org_id := COALESCE(p_org_id, v_grn.organization_id, public.get_my_org());

    -- منع تكرار التحويل إذا كان الإذن مرتبطاً مسبقاً بفاتورة شراء قائمة
    SELECT id INTO v_existing_inv_id
    FROM public.purchase_invoices
    WHERE grn_id = p_grn_id
      AND organization_id = v_target_org_id
    LIMIT 1;

    IF v_existing_inv_id IS NOT NULL THEN
        RETURN v_existing_inv_id;
    END IF;

    SELECT COALESCE(SUM(COALESCE(received_quantity, 0) * COALESCE(unit_cost, 0)), 0)
    INTO v_subtotal
    FROM public.goods_receipt_items
    WHERE grn_id = p_grn_id
      AND COALESCE(received_quantity, 0) > 0;

    IF v_subtotal <= 0 AND NOT EXISTS (
        SELECT 1 FROM public.goods_receipt_items
        WHERE grn_id = p_grn_id AND COALESCE(received_quantity, 0) > 0
    ) THEN
        RAISE EXCEPTION 'لا توجد أصناف مقبولة ومستلمة في إذن الاستلام';
    END IF;

    v_inv_num := COALESCE(
        NULLIF(trim(v_grn.vendor_invoice_number), ''),
        public.get_next_document_number(v_target_org_id, 'purchase_invoice')
    );

    INSERT INTO public.purchase_invoices (
        invoice_number,
        supplier_id,
        user_id,
        invoice_date,
        total_amount,
        tax_amount,
        subtotal,
        status,
        warehouse_id,
        organization_id,
        notes,
        currency,
        exchange_rate,
        grn_id,
        purchase_order_id
    ) VALUES (
        v_inv_num,
        v_grn.vendor_id,
        auth.uid(),
        CURRENT_DATE,
        v_subtotal,
        0,
        v_subtotal,
        'draft',
        v_grn.warehouse_id,
        v_target_org_id,
        'محولة من إذن استلام مخزني رقم: ' || COALESCE(v_grn.grn_number, substring(p_grn_id::text, 1, 8)),
        'EGP',
        1,
        p_grn_id,
        v_grn.purchase_order_id
    ) RETURNING id INTO v_invoice_id;

    INSERT INTO public.purchase_invoice_items (
        purchase_invoice_id,
        product_id,
        quantity,
        unit_price,
        uom_id,
        total,
        batch_number,
        expiry_date,
        organization_id
    )
    SELECT
        v_invoice_id,
        gri.product_id,
        gri.received_quantity,
        gri.unit_cost,
        COALESCE(gri.uom_id, p.purchase_uom_id, p.base_uom_id),
        ROUND(COALESCE(gri.received_quantity, 0) * COALESCE(gri.unit_cost, 0), 2),
        gri.batch_number,
        gri.expiry_date,
        v_target_org_id
    FROM public.goods_receipt_items gri
    LEFT JOIN public.products p ON p.id = gri.product_id
    WHERE gri.grn_id = p_grn_id
      AND COALESCE(gri.received_quantity, 0) > 0;

    UPDATE public.goods_receipt_notes
    SET purchase_invoice_id = v_invoice_id,
        updated_at = now()
    WHERE id = p_grn_id;

    RETURN v_invoice_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.convert_grn_to_invoice(uuid, uuid) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.convert_grn_to_invoice(uuid, uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
