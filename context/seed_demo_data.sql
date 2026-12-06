-- بيانات تجريبية وهمية (Seed Data) لنسخة الديمو
-- هذا الملف يحتوي على كل ما تحتاجه لملء النسخة التجريبية ببيانات واقعية مصرية (UUIDs + organization_id متوافقة مع Multi-Tenant RLS)

-- 1️⃣ دالة إضافة البيانات الأساسية (العملاء، الموردين، المنتجات، المنيو، الموظفين)
CREATE OR REPLACE FUNCTION public.seed_demo_tables()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_demo_org_id UUID;
BEGIN
    -- جلب معرف المنظمة الخاصة بحساب الديمو أو أول منظمة متاحة
    SELECT p.organization_id INTO v_demo_org_id
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE LOWER(u.email) = 'demo@demo.com'
    LIMIT 1;
    IF v_demo_org_id IS NULL THEN
        SELECT id INTO v_demo_org_id FROM public.organizations LIMIT 1;
    END IF;
    IF v_demo_org_id IS NULL THEN
        RAISE EXCEPTION 'لم يتم العثور على منظمة في جدول organizations لربط بيانات الديمو بها.';
    END IF;

    -- إضافة عملاء وهميين (بيانات مصرية)
    INSERT INTO public.customers (id, organization_id, name, phone, email, tax_number, address, credit_limit, customer_type) VALUES
    ('11111111-1111-4111-8111-000000000001', v_demo_org_id, 'شركة الأفق للتجارة والتوريدات', '01012345678', 'horizon@example.com', '300123456700003', 'القاهرة، مدينة نصر', 150000, 'store'),
    ('11111111-1111-4111-8111-000000000002', v_demo_org_id, 'مؤسسة النور للمقاولات العامة', '01123456789', 'alnoor@example.com', '300987654300003', 'الجيزة، المهندسين', 300000, 'store'),
    ('11111111-1111-4111-8111-000000000003', v_demo_org_id, 'سوبر ماركت البركة', '01234567890', 'baraka@example.com', '300112233400003', 'المنصورة، شارع الجمهورية', 50000, 'store'),
    ('11111111-1111-4111-8111-000000000004', v_demo_org_id, 'عميل أونلاين - محمد محمود', '01555667788', 'mohammed.online@example.com', NULL, 'الإسكندرية، سموحة', 0, 'online'),
    ('11111111-1111-4111-8111-000000000005', v_demo_org_id, 'عميل نقدي', NULL, NULL, NULL, NULL, 0, 'store')
    ON CONFLICT (id) DO UPDATE SET organization_id = EXCLUDED.organization_id, name = EXCLUDED.name, phone = EXCLUDED.phone, address = EXCLUDED.address, credit_limit = EXCLUDED.credit_limit;

    -- إضافة موردين وهميين (بيانات مصرية)
    INSERT INTO public.suppliers (id, organization_id, name, phone, tax_number, address, contact_person) VALUES
    ('22222222-2222-4222-8222-000000000001', v_demo_org_id, 'شركة النيل للتوريدات الحديثة', '01099887766', '310123456700003', 'العاشر من رمضان - المنطقة الصناعية', 'أحمد علي'),
    ('22222222-2222-4222-8222-000000000002', v_demo_org_id, 'مصنع الدلتا للجودة', '01111223344', '310987654300003', 'السادس من أكتوبر - المنطقة الصناعية', 'محمد حسن')
    ON CONFLICT (id) DO UPDATE SET organization_id = EXCLUDED.organization_id, name = EXCLUDED.name, phone = EXCLUDED.phone, address = EXCLUDED.address;

    -- إضافة مستودعات
    INSERT INTO public.warehouses (id, organization_id, name, type) VALUES 
    ('33333333-3333-4333-8333-000000000001', v_demo_org_id, 'المخزن الرئيسي - القاهرة', 'warehouse'), 
    ('33333333-3333-4333-8333-000000000002', v_demo_org_id, 'فرع المنصورة', 'showroom') 
    ON CONFLICT (id) DO UPDATE SET organization_id = EXCLUDED.organization_id, name = EXCLUDED.name;

    -- إضافة منتجات وهمية (أسعار بالجنيه المصري - أعمدة products المعتمدة)
    INSERT INTO public.products (id, organization_id, name, sku, product_type, item_type, sales_price, purchase_price, cost, weighted_average_cost, stock, warehouse_stock, is_active) VALUES
    ('44444444-4444-4444-8444-000000000001', v_demo_org_id, 'لابتوب HP ProBook 450 G9', 'HP-PB-450', 'STOCK', 'STOCK', 32500, 27000, 27000, 27000, 25, '{"33333333-3333-4333-8333-000000000001": 15, "33333333-3333-4333-8333-000000000002": 10}', true),
    ('44444444-4444-4444-8444-000000000002', v_demo_org_id, 'طابعة ليزر Canon LBP6030', 'CN-LBP-6030', 'STOCK', 'STOCK', 7800, 6200, 6200, 6200, 15, '{"33333333-3333-4333-8333-000000000001": 10, "33333333-3333-4333-8333-000000000002": 5}', true),
    ('44444444-4444-4444-8444-000000000003', v_demo_org_id, 'حبر طابعة HP 85A أصلي', 'HP-85A', 'STOCK', 'STOCK', 1250, 900, 900, 900, 100, '{"33333333-3333-4333-8333-000000000001": 70, "33333333-3333-4333-8333-000000000002": 30}', true),
    ('44444444-4444-4444-8444-000000000004', v_demo_org_id, 'ورق تصوير A4 (كرتونة 5 رزم)', 'PPR-A4-BOX', 'STOCK', 'STOCK', 1050, 800, 800, 800, 200, '{"33333333-3333-4333-8333-000000000001": 200}', true),
    ('44444444-4444-4444-8444-000000000005', v_demo_org_id, 'شاشة Dell 24 بوصة UltraSharp', 'DELL-U2421', 'STOCK', 'STOCK', 9600, 7800, 7800, 7800, 30, '{"33333333-3333-4333-8333-000000000001": 20, "33333333-3333-4333-8333-000000000002": 10}', true),
    ('44444444-4444-4444-8444-000000000006', v_demo_org_id, 'خدمة صيانة ودعم سنوية', 'SRV-MAINT-YR', 'SERVICE', 'SERVICE', 5000, 0, 0, 0, 9999, '{}', true)
    ON CONFLICT (id) DO UPDATE SET organization_id = EXCLUDED.organization_id, name = EXCLUDED.name, sales_price = EXCLUDED.sales_price, purchase_price = EXCLUDED.purchase_price, cost = EXCLUDED.cost, product_type = EXCLUDED.product_type, item_type = EXCLUDED.item_type;

    -- إضافة طاولات للمطعم
    INSERT INTO public.restaurant_tables (id, organization_id, name, capacity, section, status) VALUES
    ('55555555-5555-4555-8555-000000000001', v_demo_org_id, 'T1', 4, 'داخلي', 'AVAILABLE'),
    ('55555555-5555-4555-8555-000000000002', v_demo_org_id, 'T2', 2, 'داخلي', 'AVAILABLE'),
    ('55555555-5555-4555-8555-000000000003', v_demo_org_id, 'T3', 6, 'داخلي', 'OCCUPIED'),
    ('55555555-5555-4555-8555-000000000004', v_demo_org_id, 'V1', 8, 'VIP', 'AVAILABLE'),
    ('55555555-5555-4555-8555-000000000005', v_demo_org_id, 'O1', 4, 'خارجي', 'RESERVED'),
    ('55555555-5555-4555-8555-000000000006', v_demo_org_id, 'O2', 4, 'خارجي', 'AVAILABLE')
    ON CONFLICT (id) DO NOTHING;

    -- إضافة فئات المنيو
    INSERT INTO public.menu_categories (id, organization_id, name, display_order) VALUES
    ('66666666-6666-4666-8666-000000000001', v_demo_org_id, 'مقبلات', 1),
    ('66666666-6666-4666-8666-000000000002', v_demo_org_id, 'أطباق رئيسية', 2),
    ('66666666-6666-4666-8666-000000000003', v_demo_org_id, 'مشروبات', 3),
    ('66666666-6666-4666-8666-000000000004', v_demo_org_id, 'حلويات', 4)
    ON CONFLICT (id) DO NOTHING;

    -- إضافة أصناف للمنيو (نوع المنتج MENU_ITEM - أسعار بالجنيه المصري)
    INSERT INTO public.products (id, organization_id, name, sku, product_type, item_type, category_id, sales_price, purchase_price, cost, stock, is_active) VALUES
    ('77777777-7777-4777-8777-000000000001', v_demo_org_id, 'سلطة سيزر', 'MENU-SAL-CZ', 'MENU_ITEM', 'SERVICE', '66666666-6666-4666-8666-000000000001', 120, 65, 65, 9999, true),
    ('77777777-7777-4777-8777-000000000002', v_demo_org_id, 'بطاطس ودجز', 'MENU-POT-WDG', 'MENU_ITEM', 'SERVICE', '66666666-6666-4666-8666-000000000001', 85, 40, 40, 9999, true),
    ('77777777-7777-4777-8777-000000000003', v_demo_org_id, 'ستيك لحم مشوي', 'MENU-STK-BF', 'MENU_ITEM', 'SERVICE', '66666666-6666-4666-8666-000000000002', 420, 220, 220, 9999, true),
    ('77777777-7777-4777-8777-000000000004', v_demo_org_id, 'دجاج مشوي مع أرز', 'MENU-GRL-CHK', 'MENU_ITEM', 'SERVICE', '66666666-6666-4666-8666-000000000002', 260, 140, 140, 9999, true),
    ('77777777-7777-4777-8777-000000000005', v_demo_org_id, 'بيبسي كانز', 'MENU-PEPSI', 'MENU_ITEM', 'SERVICE', '66666666-6666-4666-8666-000000000003', 25, 12, 12, 9999, true),
    ('77777777-7777-4777-8777-000000000006', v_demo_org_id, 'مياه معدنية', 'MENU-WATER', 'MENU_ITEM', 'SERVICE', '66666666-6666-4666-8666-000000000003', 15, 6, 6, 9999, true)
    ON CONFLICT (id) DO UPDATE SET organization_id = EXCLUDED.organization_id, name = EXCLUDED.name, category_id = EXCLUDED.category_id, sales_price = EXCLUDED.sales_price, purchase_price = EXCLUDED.purchase_price, product_type = EXCLUDED.product_type, item_type = EXCLUDED.item_type;

    -- إضافة موظفين تجريبيين (الموارد البشرية والرواتب)
    IF NOT EXISTS (SELECT 1 FROM public.employees WHERE organization_id = v_demo_org_id) THEN
        INSERT INTO public.employees (
            organization_id, name, full_name, department, position, status, basic_salary, hourly_rate, hire_date, notes
        ) VALUES
        (v_demo_org_id, 'أحمد محمد السيد', 'أحمد محمد السيد', 'المالية والمحاسبة', 'مدير حسابات', 'active', 18000, 100, CURRENT_DATE - interval '365 days', 'موظف تجريبي - ديمو'),
        (v_demo_org_id, 'سارة محمود حسن', 'سارة محمود حسن', 'المبيعات', 'مسؤول مبيعات', 'active', 12000, 65, CURRENT_DATE - interval '180 days', 'موظف تجريبي - ديمو'),
        (v_demo_org_id, 'كريم عبد الله علي', 'كريم عبد الله علي', 'المخازن', 'أمين مخزن', 'active', 9500, 50, CURRENT_DATE - interval '90 days', 'موظف تجريبي - ديمو'),
        (v_demo_org_id, 'منة الله طارق', 'منة الله طارق', 'الموارد البشرية', 'أخصائي موارد بشرية', 'active', 11000, 60, CURRENT_DATE - interval '120 days', 'موظف تجريبي - ديمو');
    END IF;
