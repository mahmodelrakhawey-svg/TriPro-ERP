/**
 * ==============================================================================
 * Customer Loyalty Points & Digital Wallet Service
 * TriPro ERP — services/loyaltyService.ts
 * ==============================================================================
 */

import { secureStorage } from '../utils/securityMiddleware';
import { supabase } from '../supabaseClient';

export type LoyaltyTier = 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM';

export interface CentralLoyaltySettings {
  organizationId?: string;
  isEnabled: boolean;
  pointsPer100Currency: number;
  pointRedemptionValue: number;
  minPointsToRedeem: number;
  cashbackPercentage: number;
  enableWallet: boolean;
  welcomePoints: number;
  tierSilverMin: number;
  tierGoldMin: number;
  tierPlatinumMin: number;
}

export interface CentralLoyaltyCustomerRow {
  customerId: string;
  customerName: string;
  customerPhone: string;
  loyaltyPoints: number;
  totalLoyaltyEarned: number;
  tier: LoyaltyTier;
  totalOrders: number;
  totalBookings: number;
  totalSpent: number;
  lastVisitDate: string;
}

export const DEFAULT_CENTRAL_LOYALTY_SETTINGS: CentralLoyaltySettings = {
  isEnabled: true,
  pointsPer100Currency: 10,
  pointRedemptionValue: 0.10,
  minPointsToRedeem: 50,
  cashbackPercentage: 0,
  enableWallet: false,
  welcomePoints: 0,
  tierSilverMin: 500,
  tierGoldMin: 1500,
  tierPlatinumMin: 3500,
};

export interface LoyaltyConfig {
  pointsPer100Currency: number; // e.g. 10 points per 100 EGP (10%)
  pointRedemptionValue: number; // e.g. 1 point = 0.10 EGP (100 pts = 10 EGP)
  minPointsToRedeem: number; // e.g. 50 pts
  cashbackPercentage: number; // e.g. 2% cashback into wallet
  enableWallet: boolean;
  tierPerks: {
    BRONZE: { discountPct: number; minPoints: number };
    SILVER: { discountPct: number; minPoints: number };
    GOLD: { discountPct: number; minPoints: number };
    PLATINUM: { discountPct: number; minPoints: number };
  };
}

export interface CustomerLoyaltyAccount {
  customerId: string;
  customerName: string;
  customerPhone: string;
  totalPointsEarned: number;
  currentPointsBalance: number;
  walletBalance: number; // In EGP
  tier: LoyaltyTier;
  totalVisits: number;
  totalSpent: number;
  lastVisitDate?: string;
  updatedAt: string;
}

export interface LoyaltyTransaction {
  id: string;
  customerId: string;
  orderId?: string;
  type: 'POINTS_EARNED' | 'POINTS_REDEEMED' | 'WALLET_CASHBACK' | 'WALLET_SPENT' | 'WALLET_DEPOSIT';
  amount: number; // points or currency
  description: string;
  createdAt: string;
}

const LOYALTY_CONFIG_KEY = 'tripro_loyalty_config';
const LOYALTY_ACCOUNTS_KEY = 'tripro_loyalty_accounts';
const LOYALTY_TRANSACTIONS_KEY = 'tripro_loyalty_txs';

export const DEFAULT_LOYALTY_CONFIG: LoyaltyConfig = {
  pointsPer100Currency: 10, // 10 points for every 100 EGP
  pointRedemptionValue: 0.10, // 100 points = 10 EGP discount
  minPointsToRedeem: 50,
  cashbackPercentage: 2.0, // 2% cashback
  enableWallet: true,
  tierPerks: {
    BRONZE: { discountPct: 0, minPoints: 0 },
    SILVER: { discountPct: 5, minPoints: 500 },
    GOLD: { discountPct: 10, minPoints: 1500 },
    PLATINUM: { discountPct: 15, minPoints: 3500 }
  }
};

class LoyaltyService {
  /**
   * جلب إعدادات برنامج الولاء
   */
  public getConfig(): LoyaltyConfig {
    const cfg = secureStorage.getItem<LoyaltyConfig>(LOYALTY_CONFIG_KEY);
    if (cfg) return cfg;
    secureStorage.setItem(LOYALTY_CONFIG_KEY, DEFAULT_LOYALTY_CONFIG);
    return DEFAULT_LOYALTY_CONFIG;
  }

  /**
   * حفظ إعدادات برنامج الولاء
   */
  public saveConfig(config: LoyaltyConfig): void {
    secureStorage.setItem(LOYALTY_CONFIG_KEY, config);
  }

  /**
   * جلب كافة حسابات الولاء
   */
  public getAccounts(): CustomerLoyaltyAccount[] {
    const list = secureStorage.getItem<CustomerLoyaltyAccount[]>(LOYALTY_ACCOUNTS_KEY);
    return list || [];
  }

