import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { supabase } from '../../services/supabaseClient';
import { fetchCompleteDataset } from '../../services/balanceService';
import { getActiveOrgIdSync, resolveActiveOrgId } from '../../services/tenantContext';
import { getLocalDateString } from '../../utils/formatters';

const resolveHookOrgId = async (fallbackOrgId?: string | null): Promise<string | null> => {
  const syncOrg = getActiveOrgIdSync(fallbackOrgId);
  if (syncOrg) return syncOrg;
  return await resolveActiveOrgId(fallbackOrgId);
};

// 1. جلب المنتجات
export const useProducts = () => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['products', activeOrgKey],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) throw new Error('Organization ID missing');

      return await fetchCompleteDataset<any>(async (from, to) =>
        supabase
          .from('products')
          .select('*')
          .eq('organization_id', userOrgId)
          .is('deleted_at', null)
          .order('name')
          .range(from, to)
      );
    },
    staleTime: 1000 * 60 * 5,
  });
};

// 2. جلب العملاء (مع دعم البحث في السيرفر وعزل المنشأة في مفتاح الكاش)
export const useCustomers = (searchTerm: string = '') => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['customers', activeOrgKey, searchTerm],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return [];

      return await fetchCompleteDataset<any>(async (from, to) => {
        let query = supabase
          .from('customers')
          .select('*')
          .eq('organization_id', userOrgId)
          .is('deleted_at', null);

        if (searchTerm) {
          query = query.ilike('name', `%${searchTerm}%`);
        }

        return query.order('name').range(from, to);
      });
    },
    staleTime: 1000 * 60 * 5,
  });
};

// 5. جلب القيود اليومية مع الترحيل والبحث
export const useJournalEntries = (page: number = 1, pageSize: number = 20, searchTerm: string = '') => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['journal_entries', activeOrgKey, page, pageSize, searchTerm],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return { data: [], count: 0 };

      let query = supabase
        .from('journal_entries')
        .select('*, journal_lines(*)', { count: 'exact' })
        .eq('organization_id', userOrgId);

      if (searchTerm) {
        query = query.or(`reference.ilike.%${searchTerm}%,description.ilike.%${searchTerm}%`);
      }

      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      const { data, count, error } = await query
        .order('transaction_date', { ascending: false })
        .range(from, to);

      if (error) throw error;
      return { data, count };
    },
    placeholderData: keepPreviousData,
  });
};

// 7. جلب أعلى المنتجات مبيعاً
export const useTopSellingProducts = (limit: number = 5) => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['top_selling_products', activeOrgKey, limit],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return [];

      const items = await fetchCompleteDataset<any>(async (from, to) =>
        supabase
          .from('invoice_items')
          .select('product_id, quantity, products(name, sku)')
          .not('product_id', 'is', null)
          .eq('organization_id', userOrgId)
          .range(from, to)
      );

      const productSales: { [key: string]: { name: string; sku: string | null; totalQuantity: number } } = {};

      items.forEach(item => {
        if (item.product_id && item.products) {
          if (!productSales[item.product_id]) {
            const prod = Array.isArray(item.products) ? item.products[0] : item.products;
            productSales[item.product_id] = {
              name: prod?.name,
              sku: prod?.sku,
              totalQuantity: 0,
            };
          }
          productSales[item.product_id].totalQuantity += item.quantity || 0;
        }
      });

      return Object.values(productSales)
        .sort((a, b) => b.totalQuantity - a.totalQuantity)
        .slice(0, limit);
    },
    staleTime: 1000 * 60 * 30,
  });
};

// 8. جلب أعلى العملاء شراءً
export const useTopCustomers = (limit: number = 5) => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['top_customers', activeOrgKey, limit],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return [];

      const invoices = await fetchCompleteDataset<any>(async (from, to) =>
        supabase
          .from('invoices')
          .select('customer_id, total_amount, customers(name)')
          .neq('status', 'draft')
          .neq('status', 'cancelled')
          .eq('organization_id', userOrgId)
          .range(from, to)
      );

      const customerSales: { [key: string]: { name: string; totalAmount: number } } = {};

      invoices.forEach(inv => {
        if (inv.customer_id && inv.customers) {
          if (!customerSales[inv.customer_id]) {
            const cust = Array.isArray(inv.customers) ? inv.customers[0] : inv.customers;
            customerSales[inv.customer_id] = {
              name: cust?.name,
              totalAmount: 0,
            };
          }
          customerSales[inv.customer_id].totalAmount += inv.total_amount || 0;
        }
      });

      return Object.values(customerSales)
        .sort((a, b) => b.totalAmount - a.totalAmount)
        .slice(0, limit);
    },
    staleTime: 1000 * 60 * 30,
  });
};

