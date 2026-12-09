import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import SearchableSelect from '../components/SearchableSelect';
import { queryClient, QUERY_KEYS } from '../services/queryClient';

const mockCatListRef: {
  current: Array<{ id: string; name: string; parent_id: string | null }>;
} = {
  current: [
    { id: 'cat-torte', name: 'التورتات الغربية الفاخرة', parent_id: null },
  ],
};

vi.mock('../supabaseClient', () => ({
  supabase: {
    from: vi.fn((table: string) => {
      const chain: Record<string, unknown> = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        is: vi.fn(() => chain),
        order: vi.fn(() => {
          if (table === 'item_categories') {
            return Promise.resolve({ data: mockCatListRef.current, error: null });
          }
          return Promise.resolve({ data: [], error: null });
        }),
        limit: vi.fn(() => Promise.resolve({ data: [], error: null })),
      };
      // For warehouses .eq('is_active', true) terminal call
      if (table === 'warehouses') {
        chain.eq = vi.fn(() => ({
          eq: vi.fn(() => Promise.resolve({ data: [], error: null })),
        }));
      }
      return chain;
    }),
  },
}));

vi.mock('../context/AccountingContext', () => ({
  useAccounting: () => ({}),
  DEFAULT_OFFLINE_PRODUCTS: [],
  DEFAULT_OFFLINE_WAREHOUSES: [],
  DEFAULT_OFFLINE_CATEGORIES: [],
}));

import { ProductProvider, useProductDomain } from '../context/domains/ProductContext';

const CategoriesHarness: React.FC = () => {
  const { categories, refreshCategories } = useProductDomain();
  return (
    <div>
      <button type="button" onClick={() => void refreshCategories?.()}>
        تحديث التصنيفات
      </button>
      <ul>
        {categories.map(c => (
          <li key={c.id}>{c.name}</li>
        ))}
      </ul>
    </div>
  );
};

describe('Category Refresh & SearchableSelect behavior', () => {
  afterEach(() => {
    cleanup();
    queryClient.clear();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient.clear();
    mockCatListRef.current = [
      { id: 'cat-torte', name: 'التورتات الغربية الفاخرة', parent_id: null },
    ];
  });

  it('ProductContext refreshCategories bypasses 15-min stale cache and loads newly inserted category immediately', async () => {
    render(
      <ProductProvider
        orgId="org-test-refresh"
        currentUser={{ id: 'u1', organization_id: 'org-test-refresh', role: 'admin' } as any}
        logActivity={vi.fn()}
        showToast={vi.fn()}
      >
        <CategoriesHarness />
      </ProductProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('التورتات الغربية الفاخرة')).toBeDefined();
    });

    // Simulate inserting a new subcategory into Supabase within the same session (cache still fresh)
    mockCatListRef.current = [
      { id: 'cat-torte', name: 'التورتات الغربية الفاخرة', parent_id: null },
      { id: 'cat-18', name: 'تورت مقاس 18', parent_id: 'cat-torte' },
    ];

    fireEvent.click(screen.getByText('تحديث التصنيفات'));

    await waitFor(() => {
      expect(screen.getByText('تورت مقاس 18')).toBeDefined();
    });
    expect(queryClient.getQueryData(QUERY_KEYS.categories('org-test-refresh'))).toHaveLength(2);
  });

  it('SearchableSelect shows all options when focused on an already-selected value and filters on typing', () => {
    const Wrapper = () => {
      const [val, setVal] = useState('cat-gateau');
      return (
        <SearchableSelect
          label="التصنيف"
          value={val}
          onChange={setVal}
          options={[
            { id: 'cat-gateau', name: 'الجاتوهات والقطع' },
            { id: 'cat-torte', name: 'التورتات الغربية الفاخرة' },
            { id: 'cat-18', name: 'التورتات الغربية الفاخرة › تورت مقاس 18' },
          ]}
        />
      );
    };

    render(<Wrapper />);

    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('الجاتوهات والقطع');

    // Focusing input should show all categories, not just those matching "الجاتوهات والقطع"
    fireEvent.focus(input);
    expect(screen.getByText('التورتات الغربية الفاخرة › تورت مقاس 18')).toBeDefined();

    // Typing filters down to matching option
    fireEvent.change(input, { target: { value: 'مقاس 18' } });
    expect(screen.getByText('التورتات الغربية الفاخرة › تورت مقاس 18')).toBeDefined();
    expect(screen.queryByText('الجاتوهات والقطع')).toBeNull();
  });
});
