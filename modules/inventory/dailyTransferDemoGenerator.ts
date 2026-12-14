export const ARABIC_DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export interface DailyPoint {
  date: string;
  dayName: string;
  dayOfWeek: number;
  quantity: number;
  transferCount: number;
  transferNumbers: string[];
  notes: string[];
  deviationFromAvg: number;
  isPeak: boolean;
  status: 'above' | 'below' | 'exact' | 'zero';
}

export interface ItemVelocitySummary {
  productId: string;
  productName: string;
  sku: string;
  category: string;
  unit: string;
  totalTransferred: number;
  activeDaysCount: number;
  totalDaysCount: number;
  dailyAverageAllDays: number;
  dailyAverageActiveDays: number;
  peakDailyQty: number;
  peakDate: string;
  minDailyQty: number;
  stdDev: number;
  volatilityRate: number;
  volatilityLabel: 'منتظم ومستقر' | 'متوسط الاستقرار' | 'شديد التذبذب';
  trend: 'increasing' | 'stable' | 'decreasing';
  trendPct: number;
  currentSourceStock: number;
  currentDestStock: number;
  daysOfSupply: number;
  projectedNeed7d: number;
  projectedNeed14d: number;
  projectedNeed30d: number;
  deficit7d: number;
  deficit30d: number;
  urgencyStatus: 'CRITICAL' | 'WARNING' | 'HEALTHY';
  dailyPoints: DailyPoint[];
}

export interface DayOfWeekStat {
  dayName: string;
  dayIndex: number;
  totalQty: number;
  avgQty: number;
  occurrences: number;
}

export function generateLinzaDemoTransfers(
  startDate: string,
  endDate: string,
  warehouses: ReadonlyArray<{ id?: string; name?: string }>,
  _products: ReadonlyArray<object>,
  selectedFromWhId?: string,
  selectedToWhId?: string,
  selectedCategoryName?: string
) {
  let rawWh =
    selectedFromWhId && selectedFromWhId !== 'ALL'
      ? warehouses.find(w => w.id === selectedFromWhId)
      : warehouses.find(
          w => (w.name as string)?.includes('خام') || (w.name as string)?.includes('المواد الخام')
        );
  if (!rawWh) rawWh = warehouses[0] || { id: 'wh-raw', name: 'المستودع المركزي للمواد الخام' };

  let prodWh =
    selectedToWhId && selectedToWhId !== 'ALL'
      ? warehouses.find(w => w.id === selectedToWhId)
      : warehouses.find(
          w =>
            (w.name as string)?.includes('الدور') ||
            (w.name as string)?.includes('إنتاج') ||
            (w.name as string)?.includes('تشغيل') ||
            (w.name as string)?.includes('صالة')
        );
  if (!prodWh || prodWh.id === rawWh.id) {
    prodWh = warehouses[1] || {
      id: 'wh-prod',
      name: 'مستودع تشغيل الدور الثاني - صالة التورت والجاتوه والجانش',
    };
  }

  const cat =
    selectedCategoryName && selectedCategoryName !== 'ALL'
      ? selectedCategoryName
      : 'خامات الحلويات الأولية';

  const linzaProducts = [
    { id: 'lenza-p1', name: 'دقيق فاخر استخراج 72%', sku: 'RM-FLOUR-72', unit: 'شيكارة', category: cat, stock: 120 },
    { id: 'lenza-p2', name: 'سكر ناعم بلوري ممتاز', sku: 'RM-SUGAR-W', unit: 'كجم', category: cat, stock: 240 },
    { id: 'lenza-p3', name: 'زبدة نيوزيلندي طبيعي فاخرة', sku: 'RM-NZ-BUTTER', unit: 'قالب', category: cat, stock: 85 },
    { id: 'lenza-p4', name: 'شيكولاتة خام بلجيكي داكنة', sku: 'RM-CHOC-BELG', unit: 'كجم', category: cat, stock: 45 },
    { id: 'lenza-p5', name: 'كريمة خفق نباتي ممتازة', sku: 'RM-WHIP-CREAM', unit: 'لتر', category: cat, stock: 95 },
    { id: 'lenza-p6', name: 'مسحوق فانيليا فاخرة', sku: 'RM-VANILLA-P', unit: 'عبوة', category: cat, stock: 18 },
    { id: 'lenza-p7', name: 'فستق حلبي محمص ومجروش', sku: 'RM-PISTACHIO', unit: 'كجم', category: cat, stock: 30 },
  ];

  const results: Array<Record<string, unknown>> = [];
  const start = new Date(startDate);
  const end = new Date(endDate);
  const curr = new Date(start);

  let transferSeq = 1001;

  while (curr <= end) {
    const dateStr = curr.toISOString().split('T')[0];
    const dayOfWeek = curr.getDay();

    linzaProducts.forEach((prod, pIdx) => {
      let baseQty = 0;
      if (prod.sku === 'RM-FLOUR-72') {
        if (dayOfWeek === 0) baseQty = 8;
        else if (dayOfWeek === 4) baseQty = 26;
        else if (dayOfWeek === 5) baseQty = 22;
        else baseQty = 15 + ((curr.getDate() + pIdx) % 5);
      } else if (prod.sku === 'RM-SUGAR-W') {
        if (dayOfWeek === 0) baseQty = 5;
        else baseQty = 12 + ((curr.getDate() * 2) % 8);
      } else if (prod.sku === 'RM-NZ-BUTTER') {
        if (dayOfWeek === 0) baseQty = 0;
        else baseQty = 8 + (curr.getDate() % 6);
      } else if (prod.sku === 'RM-CHOC-BELG') {
        if (dayOfWeek === 1 || dayOfWeek === 3 || dayOfWeek === 4) {
          baseQty = 7 + (curr.getDate() % 8);
        } else {
          baseQty = 0;
        }
      } else if (prod.sku === 'RM-WHIP-CREAM') {
        baseQty = 10 + ((curr.getDate() + 3) % 10);
      } else if (prod.sku === 'RM-VANILLA-P') {
        baseQty = curr.getDate() % 3 === 0 ? 2 : 0;
      } else {
        baseQty = curr.getDate() % 2 === 0 ? 5 : 0;
      }

      if (baseQty > 0) {
        results.push({
          id: `demo-ti-${transferSeq}-${pIdx}`,
          quantity: baseQty,
          product_id: prod.id,
          products: {
            ...prod,
            warehouse_stock: {
              [String(rawWh.id)]: prod.stock,
              [String(prodWh.id)]: Math.round(prod.stock * 0.2),
            },
          },
          stock_transfers: {
            id: `demo-st-${transferSeq}`,
            transfer_number: `TRN-LZ-${transferSeq}`,
            transfer_date: dateStr,
            from_warehouse_id: rawWh.id,
            to_warehouse_id: prodWh.id,
            status: 'posted',
            notes: `صرف خامات تشغيل لصالة الحلواني (وردية ${dayOfWeek === 4 ? 'صباحي ومسائي مكثف' : 'عادية'})`,
            organization_id: 'org-demo',
          },
        });
      }
    });

    transferSeq++;
    curr.setDate(curr.getDate() + 1);
  }

  return results;
}
