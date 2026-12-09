import React, { useMemo, useState } from 'react';
import { X, Image as ImageIcon, Loader2, Upload, FolderTree } from 'lucide-react';
import { supabase } from '../../../supabaseClient';
import {
  getCategoryAncestors,
  getCategoryPathLabel,
  getValidParentCandidates,
  type CategoryNodeLike,
} from '../../../utils/categoryTree';

export interface CategoryFormData {
  id: string;
  name: string;
  parent_id: string | null;
  image_url: string;
  description: string;
  display_order?: number;
}

interface CategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  categoryFormData: CategoryFormData;
  setCategoryFormData: React.Dispatch<React.SetStateAction<CategoryFormData>>;
  categories?: CategoryNodeLike[];
  targetOrgId?: string | null;
  currentUser: any;
  showToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
  refreshData: () => Promise<void>;
  onCategorySaved?: (savedCategory: CategoryNodeLike) => void;
}

export const CategoryModal: React.FC<CategoryModalProps> = ({
  isOpen,
  onClose,
  categoryFormData,
  setCategoryFormData,
  categories = [],
  targetOrgId,
  currentUser,
  showToast,
  refreshData,
  onCategorySaved,
}) => {
  const [categoryUploading, setCategoryUploading] = useState(false);

  const parentCandidates = useMemo(
    () => getValidParentCandidates(categories, categoryFormData.id || null),
    [categories, categoryFormData.id]
  );

  const selectedParentPath = useMemo(() => {
    if (!categoryFormData.parent_id) return '';
    return getCategoryPathLabel(categoryFormData.parent_id, categories);
  }, [categoryFormData.parent_id, categories]);

  if (!isOpen) return null;

  const handleCategoryImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;

    if (currentUser?.role === 'demo') {
      showToast('رفع الصور غير متاح في النسخة التجريبية', 'warning');
      return;
    }

    const file = e.target.files[0];
    const fileExt = file.name.split('.').pop();
    const fileName = `cat-${Date.now()}.${fileExt}`;
    const filePath = `${fileName}`;

    try {
      setCategoryUploading(true);
      const { error: uploadError } = await supabase.storage.from('product-images').upload(filePath, file);
      if (uploadError) throw uploadError;

      const { data } = supabase.storage.from('product-images').getPublicUrl(filePath);
      setCategoryFormData(prev => ({ ...prev, image_url: data.publicUrl }));
    } catch (error) {
      showToast('فشل رفع الصورة: ' + error.message, 'error');
    } finally {
      setCategoryUploading(false);
    }
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = categoryFormData.name.trim();
    if (!trimmedName) return;

    if (currentUser?.role === 'demo') {
      showToast('تم حفظ التصنيف بنجاح (محاكاة)', 'success');
      onClose();
      return;
    }

    try {
      const orgId = targetOrgId || (currentUser as any)?.organization_id || (currentUser as any)?.user_metadata?.org_id;
      const parentId = categoryFormData.parent_id || null;
      const displayOrder = Number(categoryFormData.display_order || 0);
      let savedCategory: CategoryNodeLike = {
        id: categoryFormData.id,
        name: trimmedName,
        parent_id: parentId,
        image_url: categoryFormData.image_url,
        description: categoryFormData.description,
        display_order: displayOrder,
      };

      if (categoryFormData.id) {
        if (parentId === categoryFormData.id) {
          showToast('لا يمكن ربط التصنيف بنفسه كتصنيف أب', 'warning');
          return;
        }
        const { data, error } = await supabase.from('item_categories')
          .update({
            name: trimmedName,
            parent_id: parentId,
            image_url: categoryFormData.image_url,
            description: categoryFormData.description,
            display_order: displayOrder,
          })
          .eq('id', categoryFormData.id)
          .select('*')
          .maybeSingle();
        if (error) throw error;
        if (data) savedCategory = data as CategoryNodeLike;
      } else {
        // Inherit default inventory/COGS/sales accounts from nearest ancestor if present
        const ancestorChain = parentId ? getCategoryAncestors(parentId, categories).reverse() : [];
        const inheritedInvAcc = ancestorChain.find(a => a.default_inventory_account_id)?.default_inventory_account_id || null;
        const inheritedCogsAcc = ancestorChain.find(a => a.default_cogs_account_id)?.default_cogs_account_id || null;
        const inheritedSalesAcc = ancestorChain.find(a => a.default_sales_account_id)?.default_sales_account_id || null;

        const { data, error } = await supabase.from('item_categories')
          .insert({
            name: trimmedName,
            parent_id: parentId,
            image_url: categoryFormData.image_url,
            description: categoryFormData.description,
            display_order: displayOrder,
            default_inventory_account_id: inheritedInvAcc,
            default_cogs_account_id: inheritedCogsAcc,
            default_sales_account_id: inheritedSalesAcc,
            organization_id: orgId,
          })
          .select('*')
          .single();
        if (error) throw error;
        if (data) savedCategory = data as CategoryNodeLike;
      }

      showToast('تم حفظ التصنيف بنجاح', 'success');
      await refreshData();
      onCategorySaved?.(savedCategory);
      onClose();
    } catch (error: unknown) {
      const message =
        error && typeof error === 'object' && 'message' in error
          ? String((error as { message: unknown }).message)
          : String(error);
      showToast('فشل حفظ التصنيف: ' + message, 'error');
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[70] p-4 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden animate-in zoom-in-95">
        <div className="bg-slate-50 px-6 py-4 border-b flex justify-between items-center">
          <h3 className="font-bold text-lg text-slate-800">{categoryFormData.id ? 'تعديل التصنيف' : 'تصنيف جديد'}</h3>
          <button type="button" onClick={onClose}><X className="text-slate-400 hover:text-red-500" /></button>
        </div>
        <form onSubmit={handleSaveCategory} className="p-6 space-y-4">
          <div className="flex justify-center">
            <div className="relative group cursor-pointer w-24 h-24 bg-slate-100 rounded-xl border-2 border-dashed border-slate-300 flex items-center justify-center overflow-hidden">
              {categoryFormData.image_url ? (
                <img src={categoryFormData.image_url} alt="Preview" className="w-full h-full object-cover" />
              ) : (
                <ImageIcon className="text-slate-400 w-8 h-8" />
              )}
              <label className="absolute inset-0 flex items-center justify-center bg-black/50 text-white opacity-0 group-hover:opacity-100 transition-opacity rounded-xl cursor-pointer">
                {categoryUploading ? <Loader2 size={20} className="animate-spin" /> : <Upload size={20} />}
                <input type="file" accept="image/*" onChange={handleCategoryImageUpload} className="hidden" disabled={categoryUploading} />
              </label>
            </div>
          </div>

          <div>
            <label className="flex items-center gap-1.5 text-sm font-bold mb-1 text-slate-700">
              <FolderTree size={15} className="text-purple-600" />
              <span>التصنيف الرئيسي / الأب (اختياري)</span>
            </label>
            <select
              value={categoryFormData.parent_id || ''}
              onChange={e => setCategoryFormData({ ...categoryFormData, parent_id: e.target.value || null })}
              className="w-full border rounded-lg p-2 text-sm bg-white focus:ring-2 focus:ring-purple-500 outline-none"
            >
              <option value="">-- تصنيف رئيسي (المستوى الأول) --</option>
              {parentCandidates.map(({ category, depth }) => (
                <option key={category.id!} value={category.id!}>
                  {depth > 0 ? `${'\u00A0\u00A0'.repeat(depth)}↳ ${category.name}` : category.name}
                </option>
              ))}
            </select>
            {selectedParentPath && (
              <div className="mt-1.5 text-xs font-medium text-purple-700 bg-purple-50 border border-purple-100 rounded-lg px-2.5 py-1.5">
                المسار: {selectedParentPath} › <span className="font-bold">{categoryFormData.name.trim() || '...'}</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block text-sm font-bold mb-1 text-slate-700">اسم التصنيف <span className="text-red-500">*</span></label>
              <input
                required
                type="text"
                placeholder="مثال: التورت أو تورت مقاس 18 أو هاف"
                value={categoryFormData.name}
                onChange={e => setCategoryFormData({ ...categoryFormData, name: e.target.value })}
                className="w-full border rounded-lg p-2 focus:ring-2 focus:ring-purple-500 outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-bold mb-1 text-slate-700">الترتيب</label>
              <input
                type="number"
                value={categoryFormData.display_order ?? 0}
                onChange={e => setCategoryFormData({ ...categoryFormData, display_order: parseInt(e.target.value, 10) || 0 })}
                className="w-full border rounded-lg p-2 focus:ring-2 focus:ring-purple-500 outline-none text-center"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-bold mb-1 text-slate-700">الوصف</label>
            <textarea
              rows={2}
              value={categoryFormData.description}
              onChange={e => setCategoryFormData({ ...categoryFormData, description: e.target.value })}
              className="w-full border rounded-lg p-2 focus:ring-2 focus:ring-purple-500 outline-none"
            />
          </div>
          <button type="submit" disabled={categoryUploading} className="w-full bg-purple-600 text-white py-3 rounded-lg font-bold hover:bg-purple-700 mt-2 disabled:opacity-50">
            حفظ التصنيف
          </button>
        </form>
      </div>
    </div>
  );
};
