import { useAuth } from '../../../../context/AuthContext';
import { secureStorage } from '../../../../utils/securityMiddleware';
import React from 'react';
import { 
  ShoppingCart, 
  Scale, 
  Wifi, 
  WifiOff, 
  User, 
  Banknote, 
  RotateCcw, 
  ShieldCheck, 
  Monitor, 
  Pause, 
  RefreshCw, 
  Lock,
  Utensils,
  LogOut,
  Cake,
  LayoutGrid,
  Warehouse,
  CalendarCheck
} from 'lucide-react';
import './retailPosLayout.css';

export interface RetailPosHeaderProps {
  scaleReading: { connected: boolean; weight: number };
  onOpenScaleModal: () => void;
  isOnline: boolean;
  activeShift: any;
  currentUser: any;
  selectedTerminal: any;
  shiftFinancials: { drawerCash: number };
  currencySymbol: string;
  onOpenReturnModal: () => void;
  onOpenBadgePrint: () => void;
  onOpenCashDrop: () => void;
  onOpenBookingsReport?: () => void;
  onOpenHeldModal: () => void;
  heldOrdersCount: number;
  onSyncProducts: () => void;
  isSyncingProducts: boolean;
  onOpenCloseShiftModal: () => void;
  isPastryTouchMode?: boolean;
  onTogglePastryTouchMode?: () => void;
  activeWarehouseName?: string | null;
  hasExplicitTerminalWarehouse?: boolean;
}

