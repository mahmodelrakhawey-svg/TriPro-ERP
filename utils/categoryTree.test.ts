import { describe, it, expect } from 'vitest';
import {
  buildCategoryIndex,
  flattenCategoryTree,
  getCategoryAncestors,
  getCategoryDescendantIds,
  getCategoryPathLabel,
  getValidParentCandidates,
  type CategoryNodeLike,
} from './categoryTree';

describe('categoryTree utilities', () => {
  const sampleCategories: CategoryNodeLike[] = [
    { id: 'root-torte', name: 'التورت', parent_id: null, display_order: 1 },
    { id: 'root-gateau', name: 'الجاتوهات', parent_id: null, display_order: 2 },
    { id: 'sub-18', name: 'تورت مقاس 18', parent_id: 'root-torte', display_order: 1 },
    { id: 'sub-24', name: 'تورت مقاس 24', parent_id: 'root-torte', display_order: 2 },
    { id: 'sub-18-half', name: 'تورت مقاس 18 هاف', parent_id: 'sub-18', display_order: 1 },
    { id: 'sub-18-half-fruit', name: 'هاف فواكه', parent_id: 'sub-18-half', display_order: 1 },
  ];

  it('builds ancestor chain and full breadcrumb path across 4 levels', () => {
    const ancestors = getCategoryAncestors('sub-18-half-fruit', sampleCategories);
    expect(ancestors.map(c => c.id)).toEqual([
      'root-torte',
      'sub-18',
      'sub-18-half',
      'sub-18-half-fruit',
    ]);
    expect(getCategoryPathLabel('sub-18-half-fruit', sampleCategories)).toBe(
      'التورت › تورت مقاس 18 › تورت مقاس 18 هاف › هاف فواكه'
    );
  });

  it('collects all descendant category IDs recursively', () => {
    const torteIds = getCategoryDescendantIds('root-torte', sampleCategories);
    expect(Array.from(torteIds).sort()).toEqual([
      'root-torte',
      'sub-18',
      'sub-18-half',
      'sub-18-half-fruit',
      'sub-24',
    ]);

    const size18Ids = getCategoryDescendantIds('sub-18', sampleCategories);
    expect(Array.from(size18Ids).sort()).toEqual([
      'sub-18',
      'sub-18-half',
      'sub-18-half-fruit',
    ]);
  });

  it('flattens tree in DFS order with depth and excludes self + descendants from parent candidates', () => {
    const flattened = flattenCategoryTree(sampleCategories);
    expect(flattened.map(f => ({ id: f.category.id, depth: f.depth }))).toEqual([
      { id: 'root-torte', depth: 0 },
      { id: 'sub-18', depth: 1 },
      { id: 'sub-18-half', depth: 2 },
      { id: 'sub-18-half-fruit', depth: 3 },
      { id: 'sub-24', depth: 1 },
      { id: 'root-gateau', depth: 0 },
    ]);

    const validForSub18 = getValidParentCandidates(sampleCategories, 'sub-18');
    expect(validForSub18.map(f => f.category.id)).toEqual([
      'root-torte',
      'sub-24',
      'root-gateau',
    ]);
  });

  it('safely handles orphan parents and circular references without infinite loops', () => {
    const cyclic: CategoryNodeLike[] = [
      { id: 'a', name: 'A', parent_id: 'b' },
      { id: 'b', name: 'B', parent_id: 'a' },
      { id: 'orphan', name: 'Orphan', parent_id: 'missing-id' },
    ];

    const index = buildCategoryIndex(cyclic);
    expect(index.childrenByParent.get(null)?.map(c => c.id)).toEqual(['orphan']);
    expect(getCategoryAncestors('a', cyclic).map(c => c.id)).toEqual(['b', 'a']);
    expect(getCategoryDescendantIds('a', cyclic)).toEqual(new Set(['a', 'b']));
    expect(flattenCategoryTree(cyclic).map(c => c.category.id)).toEqual(['orphan', 'a', 'b']);
  });
});
