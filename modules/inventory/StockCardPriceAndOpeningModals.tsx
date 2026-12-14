import React from 'react';
import { Clock, Loader2, Trash2, X } from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface PriceHistoryLog {
  id: string;
  created_at: string;
  performed_by?: string | null;
  metadata?: {
    changes?: Record<string, { from?: unknown; to?: unknown }>;
  };
}

export interface PriceChartPoint {
  date: string;
  salesPrice?: number | null;
  costPrice?: number | null;
}

export interface OpeningFormData {
  warehouseId: string;
  quantity: number;
  cost: number;
}

interface StockCardPriceAndOpeningModalsProps {
  isHistoryModalOpen: boolean;
  onCloseHistory: () => void;
  historyLoading: boolean;
  priceHistory: PriceHistoryLog[];
  priceChartData: PriceChartPoint[];
  users: Array<{ id: string; name?: string }>;
  isOpeningModalOpen: boolean;
  onCloseOpening: () => void;
  openingFormData: OpeningFormData;
  setOpeningFormData: React.Dispatch<React.SetStateAction<OpeningFormData>>;
  warehouses: Array<{ id: string; name: string }>;
  existingOpeningId: string | null;
  loading: boolean;
  onSaveOpeningBalance: (e: React.FormEvent) => void;
  onDeleteOpeningBalance: () => void;
}

export const StockCardPriceAndOpeningModals: React.FC<StockCardPriceAndOpeningModalsProps> = ({
  isHistoryModalOpen,
  onCloseHistory,
  historyLoading,
  priceHistory,
  priceChartData,
  users,
  isOpeningModalOpen,
  onCloseOpening,
  openingFormData,
  setOpeningFormData,
  warehouses,
  existingOpeningId,
  loading,
  onSaveOpeningBalance,
  onDeleteOpeningBalance,
}) => {
  return (
    <>
      {/* Price History Modal */}
      {isHistoryModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl p-6 animate-in zoom-in-95 max-h-[80vh] overflow-hidden flex flex-col">
            <div className="flex justify-between items-center mb-4 shrink-0">
              <h3 className="font-bold text-lg text-slate-800 flex items-center gap-2">
                <Clock size={20} className="text-amber-600" /> سجل تغييرات الأسعار
              </h3>
              <button onClick={onCloseHistory}>
                <X className="text-slate-400 hover:text-red-500" />
              </button>
            </div>

            <div className="overflow-y-auto flex-1">
              {historyLoading ? (
                <div className="flex justify-center p-8">
                  <Loader2 className="animate-spin text-blue-600" />
                </div>
              ) : priceHistory.length === 0 ? (
                <div className="text-center p-8 text-slate-500">لا توجد تغييرات مسجلة على الأسعار.</div>
              ) : (
                <>
                  <div className="h-64 w-full mb-6 border-b border-slate-100 pb-4" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={priceChartData}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                        <XAxis dataKey="date" tick={{ fontSize: 12 }} />
                        <YAxis tick={{ fontSize: 12 }} />
                        <Tooltip contentStyle={{ borderRadius: '8px' }} />
                        <Legend />
                        <Line type="monotone" dataKey="salesPrice" name="سعر البيع" stroke="#10b981" strokeWidth={2} connectNulls dot={{ r: 4 }} />
                        <Line type="monotone" dataKey="costPrice" name="سعر التكلفة" stroke="#f59e0b" strokeWidth={2} connectNulls dot={{ r: 4 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                  <table className="w-full text-right text-sm">
                    <thead className="bg-slate-50 text-slate-600 font-bold sticky top-0">
                      <tr>
                        <th className="p-3">التاريخ</th>
                        <th className="p-3">المستخدم</th>
                        <th className="p-3">التغيير</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {priceHistory.map((log) => (
                        <tr key={log.id}>
                          <td className="p-3 text-slate-500" dir="ltr">
                            {new Date(log.created_at).toLocaleString('ar-EG')}
                          </td>
                          <td className="p-3 font-bold">
                            {users.find((u) => u.id === log.performed_by)?.name || 'مستخدم'}
                          </td>
                          <td className="p-3">
                            {Object.entries(log.metadata?.changes || {}).map(([key, val]) =>
                              (key === 'sales_price' || key === 'purchase_price' || key === 'price' || key === 'cost') && (
                                <div key={key} className="flex items-center gap-2 mb-1">
                                  <span className="text-xs font-bold text-slate-500">
                                    {key === 'sales_price' || key === 'price' ? 'سعر البيع' : 'سعر التكلفة'}:
                                  </span>
                                  <span className="text-red-500 line-through">{String(val.from ?? '')}</span>
                                  <span className="text-slate-400">←</span>
                                  <span className="text-emerald-600 font-bold">{String(val.to ?? '')}</span>
                                </div>
                              )
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Opening Balance Modal */}
      {isOpeningModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-6 animate-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-bold text-lg text-slate-800">تعديل رصيد أول المدة</h3>
              <button onClick={onCloseOpening}>
                <X className="text-slate-400 hover:text-red-500" />
              </button>
            </div>
            <form onSubmit={onSaveOpeningBalance} className="space-y-4">
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">المستودع</label>
                <select
                  required
                  className="w-full border rounded-lg p-2.5"
                  value={openingFormData.warehouseId}
                  onChange={(e) => setOpeningFormData({ ...openingFormData, warehouseId: e.target.value })}
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">الكمية الافتتاحية</label>
                <input
                  type="number"
                  required
                  value={openingFormData.quantity}
                  onChange={(e) => setOpeningFormData({ ...openingFormData, quantity: parseFloat(e.target.value) })}
                  className="w-full border rounded-lg p-2.5"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">تكلفة الوحدة</label>
                <input
                  type="number"
                  required
                  min="0"
                  step="0.01"
                  value={openingFormData.cost}
                  onChange={(e) => setOpeningFormData({ ...openingFormData, cost: parseFloat(e.target.value) })}
                  className="w-full border rounded-lg p-2.5"
                />
              </div>
              <div className="flex gap-2 mt-4">
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 bg-blue-600 text-white py-3 rounded-lg font-bold hover:bg-blue-700"
                >
                  {loading ? <Loader2 className="animate-spin mx-auto" /> : 'حفظ وتحديث'}
                </button>
                {existingOpeningId && (
                  <button
                    type="button"
                    onClick={onDeleteOpeningBalance}
                    disabled={loading}
                    className="bg-red-50 text-red-600 px-4 py-3 rounded-lg font-bold hover:bg-red-100 border border-red-200"
                    title="حذف الرصيد الافتتاحي"
                  >
                    <Trash2 size={20} />
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