END;
$$;

-- 2️⃣ دالة إضافة العمليات الوهمية (فواتير، سندات صرف، سندات قبض)
CREATE OR REPLACE FUNCTION public.seed_demo_transactions()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_demo_org_id UUID;
    demo_customer_id UUID := '11111111-1111-4111-8111-000000000001';
    demo_supplier_id UUID := '22222222-2222-4222-8222-000000000001';
    demo_product_1_id UUID := '44444444-4444-4444-8444-000000000001';
    demo_product_2_id UUID := '44444444-4444-4444-8444-000000000002';
    demo_warehouse_id UUID := '33333333-3333-4333-8333-000000000001';
    
    demo_invoice_id UUID;
    demo_purchase_invoice_id UUID;
    demo_receipt_voucher_id UUID;
    demo_payment_voucher_id UUID;
    
    total_inventory_value NUMERIC := 0;
    cash_account_id UUID;
    customer_account_id UUID;
    supplier_account_id UUID;
    inventory_account_id UUID;
    opening_equity_account_id UUID;
    salaries_expense_account_id UUID;
    opening_entry_id UUID;
BEGIN
    SELECT p.organization_id INTO v_demo_org_id
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE LOWER(u.email) = 'demo@demo.com'
    LIMIT 1;
    IF v_demo_org_id IS NULL THEN
        SELECT id INTO v_demo_org_id FROM public.organizations LIMIT 1;
    END IF;
    IF v_demo_org_id IS NULL THEN
        RAISE EXCEPTION 'لم يتم العثور على منظمة في جدول organizations لربط معاملات الديمو بها.';
    END IF;

    -- 1. جلب الحسابات الأساسية الخاصة بالمنظمة
    SELECT id INTO cash_account_id FROM public.accounts WHERE organization_id = v_demo_org_id AND code = '1231' LIMIT 1;
    SELECT id INTO customer_account_id FROM public.accounts WHERE organization_id = v_demo_org_id AND code = '1221' LIMIT 1;
    SELECT id INTO supplier_account_id FROM public.accounts WHERE organization_id = v_demo_org_id AND code = '221' LIMIT 1;
    SELECT id INTO inventory_account_id FROM public.accounts WHERE organization_id = v_demo_org_id AND code = '1213' LIMIT 1;
    SELECT id INTO opening_equity_account_id FROM public.accounts WHERE organization_id = v_demo_org_id AND code = '3999' LIMIT 1;
    SELECT id INTO salaries_expense_account_id FROM public.accounts WHERE organization_id = v_demo_org_id AND code = '531' LIMIT 1;

    -- 2. إنشاء قيد افتتاحي متزن للمخزون
    SELECT SUM(stock * purchase_price)
    INTO total_inventory_value
    FROM public.products
    WHERE id::text LIKE '44444444-4444-4444-8444-%';

    IF total_inventory_value > 0 AND inventory_account_id IS NOT NULL AND opening_equity_account_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.journal_entries WHERE organization_id = v_demo_org_id AND reference = 'OPEN-INV-DEMO') THEN
        INSERT INTO public.journal_entries (organization_id, transaction_date, reference, description, status)
        VALUES (v_demo_org_id, NOW() - interval '10 days', 'OPEN-INV-DEMO', 'قيد رصيد افتتاحي للمخزون (ديمو)', 'posted')
        RETURNING id INTO opening_entry_id;
        INSERT INTO public.journal_lines (journal_entry_id, organization_id, account_id, debit, credit, description)
        VALUES
        (opening_entry_id, v_demo_org_id, inventory_account_id, total_inventory_value, 0, 'إثبات رصيد المخزون الافتتاحي'),
        (opening_entry_id, v_demo_org_id, opening_equity_account_id, 0, total_inventory_value, 'مقابل رصيد المخزون الافتتاحي');
    END IF;

    -- 3. إنشاء فاتورة مبيعات آجلة مع دفعة مقدمة (ضريبة القيمة المضافة المصرية 14%) - فقط إذا لم تكن موجودة
    demo_invoice_id := '88888888-8888-4888-8888-000000000001';
    IF NOT EXISTS (SELECT 1 FROM public.invoices WHERE id = demo_invoice_id) THEN
        INSERT INTO public.invoices (id, organization_id, customer_id, invoice_date, due_date, status, warehouse_id, subtotal, tax_amount, total_amount, paid_amount, treasury_account_id, notes)
        VALUES (demo_invoice_id, v_demo_org_id, demo_customer_id, NOW() - interval '5 days', NOW() + interval '25 days', 'draft', demo_warehouse_id, 40300, 5642, 45942, 15000, cash_account_id, 'فاتورة تجريبية لتوضيح الدفع الجزئي (جنيه مصري).');

        INSERT INTO public.invoice_items (invoice_id, organization_id, product_id, quantity, unit_price, total)
        VALUES (demo_invoice_id, v_demo_org_id, demo_product_1_id, 1, 32500, 32500),
               (demo_invoice_id, v_demo_org_id, demo_product_2_id, 1, 7800, 7800);
        
        PERFORM public.approve_invoice(demo_invoice_id);
    END IF;

    -- 4. إنشاء فاتورة مشتريات (ضريبة 14%) - فقط إذا لم تكن موجودة
    demo_purchase_invoice_id := '88888888-8888-4888-8888-000000000002';
    IF NOT EXISTS (SELECT 1 FROM public.purchase_invoices WHERE id = demo_purchase_invoice_id) THEN
        INSERT INTO public.purchase_invoices (id, organization_id, supplier_id, invoice_date, due_date, status, warehouse_id, subtotal, tax_amount, total_amount, notes)
        VALUES (demo_purchase_invoice_id, v_demo_org_id, demo_supplier_id, NOW() - interval '10 days', NOW() + interval '20 days', 'draft', demo_warehouse_id, 27000, 3780, 30780, 'فاتورة مشتريات تجريبية (جنيه مصري).');

        INSERT INTO public.purchase_invoice_items (purchase_invoice_id, organization_id, product_id, quantity, unit_price, total)
        VALUES (demo_purchase_invoice_id, v_demo_org_id, demo_product_1_id, 1, 27000, 27000);

        PERFORM public.approve_purchase_invoice(demo_purchase_invoice_id);
    END IF;

    -- 5. إنشاء سند قبض (دفعة من عميل) - فقط إذا لم يكن موجوداً
    demo_receipt_voucher_id := '88888888-8888-4888-8888-000000000003';
    IF NOT EXISTS (SELECT 1 FROM public.receipt_vouchers WHERE id = demo_receipt_voucher_id) THEN
        INSERT INTO public.receipt_vouchers (id, organization_id, voucher_number, customer_id, receipt_date, amount, notes, treasury_account_id, payment_method)
        VALUES (demo_receipt_voucher_id, v_demo_org_id, 'RCT-DEMO-001', demo_customer_id, NOW() - interval '1 day', 10000, 'دفعة من حساب العميل', cash_account_id, 'cash');

        PERFORM public.approve_receipt_voucher(demo_receipt_voucher_id, customer_account_id);
    END IF;

    -- 6. إنشاء سند صرف (دفعة لمورد) - فقط إذا لم يكن موجوداً
    demo_payment_voucher_id := '88888888-8888-4888-8888-000000000004';
    IF NOT EXISTS (SELECT 1 FROM public.payment_vouchers WHERE id = demo_payment_voucher_id) THEN
        INSERT INTO public.payment_vouchers (id, organization_id, voucher_number, supplier_id, payment_date, amount, notes, treasury_account_id, payment_method)
        VALUES (demo_payment_voucher_id, v_demo_org_id, 'PAY-DEMO-001', demo_supplier_id, NOW() - interval '2 days', 8000, 'دفعة تحت الحساب للمورد', cash_account_id, 'cash');

        PERFORM public.approve_payment_voucher(demo_payment_voucher_id, supplier_account_id);
    END IF;

    -- 7. إنشاء قيد مصروفات يدوي (مثال: رواتب) - فقط إذا لم يكن موجوداً
    IF salaries_expense_account_id IS NOT NULL AND cash_account_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.journal_entries WHERE organization_id = v_demo_org_id AND reference = 'SAL-DEMO-01') THEN
        INSERT INTO public.journal_entries (organization_id, transaction_date, reference, description, status)
        VALUES (v_demo_org_id, NOW() - interval '1 day', 'SAL-DEMO-01', 'إثبات مصروف رواتب الموظفين (ديمو)', 'posted')
        RETURNING id INTO opening_entry_id;

        INSERT INTO public.journal_lines (journal_entry_id, organization_id, account_id, debit, credit, description)
        VALUES
        (opening_entry_id, v_demo_org_id, salaries_expense_account_id, 50500, 0, 'مصروف رواتب'),
        (opening_entry_id, v_demo_org_id, cash_account_id, 0, 50500, 'دفع نقدي');
    END IF;

END;
$$;