  /**
   * جلب حساب العميل بالهاتف أو المعرف
   */
  public getAccountByPhone(phone: string, name?: string, customerId?: string): CustomerLoyaltyAccount {
    const accounts = this.getAccounts();
    const cleanPhone = phone.trim().replace(/\s+/g, '');
    let acc = accounts.find(a => a.customerPhone === cleanPhone || (customerId && a.customerId === customerId));

    if (!acc) {
      acc = {
        customerId: customerId || `cust-${Date.now()}`,
        customerName: name || 'عميل كريم',
        customerPhone: cleanPhone,
        totalPointsEarned: 50, // رصيد ترحيبي 50 نقطة
        currentPointsBalance: 50,
        walletBalance: 0,
        tier: 'BRONZE',
        totalVisits: 1,
        totalSpent: 0,
        lastVisitDate: new Date().toISOString().split('T')[0],
        updatedAt: new Date().toISOString()
      };
      accounts.push(acc);
      secureStorage.setItem(LOYALTY_ACCOUNTS_KEY, accounts);
    }

    return acc;
  }

  /**
   * تحديد مستوى العميل حسب مجموع النقاط المكتسبة
   */
  public calculateTier(totalPoints: number, cfg: LoyaltyConfig): LoyaltyTier {
    if (totalPoints >= cfg.tierPerks.PLATINUM.minPoints) return 'PLATINUM';
    if (totalPoints >= cfg.tierPerks.GOLD.minPoints) return 'GOLD';
    if (totalPoints >= cfg.tierPerks.SILVER.minPoints) return 'SILVER';
    return 'BRONZE';
  }

  /**
   * معالجة فاتورة مكتملة: احتساب النقاط والكاش باك تلقائياً
   */
  public processCompletedOrder(params: {
    customerPhone: string;
    customerName?: string;
    customerId?: string;
    orderId: string;
    orderTotal: number;
  }): { pointsEarned: number; cashbackEarned: number; newBalance: number; newWallet: number; tier: LoyaltyTier } {
    const cfg = this.getConfig();
    const accounts = this.getAccounts();
    const cleanPhone = params.customerPhone.trim();

    let acc = this.getAccountByPhone(cleanPhone, params.customerName, params.customerId);

    // حساب النقاط
    const pointsEarned = Math.floor((params.orderTotal / 100) * cfg.pointsPer100Currency);
    // حساب الكاش باك
    const cashbackEarned = cfg.enableWallet ? Number(((params.orderTotal * cfg.cashbackPercentage) / 100).toFixed(2)) : 0;

    acc.totalPointsEarned += pointsEarned;
    acc.currentPointsBalance += pointsEarned;
    acc.walletBalance += cashbackEarned;
    acc.totalSpent += params.orderTotal;
    acc.totalVisits += 1;
    acc.lastVisitDate = new Date().toISOString().split('T')[0];
    acc.tier = this.calculateTier(acc.totalPointsEarned, cfg);
    acc.updatedAt = new Date().toISOString();

    const idx = accounts.findIndex(a => a.customerPhone === acc.customerPhone);
    if (idx >= 0) accounts[idx] = acc;
    else accounts.push(acc);

    secureStorage.setItem(LOYALTY_ACCOUNTS_KEY, accounts);

    // تسجيل المعاملات
    this.recordTransaction({
      customerId: acc.customerId,
      orderId: params.orderId,
      type: 'POINTS_EARNED',
      amount: pointsEarned,
      description: `اكتساب ${pointsEarned} نقطة عن فاتورة #${params.orderId}`
    });

    if (cashbackEarned > 0) {
      this.recordTransaction({
        customerId: acc.customerId,
        orderId: params.orderId,
        type: 'WALLET_CASHBACK',
        amount: cashbackEarned,
        description: `كاش باك ${cashbackEarned} ج في المحفظة عن فاتورة #${params.orderId}`
      });
    }

    return {
      pointsEarned,
      cashbackEarned,
      newBalance: acc.currentPointsBalance,
      newWallet: acc.walletBalance,
      tier: acc.tier
    };
  }

