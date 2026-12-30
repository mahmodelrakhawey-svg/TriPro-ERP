import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAccounting } from '../context/AccountingContext';
import { getRouteTitle } from '../utils/routeTitles';
import { isModuleAllowedForOrganization } from '../utils/permissionEngine';
import { prefetchRoute } from '../utils/routePrefetcher';
import { 
  GitCommit,
  Activity, 
  Settings, 
  LayoutDashboard, 
  ShoppingCart, 
  Building2,
  Truck, 
  Package, 
  Users, 
  Factory, 
  Utensils, 
  Wallet, 
  Shield, 
  FileText,
  ShieldAlert,
  AlertOctagon,
  Plus,
  RotateCcw,
  RotateCw,
  Barcode,
  ClipboardList,
  ArrowLeftRight,
  ClipboardCheck,
  Sliders,
  Trash2,
  BookOpen,
  Scale,
  BarChart3,
  List,
  CreditCard,
  Coins,
  ChevronLeft,
  ChevronDown,
  Landmark,
  Banknote,
  Ruler,
  ChefHat,
  Cake,
  ScrollText,
  HardHat,
  Compass,
  Gauge,
  Wrench,
  Cpu,
  LayoutGrid,
  Star,
  Layers,
  Clock,
  Flame,
  ShieldCheck,
  Smartphone,
  Printer,
  TrendingUp,
  Scissors,
  Camera,
  Monitor,
  FilePlus,
  Calendar,
  CalendarRange,
  Microscope,
  Search,
  X,
  BarChart,
  Calculator,
  PieChart,
  Play,
  History,
  UserCheck,
  FileBarChart,
  Tags,
  Box,
  DollarSign,
  RefreshCw,
  AlertTriangle,
  Target,
  Download,
  Database,
  Lock,
  Paperclip,
  CheckSquare,
  Sparkles,
  HeartPulse,
  FlaskConical,
  Bed,
  Trophy,
  Dumbbell,
  Award,
  QrCode,
  ShoppingBag,
  Gift,
  Zap,
  MapPin,
  PackageCheck,
  Repeat,
  FileSpreadsheet,
  Receipt,
  CalendarCheck,
} from 'lucide-react';
import { secureStorage } from '../utils/securityMiddleware';

export interface SidebarProps {
  isMobileOpen?: boolean;
  onCloseMobile?: () => void;
  isDesktopCollapsed?: boolean;
  onToggleDesktopCollapse?: () => void;
}

