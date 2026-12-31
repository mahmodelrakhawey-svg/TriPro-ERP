import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';

const SHIFT_LOCK_SQL_PATH = path.resolve(
  __dirname,
  '../../sql_updates/2026-12-31_guard_pos_terminal_open_shift_by_other_user.sql'
);

const mockShowToast = vi.fn();

vi.mock('../../context/ToastContext', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

const stableAccountingValue = {
  currentUser: {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'كاشير طلخا',
    organization_id: '33333333-3333-4333-8333-333333333333',
    role: 'cashier',
  },
  organization: {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'حلواني لينزا',
  },
  settings: { currency: 'ج.م', enable_tax: false, vat_rate: 0 },
  warehouses: [],
  refreshData: vi.fn(),
};

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => stableAccountingValue,
  DEFAULT_OFFLINE_PRODUCTS: [],
}));

vi.mock('../../services/offlineService', () => ({
  db: {
    products: {
      toArray: vi.fn().mockResolvedValue([]),
    },
    queuedOrders: {
      toArray: vi.fn().mockResolvedValue([]),
    },
  },
  offlineService: {
    syncProductsLocally: vi.fn().mockResolvedValue(undefined),
    seedFallbackProducts: vi.fn().mockResolvedValue(undefined),
    getLocalProducts: vi.fn().mockResolvedValue([]),
    getPendingOrdersCount: vi.fn().mockResolvedValue(0),
    getAllPendingOrders: vi.fn().mockResolvedValue([]),
  },
  isValidUUID: (id?: string | null) =>
    Boolean(id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)),
}));

const GOMH_TERMINAL_ID = '11111111-1111-4111-8111-111111111111';
const GOMH_CASHIER_ID = '99999999-9999-4999-8999-999999999999';

function createQueryChain(resolvedValue: { data: any; error: any }) {
  const chain: any = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue(resolvedValue),
    maybeSingle: vi.fn().mockResolvedValue(resolvedValue),
    then: (onfulfilled: any) => Promise.resolve(resolvedValue).then(onfulfilled),
  };
  return chain;
}

const mockRpc = vi.fn();

vi.mock('../../supabaseClient', () => ({
  supabase: {
    from: vi.fn((table: string) => {
      if (table === 'pos_terminals') {
        return createQueryChain({
          data: [
            {
              id: GOMH_TERMINAL_ID,
              name: 'كاشير فرع الجمهورية',
              status: 'ACTIVE',
              organization_id: '33333333-3333-4333-8333-333333333333',
              cash_account_id: '44444444-4444-4444-8444-444444444444',
            },
          ],
          error: null,
        });
      }
      if (table === 'shifts') {
        const filters: Record<string, any> = {};
        const shiftChain: any = {
          select: vi.fn().mockImplementation(() => shiftChain),
          eq: vi.fn().mockImplementation((col: string, val: any) => {
            filters[col] = val;
            return shiftChain;
          }),
          is: vi.fn().mockImplementation(() => shiftChain),
          order: vi.fn().mockImplementation(() => shiftChain),
          limit: vi.fn().mockImplementation(() => shiftChain),
          maybeSingle: vi.fn().mockImplementation(() => {
            if (filters.terminal_id === '11111111-1111-4111-8111-111111111111') {
              return Promise.resolve({
                data: {
                  id: '55555555-5555-4555-8555-555555555555',
                  user_id: '99999999-9999-4999-8999-999999999999',
                  terminal_id: '11111111-1111-4111-8111-111111111111',
                  start_time: '2026-12-31T08:00:00Z',
                },
                error: null,
              });
            }
            return Promise.resolve({ data: null, error: null });
          }),
        };
        return shiftChain;
      }
      if (table === 'profiles') {
        return createQueryChain({
          data: { full_name: 'كاشير الجمهورية الصباحي' },
          error: null,
        });
      }
      return createQueryChain({ data: null, error: null });
    }),
    rpc: (...args: any[]) => mockRpc(...args),
  },
}));

import RetailPosScreen from '../../modules/retail/components/POS/RetailPosScreen';
import { secureStorage } from '../../utils/securityMiddleware';

describe('🔒 POS Terminal Shift Lock Against Concurrent Other User', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    secureStorage.removeItem('tripro_shift_22222222-2222-4222-8222-222222222222');
  });

  it('يتحقق من عقد SQL لحماية نقطة البيع من الفتح بمستخدم آخر دون الأعمدة غير الموجودة', () => {
    const sql = fs.readFileSync(SHIFT_LOCK_SQL_PATH, 'utf8');

    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.start_pos_shift(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.get_active_pos_shift(');
    expect(sql).toContain('SHIFT_TERMINAL_BUSY');
    expect(sql).toContain('SHIFT_USER_BUSY');
    expect(sql).not.toContain('p.email');
    expect(sql).toContain('v_term_shift.user_id IS DISTINCT FROM v_actual_user_id');
  });

  it('يمنع كاشير طلخا من فتح نقطة بيع الجمهورية المفتوحة بكاشير الجمهورية ولا يفتح وردية أوفلاين', async () => {
    render(<RetailPosScreen />);

    const openBtn = await screen.findByRole('button', { name: /فتح الدرج وبدء البيع/i });
    await waitFor(() => {
      expect((openBtn as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(openBtn);

    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.stringContaining('كاشير الجمهورية الصباحي'),
        'error'
      );
    });

    // لا يتم استدعاء start_pos_shift ولا إنشاء وردية أوفلاين
    expect(mockRpc).not.toHaveBeenCalledWith('start_pos_shift', expect.anything());
    expect(screen.getByText('بدء وردية الكاشير')).toBeDefined();
  });
});