  /**
   * استبدال نقاط الولاء بخصم مالي مباشر
   */
  public redeemPoints(phone: string, pointsToRedeem: number, orderId?: string): { success: boolean; discountAmount: number; remainingPoints: number; message: string } {
    const cfg = this.getConfig();
    const acc = this.getAccountByPhone(phone);

    if (pointsToRedeem < cfg.minPointsToRedeem) {
      return {
        success: false,
        discountAmount: 0,
        remainingPoints: acc.currentPointsBalance,
        message: `الحد الأدنى لاستبدال النقاط هو ${cfg.minPointsToRedeem} نقطة`
      };
    }

    if (acc.currentPointsBalance < pointsToRedeem) {
      return {
        success: false,
        discountAmount: 0,
        remainingPoints: acc.currentPointsBalance,
        message: `رصيد النقاط غير كافٍ (الرصيد المتاح: ${acc.currentPointsBalance} نقطة)`
      };
    }

    const discountAmount = Number((pointsToRedeem * cfg.pointRedemptionValue).toFixed(2));
    acc.currentPointsBalance -= pointsToRedeem;
    acc.updatedAt = new Date().toISOString();

    const accounts = this.getAccounts();
    const idx = accounts.findIndex(a => a.customerPhone === acc.customerPhone);
    if (idx >= 0) accounts[idx] = acc;
    secureStorage.setItem(LOYALTY_ACCOUNTS_KEY, accounts);

    this.recordTransaction({
      customerId: acc.customerId,
      orderId,
      type: 'POINTS_REDEEMED',
      amount: pointsToRedeem,
      description: `استبدال ${pointsToRedeem} نقطة مقابل خصم ${discountAmount} ج`
    });

    return {
      success: true,
      discountAmount,
      remainingPoints: acc.currentPointsBalance,
      message: `تم استبدال ${pointsToRedeem} نقطة بنجاح بخصم ${discountAmount} ج`
    };
  }

  /**
   * الدفع من رصيد المحفظة
   */
  public spendFromWallet(phone: string, amount: number, orderId?: string): { success: boolean; deductedAmount: number; remainingWallet: number; message: string } {
    const acc = this.getAccountByPhone(phone);

    if (acc.walletBalance < amount) {
      return {
        success: false,
        deductedAmount: 0,
        remainingWallet: acc.walletBalance,
        message: `رصيد المحفظة غير كافٍ (الرصيد المتاح: ${acc.walletBalance} ج)`
      };
    }

    acc.walletBalance = Number((acc.walletBalance - amount).toFixed(2));
    acc.updatedAt = new Date().toISOString();

    const accounts = this.getAccounts();
    const idx = accounts.findIndex(a => a.customerPhone === acc.customerPhone);
    if (idx >= 0) accounts[idx] = acc;
    secureStorage.setItem(LOYALTY_ACCOUNTS_KEY, accounts);

    this.recordTransaction({
      customerId: acc.customerId,
      orderId,
      type: 'WALLET_SPENT',
      amount,
      description: `سحب ${amount} ج من المحفظة لسداد طلب #${orderId || ''}`
    });

    return {
      success: true,
      deductedAmount: amount,
      remainingWallet: acc.walletBalance,
      message: `تم سداد ${amount} ج من المحفظة بنجاح`
    };
  }

