import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isValidUUID,
  isValidNonNilUUID,
  offlineService,
  db,
} from '../../services/offlineService';
import { supabase } from '../../supabaseClient';
import { TEST_ORG_ID } from '../helpers/factories';

const { mockRpc, storageMap } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  storageMap: new Map<string, any>(),
}));

vi.mock('../../supabaseClient', () => ({
  supabase: {
    rpc: (...args: any[]) => mockRpc(...args),
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
    },
    from: vi.fn(),
  },
}));

vi.mock('../../utils/securityMiddleware', () => ({
  secureStorage: {
    getItem: vi.fn((k: string) => storageMap.get(k) ?? null),
    setItem: vi.fn((k: string, v: any) => storageMap.set(k, v)),
    removeItem: vi.fn((k: string) => storageMap.delete(k)),
  },
}));

describe('📡 OfflineService — UUID Guards, Clock Calibration & Org Resolution', () => {
  beforeEach(() => {
    storageMap.clear();
    localStorage.clear();
    vi.clearAllMocks();
    offlineService.setServerTimeDelta(0);
  });

  it('يميز بدقة بين UUID الصالح والمعرف الصفري Nil UUID والمعرفات غير الصالحة', () => {
    expect(isValidUUID(TEST_ORG_ID)).toBe(true);
    expect(isValidUUID('00000000-0000-0000-0000-000000000000')).toBe(true);
    expect(isValidNonNilUUID('00000000-0000-0000-0000-000000000000')).toBe(false);
    expect(isValidNonNilUUID('org-default-offline')).toBe(false);
    expect(isValidNonNilUUID(TEST_ORG_ID)).toBe(true);
  });

  it('يعاير فرق توقيت الخادم ويحسب التاريخ المعاير ودقائق الانحراف بدقة', () => {
    offlineService.setServerTimeDelta(120000); // +2 minutes
    expect(offlineService.getServerTimeDelta()).toBe(120000);
    expect(offlineService.getServerTimeSkewMinutes()).toBe(2);

    const calibrated = offlineService.getCalibratedDate();
    expect(calibrated.getTime()).toBeGreaterThanOrEqual(Date.now() + 119000);
  });

  it('يتصل بـ get_server_time عند توفر الإنترنت ويتجاوز المعايرة عند الانقطاع', async () => {
    const serverIso = new Date(Date.now() + 300000).toISOString();
    mockRpc.mockResolvedValueOnce({ data: serverIso, error: null });

    const delta = await offlineService.calibrateServerTime();
    expect(mockRpc).toHaveBeenCalledWith('get_server_time');
    expect(Math.abs(delta - 300000)).toBeLessThan(5000);

    // محاكاة وضع الأوفلاين
    const originalOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    await offlineService.calibrateServerTime();
    expect(mockRpc).toHaveBeenCalledTimes(1); // لم يتم استدعاء RPC أثناء الأوفلاين
    Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true });
  });

  it('يحسم المنشأة النشطة الصالحة ويرفض org-default-offline والـ Nil UUID', async () => {
    const resolved = await offlineService.resolveActiveOrganizationId(TEST_ORG_ID);
    expect(resolved).toBe(TEST_ORG_ID);

    storageMap.clear();
    localStorage.clear();
    const rejected = await offlineService.resolveActiveOrganizationId('org-default-offline');
    expect(rejected).toBeNull();
  });

  it('يمسح بصمة الكاش المحلي للأصناف عند الاستدعاء لضمان مزامنة فورية في الكاشير', () => {
    const syncKey = `tripro_products_last_synced_${TEST_ORG_ID}`;
    storageMap.set(syncKey, Date.now().toString());
    expect(storageMap.has(syncKey)).toBe(true);

    offlineService.invalidateProductsCache(TEST_ORG_ID);
    expect(storageMap.has(syncKey)).toBe(false);
  });

  it('يدمج الاستدعاءات المتزامنة لمزامنة الأصناف ويمنع تكرار المفاتيح (BulkError)', async () => {
    const clearSpy = vi.spyOn(db.products, 'clear').mockResolvedValue(undefined);
    const bulkPutSpy = vi.spyOn(db.products, 'bulkPut').mockResolvedValue('p-1');
    const txSpy = vi.spyOn(db, 'transaction').mockImplementation((async (...args: unknown[]) => {
      const cb = args[args.length - 1] as () => Promise<unknown>;
      return cb();
    }) as never);

    (supabase.from as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({
        data: [
          { id: 'p-1', name: 'تورتة شوكولاتة', sales_price: 400, stock: 5, cost: 200 },
          { id: 'p-1', name: 'تورتة شوكولاتة', sales_price: 400, stock: 5, cost: 200 },
        ],
        error: null,
      }),
    }));

    await Promise.all([
      offlineService.syncProductsLocally(TEST_ORG_ID),
      offlineService.syncProductsLocally(TEST_ORG_ID),
    ]);

    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(bulkPutSpy).toHaveBeenCalledTimes(1);
    expect(bulkPutSpy.mock.calls[0]?.[0]).toHaveLength(1);

    txSpy.mockRestore();
    clearSpy.mockRestore();
    bulkPutSpy.mockRestore();
  });

  it('يُحدّث رصيد الصنف الإجمالي ومستودع الفرع محلياً في IndexedDB عند البيع والمرتجع', async () => {
    const mockCachedProduct = {
      id: 'cake-1',
      name: 'تورتة مانجو',
      barcode: '1001',
      sku: 'CAKE-1',
      sales_price: 350,
      cost: 200,
      category_id: null,
      stock: 15,
      warehouse_stock: { 'wh-factory': 10, 'wh-mansoura': 5 },
      synced_at: new Date().toISOString(),
    };
    const bulkGetSpy = vi.spyOn(db.products, 'bulkGet').mockResolvedValue([mockCachedProduct]);
    const bulkPutSpy = vi.spyOn(db.products, 'bulkPut').mockResolvedValue('cake-1');
    const txSpy = vi.spyOn(db, 'transaction').mockImplementation((async (...args: unknown[]) => {
      const cb = args[args.length - 1] as () => Promise<unknown>;
      return cb();
    }) as never);

    // بيع وحدتين (بسطرين في السلة لنفس الصنف) من مستودع المنصورة
    await offlineService.adjustLocalProductStock(
      [
        { productId: 'cake-1', quantityDelta: -1.5 },
        { productId: 'cake-1', quantityDelta: -0.5 },
      ],
      'wh-mansoura'
    );

    expect(bulkGetSpy).toHaveBeenCalledWith(['cake-1']);
    expect(bulkPutSpy).toHaveBeenCalledTimes(1);
    const saved = bulkPutSpy.mock.calls[0]?.[0]?.[0];
    expect(saved?.stock).toBe(13);
    expect(saved?.warehouse_stock?.['wh-mansoura']).toBe(3);
    expect(saved?.warehouse_stock?.['wh-factory']).toBe(10);

    txSpy.mockRestore();
    bulkGetSpy.mockRestore();
    bulkPutSpy.mockRestore();
  });
});