export const RetailPosHeader: React.FC<RetailPosHeaderProps> = ({
  scaleReading,
  onOpenScaleModal,
  isOnline,
  activeShift,
  currentUser,
  selectedTerminal,
  shiftFinancials,
  currencySymbol,
  onOpenReturnModal,
  onOpenBadgePrint,
  onOpenCashDrop,
  onOpenBookingsReport,
  onOpenHeldModal,
  heldOrdersCount,
  onSyncProducts,
  isSyncingProducts,
  onOpenCloseShiftModal,
  isPastryTouchMode,
  onTogglePastryTouchMode,
  activeWarehouseName,
  hasExplicitTerminalWarehouse = false
}) => {
  const { logout } = useAuth();
  const [confirmingLogout, setConfirmingLogout] = React.useState(false);

  const cashierDisplayName = currentUser?.full_name || currentUser?.name || currentUser?.username || 'الكاشير';
  const canSwitchToRestaurantPos = [
    'admin',
    'manager',
    'owner',
    'super_admin',
    'pos_supervisor',
    'retail_supervisor',
    'restaurant_cashier',
    'cashier',
  ].includes(String(currentUser?.role || '').toLowerCase());

  const handleLogout = async () => {
    if (!confirmingLogout) {
      setConfirmingLogout(true);
      return;
    }
    try {
      await logout();
    } catch {
      window.location.hash = '/login';
      window.location.reload();
    }
  };
  return (
    <header className="pos-header bg-slate-950/80 backdrop-blur border-b border-slate-800 flex flex-wrap justify-between items-center shadow-lg sticky top-0 z-40 print:hidden">
      <div className="pos-header-brand flex items-center shrink-0">
        <div className={`pos-header-logo rounded-xl flex items-center justify-center shadow-lg shrink-0 ${
          isPastryTouchMode
            ? 'bg-amber-500 shadow-amber-500/20'
            : 'bg-indigo-600 shadow-indigo-500/20'
        }`}>
          {isPastryTouchMode ? (
            <Cake className="text-slate-950" size={20} />
          ) : (
            <ShoppingCart className="text-white" size={20} />
          )}
        </div>
        <div>
          <h1 className="pos-header-title font-black tracking-tight text-white whitespace-nowrap">
            {isPastryTouchMode ? 'نقطة بيع الحلواني (تاتش)' : 'نقطة بيع التجزئة السريعة'}
          </h1>
          <span className={`pos-header-subtitle block font-bold whitespace-nowrap ${isPastryTouchMode ? 'text-amber-400' : 'text-indigo-400'}`}>
            {isPastryTouchMode ? 'وضع الحلواني واللمس + الميزان والباركود' : 'TriPro ERP V52.0 (هايبرماركت)'}
          </span>
        </div>
      </div>

      {/* Network & Active Shift Indicators */}
      <div className="pos-header-controls flex flex-wrap items-center">
        {/* 🎂 Toggle Pastry Touch Grid vs Classic Barcode Mode */}
        {onTogglePastryTouchMode && (
          <button
            type="button"
            onClick={onTogglePastryTouchMode}
            className={`pos-header-btn flex items-center gap-1 rounded-full font-black transition-all border ${
              isPastryTouchMode
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/50 hover:bg-amber-500/30'
                : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
            }`}
            title={isPastryTouchMode ? 'التبديل إلى وضع الباركود الكلاسيكي (هايبرماركت)' : 'التبديل إلى وضع الحلواني واللمس بالأقسام'}
          >
            <LayoutGrid size={13} />
            <span>{isPastryTouchMode ? 'وضع الحلواني (تاتش)' : 'تفعيل وضع التاتش'}</span>
          </button>
        )}

        {/* ⚖️ Live Scale Connection Badge */}
        <button
          onClick={onOpenScaleModal}
          className={`pos-header-btn flex items-center gap-1 rounded-full font-black transition-all ${
            scaleReading.connected
              ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-800 animate-pulse'
              : 'bg-slate-900 text-slate-400 border border-slate-800 hover:border-slate-700'
          }`}
          title="ربط الميزان الإلكتروني المباشر (Direct Serial Scale)"
        >
          <Scale size={13} className={scaleReading.connected ? 'text-emerald-400' : 'text-slate-500'} />
          <span>
            {scaleReading.connected ? `${scaleReading.weight.toFixed(3)} كجم` : 'ربط الميزان'}
          </span>
        </button>

        <div className={`pos-header-btn flex items-center gap-1.5 rounded-full font-black transition-all ${
          isOnline ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-800' : 'bg-amber-950/80 text-amber-400 border border-amber-800'
        }`}>
          {isOnline ? (
            <>
              <Wifi size={13} className="animate-pulse shrink-0" /> <span>متصل بالإنترنت</span>
            </>
          ) : (
            <>
              <WifiOff size={13} className="shrink-0" /> <span>وضع أوفلاين</span>
            </>
          )}
        </div>

        {activeShift && (
          <div className="pos-header-shift-bar bg-slate-900 border border-slate-800 rounded-xl text-xs max-w-full">
            <span className="pos-header-identity flex items-center gap-1 font-bold text-slate-300 truncate" title={cashierDisplayName}>
              <User size={13} className="text-slate-400 shrink-0" />
              <span className="truncate">{cashierDisplayName}</span>
            </span>
            <span className="pos-header-identity text-indigo-400 font-black truncate" title={selectedTerminal?.name}>
              {selectedTerminal?.name}
            </span>
            <span
              className={`pos-header-btn flex items-center gap-1 rounded-lg font-bold border text-[11px] truncate max-w-[165px] ${
                activeWarehouseName && hasExplicitTerminalWarehouse
                  ? 'bg-cyan-950/80 border-cyan-800/70 text-cyan-300'
                  : 'bg-amber-950/80 border-amber-700/70 text-amber-300'
              }`}
              title={
                activeWarehouseName
                  ? hasExplicitTerminalWarehouse
                    ? `المستودع المرتبط بنقطة البيع: ${activeWarehouseName}`
                    : `تنبيه: نقطة البيع تستخدم المستودع الافتراضي (${activeWarehouseName}) — يُفضل ربط المستودع المخصص لها من الإعدادات`
                  : 'تنبيه: لا يوجد مستودع مرتبط بنقطة البيع'
              }
            >
              <Warehouse size={12} className="shrink-0" />
              <span className="truncate">{activeWarehouseName || 'بدون مستودع'}</span>
            </span>
            <span className="h-3.5 w-px bg-slate-800 shrink-0" />

            {/* 💵 Live Cash Drawer Balance Badge */}
            <div 
              className="pos-header-btn flex items-center gap-1 bg-emerald-950/90 border border-emerald-800/80 rounded-lg font-bold text-emerald-400 shadow-sm"
              title={`الرصيد التقديري في الدرج: ${shiftFinancials.drawerCash.toFixed(2)} ${currencySymbol}`}
            >
              <Banknote size={13} className="text-emerald-400 shrink-0" />
              <span>الدرج: <span className="font-mono">{shiftFinancials.drawerCash.toFixed(2)}</span> {currencySymbol}</span>
            </div>

            {/* 🔄 POS Returns */}
            <button 
              onClick={onOpenReturnModal}
              className="pos-header-btn bg-blue-950/80 border border-blue-900/50 hover:bg-blue-900 text-blue-300 rounded-lg flex items-center gap-1 font-bold transition-all"
              title="مرتجع مبيعات (يتطلب تمرير كارت باركود المشرف أو إدخال الرمز)"
            >
              <RotateCcw size={12} />
              <span>مرتجع (F3)</span>
            </button>

            {/* 🪪 Supervisor Badge Print Button */}
            {['admin', 'manager', 'owner', 'super_admin', 'pos_supervisor', 'retail_supervisor', 'bakery_branch_supervisor'].includes(currentUser?.role || '') && (
              <button 
                onClick={onOpenBadgePrint}
                className="pos-header-btn bg-indigo-950/80 border border-indigo-900/50 hover:bg-indigo-900 text-indigo-300 rounded-lg flex items-center gap-1 font-bold transition-all"
                title="طباعة شارة باركود المشرف / الهيد كاشير"
              >
                <ShieldCheck size={12} />
                <span>كارت المشرف</span>
              </button>
            )}

            {/* 💵 Cash Drop */}
            <button 
              onClick={onOpenCashDrop}
              className="pos-header-btn bg-amber-950/80 border border-amber-900/50 hover:bg-amber-900 text-amber-300 rounded-lg flex items-center gap-1 font-bold transition-all"
              title="سحب نقدية / عهدة / مصروف / استلام عربون حجز"
            >
              <Banknote size={12} />
              <span>الدرج والعربون</span>
            </button>

            {/* 📅 Cashier Bookings & Fulfillment Report */}
            {onOpenBookingsReport && (
              <button
                onClick={onOpenBookingsReport}
                className="pos-header-btn bg-teal-950/80 border border-teal-800/70 hover:bg-teal-900 text-teal-300 rounded-lg flex items-center gap-1 font-bold transition-all"
                title="تقرير حجوزات العملاء (المنفذ والغير منفذ والملغي)"
              >
                <CalendarCheck size={12} />
                <span>الحجوزات</span>
              </button>
            )}

            {/* 📺 Dual-Screen Customer Display */}
            <button 
              onClick={() => window.open('#/retail/customer-display', 'TriProCustomerDisplay', 'width=1200,height=800')}
              className="pos-header-btn bg-purple-950/80 border border-purple-900/50 hover:bg-purple-900 text-purple-300 rounded-lg flex items-center gap-1 font-bold transition-all"
              title="فتح شاشة العميل الخلفية (Dual Screen)"
            >
              <Monitor size={12} />
              <span>شاشة العميل</span>
            </button>

            <button 
              onClick={onOpenHeldModal}
              className="pos-header-btn bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-300 rounded-lg flex items-center gap-1 font-bold transition-all"
            >
              <Pause size={12} /> 
              <span>المعلقة (F7)</span>
              {heldOrdersCount > 0 && (
                <span className="bg-amber-500 text-slate-950 text-[10px] px-1.5 py-0.2 rounded-full font-black">
                  {heldOrdersCount}
                </span>
              )}
            </button>

            <button 
              onClick={onSyncProducts} 
              disabled={isSyncingProducts}
              className="pos-header-btn bg-slate-800 border border-slate-700 hover:bg-slate-700 disabled:opacity-50 text-slate-300 rounded-lg flex items-center gap-1 font-bold transition-all"
            >
              <RefreshCw size={12} className={isSyncingProducts ? 'animate-spin' : ''} /> 
              {isSyncingProducts ? 'جاري التحديث...' : 'تحديث'}
            </button>

            <button 
              onClick={onOpenCloseShiftModal} 
              className="pos-header-btn bg-red-950/80 border border-red-900/50 hover:bg-red-900 text-red-400 rounded-lg flex items-center gap-1 font-bold transition-all"
            >
              <Lock size={12} /> إغلاق
            </button>

            {/* 🍽️ التبديل السريع لكاشير المطعم والكافيهات (متاح فقط للمشرفين وكاشير المطاعم/العام) */}
            {canSwitchToRestaurantPos && (
              <button 
                onClick={() => {
                  try { secureStorage.setItem('tripro_default_pos_mode', 'restaurant'); } catch {}
                  window.location.hash = '#/pos';
                }}
                className="pos-header-btn bg-amber-950/80 border border-amber-900/50 hover:bg-amber-900 text-amber-300 rounded-lg flex items-center gap-1 font-bold transition-all"
                title="التبديل إلى كاشير المطاعم ونقاط بيع الصالة والسفري"
              >
                <Utensils size={12} />
                <span>كاشير المطعم</span>
              </button>
            )}

            {/* 🏢 العودة للنظام العام للمشرفين والمدراء */}
            {['admin', 'manager', 'owner', 'super_admin', 'accountant', 'cfo', 'bakery_branch_supervisor', 'bakery_cost_controller', 'bakery_cfo'].includes(currentUser?.role || '') && (
              <button 
                onClick={() => { window.location.hash = '#/dashboard'; }}
                className="pos-header-btn bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-300 rounded-lg flex items-center gap-1 font-bold transition-all"
                title="العودة للوحة الإدارة العامة ERP"
              >
                <span>لوحة الإدارة</span>
              </button>
            )}
          </div>
        )}
        {!activeShift && (
          <span className="pos-header-btn text-slate-300 font-bold flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-xl">
            <User size={13} className="text-slate-400" />
            {cashierDisplayName}
          </span>
        )}

        {/* 🚪 زر تسجيل الخروج وتبديل المستخدم */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleLogout}
            className={`pos-header-btn rounded-xl flex items-center gap-1 font-bold transition-all shadow-xs border ${
              confirmingLogout
                ? 'bg-rose-600 border-rose-500 text-white hover:bg-rose-500'
                : 'bg-rose-950/80 border-rose-900/60 hover:bg-rose-900 text-rose-300'
            }`}
            title={activeShift ? 'يوصى بإغلاق الوردية أولاً، أو اضغط للتأكيد لتسليم الجهاز لمستخدم آخر' : 'تسجيل الخروج والعودة لشاشة الدخول بيوزر آخر'}
          >
            <LogOut size={13} />
            <span>{confirmingLogout ? (activeShift ? 'تأكيد الخروج (الوردية مفتوحة)' : 'تأكيد الخروج') : 'خروج'}</span>
          </button>
          {confirmingLogout && (
            <button
              type="button"
              onClick={() => setConfirmingLogout(false)}
              className="pos-header-btn bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-bold border border-slate-700"
            >
              إلغاء
            </button>
          )}
        </div>
      </div>
    </header>
  );
};

export default RetailPosHeader;
