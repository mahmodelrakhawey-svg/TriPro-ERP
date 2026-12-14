import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../../supabaseClient';
import { useAccounting } from '../../../context/AccountingContext';
import { useToast } from '../../../context/ToastContext';
import PaginationBar from '../../../components/PaginationBar';
import { ClipboardList, CheckCircle, Loader2, Search } from 'lucide-react';

const MaterialRequestsList = () => {
  const { organization } = useAccounting();
  const { showToast } = useToast();
  const [requests, setRequests] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalCount, setTotalCount] = useState(0);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'issued'>('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  const fetchRequests = useCallback(async (signal?: AbortSignal) => {
    const orgId = organization?.id;
    if (!orgId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = supabase
        .from('mfg_material_requests')
        .select(
          `
          *,
          mfg_production_orders(order_number, products(name)),
          mfg_material_request_items(*, products(name, unit))
        `,
          { count: 'exact' }
        )
        .eq('organization_id', orgId);

      if (statusFilter !== 'all') {
        query = query.eq('status', statusFilter);
      }

      const trimmedSearch = searchTerm.trim();
      if (trimmedSearch) {
        query = query.ilike('request_number', `%${trimmedSearch}%`);
      }

      query = query.order('created_at', { ascending: false }).range(from, to);

      if (signal && typeof query.abortSignal === 'function') {
        query = query.abortSignal(signal);
      }

      const { data, error, count } = await query;

      if (error) throw error;
      setRequests(data || []);
      setTotalCount(count ?? (data?.length || 0));
    } catch (error: unknown) {
      const errObj = error as { name?: string; message?: string };
      if (errObj?.name === 'AbortError' || errObj?.message?.includes('AbortError')) return;
      showToast(errObj?.message || 'حدث خطأ أثناء تحميل طلبات صرف الخامات', 'error');
    } finally {
      setLoading(false);
    }
  }, [organization?.id, page, pageSize, statusFilter, searchTerm, showToast]);

  useEffect(() => {
    const controller = new AbortController();
    fetchRequests(controller.signal);
    return () => controller.abort();
  }, [fetchRequests]);

  const handleIssueRequest = async (requestId: string) => {
    setProcessingId(requestId);
    try {
      const { error } = await supabase.rpc('mfg_issue_material_request', {
        p_request_id: requestId
      });
      if (error) throw error;
      showToast('تم صرف المواد وتوليد القيد المحاسبي بنجاح', 'success');
      fetchRequests();
    } catch (error: unknown) {
      const errObj = error as { message?: string };
      showToast(errObj?.message || 'تعذر اعتماد صرف المواد', 'error');
    } finally {
      setProcessingId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div className="p-6 space-y-6 bg-gray-50 min-h-screen" dir="rtl">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
            <ClipboardList className="text-blue-600" /> طلبات صرف المواد الخام
          </h1>
          <p className="text-gray-500 text-sm">إدارة أذونات صرف الخامات لأوامر الإنتاج</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setSearchTerm(searchInput);
            }}
            className="flex items-center gap-1.5"
          >
            <div className="relative">
              <Search className="absolute right-3 top-2.5 text-gray-400" size={16} />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  if (e.target.value === '' && searchTerm !== '') {
                    setPage(1);
                    setSearchTerm('');
                  }
                }}
                placeholder="بحث برقم الطلب..."
                className="border border-gray-300 rounded-lg pr-9 pl-3 py-1.5 text-sm bg-white focus:outline-none focus:border-blue-500"
              />
            </div>
            <button
              type="submit"
              className="bg-blue-600 text-white px-3 py-1.5 rounded-lg text-sm font-bold hover:bg-blue-700"
            >
              بحث
            </button>
          </form>

          <select
            aria-label="تصفية حسب الحالة"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'all' | 'pending' | 'issued');
              setPage(1);
            }}
            className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm font-bold bg-white text-gray-700 focus:outline-none focus:border-blue-500"
          >
            <option value="all">كل الحالات</option>
            <option value="pending">قيد الانتظار</option>
            <option value="issued">تم الصرف</option>
          </select>
        </div>
      </div>

      {loading ? (
        <div className="p-10 text-center">
          <Loader2 className="animate-spin mx-auto text-blue-600" size={40} />
        </div>
      ) : (
        <div className="grid gap-6">
          {requests.length === 0 ? (
            <div className="bg-white p-12 text-center rounded-2xl border-2 border-dashed border-gray-200 text-gray-400">
              لا توجد طلبات صرف مواد حالياً
            </div>
          ) : (
            requests.map((req) => (
              <div key={req.id} className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                <div className="p-5 flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-slate-50 border-b">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-mono font-bold text-blue-600">{req.request_number}</span>
                      <span className={`text-xs px-2 py-0.5 rounded-full font-bold ${req.status === 'issued' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                        {req.status === 'issued' ? 'تم الصرف' : 'قيد الانتظار'}
                      </span>
                    </div>
                    <p className="text-sm text-gray-600">لأمر الإنتاج: <span className="font-bold">#{req.mfg_production_orders?.order_number}</span> - {req.mfg_production_orders?.products?.name}</p>
                  </div>
                  {req.status === 'pending' && (
                    <button onClick={() => handleIssueRequest(req.id)} disabled={!!processingId} className="flex items-center gap-2 bg-blue-600 text-white px-6 py-2 rounded-lg font-bold hover:bg-blue-700 disabled:opacity-50">
                      {processingId === req.id ? <Loader2 className="animate-spin" size={18} /> : <CheckCircle size={18} />} اعتماد وصرف المواد
                    </button>
                  )}
                </div>
                <div className="p-5">
                  <table className="w-full text-right text-sm">
                    <thead>
                      <tr className="text-gray-400 font-medium border-b"><th className="pb-2">المادة الخام</th><th className="pb-2 text-center">الكمية المطلوبة</th><th className="pb-2 text-center">الكمية المصروفة</th><th className="pb-2 text-center">الوحدة</th></tr>
                    </thead>
                    <tbody className="divide-y">
                      {req.mfg_material_request_items?.map((item: Record<string, any>) => (
                        <tr key={item.id} className="hover:bg-gray-50">
                          <td className="py-3 font-medium">{item.products?.name}</td>
                          <td className="py-3 text-center">{item.quantity_requested}</td>
                          <td className="py-3 text-center font-bold text-blue-600">{item.quantity_issued}</td>
                          <td className="py-3 text-center text-gray-400">{item.products?.unit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {totalCount > 0 && (
        <PaginationBar
          currentCount={requests.length}
          totalCount={totalCount}
          page={page}
          totalPages={totalPages}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(newSize) => {
            setPageSize(newSize);
            setPage(1);
          }}
          pageSizeOptions={[10, 20, 50, 100]}
          itemLabel="طلب"
          loading={loading}
          onInvalidPage={(msg) => showToast(msg, 'warning')}
        />
      )}
    </div>
  );
};

export default MaterialRequestsList;