  private recordTransaction(tx: Omit<LoyaltyTransaction, 'id' | 'createdAt'>): void {
    const txs = secureStorage.getItem<LoyaltyTransaction[]>(LOYALTY_TRANSACTIONS_KEY) || [];
    txs.unshift({
      id: `tx-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      createdAt: new Date().toISOString(),
      ...tx
    });
    secureStorage.setItem(LOYALTY_TRANSACTIONS_KEY, txs.slice(0, 100));
  }

  /**
   * جلب إعدادات برنامج الولاء المركزية من قاعدة البيانات (مع Fallback محلي)
   */
  public async fetchCentralConfig(orgId?: string | null): Promise<CentralLoyaltySettings> {
    try {
      const { data, error } = await supabase.rpc('get_loyalty_settings_rpc', {
        p_org_id: orgId || null,
      });
      if (!error && data && typeof data === 'object') {
        const d = data as Record<string, any>;
        return {
          organizationId: d.organization_id ? String(d.organization_id) : orgId || undefined,
          isEnabled: d.is_enabled !== false,
          pointsPer100Currency: Number(d.points_per_100_currency ?? 10),
          pointRedemptionValue: Math.max(0.01, Number(d.point_redemption_value ?? 0.10)),
          minPointsToRedeem: Math.max(0, Number(d.min_points_to_redeem ?? 50)),
          cashbackPercentage: Math.max(0, Number(d.cashback_percentage ?? 0)),
          enableWallet: Boolean(d.enable_wallet),
          welcomePoints: Math.max(0, Number(d.welcome_points ?? 0)),
          tierSilverMin: Math.max(0, Number(d.tier_silver_min ?? 500)),
          tierGoldMin: Math.max(0, Number(d.tier_gold_min ?? 1500)),
          tierPlatinumMin: Math.max(0, Number(d.tier_platinum_min ?? 3500)),
        };
      }
    } catch {
      // ignore and fall back cleanly
    }
    const local = this.getConfig();
    return {
      organizationId: orgId || undefined,
      isEnabled: true,
      pointsPer100Currency: local.pointsPer100Currency,
      pointRedemptionValue: local.pointRedemptionValue,
      minPointsToRedeem: local.minPointsToRedeem,
      cashbackPercentage: local.cashbackPercentage,
      enableWallet: local.enableWallet,
      welcomePoints: 0,
      tierSilverMin: local.tierPerks.SILVER.minPoints,
      tierGoldMin: local.tierPerks.GOLD.minPoints,
      tierPlatinumMin: local.tierPerks.PLATINUM.minPoints,
    };
  }

  /**
   * حفظ إعدادات برنامج الولاء المركزية في قاعدة البيانات
   */
  public async saveCentralConfig(orgId: string | null | undefined, cfg: CentralLoyaltySettings): Promise<CentralLoyaltySettings> {
    this.saveConfig({
      pointsPer100Currency: cfg.pointsPer100Currency,
      pointRedemptionValue: cfg.pointRedemptionValue,
      minPointsToRedeem: cfg.minPointsToRedeem,
      cashbackPercentage: cfg.cashbackPercentage,
      enableWallet: cfg.enableWallet,
      tierPerks: {
        BRONZE: { discountPct: 0, minPoints: 0 },
        SILVER: { discountPct: 5, minPoints: cfg.tierSilverMin },
        GOLD: { discountPct: 10, minPoints: cfg.tierGoldMin },
        PLATINUM: { discountPct: 15, minPoints: cfg.tierPlatinumMin },
      },
    });

    const { data, error } = await supabase.rpc('upsert_loyalty_settings_rpc', {
      p_org_id: orgId || null,
      p_is_enabled: cfg.isEnabled,
      p_points_per_100_currency: cfg.pointsPer100Currency,
      p_point_redemption_value: cfg.pointRedemptionValue,
      p_min_points_to_redeem: cfg.minPointsToRedeem,
      p_cashback_percentage: cfg.cashbackPercentage,
      p_enable_wallet: cfg.enableWallet,
      p_welcome_points: cfg.welcomePoints,
      p_tier_silver_min: cfg.tierSilverMin,
      p_tier_gold_min: cfg.tierGoldMin,
      p_tier_platinum_min: cfg.tierPlatinumMin,
    });

    if (error) throw error;
    if (data && typeof data === 'object') {
      return this.fetchCentralConfig(orgId);
    }
    return cfg;
  }

  /**
   * جلب قائمة عملاء الولاء والحجوزات من قاعدة البيانات المركزية
   */
  public async fetchCentralCustomers(orgId?: string | null, search?: string, limit = 200): Promise<CentralLoyaltyCustomerRow[]> {
    const { data, error } = await supabase.rpc('get_loyalty_customers_report_rpc', {
      p_org_id: orgId || null,
      p_search: search?.trim() || null,
      p_limit: limit,
    });

    if (!error && Array.isArray(data)) {
      return data.map((row: Record<string, any>) => ({
        customerId: String(row.customer_id),
        customerName: String(row.customer_name || ''),
        customerPhone: String(row.customer_phone || ''),
        loyaltyPoints: Number(row.loyalty_points || 0),
        totalLoyaltyEarned: Number(row.total_loyalty_earned || 0),
        tier: (String(row.loyalty_tier || 'BRONZE').toUpperCase() as LoyaltyTier),
        totalOrders: Number(row.total_orders || 0),
        totalBookings: Number(row.total_bookings || 0),
        totalSpent: Number(row.total_spent || 0),
        lastVisitDate: String(row.last_visit_date || ''),
      }));
    }

    if (orgId) {
      let query = supabase
        .from('customers')
        .select('id, name, phone, loyalty_points, total_loyalty_earned, loyalty_tier, created_at')
        .eq('organization_id', orgId)
        .is('deleted_at', null)
        .limit(limit);
      if (search?.trim()) {
        query = query.or(`name.ilike.%${search.trim()}%,phone.ilike.%${search.trim()}%`);
      }
      const res = await query;
      if (!res.error && Array.isArray(res.data)) {
        return res.data.map((c: Record<string, any>) => ({
          customerId: String(c.id),
          customerName: String(c.name || ''),
          customerPhone: String(c.phone || ''),
          loyaltyPoints: Number(c.loyalty_points || 0),
          totalLoyaltyEarned: Number(c.total_loyalty_earned || 0),
          tier: (String(c.loyalty_tier || 'BRONZE').toUpperCase() as LoyaltyTier),
          totalOrders: 0,
          totalBookings: 0,
          totalSpent: 0,
          lastVisitDate: c.created_at ? String(c.created_at).slice(0, 10) : '',
        }));
      }
    }

    return [];
  }
}

export const loyaltyService = new LoyaltyService();
