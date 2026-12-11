import { secureStorage } from '../../utils/securityMiddleware';
import React from 'react';
import { MonitorSmartphone, RefreshCw, Trash2, ShoppingCart, Utensils, Check, Edit2, Save, X } from 'lucide-react';

interface TerminalsSettingsTabProps {
  handleAddTerminal: (e: React.FormEvent) => void;
  newTerminalData: { name: string; warehouseId: string; cashAccountId: string };
  setNewTerminalData: React.Dispatch<
    React.SetStateAction<{ name: string; warehouseId: string; cashAccountId: string }>
  >;
  warehouses: Array<{ id: string; name: string }>;
  accounts: Array<{ id: string; code: string; name: string; isGroup?: boolean }>;
  fetchTerminals: () => void;
  isTerminalsLoading: boolean;
  terminalsList: Array<{
    id: string;
    name: string;
    warehouse_id: string;
    cash_account_id: string;
    status: string;
  }>;
  handleUpdateTerminal?: (
    id: string,
    updates: { name?: string; warehouseId: string | null; cashAccountId: string | null; status?: string }
  ) => Promise<boolean>;
  handleDeleteTerminal: (id: string) => void;
}

export const TerminalsSettingsTab: React.FC<TerminalsSettingsTabProps> = ({
  handleAddTerminal,
  newTerminalData,
  setNewTerminalData,
  warehouses,
  accounts,
  fetchTerminals,
  isTerminalsLoading,
  terminalsList,
  handleUpdateTerminal,
  handleDeleteTerminal,
}) => {
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = React.useState(false);
  const [editTerminalData, setEditTerminalData] = React.useState<{
    name: string;
    warehouseId: string;
    cashAccountId: string;
    status: string;
  }>({ name: '', warehouseId: '', cashAccountId: '', status: 'ACTIVE' });

  const cashAccounts = React.useMemo(
    () => accounts.filter((acc) => !acc.isGroup && acc.code?.startsWith('123')),
    [accounts]
  );

  const startEditing = (term: {
    id: string;
    name: string;
    warehouse_id: string;
    cash_account_id: string;
    status: string;
  }) => {
    setEditingId(term.id);
    setEditTerminalData({
      name: term.name || '',
      warehouseId: term.warehouse_id || '',
      cashAccountId: term.cash_account_id || '',
      status: term.status || 'ACTIVE',
    });
  };

  const cancelEditing = () => {
    setEditingId(null);
  };

  const saveEditing = async (id: string) => {
    if (!handleUpdateTerminal) return;
    setIsSavingEdit(true);
    try {
      const ok = await handleUpdateTerminal(id, {
        name: editTerminalData.name,
        warehouseId: editTerminalData.warehouseId || null,
        cashAccountId: editTerminalData.cashAccountId || null,
        status: editTerminalData.status,
      });
      if (ok) {
        setEditingId(null);
      }
    } finally {
      setIsSavingEdit(false);
    }
  };
  const [currentPosMode, setCurrentPosMode] = React.useState<string>(() => {
    try {
      return secureStorage.getItem('tripro_default_pos_mode') || 'retail';
    } catch {
      return 'retail';
    }
  });

  const handlePosModeChange = (mode: string) => {
    setCurrentPosMode(mode);
    try {
      secureStorage.setItem('tripro_default_pos_mode', mode);
    } catch {}
  };

  return (
    <div className="space-y-8 animate-in fade-in" dir="rtl">

      {/* ⚙️ اختيار نمط الكاشير الافتراضي للمنشأة */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs">
        <div className="mb-4">
          <h3 className="text-base font-black text-slate-800 flex items-center gap-2">
            <ShoppingCart size={18} className="text-indigo-600" /> نمط شاشة الكاشير الافتراضي (Default POS Screen)
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            اختر شاشة نقطة البيع التي يدخل إليها الكاشير مباشرة عند الدخول للنظام أو تشغيل تطبيق الكاشير
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div 
            onClick={() => handlePosModeChange('retail')}
            className={`border-2 rounded-xl p-4 cursor-pointer transition-all flex items-start gap-3 ${
              currentPosMode === 'retail' 
                ? 'border-indigo-600 bg-indigo-50/60 shadow-xs ring-2 ring-indigo-500/10' 
                : 'border-slate-200 hover:border-slate-300 bg-white'
            }`}
          >
            <input 
              type="radio" 
              name="pos_mode" 
              checked={currentPosMode === 'retail'} 
              onChange={() => handlePosModeChange('retail')}
              className="mt-1" 
            />
            <div>
              <div className="flex items-center gap-2">
                <span className="font-black text-sm text-slate-900">🛒 كاشير الهايبر ماركت والتجزئة (Retail POS)</span>
                {currentPosMode === 'retail' && (
                  <span className="bg-indigo-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                    <Check size={10} /> الافتراضي
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                مخصص للهايبرماركت، السوبرماركت، والمحلات. مسح باركود سريع، ميزان إلكتروني، خصومات فورية، وطباعة إيصالات.
              </p>
            </div>
          </div>

          <div 
            onClick={() => handlePosModeChange('restaurant')}
            className={`border-2 rounded-xl p-4 cursor-pointer transition-all flex items-start gap-3 ${
              currentPosMode === 'restaurant' 
                ? 'border-amber-600 bg-amber-50/60 shadow-xs ring-2 ring-amber-500/10' 
                : 'border-slate-200 hover:border-slate-300 bg-white'
            }`}
          >
            <input 
              type="radio" 
              name="pos_mode" 
              checked={currentPosMode === 'restaurant'} 
              onChange={() => handlePosModeChange('restaurant')}
              className="mt-1" 
            />
            <div>
              <div className="flex items-center gap-2">
                <span className="font-black text-sm text-slate-900">🍽️ كاشير المطاعم والكافيهات (Restaurant POS)</span>
                {currentPosMode === 'restaurant' && (
                  <span className="bg-amber-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                    <Check size={10} /> مفعل
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                مخصص للمطاعم والكافيهات والوجبات السريعة. إدارة الصالة والطاولات، طلبات التوصيل والسفري، وشاشات المطبخ.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Form to add terminal */}
      <form onSubmit={handleAddTerminal} className="bg-slate-50 border border-slate-200 rounded-xl p-6 space-y-4">
        <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
          <MonitorSmartphone size={20} className="text-indigo-600" /> إضافة جهاز كاشير جديد
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">اسم الكاشير (الممر)</label>
            <input
              type="text"
              value={newTerminalData.name}
              onChange={(e) => setNewTerminalData((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="مثال: كاشير 1"
              className="w-full border border-slate-300 rounded-lg p-2 text-sm focus:border-indigo-500 outline-none bg-white text-slate-800"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">المستودع المرتبط بخصم البضاعة</label>
            <select
              value={newTerminalData.warehouseId}
              onChange={(e) => setNewTerminalData((prev) => ({ ...prev, warehouseId: e.target.value }))}
              className="w-full border border-slate-300 bg-white rounded-lg p-2.5 text-sm focus:border-indigo-500 outline-none text-slate-800"
            >
              <option value="">-- اختر المستودع --</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">الخزينة المرتبطة بعهدة الكاشير</label>
            <select
              value={newTerminalData.cashAccountId}
              onChange={(e) => setNewTerminalData((prev) => ({ ...prev, cashAccountId: e.target.value }))}
              className="w-full border border-slate-300 bg-white rounded-lg p-2.5 text-sm focus:border-indigo-500 outline-none text-slate-800"
            >
              <option value="">-- اختر حساب الخزينة --</option>
              {accounts
                .filter((acc) => !acc.isGroup && acc.code?.startsWith('123'))
                .map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    [{acc.code}] - {acc.name}
                  </option>
                ))}
            </select>
          </div>
        </div>
        <div className="pt-2 text-left">
          <button
            type="submit"
            className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-6 py-2.5 rounded-lg shadow-md transition-all"
          >
            إضافة الجهاز
          </button>
        </div>
      </form>

      {/* Terminals list table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
        <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center">
          <h3 className="font-bold text-slate-800">الأجهزة المسجلة حالياً</h3>
          <button
            type="button"
            onClick={fetchTerminals}
            className="text-xs text-indigo-600 hover:text-indigo-700 font-bold flex items-center gap-1"
          >
            <RefreshCw size={12} /> تحديث القائمة
          </button>
        </div>
        {isTerminalsLoading ? (
          <div className="flex justify-center p-8">
            <RefreshCw className="animate-spin text-indigo-500" size={32} />
          </div>
        ) : terminalsList.length === 0 ? (
          <div className="p-8 text-center text-slate-500 text-sm">
            لا توجد أجهزة كاشير مسجلة حالياً.
          </div>
        ) : (
          <table className="w-full text-right border-collapse text-sm">
            <thead>
              <tr className="bg-slate-50 text-slate-600 border-b border-slate-200 font-bold">
                <th className="p-4">اسم الكاشير</th>
                <th className="p-4">المستودع الافتراضي</th>
                <th className="p-4">حساب الخزينة</th>
                <th className="p-4">الحالة</th>
                <th className="p-4 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody>
              {terminalsList.map((term) => {
                const wh = warehouses.find((w) => w.id === term.warehouse_id);
                const acc = accounts.find((a) => a.id === term.cash_account_id);
                const isEditing = editingId === term.id;
                return (
                  <tr key={term.id} className="border-b border-slate-150 hover:bg-slate-50/50">
                    <td className="p-4 font-bold text-slate-850">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editTerminalData.name}
                          onChange={(e) => setEditTerminalData((prev) => ({ ...prev, name: e.target.value }))}
                          className="w-full border border-indigo-300 rounded px-2 py-1 text-sm focus:border-indigo-500 outline-none"
                        />
                      ) : (
                        term.name
                      )}
                    </td>
                    <td className="p-4 text-slate-600">
                      {isEditing ? (
                        <select
                          value={editTerminalData.warehouseId}
                          onChange={(e) => setEditTerminalData((prev) => ({ ...prev, warehouseId: e.target.value }))}
                          className="w-full border border-indigo-300 bg-white rounded px-2 py-1 text-sm focus:border-indigo-500 outline-none text-slate-800"
                        >
                          <option value="">-- اختر المستودع --</option>
                          {warehouses.map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.name}
                            </option>
                          ))}
                        </select>
                      ) : wh?.name ? (
                        wh.name
                      ) : (
                        <span className="text-amber-600 font-bold text-xs">غير مرتبط بمستودع ⚠️</span>
                      )}
                    </td>
                    <td className="p-4 text-slate-600">
                      {isEditing ? (
                        <select
                          value={editTerminalData.cashAccountId}
                          onChange={(e) => setEditTerminalData((prev) => ({ ...prev, cashAccountId: e.target.value }))}
                          className="w-full border border-indigo-300 bg-white rounded px-2 py-1 text-sm focus:border-indigo-500 outline-none text-slate-800"
                        >
                          <option value="">-- اختر حساب الخزينة --</option>
                          {cashAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              [{a.code}] - {a.name}
                            </option>
                          ))}
                        </select>
                      ) : acc ? (
                        `[${acc.code}] ${acc.name}`
                      ) : (
                        'غير محدد'
                      )}
                    </td>
                    <td className="p-4">
                      {isEditing ? (
                        <select
                          value={editTerminalData.status}
                          onChange={(e) => setEditTerminalData((prev) => ({ ...prev, status: e.target.value }))}
                          className="border border-indigo-300 bg-white rounded px-2 py-1 text-xs font-bold text-slate-800 outline-none"
                        >
                          <option value="ACTIVE">نشط</option>
                          <option value="INACTIVE">معطل</option>
                        </select>
                      ) : (
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                            term.status === 'ACTIVE' ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {term.status === 'ACTIVE' ? 'نشط' : 'معطل'}
                        </span>
                      )}
                    </td>
                    <td className="p-4 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              disabled={isSavingEdit}
                              onClick={() => void saveEditing(term.id)}
                              className="text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 p-1.5 rounded transition-all disabled:opacity-50"
                              title="حفظ التعديلات"
                            >
                              <Save size={16} />
                            </button>
                            <button
                              type="button"
                              disabled={isSavingEdit}
                              onClick={cancelEditing}
                              className="text-slate-500 hover:text-slate-700 hover:bg-slate-100 p-1.5 rounded transition-all"
                              title="إلغاء"
                            >
                              <X size={16} />
                            </button>
                          </>
                        ) : (
                          <>
                            {handleUpdateTerminal && (
                              <button
                                type="button"
                                onClick={() => startEditing(term)}
                                className="text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 p-1.5 rounded transition-all"
                                title="تعديل ربط المستودع والخزينة"
                              >
                                <Edit2 size={16} />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteTerminal(term.id)}
                              className="text-red-650 hover:text-red-750 hover:bg-red-50 p-1.5 rounded transition-all"
                              title="حذف الجهاز"
                            >
                              <Trash2 size={16} />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

export default TerminalsSettingsTab;
