/**
 * TriPro ERP — Multi-Level Category Tree Helpers
 * دوال مساعدة لبناء وتصفح شجرة التصنيفات متعددة المستويات بأمان (بدون حلقات دائرية)
 */

export interface CategoryNodeLike {
  id?: string | null;
  name?: string | null;
  parent_id?: string | null;
  description?: string | null;
  image_url?: string | null;
  display_order?: number | null;
  default_inventory_account_id?: string | null;
  default_cogs_account_id?: string | null;
  default_sales_account_id?: string | null;
}

export interface CategoryTreeIndex<T extends CategoryNodeLike> {
  byId: Map<string, T>;
  childrenByParent: Map<string | null, T[]>;
}

export interface FlattenedCategoryNode<T extends CategoryNodeLike> {
  category: T;
  depth: number;
  pathLabel: string;
}

function compareCategories<T extends CategoryNodeLike>(a: T, b: T): number {
  const orderDiff = Number(a.display_order ?? 0) - Number(b.display_order ?? 0);
  if (orderDiff !== 0) return orderDiff;
  return String(a.name || '').localeCompare(String(b.name || ''), 'ar');
}

/**
 * Builds fast lookup maps for category IDs and sorted child lists.
 * Orphan or self-referencing parent_id values fall back safely to root (null).
 */
export function buildCategoryIndex<T extends CategoryNodeLike>(
  categories: readonly T[] | null | undefined
): CategoryTreeIndex<T> {
  const byId = new Map<string, T>();
  for (const cat of categories || []) {
    if (cat?.id) {
      byId.set(cat.id, cat);
    }
  }

  const childrenByParent = new Map<string | null, T[]>();
  for (const cat of byId.values()) {
    const rawParentId = cat.parent_id || null;
    const effectiveParentId =
      rawParentId && rawParentId !== cat.id && byId.has(rawParentId) ? rawParentId : null;
    const bucket = childrenByParent.get(effectiveParentId);
    if (bucket) {
      bucket.push(cat);
    } else {
      childrenByParent.set(effectiveParentId, [cat]);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort(compareCategories);
  }

  return { byId, childrenByParent };
}

function resolveByIdMap<T extends CategoryNodeLike>(
  categoriesOrIndex: readonly T[] | CategoryTreeIndex<T> | Map<string, T> | null | undefined
): Map<string, T> {
  if (!categoriesOrIndex) return new Map();
  if (categoriesOrIndex instanceof Map) return categoriesOrIndex;
  if ('byId' in categoriesOrIndex) return categoriesOrIndex.byId;
  return buildCategoryIndex(categoriesOrIndex).byId;
}

function resolveIndex<T extends CategoryNodeLike>(
  categoriesOrIndex: readonly T[] | CategoryTreeIndex<T> | null | undefined
): CategoryTreeIndex<T> {
  if (!categoriesOrIndex) return { byId: new Map(), childrenByParent: new Map() };
  if ('byId' in categoriesOrIndex && 'childrenByParent' in categoriesOrIndex) {
    return categoriesOrIndex;
  }
  return buildCategoryIndex(categoriesOrIndex);
}

/**
 * Returns the ordered ancestor chain from root down to the given category [root, ..., current].
 */
export function getCategoryAncestors<T extends CategoryNodeLike>(
  categoryId: string | null | undefined,
  categoriesOrIndex: readonly T[] | CategoryTreeIndex<T> | Map<string, T> | null | undefined
): T[] {
  if (!categoryId) return [];
  const byId = resolveByIdMap(categoriesOrIndex);
  const chain: T[] = [];
  const visited = new Set<string>();
  let currentId: string | null | undefined = categoryId;

  while (currentId && !visited.has(currentId)) {
    const node = byId.get(currentId);
    if (!node) break;
    visited.add(currentId);
    chain.push(node);
    currentId = node.parent_id && node.parent_id !== currentId ? node.parent_id : null;
  }

  return chain.reverse();
}

/**
 * Formats the full hierarchical breadcrumb label for a category (e.g. "التورت › تورت مقاس 18 › تورت مقاس 18 هاف").
 */
export function getCategoryPathLabel<T extends CategoryNodeLike>(
  categoryId: string | null | undefined,
  categoriesOrIndex: readonly T[] | CategoryTreeIndex<T> | Map<string, T> | null | undefined,
  separator = ' › '
): string {
  const ancestors = getCategoryAncestors(categoryId, categoriesOrIndex);
  if (ancestors.length === 0) return '';
  return ancestors.map((c) => String(c.name || '').trim()).filter(Boolean).join(separator);
}

/**
 * Collects the category ID itself plus all descendant subcategory IDs (cycle-safe).
 */
export function getCategoryDescendantIds<T extends CategoryNodeLike>(
  categoryId: string | null | undefined,
  categoriesOrIndex: readonly T[] | CategoryTreeIndex<T> | null | undefined
): Set<string> {
  const result = new Set<string>();
  if (!categoryId) return result;

  const index = resolveIndex(categoriesOrIndex);
  if (!index.byId.has(categoryId)) {
    result.add(categoryId);
    return result;
  }

  const queue: string[] = [categoryId];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    if (result.has(currentId)) continue;
    result.add(currentId);
    const children = index.childrenByParent.get(currentId) || [];
    for (const child of children) {
      if (child.id && !result.has(child.id)) {
        queue.push(child.id);
      }
    }
  }

  return result;
}

/**
 * Flattens the category tree in DFS preorder with depth and full path label.
 */
export function flattenCategoryTree<T extends CategoryNodeLike>(
  categories: readonly T[] | null | undefined,
  separator = ' › '
): FlattenedCategoryNode<T>[] {
  const index = buildCategoryIndex(categories);
  const result: FlattenedCategoryNode<T>[] = [];
  const visited = new Set<string>();

  const visit = (node: T, depth: number, trail: string[]) => {
    const id = node.id;
    if (!id || visited.has(id)) return;
    visited.add(id);

    const nextTrail = [...trail, String(node.name || '').trim()].filter(Boolean);
    result.push({
      category: node,
      depth,
      pathLabel: nextTrail.join(separator),
    });

    const children = index.childrenByParent.get(id) || [];
    for (const child of children) {
      visit(child, depth + 1, nextTrail);
    }
  };

  for (const root of index.childrenByParent.get(null) || []) {
    visit(root, 0, []);
  }

  // Fallback for any disconnected cycle in legacy data
  for (const node of index.byId.values()) {
    if (node.id && !visited.has(node.id)) {
      visit(node, 0, []);
    }
  }

  return result;
}

/**
 * Returns flattened candidate parent categories, excluding the edited category and all its descendants.
 */
export function getValidParentCandidates<T extends CategoryNodeLike>(
  categories: readonly T[] | null | undefined,
  editingCategoryId?: string | null,
  separator = ' › '
): FlattenedCategoryNode<T>[] {
  const index = buildCategoryIndex(categories);
  const excludedIds = editingCategoryId
    ? getCategoryDescendantIds(editingCategoryId, index)
    : new Set<string>();

  return flattenCategoryTree(categories, separator).filter(
    (item) => item.category.id && !excludedIds.has(item.category.id)
  );
}