// 9. جلب أوامر الشراء مع الترحيل والبحث
export const usePurchaseOrders = (page: number = 1, pageSize: number = 20, searchTerm: string = '') => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['purchase_orders', activeOrgKey, page, pageSize, searchTerm],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return { data: [], count: 0 };

      let query = supabase
        .from('purchase_orders')
        .select('*, suppliers(name)', { count: 'exact' })
        .eq('organization_id', userOrgId);

      if (searchTerm) {
        query = query.ilike('po_number', `%${searchTerm}%`);
      }

      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      const { data, count, error } = await query
        .order('order_date', { ascending: false })
        .range(from, to);

      if (error) throw error;
      return { data, count };
    },
    placeholderData: keepPreviousData,
  });
};

// 10. جلب ملخص الفواتير للوحة القيادة (آخر 5)
export const useRecentInvoices = () => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['recent_invoices', activeOrgKey],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return [];

      const { data, error } = await supabase
        .from('invoices')
        .select('id, invoice_number, invoice_date, total_amount, status, customers(name)')
        .eq('organization_id', userOrgId)
        .order('invoice_date', { ascending: false })
        .limit(5);

      if (error) throw error;
      return (data || []).map((inv: Record<string, any>) => ({
        id: inv.id,
        invoiceNumber: inv.invoice_number,
        date: inv.invoice_date,
        totalAmount: inv.total_amount,
        status: inv.status,
        customerName: inv.customers?.name
      }));
    },
    staleTime: 1000 * 60 * 5,
  });
};

// 11. جلب إحصائيات الشهر الحالي
export const useMonthlyStats = () => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['monthly_stats', activeOrgKey],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return { monthSales: 0, monthPurchases: 0 };

      const now = new Date();
      const startOfMonth = getLocalDateString(new Date(now.getFullYear(), now.getMonth(), 1));

      const [salesRes, purchasesRes] = await Promise.all([
        fetchCompleteDataset<any>(async (from, to) =>
          supabase
            .from('invoices')
            .select('total_amount')
            .gte('invoice_date', startOfMonth)
            .neq('status', 'draft')
            .neq('status', 'cancelled')
            .eq('organization_id', userOrgId)
            .range(from, to)
        ),
        fetchCompleteDataset<any>(async (from, to) =>
          supabase
            .from('purchase_invoices')
            .select('total_amount')
            .gte('invoice_date', startOfMonth)
            .neq('status', 'draft')
            .neq('status', 'cancelled')
            .eq('organization_id', userOrgId)
            .range(from, to)
        ),
      ]);

      return {
        monthSales: salesRes.reduce((sum, i) => sum + Number(i.total_amount || 0), 0),
        monthPurchases: purchasesRes.reduce((sum, i) => sum + Number(i.total_amount || 0), 0),
      };
    },
    staleTime: 1000 * 60 * 10,
  });
};

// 4. جلب الفواتير مع الترحيل والبحث
export const useInvoices = (page: number = 1, pageSize: number = 20, searchTerm: string = '') => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['invoices', activeOrgKey, page, pageSize, searchTerm],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return { data: [], count: 0 };

      let query = supabase
        .from('invoices')
        .select('*, customers(name)', { count: 'exact' })
        .eq('organization_id', userOrgId);

      if (searchTerm) {
        query = query.ilike('invoice_number', `%${searchTerm}%`);
      }

      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      const { data, count, error } = await query
        .order('invoice_date', { ascending: false })
        .range(from, to);

      if (error) throw error;
      return { data, count };
    },
    placeholderData: keepPreviousData,
  });
};

// 3. جلب الموردين (مع دعم البحث في السيرفر)
export const useSuppliers = (searchTerm: string = '') => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['suppliers', activeOrgKey, searchTerm],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return [];

      return await fetchCompleteDataset<any>(async (from, to) => {
        let query = supabase
          .from('suppliers')
          .select('*')
          .is('deleted_at', null)
          .eq('organization_id', userOrgId);

        if (searchTerm) {
          query = query.ilike('name', `%${searchTerm}%`);
        }

        return query.order('name').range(from, to);
      });
    },
    staleTime: 1000 * 60 * 5,
  });
};

// 6. جلب تنبيهات المخزون المنخفض
export const useLowStockProducts = (threshold: number = 5) => {
  const activeOrgKey = getActiveOrgIdSync() || 'default';
  return useQuery({
    queryKey: ['low_stock_products', activeOrgKey, threshold],
    queryFn: async () => {
      const userOrgId = await resolveHookOrgId();
      if (!userOrgId) return [];

      return await fetchCompleteDataset<any>(async (from, to) =>
        supabase
          .from('products')
          .select('id, name, sku, stock')
          .lt('stock', threshold)
          .eq('organization_id', userOrgId)
          .is('deleted_at', null)
          .order('stock', { ascending: true })
          .range(from, to)
      );
    },
    staleTime: 1000 * 60 * 10,
  });
};
