import React, { useState } from 'react';
import { ChevronsRight, ChevronRight, ChevronLeft, ChevronsLeft } from 'lucide-react';

export interface PaginationBarProps {
  currentCount: number;
  totalCount: number;
  page: number;
  totalPages: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  pageSizeOptions?: number[];
  itemLabel?: string;
  loading?: boolean;
  onInvalidPage?: (message: string) => void;
}

export const PaginationBar: React.FC<PaginationBarProps> = ({
  currentCount,
  totalCount,
  page,
  totalPages,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [20, 50, 100, 200],
  itemLabel = 'عنصر',
  loading = false,
  onInvalidPage,
}) => {
  const [pageInput, setPageInput] = useState('');
  const safeTotalPages = Math.max(1, totalPages);
  const startItem = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const endItem = totalCount === 0 ? 0 : Math.min(totalCount, (page - 1) * pageSize + currentCount);

  return (
    <div
      dir="rtl"
      className="bg-slate-50 p-4 border-t border-slate-200 flex flex-col md:flex-row items-center justify-between gap-4 rounded-xl mt-4 shadow-2xs no-print"
    >
      <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-slate-600">
        <span>
          {totalCount > 0
            ? `عرض ${startItem}–${endItem} من أصل ${totalCount} ${itemLabel}`
            : `عرض 0 من أصل 0 ${itemLabel}`}
        </span>

        <div className="flex items-center gap-1.5 bg-white border border-slate-200 px-2.5 py-1 rounded-lg">
          <span className="text-slate-400">لكل صفحة:</span>
          <select
            aria-label="عدد العناصر في الصفحة"
            value={pageSize}
            disabled={loading}
            onChange={(e) => {
              onPageSizeChange(Number(e.target.value));
              setPageInput('');
            }}
            className="bg-transparent font-bold text-blue-700 outline-none cursor-pointer text-xs disabled:opacity-50"
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt} {itemLabel}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => onPageChange(1)}
          disabled={page <= 1 || loading}
          className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white text-slate-600 transition-colors"
          title="الصفحة الأولى"
          aria-label="الصفحة الأولى"
        >
          <ChevronsRight size={17} />
        </button>

        <button
          type="button"
          onClick={() => onPageChange(Math.max(1, page - 1))}
          disabled={page <= 1 || loading}
          className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white text-slate-600 transition-colors"
          title="الصفحة السابقة"
          aria-label="الصفحة السابقة"
        >
          <ChevronRight size={17} />
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = parseInt(pageInput, 10);
            if (!isNaN(parsed) && parsed >= 1 && parsed <= safeTotalPages) {
              onPageChange(parsed);
              setPageInput('');
            } else if (onInvalidPage) {
              onInvalidPage(`رقم الصفحة يجب أن يكون بين 1 و ${safeTotalPages}`);
            }
          }}
          className="flex items-center gap-1 mx-1.5"
        >
          <span className="text-xs text-slate-500 font-bold">صفحة</span>
          <input
            type="number"
            min={1}
            max={safeTotalPages}
            placeholder={String(page)}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            aria-label="رقم الصفحة"
            className="w-14 text-center border border-slate-300 rounded-lg px-1.5 py-1 text-xs font-bold text-slate-800 focus:outline-none focus:border-blue-500 bg-white shadow-2xs"
          />
          <span className="text-xs text-slate-500 font-bold">من {safeTotalPages}</span>
          <button
            type="submit"
            disabled={loading || totalPages === 0}
            className="bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1 rounded-lg text-xs font-bold transition-colors shadow-2xs disabled:opacity-40"
          >
            انتقال
          </button>
        </form>

        <button
          type="button"
          onClick={() => onPageChange(Math.min(safeTotalPages, page + 1))}
          disabled={page >= safeTotalPages || loading || totalPages === 0}
          className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white text-slate-600 transition-colors"
          title="الصفحة التالية"
          aria-label="الصفحة التالية"
        >
          <ChevronLeft size={17} />
        </button>

        <button
          type="button"
          onClick={() => onPageChange(safeTotalPages)}
          disabled={page >= safeTotalPages || loading || totalPages === 0}
          className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white text-slate-600 transition-colors"
          title="الصفحة الأخيرة"
          aria-label="الصفحة الأخيرة"
        >
          <ChevronsLeft size={17} />
        </button>
      </div>
    </div>
  );
};

export default PaginationBar;
