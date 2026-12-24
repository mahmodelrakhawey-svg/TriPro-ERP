/**
 * TriPro ERP — POS Product & Barcode Resolver Service
 * خدمة معزولة لمسح وفك تشفير الباركودات والموازين وتحديد المنتجات والوحدات
 */
import { db } from '../../../services/offlineService';
import type { CachedProduct } from '../../../services/offlineService';
import { supabase } from '../../../supabaseClient';
import { parseGS1Barcode, type ParsedGS1Data } from '../../../utils/gs1BarcodeParser';
import { isPosSellableProduct, type PosCategoryLike } from '../utils/posProductFilter';
import { getItemEffectivePrice } from '../hooks/usePosCart';
import { secureStorage } from '../../../utils/securityMiddleware';

export { parseGS1Barcode, type ParsedGS1Data };

export type ScaleBarcodeMode = 'WEIGHT' | 'PRICE';

const SCALE_BARCODE_MODE_STORAGE_KEY = 'tripro_scale_barcode_mode';

export function getScaleBarcodeMode(): ScaleBarcodeMode {
  try {
    if (typeof window !== 'undefined') {
      const saved = secureStorage.getItem<string>(SCALE_BARCODE_MODE_STORAGE_KEY);
      if (saved === 'PRICE' || saved === 'WEIGHT') {
        return saved;
      }
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return 'PRICE';
}

export function setScaleBarcodeMode(mode: ScaleBarcodeMode): void {
  try {
    if (typeof window !== 'undefined') {
      secureStorage.setItem(SCALE_BARCODE_MODE_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
}

export interface ParsedScaleBarcode {
  prefix: string;
  productCode: string;
  rawValue: string;
  weight: number;
  totalPrice: number;
}

export interface ScannedUomInfo {
  uom_name?: string;
  customPrice?: number;
  uom_id?: string;
}

export interface ResolvedScannedProduct {
  matchedProduct?: CachedProduct;
  matchedUomInfo?: ScannedUomInfo;
  weight?: number;
  multiplier: number;
  cleanCode: string;
  parsedGS1?: ParsedGS1Data;
  parsedScale?: ParsedScaleBarcode;
  scalePriceFallback?: boolean;
  rejectedReason?: 'NOT_SELLABLE';
}

/**
 * فك تشفير باركود الميزان المتغير (Embedded Weight / Price Barcode)
 * البنية: PP CCCCC VVVVV X (البادئة 2 رقم، كود الصنف 5 أرقام، القيمة 5 أرقام، رقم التحقق 1)
 * القيمة قد تكون الوزن (VVVVV / 1000) أو السعر الإجمالي (VVVVV / 100)
 */
export function parseScaleBarcode(barcode: string): ParsedScaleBarcode | null {
  if (barcode.length === 13 && /^\d{13}$/.test(barcode)) {
    const prefix = barcode.substring(0, 2);
    const validPrefixes = ['20', '21', '22', '23', '24', '25', '26', '27', '28', '29', '99'];
    if (validPrefixes.includes(prefix)) {
      const productCode = barcode.substring(2, 7);
      const rawValue = barcode.substring(7, 12);
      const numericValue = Number(rawValue);
      return {
        prefix,
        productCode,
        rawValue,
        weight: numericValue / 1000,      // e.g. 01250 -> 1.250 kg
        totalPrice: numericValue / 100    // e.g. 32400 -> 324.00
      };
    }
  }
  return null;
}

/**
 * فك تشفير باركود الميزان المتغير (Embedded Weight Barcode) - للتوافق مع الاستدعاءات السابقة
 */
export function parseWeightBarcode(barcode: string): { productCode: string; weight: number } | null {
  const parsed = parseScaleBarcode(barcode);
  if (!parsed) return null;
  return { productCode: parsed.productCode, weight: parsed.weight };
}

/**
 * حساب الوزن الفعلي للصنف من باركود الميزان (سواء كان مضمّن بالوزن أو بالسعر الإجمالي)
 */
export function resolveScaleWeight(
  parsedScale: ParsedScaleBarcode,
  matchedProduct?: CachedProduct | null,
  mode: ScaleBarcodeMode = getScaleBarcodeMode()
): number | undefined {
  const productPrefix = String(matchedProduct?.scale_prefix || '').trim().toUpperCase();
  // Explicit price-embedded config (prefix ends with 'P' or terminal in PRICE mode),
  // plus safety guard: retail counter scales max out at <= 30 kg, so > 30.000 kg (e.g. 55000 -> 55.000 kg)
  // represents an embedded price (e.g. 550.00) scanned while still in WEIGHT mode.
  const isPriceEmbedded = productPrefix.endsWith('P') || mode === 'PRICE' || parsedScale.weight > 30;

  if (isPriceEmbedded) {
    const unitPrice = matchedProduct ? getItemEffectivePrice(matchedProduct) : 0;
    if (unitPrice > 0) {
      return Math.max(0.001, Number((parsedScale.totalPrice / unitPrice).toFixed(3)));
    }
    return undefined;
  }

  return parsedScale.weight;
}

/**
 * استخراج الكمية المضاعفة من الباركود (مثل: 5*12345 أو 3x12345)
 */
export function parseBarcodeMultiplier(rawCode: string): { code: string; multiplier: number } {
  let multiplier = 1;
  let code = rawCode.trim();

  if (code.includes('*')) {
    const parts = code.split('*');
    if (parts.length === 2 && !isNaN(Number(parts[0])) && Number(parts[0]) > 0) {
      multiplier = Math.round(Number(parts[0]));
      code = parts[1].trim();
    }
  } else if (code.toLowerCase().includes('x')) {
    const parts = code.toLowerCase().split('x');
    if (parts.length === 2 && !isNaN(Number(parts[0])) && Number(parts[0]) > 0) {
      multiplier = Math.round(Number(parts[0]));
      code = parts[1].trim();
    }
  }

  return { code, multiplier };
}

/**
 * البحث الذكي عن الصنف بالباركود (الميزان، العادي، البديل، أو باركودات الوحدات)
 * محلياً عبر Dexie أولاً، ثم سحابياً عبر Supabase
 */
export async function resolveScannedBarcode(
  rawCode: string,
  organizationId?: string,
  categories?: PosCategoryLike[],
  scaleBarcodeMode: ScaleBarcodeMode = getScaleBarcodeMode()
): Promise<ResolvedScannedProduct> {
  const { code, multiplier } = parseBarcodeMultiplier(rawCode);
  if (!code) {
    return { multiplier: 1, cleanCode: '' };
  }

  let matchedProduct: CachedProduct | undefined;
  let matchedUomInfo: ScannedUomInfo | undefined;
  let weight: number | undefined;
  let parsedScale: ParsedScaleBarcode | undefined;
  let scalePriceFallback = false;

  // 1. فحص باركود الميزان (مضمّن بالوزن أو بالسعر الإجمالي)
  const scaleParse = parseScaleBarcode(code);
  if (scaleParse) {
    parsedScale = scaleParse;
    const { productCode } = scaleParse;
    const numericPlu = parseInt(productCode, 10);

    // البحث في كاش Dexie المحلي (مع استبعاد الأصناف المعطلة/المحذوفة وتفضيل تطابق بادئة الميزان)
    const allCached = await db.products.toArray();
    const activeCached = allCached.filter(p => p.is_active !== false && !(p as Record<string, any>).deleted_at);
    const matchesScaleCode = (p: CachedProduct) =>
      (p.plu_number && p.plu_number === numericPlu) ||
      p.barcode === productCode ||
      p.sku === productCode ||
      p.sku === String(numericPlu) ||
      p.barcode2 === productCode;
    const normalizeScalePrefix = (val?: string | null) =>
      String(val || '').trim().toUpperCase().replace(/P$/, '');

    matchedProduct =
      activeCached.find(p => matchesScaleCode(p) && normalizeScalePrefix(p.scale_prefix) === scaleParse.prefix) ||
      activeCached.find(p => matchesScaleCode(p) && !normalizeScalePrefix(p.scale_prefix)) ||
      activeCached.find(matchesScaleCode);

    // Fallback أونلاين
    if (!matchedProduct && organizationId) {
      const { data: onlineList } = await supabase
        .from('products')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .is('deleted_at', null)
        .or(`plu_number.eq.${numericPlu},barcode.eq.${productCode},sku.eq.${productCode},sku.eq.${numericPlu},barcode2.eq.${productCode}`);
      if (onlineList && onlineList.length > 0) {
        matchedProduct = (
          onlineList.find((p: Record<string, any>) => normalizeScalePrefix(p.scale_prefix) === scaleParse.prefix) ||
          onlineList[0]
        ) as any;
        try { await db.products.put(matchedProduct as any); } catch (e) {}
      }
    }
    const productPrefix = String(matchedProduct?.scale_prefix || '').trim().toUpperCase();
    scalePriceFallback = !productPrefix.endsWith('P') && scaleBarcodeMode !== 'PRICE' && scaleParse.weight > 30;
    weight = resolveScaleWeight(scaleParse, matchedProduct, scaleBarcodeMode);
  } else {
    // 2. البحث بالباركود العادي أو كود GTIN / GS1 الدوائي أو SKU أو barcode2
    const parsedGS1 = parseGS1Barcode(code);
    const searchCodes = [code.trim().toLowerCase()];
    if (parsedGS1.isGS1 && parsedGS1.candidateCodes.length > 0) {
      for (const c of parsedGS1.candidateCodes) {
        const lower = c.trim().toLowerCase();
        if (!searchCodes.includes(lower)) {
          searchCodes.push(lower);
        }
      }
    }

    const allCached = await db.products.toArray();

    // 2a. تطابق مباشر في الكاش المحلي (يدعم GTIN والباركود والوحدات)
    matchedProduct = allCached.find(p => {
      const pBarcode = (p.barcode || '').trim().toLowerCase();
      const pSku = (p.sku || '').trim().toLowerCase();
      const pBarcode2 = (p.barcode2 || '').trim().toLowerCase();
      return searchCodes.some(sc => sc === pBarcode || sc === pSku || sc === pBarcode2);
    });

    // 2b. البحث في باركودات الوحدات المتعددة (unit_barcodes) محلياً
    if (!matchedProduct) {
      for (const p of allCached) {
        if (Array.isArray((p as any).unit_barcodes)) {
          const foundUom = (p as Record<string, any>).unit_barcodes.find((ub: Record<string, any>) => {
            const ubCode = (ub.barcode || '').trim().toLowerCase();
            return searchCodes.includes(ubCode);
          });
          if (foundUom) {
            matchedProduct = p;
            matchedUomInfo = {
              uom_name: foundUom.uom_name,
              customPrice: foundUom.price && Number(foundUom.price) > 0 ? Number(foundUom.price) : p.sales_price,
              uom_id: foundUom.uom_id
            };
            break;
          }
        }
      }
    } else if (Array.isArray((matchedProduct as any).unit_barcodes)) {
      const foundUom = (matchedProduct as Record<string, any>).unit_barcodes.find((ub: Record<string, any>) => {
        const ubCode = (ub.barcode || '').trim().toLowerCase();
        return searchCodes.includes(ubCode);
      });
      if (foundUom) {
        matchedUomInfo = {
          uom_name: foundUom.uom_name,
          customPrice: foundUom.price && Number(foundUom.price) > 0 ? Number(foundUom.price) : matchedProduct.sales_price,
          uom_id: foundUom.uom_id
        };
      }
    }

    // 2c. Fallback أونلاين في Supabase
    if (!matchedProduct && organizationId) {
      const orConditions = searchCodes.map(sc => `barcode.ilike.${sc},sku.ilike.${sc},barcode2.ilike.${sc}`).join(',');
      const { data: onlineList } = await supabase
        .from('products')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .is('deleted_at', null)
        .or(orConditions);

      if (onlineList && onlineList.length > 0) {
        matchedProduct = onlineList[0] as any;
        try { await db.products.put(matchedProduct as any); } catch (e) {}
      } else {
        // البحث في unit_barcodes أونلاين
        const { data: allOnline } = await supabase
          .from('products')
          .select('*')
          .eq('organization_id', organizationId)
          .eq('is_active', true)
          .is('deleted_at', null)
          .not('unit_barcodes', 'is', null);

        if (allOnline && allOnline.length > 0) {
          for (const p of allOnline) {
            if (Array.isArray(p.unit_barcodes)) {
              const foundUom = p.unit_barcodes.find((ub: Record<string, any>) => {
                const ubCode = (ub.barcode || '').trim().toLowerCase();
                return searchCodes.includes(ubCode);
              });
              if (foundUom) {
                matchedProduct = p as any;
                matchedUomInfo = {
                  uom_name: foundUom.uom_name,
                  customPrice: foundUom.price && Number(foundUom.price) > 0 ? Number(foundUom.price) : p.sales_price,
                  uom_id: foundUom.uom_id
                };
                try { await db.products.put(matchedProduct as any); } catch (e) {}
                break;
              }
            }
          }
        }
      }
    }
  }

  const parsed = parseGS1Barcode(code);

  if (matchedProduct && !isPosSellableProduct(matchedProduct, categories)) {
    return {
      matchedProduct: undefined,
      matchedUomInfo: undefined,
      weight: undefined,
      multiplier,
      cleanCode: parsed.isGS1 && parsed.gtin ? parsed.gtin : code,
      parsedGS1: parsed.isGS1 ? parsed : undefined,
      rejectedReason: 'NOT_SELLABLE',
    };
  }

  return {
    matchedProduct,
    matchedUomInfo,
    weight,
    multiplier,
    cleanCode: parsed.isGS1 && parsed.gtin ? parsed.gtin : code,
    parsedGS1: parsed.isGS1 ? parsed : undefined,
    parsedScale,
    scalePriceFallback
  };
}