const Sidebar: React.FC<SidebarProps> = ({ 
  isMobileOpen = false, 
  onCloseMobile,
  isDesktopCollapsed = false,
  onToggleDesktopCollapse
}) => {
  const { organization, currentUser, organizations, currentSelectedOrgId, setCurrentSelectedOrgId, can } = useAccounting();
  const location = useLocation();
  const [openSection, setOpenSection] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  // ⚡ سجل الوصول السريع للشاشات الأكثر استخداماً
  const [recentRoutes, setRecentRoutes] = useState<{ path: string; label: string }[]>(() => {
    try {
      const saved = secureStorage.getItem<{ path: string; label: string }[]>('tripro_recent_routes');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });

  // تحديث سجل الوصول السريع عند التنقل
  React.useEffect(() => {
    const path = location.pathname;
    const title = getRouteTitle(path);
    if (title && title !== 'نظام TriPro ERP المؤسسي المتكامل' && path !== '/' && path !== '/dashboard' && path !== '/mobile') {
      setRecentRoutes(prev => {
        const filtered = prev.filter(r => r.path !== path);
        const updated = [{ path, label: title }, ...filtered].slice(0, 4);
        try {
          secureStorage.setItem('tripro_recent_routes', updated);
        } catch (_) {}
        return updated;
      });
    }
  }, [location.pathname]);

  // 📱 إغلاق الشريط الجانبي في شاشات الموبايل تلقائياً عند النقر على أي رابط والتنقل
  React.useEffect(() => {
    if (onCloseMobile) {
      onCloseMobile();
    }
  }, [location.pathname]);

  const userRole = currentUser?.role;
  const isSuperAdmin = userRole === 'super_admin';
  const allowedModules = (organization as any)?.allowed_modules || [];

  // دالة للتحقق مما إذا كان الموديول مسموحاً به لهذه الشركة (بناءً على الصلاحيات والباقة ونوع النشاط)
  // حارس القطاعات الرأسية المشدد: المالك يخضع لقيود موديولات المنظمة
  const isModuleAllowed = (module: string) => {
    if (userRole === 'demo') return true;
    if (isSuperAdmin && !currentSelectedOrgId) return true;

    return isModuleAllowedForOrganization(module, organization, userRole);
  };


  // تعريف عناصر القائمة
  const navItems = [
    { to: '/dashboard', label: 'لوحة التحكم', icon: LayoutDashboard, color: 'text-blue-400', permission: 'dashboard.view' },
    { to: '/mobile', label: 'تطبيق الموبايل الميداني (PWA)', icon: Smartphone, color: 'text-indigo-400', permission: 'mobile.view' },
    
    // موديول المبيعات
    { type: 'section', label: 'المبيعات والعملاء' },
    { to: '/sales-invoice', label: 'فاتورة مبيعات جديدة', icon: FilePlus, color: 'text-emerald-400', module: 'sales', permission: 'sales.create' },
    { to: '/invoices-list', label: 'سجل فواتير البيع', icon: ShoppingCart, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/eta-invoices', label: 'الفاتورة والإيصال الإلكتروني (ETA)', icon: Landmark, color: 'text-cyan-400', module: 'sales', permission: 'sales.view' },
    { to: '/recurring-invoices', label: 'الفواتير الدورية والاشتراكات', icon: Repeat, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/quotations-new', label: 'عرض سعر جديد', icon: Plus, color: 'text-emerald-400', module: 'sales', permission: 'sales.quotation' },
    { to: '/quotations-list', label: 'سجل عروض الأسعار', icon: FileText, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/sales-order-new', label: 'أمر بيع وتعميد جديد', icon: Plus, color: 'text-emerald-400', module: 'sales', permission: 'sales.create' },
    { to: '/sales-orders', label: 'أوامر البيع والتعميد', icon: Layers, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/sales-return', label: 'مرتجع مبيعات', icon: RotateCcw, color: 'text-emerald-400', module: 'sales', permission: 'sales.return' },
    { to: '/sales-returns-list', label: 'سجل مرتجعات المبيعات', icon: List, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/free-returns-report', label: 'مرتجعات بدون فاتورة أصلية', icon: RotateCcw, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/credit-note', label: 'إشعار دائن جديد', icon: FilePlus, color: 'text-emerald-400', module: 'sales', permission: 'sales.create' },
    { to: '/credit-notes-list', label: 'سجل الإشعارات الدائنة', icon: List, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/offer-beneficiaries', label: 'المستفيدين من العروض', icon: Users, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/customers', label: 'إدارة حسابات العملاء', icon: Users, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/customer-statement', label: 'كشف حساب عميل', icon: BookOpen, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/customer-reconciliation', label: 'مطابقة أرصدة العملاء', icon: CheckSquare, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/customer-aging', label: 'أعمار ديون العملاء', icon: Clock, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/item-sales-analysis', label: 'تحليل مبيعات الأصناف', icon: BarChart3, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/reports/sales-by-user', label: 'تقرير مبيعات الكاشير والمستخدمين', icon: Users, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/reports/cashier-sales', label: 'تقرير مبيعات الكاشير والأصناف', icon: Users, color: 'text-indigo-400', module: 'sales', permission: 'sales.view' },
    { to: '/pos/shifts-history', label: 'سجل إغلاق الورديات والمطابقة (Z-Reports)', icon: Receipt, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },
    { to: '/sales-reports', label: 'تقارير المبيعات', icon: BarChart3, color: 'text-emerald-400', module: 'sales', permission: 'sales.view' },

    // موديول المشتريات
    { type: 'section', label: 'المشتريات والموردين' },
    { to: '/purchases/rfq', label: 'طلبات عروض الأسعار والمناقصات (RFQ)', icon: FileSpreadsheet, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/purchase-invoice', label: 'فاتورة مشتريات جديدة', icon: FilePlus, color: 'text-orange-400', module: 'purchases', permission: 'purchases.create' },
    { to: '/purchase-invoices-list', label: 'سجل المشتريات', icon: Truck, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/purchase-order-new', label: 'أمر شراء جديد', icon: Plus, color: 'text-orange-400', module: 'purchases', permission: 'purchases.create' },
    { to: '/purchase-order-list', label: 'سجل أوامر الشراء', icon: ClipboardList, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/purchases/auto-reorder', label: 'أوامر الشراء التلقائية (حد الأمان)', icon: Zap, color: 'text-orange-400', module: 'purchases', permission: 'purchases.create' },
    { to: '/purchase-return', label: 'مرتجع مشتريات', icon: RotateCw, color: 'text-orange-400', module: 'purchases', permission: 'purchases.return' },
    { to: '/purchase-returns-list', label: 'سجل مرتجعات المشتريات', icon: List, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/debit-note', label: 'إشعار مدين للمورد', icon: FilePlus, color: 'text-orange-400', module: 'purchases', permission: 'purchases.create' },
    { to: '/debit-notes-list', label: 'سجل الإشعارات المدينة', icon: List, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/net-purchases-report', label: 'تقرير صافي المشتريات', icon: BarChart3, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/supplier-reconciliation', label: 'مطابقة أرصدة الموردين', icon: CheckSquare, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/supplier-balances', label: 'أرصدة الموردين الإجمالية', icon: List, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/suppliers', label: 'إدارة حسابات الموردين', icon: Users, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/supplier-statement', label: 'كشف حساب مورد', icon: BookOpen, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/supplier-aging', label: 'أعمار ديون الموردين', icon: Clock, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/purchases/vendor-contracts', label: 'عقود الموردين والبوانص (Rebates)', icon: ScrollText, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/purchase-analysis', label: 'تحليل المشتريات', icon: BarChart3, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },
    { to: '/purchase-reports', label: 'تقارير المشتريات', icon: BarChart3, color: 'text-orange-400', module: 'purchases', permission: 'purchases.view' },

    // موديول المخازن
    { type: 'section', label: 'المخازن والأصناف' },
    { to: '/products', label: 'الأصناف والخدمات', icon: Package, color: 'text-purple-400', module: 'inventory', permission: 'products.view' },
    { to: '/units-of-measure', label: 'وحدات القياس (UoM)', icon: Ruler, color: 'text-purple-400', module: 'inventory', permission: 'products.view' },
    { to: '/inventory/goods-receipt', label: 'أذون الاستلام المخزني (GRN)', icon: PackageCheck, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/multi-uom-report', label: 'رصيد المخزون المتعدد', icon: Layers, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/inventory-dashboard', label: 'لوحة تحكم المخزون', icon: Activity, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/warehouses', label: 'إدارة المستودعات', icon: LayoutGrid, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/inventory/bins', label: 'المواقع والرفوف التخزينية (WMS)', icon: Layers, color: 'text-purple-400', module: 'inventory', permission: 'inventory.manage' },
    { to: '/stock-transfer', label: 'تحويل مخزني جديد', icon: ArrowLeftRight, color: 'text-purple-400', module: 'inventory', permission: 'inventory.transfer' },
    { to: '/inventory/branch-requisitions', label: 'طلبيات الفروع للمصنع', icon: ClipboardList, color: 'text-amber-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/inventory/in-transit-transfers', label: 'بضاعة بالطريق وتحويلات الفروع', icon: Truck, color: 'text-amber-400', module: 'inventory', permission: 'inventory.transfer' },
    { to: '/stock-transfer-list', label: 'سجل التحويلات', icon: FileText, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/inventory-count', label: 'جرد مخزني جديد', icon: ClipboardCheck, color: 'text-purple-400', module: 'inventory', permission: 'inventory.manage' },
    { to: '/inventory-history', label: 'سجل عمليات الجرد', icon: History, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/stock-adjustment', label: 'تسوية كميات (يدوي)', icon: Sliders, color: 'text-purple-400', module: 'inventory', permission: 'inventory.manage' },
    { to: '/wastage', label: 'إدارة الهالك والفاقد', icon: Trash2, color: 'text-purple-400', module: 'inventory', permission: 'inventory.wastage' },
    { to: '/wastage-report', label: 'تقرير انحراف تكلفة الهالك', icon: AlertTriangle, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/inventory-revaluation', label: 'إعادة تقييم المخزون', icon: RefreshCw, color: 'text-purple-400', module: 'inventory', permission: 'inventory.manage' },
    { to: '/stock-movement-cost', label: 'تكلفة حركات المخزون', icon: DollarSign, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/slow-moving', label: 'الأصناف الراكدة', icon: Clock, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/opening-inventory', label: 'رصيد أول المدة', icon: Plus, color: 'text-purple-400', module: 'inventory', permission: 'inventory.manage' },
    { to: '/stock-card', label: 'بطاقة مراقبة الصنف', icon: Tags, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/item-movement', label: 'تقرير حركة صنف', icon: ArrowLeftRight, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/top-selling', label: 'الأصناف الأكثر مبيعاً', icon: TrendingUp, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/item-profit', label: 'ربحية الأصناف', icon: DollarSign, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/inventory/expiry-radar', label: 'رادار الصلاحية وتصفية العروض', icon: Flame, color: 'text-orange-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/inventory/shelf-restock', label: 'تقرير إعادة التخزين بالرفوف', icon: MapPin, color: 'text-indigo-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/inventory/replenishment', label: 'إعادة الطلب والتخزين التنبؤي', icon: TrendingUp, color: 'text-amber-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/inventory/pda-stocktaking', label: 'الجرد السريع بالهاند هيلد (PDA)', icon: PackageCheck, color: 'text-purple-400', module: 'inventory', permission: 'inventory.manage' },
    { to: '/inventory/daily-transfers', label: 'معدل الصرف والتحويل اليومي', icon: Zap, color: 'text-amber-400', module: 'inventory', permission: 'inventory.view' },
    { to: '/detailed-stock-movement', label: 'حركة المخزون التفصيلية', icon: List, color: 'text-purple-400', module: 'inventory', permission: 'inventory.view' },

    // التصنيع والإنتاج
    { type: 'section', label: 'التصنيع والإنتاج' },
    { to: '/mfg/dashboard', label: 'لوحة التحكم الصناعية', icon: LayoutDashboard, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/orders', label: 'إدارة أوامر الإنتاج', icon: Factory, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.orders' },
    { to: '/mfg/daily-batch', label: 'أمر الإنتاج اليومي المجمّع', icon: Layers, color: 'text-amber-400', module: 'manufacturing', permission: 'manufacturing.orders' },
    { to: '/mfg/gantt-schedule', label: 'مخطط جانت لجدولة الإنتاج', icon: Calendar, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/batch-orders', label: 'جدولة ودمج الطلبات', icon: ClipboardList, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.orders' },
    { to: '/mfg/shop-floor', label: 'أرضية المصنع (تتبع لحظي)', icon: Activity, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/quality-control', label: 'مركز رقابة الجودة', icon: ShieldCheck, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.qc' },
    { to: '/mfg/routing-bom', label: 'وصفات وقوائم المواد', icon: List, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.routings' },
    { to: '/mfg/material-requests', label: 'طلبات صرف الخامات', icon: FileText, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.material_requests' },
    { to: '/mfg/profitability', label: 'تقرير ربحية الإنتاج', icon: TrendingUp, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/variance-report', label: 'تحليل انحراف المواد', icon: FileBarChart, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/genealogy', label: 'تتبع أصل المنتج (SN)', icon: History, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.serials' },
    { to: '/mfg/raw-materials-turnover', label: 'دوران المواد الخام', icon: RefreshCw, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/wip-monthly-summary', label: 'ملخص الإنتاج تحت التشغيل', icon: PieChart, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/production-cost-analysis', label: 'تحليل تكاليف الإنتاج', icon: Calculator, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/unit-cost-drilldown', label: 'تشريح تكلفة الوحدة', icon: Layers, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/oee-tracker', label: 'مؤشر كفاءة المعدات (OEE)', icon: Gauge, color: 'text-amber-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/maintenance', label: 'صيانة الماكينات الوقائية', icon: Wrench, color: 'text-orange-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/capacity-planning', label: 'تخطيط السعة وعنق الزجاجة', icon: Cpu, color: 'text-cyan-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/alerts-log', label: 'سجل التنبيهات الصناعية', icon: AlertTriangle, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },
    { to: '/mfg/closing', label: 'إغلاق الفترة المالي', icon: Calculator, color: 'text-indigo-400', module: 'manufacturing', permission: 'manufacturing.view' },

    // موديول المقاولات والمشاريع
    { type: 'section', label: 'المقاولات والمشاريع' },
    { to: '/construction/analytics', label: 'لوحة تحليلات المشاريع الإنشائية', icon: Activity, color: 'text-amber-500', module: 'construction', permission: 'accounting.view' },
    { to: '/construction', label: 'إدارة المشاريع الإنشائية', icon: Building2, color: 'text-amber-500', module: 'construction', permission: 'accounting.view' },
    { to: '/construction/site-logs', label: 'يوميات وسجلات الموقع الميدانية', icon: HardHat, color: 'text-amber-400', module: 'construction', permission: 'accounting.view' },
    { to: '/construction/rfis-submittals', label: 'طلبات المعلومات والاعتمادات (RFIs)', icon: Compass, color: 'text-indigo-400', module: 'construction', permission: 'accounting.view' },
    { to: '/construction/inspections', label: 'استلام وفحص الأعمال الميدانية (WIR)', icon: ClipboardCheck, color: 'text-emerald-400', module: 'construction', permission: 'accounting.view' },
    { to: '/construction/waste-analytics', label: 'مراقبة الهدر المعياري للخامات', icon: Scale, color: 'text-rose-400', module: 'construction', permission: 'accounting.view' },
    { to: '/construction/price-escalation', label: 'حاسبة مطالبات فروق الأسعار', icon: Calculator, color: 'text-cyan-400', module: 'construction', permission: 'accounting.view' },
    { to: '/construction/labor-reports', label: 'تقارير تكاليف العمالة', icon: UserCheck, color: 'text-amber-500', module: 'construction', permission: 'accounting.view' },
    { to: '/construction/subcontractor-analytics', label: 'تحليل أداء مقاولي الباطن', icon: Users, color: 'text-amber-500', module: 'construction', permission: 'accounting.view' },
    { to: '/subcontractors', label: 'مقاولي الباطن', icon: Users, color: 'text-amber-500', module: 'construction', permission: 'accounting.view' },
    { to: '/assets', label: 'معدات وجرد أصول المشاريع (EAM)', icon: Truck, color: 'text-amber-500', module: 'construction', permission: 'accounting.view' },

    // الخزينة والبنوك
    { type: 'section', label: 'الخزينة والبنوك' },
    { to: '/receipt-voucher', label: 'سند قبض جديد', icon: FilePlus, color: 'text-amber-400', module: 'treasury', permission: 'treasury.receipt_create' },
    { to: '/receipt-vouchers-list', label: 'سجل سندات القبض', icon: Wallet, color: 'text-amber-400', module: 'treasury', permission: 'treasury.view' },
    { to: '/payment-voucher', label: 'سند صرف جديد', icon: FilePlus, color: 'text-amber-400', module: 'treasury', permission: 'treasury.payment_create' },
    { to: '/payment-vouchers-list', label: 'سجل سندات الصرف', icon: CreditCard, color: 'text-amber-400', module: 'treasury', permission: 'treasury.view' },
    { to: '/expense-voucher', label: 'صرف مصروفات تشغيلية', icon: Coins, color: 'text-amber-400', module: 'treasury', permission: 'treasury.payment_create' },
    { to: '/transfer', label: 'تحويل بين الخزائن/البنوك', icon: ArrowLeftRight, color: 'text-amber-400', module: 'treasury', permission: 'treasury.transfer' },
    { to: '/customer-deposit', label: 'سجل تأمينات العملاء', icon: Landmark, color: 'text-amber-400', module: 'treasury', permission: 'treasury.view' },
    { to: '/cheques', label: 'إدارة الشيكات والبنوك', icon: Landmark, color: 'text-amber-400', module: 'treasury', permission: 'treasury.cheque_manage' },
    { to: '/letters-of-guarantee', label: 'خطابات الضمان البنكية', icon: ScrollText, color: 'text-amber-400', module: 'treasury', permission: 'treasury.cheque_manage' },
    { to: '/letters-of-credit', label: 'الاعتمادات المستندية', icon: ArrowLeftRight, color: 'text-amber-400', module: 'treasury', permission: 'treasury.cheque_manage' },
    { to: '/cheque-movement-report', label: 'تقرير حركة الشيكات', icon: History, color: 'text-amber-400', module: 'treasury', permission: 'treasury.view' },
    { to: '/returned-cheques-report', label: 'الشيكات المرتجعة', icon: RotateCcw, color: 'text-amber-400', module: 'treasury', permission: 'treasury.view' },
    { to: '/bank-reconciliation', label: 'تسوية المذكرة البنكية', icon: ShieldCheck, color: 'text-amber-400', module: 'treasury', permission: 'treasury.bank_reconciliation' },
    { to: '/cash-closing', label: 'إقفال الخزينة والصندوق', icon: Lock, color: 'text-amber-400', module: 'treasury', permission: 'treasury.view' },
    { to: '/deficit-report', label: 'تقرير العجز والزيادة', icon: AlertTriangle, color: 'text-amber-400', module: 'treasury', permission: 'treasury.view' },
    { to: '/payment-gateways', label: 'بوابات الدفع الإلكتروني', icon: CreditCard, color: 'text-amber-400', module: 'treasury', permission: 'treasury.view' },
    
    // المحاسبة والتقارير المالية
    { type: 'section', label: 'المحاسبة والتقارير' },
    { to: '/accounting-dashboard', label: 'لوحة التحكم المحاسبية', icon: LayoutDashboard, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/important-reports', label: 'تقارير مالية هامة', icon: FileBarChart, color: 'text-cyan-400', module: 'accounting', permission: 'reports.view_financial' },
    { to: '/journal', label: 'قيد يومية جديد', icon: FilePlus, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.create' },
    { to: '/general-journal', label: 'دفتر اليومية العامة', icon: FileText, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/draft-journals', label: 'مسودات القيود', icon: ClipboardList, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/ledger', label: 'دفتر الأستاذ التفصيلي', icon: BookOpen, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/trial-balance-advanced', label: 'ميزان المراجعة (متطور)', icon: Scale, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/income-statement', label: 'قائمة الدخل الشامل (IFRS 18)', icon: TrendingUp, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/balance-sheet', label: 'قائمة المركز المالي (الميزانية)', icon: BarChart3, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/changes-in-equity', label: 'قائمة التغير في حقوق الملكية', icon: Scale, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/cash-flow', label: 'قائمة التدفقات النقدية (IAS 7)', icon: Activity, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/annual-report', label: 'كتاب التقرير المالي السنوي (IAS 1)', icon: BookOpen, color: 'text-indigo-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/cfo-dashboard', label: 'لوحة قيادة المدير المالي (CFO)', icon: Activity, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/cash-flow-report', label: 'تقرير حركة الصندوق والبنوك', icon: Activity, color: 'text-cyan-400', module: 'accounting', permission: 'reports.cash_bank_movement' },
    { to: '/performance-comparison', label: 'مقارنة الأداء المالي', icon: TrendingUp, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/multi-currency-statement', label: 'كشف حساب متعدد العملات', icon: BookOpen, color: 'text-cyan-400', module: 'accounting', permission: 'reports.multi_currency_statement' },
    { to: '/payment-method-report', label: 'تقرير طرق التحصيل', icon: Wallet, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/attachments-report', label: 'تقرير المرفقات والمستندات', icon: Paperclip, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/tax-return', label: 'الإقرار الضريبي (VAT)', icon: Calculator, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/financial-ratios', label: 'النسب المالية والأداء', icon: TrendingUp, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/expense-analysis', label: 'تحليل وتوزيع المصروفات', icon: PieChart, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/budget-setup', label: 'الموازنات التقديرية', icon: Target, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/budget-variance', label: 'مقارنة وانحراف الموازنة التقديرية', icon: BarChart3, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/fiscal-periods', label: 'الفترات المحاسبية والإقفال الشهري', icon: CalendarRange, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    { to: '/fiscal-year-closing', label: 'معالج التسويات وإقفال السنة المالية', icon: Lock, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.post' },
    { to: '/accounts', label: 'شجرة الحسابات (COA)', icon: List, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.coa' },
    { to: '/assets', label: 'إدارة الأصول الثابتة', icon: Box, color: 'text-cyan-400', module: 'accounting', permission: 'assets.manage' },
    { to: '/journal-export', label: 'تصدير القيود والبيانات', icon: Download, color: 'text-cyan-400', module: 'accounting', permission: 'accounting.view' },
    
    // الموارد البشرية
    { type: 'section', label: 'الموارد البشرية' },
    { to: '/hr/dashboard', label: 'لوحة قيادة الموارد البشرية', icon: LayoutDashboard, color: 'text-pink-400', module: 'hr', permission: 'hr.view' },
    { to: '/employees', label: 'دليل وبيانات الموظفين', icon: Users, color: 'text-pink-400', module: 'hr', permission: 'hr.view' },
    { to: '/hr/biometrics', label: 'ماكينات البصمة (ZKTeco Hub)', icon: Cpu, color: 'text-pink-400', module: 'hr', permission: 'hr.view' },
    { to: '/hr/shifts', label: 'الورديات ومواعيد العمل', icon: Clock, color: 'text-pink-400', module: 'hr', permission: 'hr.view' },
    { to: '/hr/attendance', label: 'سجل الحضور والغياب', icon: UserCheck, color: 'text-pink-400', module: 'hr', permission: 'hr.view' },
    { to: '/hr/leaves', label: 'إدارة وأرصدة الإجازات', icon: Calendar, color: 'text-pink-400', module: 'hr', permission: 'hr.view' },
    { to: '/hr/penalties', label: 'الجزاءات والمكافآت ولائحة العمل', icon: ShieldAlert, color: 'text-pink-400', module: 'hr', permission: 'hr.advances_penalties' },
    { to: '/payroll-run', label: 'مسير الرواتب ومفردات المرتب', icon: Play, color: 'text-pink-400', module: 'hr', permission: 'hr.payroll_process' },
    { to: '/employee-advances', label: 'السلف والعهد الشخصية', icon: Coins, color: 'text-pink-400', module: 'hr', permission: 'hr.advances_penalties' },
    { to: '/hr/end-of-service', label: 'مخالصة ومكافأة نهاية الخدمة', icon: Scale, color: 'text-pink-400', module: 'hr', permission: 'hr.manage_employee' },
    { to: '/payroll-report', label: 'سجل مسيرات الرواتب', icon: Banknote, color: 'text-pink-400', module: 'hr', permission: 'hr.view' },
    { to: '/employee-statement', label: 'كشف حساب موظف', icon: BookOpen, color: 'text-pink-400', module: 'hr', permission: 'hr.view' },
    { to: '/employee-reports', label: 'تقارير الموارد البشرية', icon: PieChart, color: 'text-pink-400', module: 'hr', permission: 'hr.view' },

    // نقاط بيع التجزئة (هايبرماركت وسوبرماركت والحلواني)
    { type: 'section', label: 'نقاط بيع التجزئة والحلواني' },
    { to: '/bakery-pos', label: 'نقطة بيع الحلواني (تاتش)', icon: Cake, color: 'text-amber-400', module: 'retail', permission: 'retail.pos' },
    { to: '/retail-pos', label: 'نقطة بيع التجزئة (هايبرماركت)', icon: ShoppingCart, color: 'text-rose-400', module: 'retail', permission: 'retail.pos' },
    { to: '/pos/shifts-history', label: 'سجل إغلاق الورديات والمطابقة (Z-Report)', icon: Receipt, color: 'text-emerald-400', module: 'retail', permission: 'sales.view' },
    { to: '/reports/cashier-sales', label: 'تقرير مبيعات الكاشير والأصناف', icon: Users, color: 'text-amber-400', module: 'retail', permission: 'sales.view' },
    { to: '/reports/pos-bookings', label: 'تقرير حجوزات الكاشير (منفذ / غير منفذ)', icon: CalendarCheck, color: 'text-teal-400', module: 'retail', permission: 'sales.view' },
    { to: '/retail/price-checker', label: 'كاشف الأسعار الذاتي للمتسوقين', icon: Barcode, color: 'text-cyan-400', module: 'retail', permission: 'sales.view' },
    { to: '/retail/promotions', label: 'العروض الترويجية والخصومات (BOGO)', icon: Sparkles, color: 'text-amber-400', module: 'retail', permission: 'sales.view' },
    { to: '/retail/loyalty', label: 'برنامج الولاء ونقاط العملاء', icon: Gift, color: 'text-purple-400', module: 'retail', permission: 'sales.view' },
    { to: '/retail/customer-display', label: 'شاشة العميل المزدوجة (Dual Screen)', icon: Monitor, color: 'text-purple-400', module: 'retail', permission: 'sales.view' },
    { to: '/restaurant/printers', label: 'طابعات وهاردوير الكاشير (WebUSB & ESC/POS)', icon: Printer, color: 'text-indigo-400', module: 'retail', permission: 'sales.view' },

    // موديول المطاعم والكافيهات
    { type: 'section', label: 'المطاعم والكافيهات' },
    { to: '/pos', label: 'نقطة البيع (مطاعم)', icon: Utensils, color: 'text-rose-400', module: 'restaurant', permission: 'restaurant.pos' },
    { to: '/restaurant/waiter', label: 'ويتر الصالة المتنقل (Handheld)', icon: Smartphone, color: 'text-amber-400', module: 'restaurant', permission: 'restaurant.pos' },
    { to: '/restaurant/kiosk', label: 'كشك الخدمة الذاتية (Kiosk)', icon: Monitor, color: 'text-cyan-400', module: 'restaurant', permission: 'restaurant.pos' },
    { to: '/kds', label: 'شاشة المطبخ (KDS)', icon: ChefHat, color: 'text-rose-400', module: 'restaurant', permission: 'restaurant.kitchen' },
    { to: '/restaurant/expo', label: 'شاشة التجميع (Master Expo)', icon: Layers, color: 'text-indigo-400', module: 'restaurant', permission: 'restaurant.kitchen' },
    { to: '/restaurant/stations', label: 'محطات المطبخ (Kitchen Stations)', icon: Flame, color: 'text-rose-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant/printers', label: 'طابعات المطبخ والإيصالات (ESC/POS)', icon: Printer, color: 'text-indigo-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant/aggregators', label: 'منصات التوصيل الخارجية (Hub)', icon: ShoppingBag, color: 'text-orange-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant/loyalty', label: 'برنامج الولاء والمحفظة الرقمية', icon: Gift, color: 'text-purple-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant/channel-pricing', label: 'التسعير المتعدد حسب قنوات البيع', icon: Sliders, color: 'text-blue-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant/driver-dispatch', label: 'كباتن التوصيل والعهد (COD)', icon: Truck, color: 'text-amber-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant/tips-pool', label: 'مجمع وتوزيع التبس والإكراميات', icon: Coins, color: 'text-yellow-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant/win-back', label: 'استعادة العملاء الغائبين (CRM)', icon: Gift, color: 'text-pink-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant/auto-reorder', label: 'أوامر الشراء التلقائية (حد الأمان)', icon: Zap, color: 'text-emerald-400', module: 'restaurant', permission: 'purchases.create' },
    { to: '/restaurant/happy-hours', label: 'الساعات السعيدة والتسعير', icon: Clock, color: 'text-pink-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/kitchen-end-day', label: 'جرد نهاية اليوم للمطبخ', icon: ClipboardCheck, color: 'text-rose-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant/butchering-yield', label: 'تشفية وتفكيك الذبائح والدواجن', icon: Scale, color: 'text-amber-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/restaurant-analytics', label: 'مركز ذكاء المطاعم (BI)', icon: Sparkles, color: 'text-blue-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/reports/restaurant-sales', label: 'تقارير مبيعات المطعم', icon: BarChart3, color: 'text-rose-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/pos/shifts-history', label: 'سجل إغلاقات الورديات (Z-Reports)', icon: Receipt, color: 'text-emerald-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/reports/sales-by-user', label: 'تقرير مبيعات الكاشير والمستخدمين', icon: Users, color: 'text-rose-400', module: 'restaurant', permission: 'sales.view' },
    { to: '/reports/wastage-analysis', label: 'تحليل هالك وتوالف المطعم', icon: Trash2, color: 'text-rose-400', module: 'restaurant', permission: 'restaurant.manage' },
    { to: '/reports/restaurant-profit', label: 'تقرير أرباح وقوائم دخل المطعم', icon: TrendingUp, color: 'text-rose-400', module: 'restaurant', permission: 'restaurant.manage' },
    
    // موديول المستشفيات (HIMS)
    { type: 'section', label: 'إدارة المستشفيات (HIMS)' },
    { to: '/hims/admin', label: 'لوحة القيادة الاستراتيجية', icon: BarChart, color: 'text-indigo-600', module: 'hims', permission: 'hims_core.view' },
    { to: '/hims/appointments', label: 'حجز ومتابعة المواعيد', icon: Calendar, color: 'text-indigo-500', module: 'hims', permission: 'hims_core.view' },
    { to: '/hims/patients', label: 'سجلات المرضى الرقمية', icon: Users, color: 'text-blue-400', module: 'hims', permission: 'hims_core.view' },
    { to: '/hims/doctors', label: 'تعريف الأطباء وتخصصاتهم', icon: UserCheck, color: 'text-blue-500', module: 'hims', permission: 'hims_core.view' },
    { to: '/hims/staff-roster', label: 'إدارة مناوبات الطاقم', icon: CalendarRange, color: 'text-blue-400', module: 'hims', permission: 'hims_core.view' },
    { to: '/hims/services', label: 'إدارة الخدمات الطبية (تحاليل/أشعة)', icon: Wrench, color: 'text-slate-400', module: 'hims', permission: 'hims_core.manage' },
    { to: '/hims/wards-management', label: 'إعداد الأجنحة والأسرة', icon: Settings, color: 'text-slate-400', module: 'hims', permission: 'hims_core.view' },
    { to: '/hims/admissions', label: 'إدارة القبول والتسكين', icon: Bed, color: 'text-indigo-500', module: 'hims', permission: 'hims_inpatient.view' },
    { to: '/hims/er-triage', label: 'رادار فرز الطوارئ (Triage)', icon: Activity, color: 'text-red-400', module: 'hims', permission: 'hims_clinical.view' },
    { to: '/hims/doctor-desktop', label: 'سطح مكتب الطبيب', icon: Activity, color: 'text-indigo-400', module: 'hims', permission: 'hims_clinical.view' },
    { to: '/hims/operating-theater', label: 'جناح واستقبال العمليات الجراحية (OT)', icon: Scissors, color: 'text-emerald-400', module: 'hims', permission: 'hims_clinical.view' },
    { to: '/hims/surgeries', label: 'جدول غرف العمليات', icon: Calendar, color: 'text-teal-400', module: 'hims', permission: 'hims_clinical.view' },
    { to: '/hims/nurse-station', label: 'محطة التمريض والأسرة', icon: HeartPulse, color: 'text-rose-400', module: 'hims', permission: 'hims_inpatient.view' },
    { to: '/hims/lab', label: 'وحدة المختبر والتحاليل', icon: FlaskConical, color: 'text-cyan-400', module: 'hims', permission: 'hims_ancillary.view' },
    { to: '/hims/lab-tracking', label: 'تتبع عينات المختبر', icon: Search, color: 'text-cyan-400', module: 'hims', permission: 'hims_ancillary.view' },
    { to: '/hims/radiology', label: 'وحدة الأشعة والتشخيص', icon: Camera, color: 'text-purple-400', module: 'hims', permission: 'hims_ancillary.view' },
    { to: '/hims/pharmacy', label: 'الصيدلية الداخلية', icon: Package, color: 'text-emerald-500', module: 'hims', permission: 'hims_billing.view' },
    { to: '/hims/blood-bank', label: 'بنك الدم المركزي', icon: HeartPulse, color: 'text-pink-500', module: 'hims', permission: 'hims_ancillary.view' },
    { to: '/hims/doctor-kpis', label: 'مؤشرات أداء الأطباء', icon: TrendingUp, color: 'text-indigo-600', module: 'hims', permission: 'hims_core.view' },
    { to: '/hims/billing', label: 'صندوق المحاسبة الطبية', icon: DollarSign, color: 'text-emerald-400', module: 'hims', permission: 'hims_billing.view' },
    { to: '/hims/profitability', label: 'تحليل الربحية الطبية', icon: TrendingUp, color: 'text-emerald-600', module: 'hims', permission: 'hims_billing.view' },
    { to: '/hims/insurance-claims', label: 'إدارة مطالبات التأمين', icon: ClipboardList, color: 'text-indigo-400', module: 'hims', permission: 'hims_billing.view' },
    { to: '/hims/inpatient-board', label: 'شاشة رقابة حركة الأسرة', icon: Bed, color: 'text-emerald-500', module: 'hims', permission: 'hims_inpatient.view' },

    // ─────────────────────────────────────────
    // 🏟️ مديول الاستاد الرياضي ومركز التنمية الشبابية
    // ─────────────────────────────────────────
    { type: 'section', label: 'الاستاد الرياضي والمركز الشبابي' },
    { to: '/stadium', label: 'لوحة تحكم الاستاد', icon: Trophy, color: 'text-green-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/gate-scanner', label: 'شاشة فحص البوابات (QR)', icon: QrCode, color: 'text-emerald-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/members', label: 'إدارة الأعضاء والاشتراكات', icon: Users, color: 'text-green-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/facilities', label: 'الملاعب والمرافق', icon: Building2, color: 'text-green-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/maintenance', label: 'صيانة الملاعب والمرافق', icon: Wrench, color: 'text-indigo-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/bookings', label: 'الحجوزات بالساعة', icon: Calendar, color: 'text-green-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/rentals', label: 'عقود الإيجار الدورية', icon: FileText, color: 'text-green-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/programs', label: 'برامج التدريب والأكاديميات', icon: Dumbbell, color: 'text-green-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/tournaments', label: 'البطولات والفعاليات الرياضية', icon: Trophy, color: 'text-amber-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/coaches', label: 'الكوادر والمدربون', icon: Award, color: 'text-green-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/budget', label: 'الموازنة التقديرية للاستاد', icon: PieChart, color: 'text-emerald-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/disbursements', label: 'طلبات واعتمادات الصرف', icon: CheckSquare, color: 'text-amber-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/custodies', label: 'عهد الأنشطة والبطولات', icon: Wallet, color: 'text-amber-400', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/reports/revenue', label: 'تقرير الإيرادات', icon: BarChart3, color: 'text-green-300', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/reports/expenses', label: 'تقرير المصروفات والنفقات', icon: DollarSign, color: 'text-amber-300', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/reports/pnl', label: 'قائمة الفائض والعجز (P&L)', icon: PieChart, color: 'text-emerald-300', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/reports/occupancy', label: 'معدل إشغال المرافق', icon: Activity, color: 'text-green-300', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/reports/member-aging', label: 'الاشتراكات المنتهية', icon: AlertTriangle, color: 'text-green-300', module: 'stadium', permission: 'stadium.view' },
    { to: '/stadium/reports/program-profit', label: 'ربحية البرامج التدريبية', icon: TrendingUp, color: 'text-green-300', module: 'stadium', permission: 'stadium.view' },



    // الإدارة والنظام
    { type: 'section', label: 'الإدارة والنظام' },
    { to: '/users', label: 'إدارة المستخدمين', icon: Users, color: 'text-slate-400', adminOnly: true, permission: 'admin.manage' },
    { to: '/permissions', label: 'الأدوار والصلاحيات', icon: ShieldCheck, color: 'text-slate-400', adminOnly: true, permission: 'admin.manage' },
    { to: '/approval-workflows', label: 'مسارات وسلسلة الاعتمادات', icon: GitCommit, color: 'text-indigo-400' },
    { to: '/saas-admin', label: 'إدارة المنصة (SaaS)', icon: ShieldAlert, color: 'text-indigo-500', superAdminOnly: true },
    { to: '/admin/test-dashboard', label: 'مراقبة صحة النظام', icon: Activity, color: 'text-amber-400', superAdminOnly: true, permission: 'admin.logs' },
    { to: '/stress-test', label: 'اختبار كفاءة وتحمل النظام (Stress Test)', icon: Zap, color: 'text-amber-400', superAdminOnly: true, permission: 'admin.manage' },
    { to: '/incident-monitor', label: 'لوحة مراقبة الحوادث والأعطال (Telemetry)', icon: AlertOctagon, color: 'text-rose-500', adminOnly: true, permission: 'admin.logs' },
    { to: '/security-logs', label: 'سجلات الأمان', icon: ScrollText, color: 'text-slate-400', adminOnly: true, permission: 'admin.logs' },
    { to: '/admin/audit-logs', label: 'سجل الرقابة والتدقيق (Audit Trail)', icon: ShieldCheck, color: 'text-emerald-400', adminOnly: true, permission: 'admin.logs' },
    { to: '/recycle-bin', label: 'سلة المحذوفات', icon: Trash2, color: 'text-slate-400', adminOnly: true, permission: 'admin.manage' },
    { to: '/data-migration', label: 'مركز ترحيل البيانات', icon: Database, color: 'text-slate-400', adminOnly: true, permission: 'admin.manage' },
    { to: '/settings', label: 'إعدادات المنشأة', icon: Settings, color: 'text-slate-400', adminOnly: true, permission: 'admin.manage' },
    { to: '/user-guide', label: 'دليل الاستخدام', icon: BookOpen, color: 'text-blue-400' },
  ];

  // تصفية العناصر بناءً على الأدوار والموديولات المتاحة
  const filteredItems = React.useMemo(() => navItems.filter(item => {
    if (item.type === 'section') return true;
    const isAdminRole = isSuperAdmin || (userRole as string) === 'admin' || (userRole as string) === 'manager' || (userRole as string) === 'owner';
    if (item.superAdminOnly && !isSuperAdmin) return false;
    if (item.adminOnly && !isAdminRole) return false;
    
    // 🛡️ فحص اشتراك المنشأة في الموديول على مستوى باقة الـ SaaS
    if (item.module && !isModuleAllowed(item.module)) return false;

    // 🌟 القاعدة العامة الشاملة (Universal Dynamic RBAC Architecture):
    // إذا كان للمستخدم أي صلاحية صريحة على هذا العنصر (سواء من صلاحيات المستخدم المباشرة user_permissions أو صلاحيات الدور)،
    // فيتم إظهار العنصر فوراً دون منعه بأي قيود حصرية للدور!
    if (item.permission) {
      const [mod, act] = item.permission.split('.');
      if (can(mod, act)) {
        return true;
      }
    }

    // 🛡️ إتاحة مسارات وسلسلة الاعتمادات للمديرين والمدير المالي ورؤساء الحسابات ومسؤولي الاعتماد
    if (item.to === '/approval-workflows') {
      const roleStr = String(userRole || '').toLowerCase();
      const approverRoles = [
        'admin', 'super_admin', 'manager', 'owner', 
        'finance_manager', 'financial_manager', 'accountant', 
        'bakery_cfo', 'bakery_cost_controller', 
        'purchase_manager', 'factory_manager', 'warehouse_manager', 'sales_manager'
      ];
      return Boolean(
        isSuperAdmin || 
        approverRoles.includes(roleStr) || 
        can('admin', 'manage') || 
        can('accounting', 'view') || 
        can('accounting', 'manage') ||
        can('workflow', 'view') ||
        can('workflow', 'manage')
      );
    }

    // إتاحة الوصول المباشر لتقرير حركة الصندوق وكشف الحساب لمن يملك صلاحيتهما المباشرة
    if (item.to === '/cash-flow-report' && can('reports', 'cash_bank_movement')) return true;
    if (item.to === '/multi-currency-statement' && can('reports', 'multi_currency_statement')) return true;

    // 🍽️ إحكام عزل شاشات كاشير المطعم ونقاط البيع (Restaurant POS Cashier Lockdown)
    if (userRole === 'restaurant_cashier' || userRole === 'retail_cashier' || userRole === 'bakery_cashier' || userRole === 'cashier') {
      const allowedCashierPaths = ['/pos', '/retail-pos', '/bakery-pos'];
      return Boolean(item.to && allowedCashierPaths.includes(item.to));
    }

    // 🛒 مشرف ورئيس الكاشيرية (POS & Retail Supervisor)
    if (userRole === 'pos_supervisor' || userRole === 'retail_supervisor') {
      const allowedSupervisorPaths = [
        '/retail-pos', 
        '/bakery-pos',
        '/pos', 
        '/retail/price-checker', 
        '/retail/promotions', 
        '/retail/customer-display', 
        '/inventory/expiry-radar', 
        '/inventory/shelf-restock', 
        '/inventory/replenishment',
        '/inventory/pda-stocktaking',
        '/invoices-list', 
        '/sales-returns-list', 
        '/reports/sales-by-user',
        '/reports/cashier-sales',
        '/pos/shifts-history',
        '/sales-reports'
      ];
      return Boolean(item.to && allowedSupervisorPaths.includes(item.to));
    }

    // 🍽️ كابتن الصالة والويتر المحمول
    if (userRole === 'restaurant_waiter') {
      return item.to === '/restaurant/waiter';
    }

    // 🍽️ طاهي المحطة والمطبخ
    if (userRole === 'restaurant_cook' || (userRole as string) === 'chef') {
      return item.to === '/kds';
    }

    // 🍽️ شيف المطبخ التنفيذي ومسؤول التشغيل
    if (userRole === 'restaurant_chef') {
      const allowedChefPaths = ['/kds', '/restaurant/expo', '/restaurant/stations', '/kitchen-end-day', '/restaurant/butchering-yield'];
      return Boolean(item.to && allowedChefPaths.includes(item.to));
    }

    // 🍽️ كابتن التوصيل والديليفري
    if (userRole === 'restaurant_driver') {
      return item.to === '/restaurant/driver-dispatch';
    }

    // 👥 مسؤول وموظف الموارد البشرية وشؤون الموظفين (HR Specialist)
    if (userRole === 'hr' || userRole === 'hr_officer') {
      const allowedHrPaths = [
        '/hr/dashboard',
        '/employees',
        '/hr/biometrics',
        '/hr/shifts',
        '/hr/attendance',
        '/hr/leaves',
        '/hr/penalties',
        '/payroll-run',
        '/employee-advances',
        '/hr/end-of-service',
        '/payroll-report',
        '/employee-statement',
        '/employee-reports',
        '/user-guide'
      ];
      return Boolean(item.to && allowedHrPaths.includes(item.to));
    }

    // 🏟️ تصفية ذكية للأدوار التخصصية لقطاع الاستاد
    if (userRole && typeof userRole === 'string' && userRole.startsWith('stadium_')) {
      if (!item.to || !item.to.startsWith('/stadium')) {
        return false;
      }
      if (userRole === 'stadium_gate_security') {
        return item.to === '/stadium/gate-scanner';
      }
      if (userRole === 'stadium_booking_officer') {
        return ['/stadium/bookings', '/stadium/facilities', '/stadium/reports/occupancy'].includes(item.to);
      }
      if (userRole === 'stadium_receptionist') {
        return ['/stadium/members', '/stadium/bookings', '/stadium/programs', '/stadium/gate-scanner', '/stadium/reports/member-aging'].includes(item.to);
      }
      if (userRole === 'stadium_maintenance_lead') {
        return ['/stadium/maintenance', '/stadium/facilities'].includes(item.to);
      }
      if (userRole === 'stadium_sports_supervisor') {
        return ['/stadium/programs', '/stadium/coaches', '/stadium/tournaments', '/stadium/reports/program-profit'].includes(item.to);
      }
      if (userRole === 'stadium_director') {
        return true; // صلاحية كاملة على كل شاشات الاستاد
      }
    }

    // Check module allowance (SaaS level)
    if (item.module && !isModuleAllowed(item.module)) return false;
    
    // Granular permission check
    if (item.permission) {
        const [module, action] = item.permission.split('.');
        if (!can(module, action)) return false;
    }

    return true;
  }), [isSuperAdmin, userRole, allowedModules, organization, can]);


  // إخفاء العناوين (Sections) التي لا تحتوي على عناصر تحتها
  const visibleItems = React.useMemo(() => filteredItems.filter((item, idx) => {
    if (item.type !== 'section') return true;
    const nextItem = filteredItems[idx + 1];
    return nextItem && nextItem.type !== 'section';
  }), [filteredItems]);

  // تحويل القائمة المسطحة إلى هيكل شجري للموديولات لتسهيل عرضها كقوائم منسدلة
  const groupedItems = React.useMemo(() => {
    const groups: any[] = [];
    let currentSection: Record<string, any> | null = null;

    visibleItems.forEach(item => {
      if (item.type === 'section') {
        currentSection = { ...item, children: [] };
        groups.push(currentSection);
      } else if (currentSection) {
        currentSection.children.push(item);
      } else {
        groups.push(item);
      }
    });
    return groups.filter(g => g.type !== 'section' || (Array.isArray(g.children) && g.children.length > 0));
  }, [visibleItems]);

  // فلترة العناصر والأقسام بناءً على كلمة البحث السريع
  const displayedGroups = React.useMemo(() => {
    if (!searchTerm.trim()) return groupedItems;
    const term = searchTerm.trim().toLowerCase();

    return groupedItems
      .map(group => {
        if (group.type === 'section') {
          const matchingChildren = group.children?.filter((child: Record<string, any>) =>
            child.label?.toLowerCase().includes(term) ||
            group.label?.toLowerCase().includes(term)
          );
          if (matchingChildren && matchingChildren.length > 0) {
            return { ...group, children: matchingChildren };
          }
          return null;
        } else {
          return group.label?.toLowerCase().includes(term) ? group : null;
        }
      })
      .filter(Boolean);
  }, [groupedItems, searchTerm]);

  const toggleSection = (label: string) => {
    setOpenSection(openSection === label ? null : label);
  };

  return (
    <>
      {/* 📱 الغطاء المعتم الخلفي للأجهزة اللوحية والمحمول (Mobile Backdrop Overlay) */}
      {isMobileOpen && (
        <div 
          className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs z-40 lg:hidden transition-opacity duration-300 animate-in fade-in"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      {/* 🧭 القائمة الجانبية (ثابتة في سطح المكتب lg ومتحركة كدرج انزلاقي في الموبايل) */}
      <aside 
        className={`
          fixed inset-y-0 right-0 z-50 w-72 max-w-[85vw] bg-slate-100 text-blue-900 flex flex-col p-4 h-full shadow-lg overflow-y-auto custom-scrollbar border-l border-slate-200/90 transition-all duration-300 ease-in-out
          lg:static lg:h-screen lg:sticky lg:top-0 lg:translate-x-0 lg:z-auto
          ${isDesktopCollapsed && !isMobileOpen ? '!hidden' : 'lg:w-64'}
          ${isMobileOpen ? '!flex translate-x-0' : 'translate-x-full lg:translate-x-0'}
        `} 
        dir="rtl"
      >
        {/* 🌟 هوية وشعار TriPro ERP المحدثة مع زر إغلاق للموبايل */}
        <div className="flex items-center justify-between mb-4 px-2 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 via-indigo-600 to-blue-700 flex items-center justify-center shadow-lg shadow-blue-500/30 ring-1 ring-white/20 shrink-0">
              <Layers className="text-white w-5 h-5" />
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className="text-lg font-black text-blue-950 tracking-tight">TriPro</span>
                <span className="text-lg font-black text-blue-600">ERP</span>
              </div>
              <span className="text-[9px] font-black uppercase tracking-widest text-blue-600/80">
                ENTERPRISE • v7.0
              </span>
            </div>
          </div>

          {/* ❌ زر إغلاق القائمة في الموبايل والتابلت */}
          <button
            type="button"
            onClick={onCloseMobile}
            className="lg:hidden p-2 text-slate-500 hover:text-blue-700 rounded-xl hover:bg-slate-200 transition-colors"
            title="إغلاق القائمة الجانبية"
          >
            <X size={20} />
          </button>
        </div>

      {/* 🔍 حقل البحث السريع في الشاشات والقوائم */}
      <div className="relative mb-3 px-1 shrink-0">
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="بحث في الشاشات (مثال: قيود، فواتير)..."
          className="w-full bg-white border border-slate-200/90 rounded-xl py-2 pr-8 pl-7 text-xs text-blue-950 placeholder-slate-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 shadow-2xs transition-all"
        />
        <Search size={14} className="absolute right-3 top-2.5 text-blue-500 pointer-events-none" />
        {searchTerm && (
          <button
            onClick={() => setSearchTerm('')}
            className="absolute left-2.5 top-2 text-slate-400 hover:text-blue-700 p-0.5 rounded-full"
            title="مسح البحث"
          >
            <X size={13} />
          </button>
        )}
      </div>

      {/* ⚡ الوصول السريع للشاشات الأخيرة */}
      {!searchTerm && recentRoutes.length > 0 && (
        <div className="mb-3 px-1 shrink-0">
          <div className="flex items-center justify-between text-[10px] font-black text-slate-500 mb-1.5 px-1 uppercase tracking-wider">
            <span className="flex items-center gap-1 text-blue-600">
              <Sparkles size={11} /> وصول سريع
            </span>
            <button 
              onClick={() => {
                setRecentRoutes([]);
                try { secureStorage.removeItem('tripro_recent_routes'); } catch (_) {}
              }}
              className="text-[9px] text-slate-400 hover:text-blue-600 transition-colors"
              title="مسح سجل الوصول السريع"
            >
              مسح
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {recentRoutes.map(item => {
              const isActive = location.pathname === item.path;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  onMouseEnter={() => prefetchRoute(item.path)}
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-bold truncate transition-all ${
                    isActive 
                      ? 'bg-blue-600 text-white shadow-2xs' 
                      : 'bg-white text-blue-900 hover:bg-blue-50 hover:text-blue-700 border border-slate-200/90 shadow-2xs'
                  }`}
                  title={item.label}
                >
                  <History size={11} className={`shrink-0 ${isActive ? "text-white" : "text-blue-500"}`} />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      )}
      
      <nav className="flex-1">
        <ul className="space-y-1">
          {displayedGroups.length === 0 ? (
            <div className="text-center py-8 px-2 text-slate-500">
              <Search className="w-8 h-8 mx-auto mb-2 opacity-30 text-sky-400" />
              <p className="text-xs font-bold text-slate-400">لا توجد شاشات مطابقة</p>
              <p className="text-[10px] text-slate-500 mt-1">جرّب البحث بكلمة أخرى</p>
            </div>
          ) : (
            displayedGroups.map((item, index) => {
              if (item.type === 'section') {
                const isOpen = Boolean(searchTerm.trim()) || openSection === item.label;
                const hasActiveChild = item.children?.some((child: Record<string, any>) => location.pathname === child.to);
              
              return (
                <li key={`section-${index}`} className="pt-2">
                  <button 
                    onClick={() => toggleSection(item.label)}
                    aria-expanded={isOpen}
                    className={`w-full flex items-center justify-between p-2.5 rounded-xl transition-all font-bold hover:bg-slate-200/60 group cursor-pointer ${isOpen || hasActiveChild ? 'bg-blue-50 text-blue-900 border border-blue-200/80 shadow-2xs' : 'text-blue-900/90'}`}
                  >
                    <span className="text-xs font-black uppercase tracking-widest leading-none">
                      {item.label}
                    </span>
                    <ChevronLeft size={14} className={`transition-transform duration-300 ${isOpen ? '-rotate-90 text-blue-600' : 'text-blue-400/80 group-hover:text-blue-600'}`} />
                  </button>
                  
                  {(isOpen || hasActiveChild) && (
                    <ul className="mt-1 mr-2 space-y-1 border-r-2 border-blue-200/80 pr-3 animate-in slide-in-from-right-1 duration-200">
                      {item.children.map((child: Record<string, any>) => {
                        const isActive = location.pathname === child.to;
                        return (
                          <li key={child.to}>
                            <Link 
                              to={child.to} 
                              onMouseEnter={() => prefetchRoute(child.to)} 
                              className={`flex items-center gap-3 p-2 rounded-lg transition-all font-bold text-xs ${
                                isActive 
                                  ? 'bg-blue-600 text-white shadow-xs' 
                                  : 'text-blue-800 hover:text-blue-950 hover:bg-blue-50/80'
                              }`}
                            >
                              <child.icon size={14} className={isActive ? "text-white" : (child.color ? child.color.replace("400", "600") : "text-blue-600")} />
                              <span className="truncate">{child.label}</span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            }

            const isActive = location.pathname === item.to;

            return (
              <li key={item.to}>
                <Link 
                  to={item.to} 
                  onMouseEnter={() => prefetchRoute(item.to)} 
                  className={`flex items-center gap-3 p-2.5 rounded-xl transition-all font-bold group ${
                    isActive 
                      ? 'bg-blue-600 text-white shadow-sm' 
                      : 'hover:bg-slate-200/60 text-blue-900 hover:text-blue-950'
                  }`}
                >
                  <div className={`p-1.5 rounded-lg transition-colors ${
                    isActive ? 'bg-white/20' : 'bg-white text-blue-600 shadow-2xs group-hover:bg-blue-50'
                  }`}>
                    <item.icon size={18} className={isActive ? "text-white" : (item.color ? item.color.replace("400", "600") : "text-blue-600")} />
                  </div>
                  <span className="text-sm">{item.label}</span>
                </Link>
              </li>
            );
          }))}
        </ul>
      </nav>

      {/* Super Admin Organization Selector */}
      {isSuperAdmin && (
        <div className="mt-4 pt-4 border-t border-slate-200 shrink-0">
          <div className="px-2 mb-2">
            <label className="block text-[10px] font-black uppercase tracking-widest mb-1 text-blue-900">
              الشركة النشطة (تحكم عالمي)
            </label>
            <select
              value={currentSelectedOrgId || (organizations && organizations.length > 0 ? organizations[0]?.id : '')}
              onChange={(e) => setCurrentSelectedOrgId(e.target.value || null)}
              className="w-full bg-white border border-slate-200 text-blue-900 text-xs p-2 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 font-bold shadow-2xs"
            >
              <option value="">-- اختر شركة لعرض بياناتها --</option>
              {organizations && organizations.length > 0 ? organizations.map((org: { id: string; name: string }) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              )) : (
                <option disabled>لا توجد شركات مسجلة</option>
              )}
            </select>
          </div>
        </div>
      )}

      {/* معلومات المستخدم في الأسفل */}
      <div className="mt-auto pt-4 border-t border-slate-200 shrink-0">
        <div className="flex items-center gap-3 p-2 rounded-2xl bg-white border border-slate-200/90 shadow-2xs">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-500 via-indigo-600 to-blue-700 flex items-center justify-center font-black text-white shadow-md shrink-0">
            {currentUser?.full_name?.charAt(0) || 'U'}
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-xs font-bold truncate text-blue-950">
              {currentUser?.full_name || 'مستخدم النظام'}
            </span>
            <span className="text-[10px] text-blue-600 font-bold truncate uppercase tracking-tight">
              {userRole === 'super_admin' ? 'مدير المنصة' : userRole}
            </span>
          </div>
        </div>
      </div>
    </aside>
    </>
  );
};

export default Sidebar;