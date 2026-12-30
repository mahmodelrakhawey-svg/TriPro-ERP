import React, { useState, useEffect, useCallback } from 'react';
import {
  CentralLoyaltyCustomerRow,
  CentralLoyaltySettings,
  DEFAULT_CENTRAL_LOYALTY_SETTINGS,
  loyaltyService,
} from '../../../../services/loyaltyService';
import { useToast } from '../../../../context/ToastContext';
import { useAccounting } from '../../../../context/AccountingContext';
import { getActiveOrgIdSync, resolveActiveOrgId } from '../../../../services/tenantContext';
import {
  Gift,
  Coins,
  Users,
  Settings2,
  Search,
  ShieldCheck,
  RefreshCw,
  Loader2,
  CalendarCheck,
  ShoppingBag,
} from 'lucide-react';

export const LoyaltyProgramManager: React.FC = () => {
  const { showToast } = useToast();
  const { currentUser, currentSelectedOrgId } = useAccounting();
  const [config, setConfig] = useState<CentralLoyaltySettings>(DEFAULT_CENTRAL_LOYALTY_SETTINGS);
  const [customers, setCustomers] = useState<CentralLoyaltyCustomerRow[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [activeTab, setActiveTab] = useState<'leaderboard' | 'settings'>('leaderboard');
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const resolveOrgId = useCallback(async () => {
    const sync = getActiveOrgIdSync(currentSelectedOrgId) || currentUser?.organization_id;
    if (sync) return sync;
    return await resolveActiveOrgId(currentSelectedOrgId);
  }, [currentSelectedOrgId, currentUser?.organization_id]);

  const loadData = useCallback(async (searchOverride?: string) => {
    setIsLoading(true);
    try {
      const orgId = await resolveOrgId();
      const [cfg, dbCustomers] = await Promise.all([
        loyaltyService.fetchCentralConfig(orgId),
        loyaltyService.fetchCentralCustomers(orgId, searchOverride ?? searchTerm),
      ]);
      setConfig(cfg);
      setCustomers(dbCustomers);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('تعذر تحميل بيانات برنامج الولاء: ' + msg, 'error');
    } finally {
      setIsLoading(false);
    }
  }, [resolveOrgId, searchTerm, showToast]);

  useEffect(() => {
    void loadData('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSelectedOrgId]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const orgId = await resolveOrgId();
      const saved = await loyaltyService.saveCentralConfig(orgId, config);
      setConfig(saved);
      showToast('تم حفظ إعدادات برنامج الولاء في قاعدة البيانات بنجاح 🎯', 'success');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('خطأ في الحفظ: ' + msg, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const filteredCustomers = customers.filter(
    (a) =>
      a.customerName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      a.customerPhone.includes(searchTerm)
  );

  const totalPointsInCirculation = customers.reduce((sum, a) => sum + a.loyaltyPoints, 0);
  const totalBookingsLinked = customers.reduce((sum, a) => sum + a.totalBookings, 0);

  const getTierBadge = (tier: string) => {
    switch (tier) {
      case 'PLATINUM':
        return <span className="px-2.5 py-1 rounded-full text-xs font-black bg-purple-100 text-purple-800 inline-flex items-center gap-1">💎 بلاتيني</span>;
      case 'GOLD':
        return <span className="px-2.5 py-1 rounded-full text-xs font-black bg-amber-100 text-amber-800 inline-flex items-center gap-1">🥇 ذهبي</span>;
      case 'SILVER':
        return <span className="px-2.5 py-1 rounded-full text-xs font-black bg-slate-200 text-slate-700 inline-flex items-center gap-1">🥈 فضي</span>;
      default:
        return <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-900 inline-flex items-center gap-1">🥉 برونزي</span>;
    }
  };

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-7xl mx-auto animate-in fade-in">
      {/* Header */}
      <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm flex flex-wrap justify-between items-center gap-4">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-gradient-to-br from-purple-600 to-indigo-700 rounded-2xl text-white shadow-md">
            <Gift className="w-8 h-8" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-2xl font-black text-slate-800">برنامج ولاء العملاء ونقاط البيع</h2>
              <span className={`text-xs px-2.5 py-0.5 rounded-full font-bold ${config.isEnabled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>
                {config.isEnabled ? 'مفعّل على مستوى الفروع' : 'متوقف مؤقتاً'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              اكتساب واستبدال النقاط تلقائياً في الكاشير، مع ربط عملاء الحجوزات في قاعدة البيانات المركزية
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setActiveTab(activeTab === 'leaderboard' ? 'settings' : 'leaderboard')}
            className="px-4 py-2.5 border border-slate-200 text-slate-700 hover:bg-slate-50 rounded-xl text-xs font-bold flex items-center gap-2 transition"
          >
            <Settings2 className="w-4 h-4 text-purple-600" />
            {activeTab === 'leaderboard' ? 'إعدادات وقواعد النقاط' : 'قائمة العملاء والنقاط'}
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-sm">
          <div className="flex justify-between items-center mb-1">
            <span className="text-xs font-bold text-slate-500">إجمالي العملاء المسجلين</span>
            <Users className="w-4 h-4 text-purple-600" />
          </div>
          <span className="text-3xl font-black text-slate-800 font-mono">{customers.length}</span>
          <span className="text-xs text-slate-400 block mt-1">شاملاً عملاء الفواتير والحجوزات</span>
        </div>

        <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-sm">
          <div className="flex justify-between items-center mb-1">
            <span className="text-xs font-bold text-slate-500">النقاط المتاحة للعملاء</span>
            <Coins className="w-4 h-4 text-amber-500" />
          </div>
          <span className="text-3xl font-black text-amber-600 font-mono">
            {totalPointsInCirculation.toLocaleString()}
          </span>
          <span className="text-xs text-slate-400 block mt-1">
            قيمتها عند الاستبدال: {(totalPointsInCirculation * config.pointRedemptionValue).toFixed(2)} ج
          </span>
        </div>

        <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-sm">
          <div className="flex justify-between items-center mb-1">
            <span className="text-xs font-bold text-slate-500">حجوزات مربوطة بعملاء</span>
            <CalendarCheck className="w-4 h-4 text-teal-600" />
          </div>
          <span className="text-3xl font-black text-teal-600 font-mono">
            {totalBookingsLinked}
          </span>
          <span className="text-xs text-slate-400 block mt-1">يستفيدون من النقاط عند الاستلام والسداد</span>
        </div>
      </div>

      {activeTab === 'leaderboard' ? (
        /* Leaderboard Tab */
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden space-y-4 p-5">
          <div className="flex flex-wrap justify-between items-center gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 absolute right-3.5 top-3 text-slate-400" />
              <input
                type="text"
                placeholder="ابحث باسم العميل أو رقم الموبايل..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-4 pr-10 py-2 border rounded-xl text-xs outline-none focus:ring-1 focus:ring-purple-500"
              />
            </div>

            <button
              onClick={() => void loadData()}
              disabled={isLoading}
              className="px-3 py-2 border rounded-xl text-slate-600 hover:bg-slate-50 text-xs flex items-center gap-1.5 font-bold"
            >
              {isLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} تحديث
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-100">
                <tr>
                  <th className="p-3.5">العميل</th>
                  <th className="p-3.5 text-center">المستوى (Tier)</th>
                  <th className="p-3.5 text-center">النقاط المتاحة</th>
                  <th className="p-3.5 text-center">قيمة الخصم</th>
                  <th className="p-3.5 text-center">الفواتير / الحجوزات</th>
                  <th className="p-3.5 text-left">إجمالي المشتريات</th>
                  <th className="p-3.5 text-center">آخر تعامل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {filteredCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-12 text-center text-slate-400 font-sans">
                      {isLoading ? 'جاري تحميل بيانات العملاء...' : 'لا توجد بيانات عملاء مطابقة حالياً'}
                    </td>
                  </tr>
                ) : (
                  filteredCustomers.map((acc) => (
                    <tr key={acc.customerId} className="hover:bg-slate-50 transition">
                      <td className="p-3.5 font-sans">
                        <span className="font-bold text-slate-800 text-sm block">{acc.customerName}</span>
                        <span className="text-[11px] text-slate-400">{acc.customerPhone || 'بدون هاتف'}</span>
                      </td>
                      <td className="p-3.5 text-center font-sans">
                        {getTierBadge(acc.tier)}
                      </td>
                      <td className="p-3.5 text-center font-bold text-amber-600 text-sm">
                        ⭐ {acc.loyaltyPoints.toLocaleString()}
                      </td>
                      <td className="p-3.5 text-center font-bold text-emerald-600 text-sm">
                        {(acc.loyaltyPoints * config.pointRedemptionValue).toFixed(2)} ج
                      </td>
                      <td className="p-3.5 text-center font-sans text-slate-700">
                        <span className="inline-flex items-center gap-1 font-bold mr-2">
                          <ShoppingBag className="w-3 h-3 text-indigo-500" /> {acc.totalOrders}
                        </span>
                        {acc.totalBookings > 0 && (
                          <span className="inline-flex items-center gap-1 font-bold text-teal-700 bg-teal-50 px-2 py-0.5 rounded-full">
                            <CalendarCheck className="w-3 h-3" /> {acc.totalBookings} حجز
                          </span>
                        )}
                      </td>
                      <td className="p-3.5 text-left font-black text-slate-800 text-sm">
                        {acc.totalSpent.toFixed(2)} ج
                      </td>
                      <td className="p-3.5 text-center text-slate-400 text-[11px]">
                        {acc.lastVisitDate || '-'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* Settings Tab */
        <form onSubmit={handleSaveConfig} className="bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-6">
          <div className="border-b pb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-base text-slate-800">قواعد احتساب واستبدال نقاط الولاء</h3>
              <p className="text-xs text-slate-400">تُطبق هذه القواعد تلقائياً على شاشات الكاشير عبر قاعدة البيانات</p>
            </div>
            <label className="flex items-center gap-2 text-xs font-bold text-slate-700 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={config.isEnabled}
                onChange={(e) => setConfig({ ...config, isEnabled: e.target.checked })}
                className="rounded text-purple-600"
              />
              تفعيل احتساب النقاط في الكاشير
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
            <div>
              <label className="block font-bold text-slate-700 mb-1">النقاط المكتسبة لكل 100 ج.م:</label>
              <input
                type="number"
                step="0.5"
                min="0"
                value={config.pointsPer100Currency}
                onChange={(e) => setConfig({ ...config, pointsPer100Currency: Number(e.target.value) })}
                className="w-full border rounded-xl p-2.5 font-mono"
              />
              <span className="text-[11px] text-slate-400 mt-1 block">مثال: 10 نقاط لكل 100 ج.م</span>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">قيمة النقطة الواحدة (ج.م):</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={config.pointRedemptionValue}
                onChange={(e) => setConfig({ ...config, pointRedemptionValue: Number(e.target.value) })}
                className="w-full border rounded-xl p-2.5 font-mono"
              />
              <span className="text-[11px] text-slate-400 mt-1 block">مثال: 0.10 ج (100 نقطة = 10 ج خصم)</span>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">الحد الأدنى للاستبدال (نقطة):</label>
              <input
                type="number"
                min="0"
                value={config.minPointsToRedeem}
                onChange={(e) => setConfig({ ...config, minPointsToRedeem: Number(e.target.value) })}
                className="w-full border rounded-xl p-2.5 font-mono"
              />
              <span className="text-[11px] text-slate-400 mt-1 block">0 يعني السماح بأي رصيد متاح</span>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">نقاط ترحيبية للعميل الجديد:</label>
              <input
                type="number"
                min="0"
                value={config.welcomePoints}
                onChange={(e) => setConfig({ ...config, welcomePoints: Number(e.target.value) })}
                className="w-full border rounded-xl p-2.5 font-mono"
              />
              <span className="text-[11px] text-slate-400 mt-1 block">تُمنح عند التسجيل أو أول حجز</span>
            </div>
          </div>

          <div className="border-t pt-4 space-y-3">
            <h4 className="font-bold text-xs text-slate-700">حدود مستويات العضوية (حسب إجمالي النقاط المكتسبة):</h4>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-2xl bg-amber-50/50 border border-amber-200">
                <span className="font-bold text-amber-900 block mb-1">🥉 البرونزي (Bronze)</span>
                <span className="text-[11px] text-slate-500">يبدأ من 0 نقطة</span>
              </div>
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                <span className="font-bold text-slate-800 block">🥈 الفضي (Silver)</span>
                <input
                  type="number"
                  min="0"
                  value={config.tierSilverMin}
                  onChange={(e) => setConfig({ ...config, tierSilverMin: Number(e.target.value) })}
                  className="w-full border rounded-lg px-2 py-1 font-mono bg-white"
                />
              </div>
              <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 space-y-1">
                <span className="font-bold text-amber-800 block">🥇 الذهبي (Gold)</span>
                <input
                  type="number"
                  min="0"
                  value={config.tierGoldMin}
                  onChange={(e) => setConfig({ ...config, tierGoldMin: Number(e.target.value) })}
                  className="w-full border rounded-lg px-2 py-1 font-mono bg-white"
                />
              </div>
              <div className="p-3 rounded-2xl bg-purple-50 border border-purple-200 space-y-1">
                <span className="font-bold text-purple-900 block">💎 البلاتيني (Platinum)</span>
                <input
                  type="number"
                  min="0"
                  value={config.tierPlatinumMin}
                  onChange={(e) => setConfig({ ...config, tierPlatinumMin: Number(e.target.value) })}
                  className="w-full border rounded-lg px-2 py-1 font-mono bg-white"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-4 border-t">
            <button
              type="submit"
              disabled={isSaving}
              className="px-6 py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-lg shadow-purple-600/20 transition disabled:opacity-60"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              حفظ القواعد والتحديث
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
export default LoyaltyProgramManager;
