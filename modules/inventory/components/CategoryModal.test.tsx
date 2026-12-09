import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { insertMock, updateMock, eqMock, insertSelectMock, insertSingleMock } = vi.hoisted(() => {
  const singleFn = vi.fn().mockResolvedValue({
    data: {
      id: 'cat-18-half-choc',
      name: 'تورت مقاس 18 هاف شوكولاتة',
      parent_id: 'cat-18',
      default_inventory_account_id: 'acc-fg-10302',
    },
    error: null,
  });
  const selectFn = vi.fn(() => ({ single: singleFn }));
  const insertFn = vi.fn(() => ({ select: selectFn }));

  const updateMaybeSingleFn = vi.fn().mockResolvedValue({ data: null, error: null });
  const updateSelectFn = vi.fn(() => ({ maybeSingle: updateMaybeSingleFn }));
  const eqFn = vi.fn(() => ({ select: updateSelectFn }));
  const updateFn = vi.fn(() => ({ eq: eqFn }));

  return {
    insertMock: insertFn,
    insertSelectMock: selectFn,
    insertSingleMock: singleFn,
    updateMock: updateFn,
    eqMock: eqFn,
  };
});

vi.mock('../../../supabaseClient', () => ({
  supabase: {
    from: vi.fn(() => ({
      insert: insertMock,
      update: updateMock,
    })),
    storage: {
      from: vi.fn(() => ({
        upload: vi.fn().mockResolvedValue({ error: null }),
        getPublicUrl: vi.fn(() => ({ data: { publicUrl: '' } })),
      })),
    },
  },
}));

import { CategoryModal, type CategoryFormData } from './CategoryModal';

const sampleCategories = [
  {
    id: 'cat-torte',
    name: 'التورت',
    parent_id: null,
    default_inventory_account_id: 'acc-fg-10302',
    default_cogs_account_id: 'acc-cogs-511',
    default_sales_account_id: 'acc-sales-411',
  },
  { id: 'cat-18', name: 'تورت مقاس 18', parent_id: 'cat-torte' },
  { id: 'cat-18-half', name: 'تورت مقاس 18 هاف', parent_id: 'cat-18' },
  { id: 'cat-gateau', name: 'الجاتوهات', parent_id: null },
];

describe('CategoryModal hierarchical categories', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a nested sub-category with targetOrgId, inherited accounts, and invokes onCategorySaved', async () => {
    const refreshData = vi.fn().mockResolvedValue(undefined);
    const onCategorySaved = vi.fn();
    const showToast = vi.fn();
    const onClose = vi.fn();

    const Wrapper = () => {
      const [form, setForm] = useState<CategoryFormData>({
        id: '',
        name: '',
        parent_id: 'cat-18',
        image_url: '',
        description: '',
        display_order: 2,
      });
      return (
        <CategoryModal
          isOpen
          onClose={onClose}
          categoryFormData={form}
          setCategoryFormData={setForm}
          categories={sampleCategories}
          targetOrgId="org-lenza"
          currentUser={{ role: 'admin', organization_id: 'org-default' }}
          showToast={showToast}
          refreshData={refreshData}
          onCategorySaved={onCategorySaved}
        />
      );
    };

    render(<Wrapper />);

    expect(screen.getByText(/التورت › تورت مقاس 18/)).toBeDefined();

    const nameInput = screen.getByPlaceholderText('مثال: التورت أو تورت مقاس 18 أو هاف');
    fireEvent.change(nameInput, { target: { value: 'تورت مقاس 18 هاف شوكولاتة' } });
    fireEvent.click(screen.getByText('حفظ التصنيف'));

    await waitFor(() => {
      expect(insertMock).toHaveBeenCalledWith({
        name: 'تورت مقاس 18 هاف شوكولاتة',
        parent_id: 'cat-18',
        image_url: '',
        description: '',
        display_order: 2,
        default_inventory_account_id: 'acc-fg-10302',
        default_cogs_account_id: 'acc-cogs-511',
        default_sales_account_id: 'acc-sales-411',
        organization_id: 'org-lenza',
      });
    });

    expect(insertSelectMock).toHaveBeenCalledWith('*');
    expect(insertSingleMock).toHaveBeenCalled();
    expect(refreshData).toHaveBeenCalled();
    expect(onCategorySaved).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'cat-18-half-choc', parent_id: 'cat-18' })
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('excludes edited category and all its descendants from parent selector', () => {
    render(
      <CategoryModal
        isOpen
        onClose={vi.fn()}
        categoryFormData={{
          id: 'cat-18',
          name: 'تورت مقاس 18',
          parent_id: 'cat-torte',
          image_url: '',
          description: '',
          display_order: 1,
        }}
        setCategoryFormData={vi.fn()}
        categories={sampleCategories}
        currentUser={{ role: 'admin', organization_id: 'org-1' }}
        showToast={vi.fn()}
        refreshData={vi.fn()}
      />
    );

    const selectEl = screen.getByRole('combobox') as HTMLSelectElement;
    const optionValues = Array.from(selectEl.options).map(o => o.value);
    expect(optionValues).toContain('cat-torte');
    expect(optionValues).toContain('cat-gateau');
    expect(optionValues).not.toContain('cat-18');
    expect(optionValues).not.toContain('cat-18-half');
  });
});
