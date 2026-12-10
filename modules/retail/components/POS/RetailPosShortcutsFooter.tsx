import React from 'react';
import './retailPosLayout.css';

export interface RetailPosShortcutsFooterProps {
  heldOrdersCount: number;
}

export const RetailPosShortcutsFooter: React.FC<RetailPosShortcutsFooterProps> = ({
  heldOrdersCount
}) => {
  return (
    <footer className="pos-footer bg-slate-950 border-t border-slate-800 flex flex-wrap justify-between items-center text-slate-500 font-bold select-none shrink-0 print:hidden">
      <div className="pos-footer-shortcuts">
        <span className="whitespace-nowrap">⌨️ أزرار التحكم السريع:</span>
        <span className="flex items-center gap-1 whitespace-nowrap">
          <kbd className="bg-slate-900 px-1.5 py-0.5 rounded border border-slate-700 text-slate-300">F8</kbd> الدفع والطباعة
        </span>
        <span className="flex items-center gap-1 whitespace-nowrap">
          <kbd className="bg-slate-900 px-1.5 py-0.5 rounded border border-slate-700 text-amber-400">F6</kbd> تعليق الفاتورة
        </span>
        <span className="flex items-center gap-1 whitespace-nowrap">
          <kbd className="bg-slate-900 px-1.5 py-0.5 rounded border border-slate-700 text-amber-400">F7</kbd> المعلقة ({heldOrdersCount})
        </span>
        <span className="flex items-center gap-1 whitespace-nowrap">
          <kbd className="bg-slate-900 px-1.5 py-0.5 rounded border border-slate-700 text-slate-300">F9</kbd> تحديد المستلم
        </span>
        <span className="flex items-center gap-1 whitespace-nowrap">
          <kbd className="bg-slate-900 px-1.5 py-0.5 rounded border border-slate-700 text-teal-400">F10</kbd> تنفيذ حجز / دفع متعدد
        </span>
        <span className="flex items-center gap-1 whitespace-nowrap">
          <kbd className="bg-slate-900 px-1.5 py-0.5 rounded border border-slate-700 text-slate-300">F4</kbd> بحث
        </span>
      </div>
      <div className="hidden 2xl:block whitespace-nowrap">
        <span>💡 نصيحة للكاشير: يمكنك إدخال الكمية متبوعة بنجمة ثم الباركود للضرب السريع (مثال: <span className="font-mono text-indigo-400">5*barcode</span>)</span>
      </div>
    </footer>
  );
};

export default RetailPosShortcutsFooter;
