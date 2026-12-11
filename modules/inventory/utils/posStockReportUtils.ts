/**
 * Shared helpers to keep inventory / warehouse reports 100% aligned with
 * PostgreSQL `recalculate_stock_rpc` and `complete_pos_sale_atomic` rules
 * across Manufacturing -> Stock Transfers -> Branch Cashier POS Sales & Returns.
 */

export interface ProductStockShape {
  id?: string | null;
  product_type?: string | null;
  item_type?: string | null;
  mfg_type?: string | null;
  is_manufactured?: boolean | null;
}

/**
 * Completed POS / Order statuses recognized by `recalculate_stock_rpc`.
 */
export const POS_COMPLETED_ORDER_STATUSES: string[] = [
  'COMPLETED',
  'PAID',
  'POSTED',
];

/**
 * Valid Sales Return statuses (includes standard `posted` invoices and
 * Cashier POS `approved` returns created by `PosReturnModal`).
 * Matches `recalculate_stock_rpc`: `UPPER(COALESCE(status,'')) NOT IN ('DRAFT','CANCELLED')`.
 */
export const POS_VALID_SALES_RETURN_STATUSES: string[] = [
  'posted',
  'POSTED',
  'approved',
  'APPROVED',
  'completed',
  'COMPLETED',
];

/**
 * Predicate mirroring SQL:
 * `UPPER(COALESCE(status, '')) NOT IN ('DRAFT', 'CANCELLED')`
 */
export function isValidSalesReturnStatus(status: string | null | undefined): boolean {
  const normalized = String(status ?? '').trim().toUpperCase();
  if (!normalized) return false;
  return normalized !== 'DRAFT' && normalized !== 'CANCELLED';
}

/**
 * Returns true if the product is pre-manufactured (e.g. baked/produced at the
 * central factory and transferred to branch warehouses as a finished product),
 * matching `recalculate_stock_rpc`.
 */
export function isPreManufacturedProduct(
  product: ProductStockShape | null | undefined
): boolean {
  if (!product) return false;
  const prodType = String(product.product_type ?? '').trim().toUpperCase();
  const itemType = String(product.item_type ?? '').trim().toUpperCase();
  const mfgType = String(product.mfg_type ?? '').trim().toLowerCase();

  return (
    prodType === 'MANUFACTURED' ||
    itemType === 'MANUFACTURED' ||
    mfgType === 'standard' ||
    product.is_manufactured === true
  );
}

/**
 * Determines whether selling `product` on a POS order should deduct stock from
 * the finished item itself in `o.warehouse_id`:
 * - Pre-manufactured factory products (`MANUFACTURED` / `standard`) -> deduct finished item
 * - Regular stocked retail items (no BOM) -> deduct finished item
 * - Non-manufactured instant-BOM meals -> skip finished item (deduct BOM raw materials instead)
 */
export function shouldDeductFinishedPosItem(
  product: ProductStockShape | null | undefined,
  bomParentProductIds: ReadonlySet<string>,
  productIdOverride?: string | null
): boolean {
  if (isPreManufacturedProduct(product)) {
    return true;
  }
  const pid = productIdOverride ?? product?.id ?? null;
  if (pid && bomParentProductIds.has(pid)) {
    return false;
  }
  return true;
}

/**
 * Determines whether a POS sale of `parentProduct` should explode its BOM and
 * deduct raw materials from the POS warehouse:
 * - Pre-manufactured items already consumed raw materials during factory production -> false
 * - Instant-BOM items (non-manufactured) -> true
 */
export function shouldDeductBomRawMaterialForPosItem(
  parentProduct: ProductStockShape | null | undefined
): boolean {
  return !isPreManufacturedProduct(parentProduct);
}
