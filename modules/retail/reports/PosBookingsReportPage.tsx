import React from 'react';
import { CalendarCheck, Lock } from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { POS_FRONTLINE_ROLES } from '../../../utils/permissionEngine';
import { PosBookingsReportContent } from '../components/POS/PosBookingsReportModal';

export default function PosBookingsReportPage() {
  const { currentUser, organization, currentSelectedOrgId, effectiveOrgId, settings, can } = useAccounting() as any;

  const normalizedRole = String(currentUser?.role || '').toLowerCase().trim();
  const isFrontlineCashier = POS_FRONTLINE_ROLES.has(normalizedRole);
  const isPrivilegedBackoffice = ['super_admin', 'admin', 'owner', 'manager', 'demo'].includes(normalizedRole);
  const hasAccess =
    !isFrontlineCashier &&
    (isPrivilegedBackoffice ||
      !can ||
      can('retail', 'shifts_manage') ||
      can('reports', 'view') ||
      can('reports', 'general_view') ||
      can('accounting', 'view') ||
      can('sales', 'view'));

  if (!hasAccess) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center text-slate-600" dir="rtl">
        <Lock size={44} className="mb-3 text-rose-500" />
        <h2 className="text-xl font-black text-slate-900">غير مصرح لك بالوصول</h2>
        <p className="text-sm text-slate-500 mt-1">
          تقرير حجوزات الكاشير متاح فقط من شاشة الكاشير أثناء العمل أو عبر صلاحيات الإدارة والمحاسبة.
        </p>
      </div>
    );
  }

  const targetOrgId =
    currentSelectedOrgId ||
    effectiveOrgId ||
    (organization as { id?: string } | null)?.id ||
    currentUser?.organization_id ||
    '';

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 space-y-5" dir="rtl">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex items-center gap-3">
        <div className="p-3 rounded-2xl bg-teal-50 text-teal-700">
          <CalendarCheck size={28} />
        </div>
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900">
            تقرير حجوزات وعربونات الكاشير (المنفذة والغير منفذة)
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            متابعة كافة عربونات التورتات والأوردرات المسجلة لدى الكاشير ومعرفة المنفذ والغير منفذ والملغي لحظياً
          </p>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5">
        <PosBookingsReportContent
          orgId={targetOrgId}
          orgName={(organization as { name?: string } | null)?.name || 'TriPro POS'}
          currencySymbol={String(settings?.currency || 'ج.م')}
        />
      </div>
    </div>
  );
}
