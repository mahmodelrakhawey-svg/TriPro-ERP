import { describe, expect, it } from 'vitest';
import {
  POS_COMPLETED_ORDER_STATUSES,
  POS_VALID_SALES_RETURN_STATUSES,
  isPreManufacturedProduct,
  isValidSalesReturnStatus,
  shouldDeductBomRawMaterialForPosItem,
  shouldDeductFinishedPosItem,
} from './posStockReportUtils';

describe('posStockReportUtils', () => {
  it('recognizes all completed POS order statuses aligned with recalculate_stock_rpc', () => {
    expect(POS_COMPLETED_ORDER_STATUSES).toEqual(['COMPLETED', 'PAID', 'POSTED']);
  });

  it('recognizes approved POS returns as valid sales return statuses', () => {
    expect(POS_VALID_SALES_RETURN_STATUSES).toContain('approved');
    expect(POS_VALID_SALES_RETURN_STATUSES).toContain('posted');
    expect(isValidSalesReturnStatus('approved')).toBe(true);
    expect(isValidSalesReturnStatus('posted')).toBe(true);
    expect(isValidSalesReturnStatus('COMPLETED')).toBe(true);
    expect(isValidSalesReturnStatus('draft')).toBe(false);
    expect(isValidSalesReturnStatus('CANCELLED')).toBe(false);
    expect(isValidSalesReturnStatus(null)).toBe(false);
  });

  it('treats pre-manufactured factory bakery goods as finished stock at branch POS', () => {
    const cakeByProductType = { id: 'cake-1', product_type: 'MANUFACTURED', mfg_type: 'instant' };
    const cakeByItemType = { id: 'cake-2', item_type: 'MANUFACTURED' };
    const cakeByMfgType = { id: 'cake-3', product_type: 'STOCK', mfg_type: 'standard' };
    const bomSet = new Set(['cake-1', 'cake-2', 'cake-3', 'instant-crepe']);

    expect(isPreManufacturedProduct(cakeByProductType)).toBe(true);
    expect(isPreManufacturedProduct(cakeByItemType)).toBe(true);
    expect(isPreManufacturedProduct(cakeByMfgType)).toBe(true);

    // Pre-manufactured items deduct the finished cake at POS, NOT raw materials again
    expect(shouldDeductFinishedPosItem(cakeByProductType, bomSet)).toBe(true);
    expect(shouldDeductFinishedPosItem(cakeByItemType, bomSet)).toBe(true);
    expect(shouldDeductFinishedPosItem(cakeByMfgType, bomSet)).toBe(true);
    expect(shouldDeductBomRawMaterialForPosItem(cakeByProductType)).toBe(false);
    expect(shouldDeductBomRawMaterialForPosItem(cakeByItemType)).toBe(false);
    expect(shouldDeductBomRawMaterialForPosItem(cakeByMfgType)).toBe(false);
  });

  it('treats non-manufactured instant-BOM items as raw-material deduction only', () => {
    const instantMeal = { id: 'instant-crepe', product_type: 'STOCK', item_type: 'STOCK', mfg_type: 'instant' };
    const retailBottle = { id: 'water-500', product_type: 'STOCK', item_type: 'STOCK' };
    const bomSet = new Set(['instant-crepe']);

    expect(isPreManufacturedProduct(instantMeal)).toBe(false);
    expect(shouldDeductFinishedPosItem(instantMeal, bomSet)).toBe(false);
    expect(shouldDeductBomRawMaterialForPosItem(instantMeal)).toBe(true);

    // Regular retail item without BOM deducts finished stock
    expect(shouldDeductFinishedPosItem(retailBottle, bomSet)).toBe(true);
  });
});
