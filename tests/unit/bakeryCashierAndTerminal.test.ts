import { describe, it, expect } from 'vitest';
import {
  evaluatePermission,
  hasPosShiftPermission,
  resolveDefaultPosPath,
  POS_FRONTLINE_ROLES,
} from '../../utils/permissionEngine';
import { filterTerminalsForUser } from '../../modules/retail/utils/terminalFilter';
import { User } from '../../types';

const makeUser = (overrides: Partial<User> = {}): User => ({
  id: 'u-cashier-1',
  name: 'كاشير الجمهوريه صباحى',
  username: 'cashier@lenza.test',
  role: 'bakery_cashier',
  is_active: true,
  can_view_dashboard: true,
  ...overrides,
});

describe('Bakery & POS Cashier Access Isolation', () => {
  it('blocks bakery_cashier and frontline POS roles from dashboard even when can_view_dashboard or dashboard_view_mode is set', () => {
    expect(POS_FRONTLINE_ROLES.has('bakery_cashier')).toBe(true);

    const bakeryCashier = makeUser({
      role: 'bakery_cashier',
      can_view_dashboard: true,
      dashboard_view_mode: 'workflow_only',
    });

    const perms = new Set(['pos.open_shift', 'pos.close_shift']);
    expect(evaluatePermission('dashboard', 'view', 'bakery_cashier', perms, bakeryCashier)).toBe(false);
    expect(evaluatePermission('dashboard', 'view', 'cashier', perms, makeUser({ role: 'cashier' }))).toBe(false);
    expect(evaluatePermission('dashboard', 'view', 'retail_cashier', perms, makeUser({ role: 'retail_cashier' }))).toBe(false);
  });

  it('blocks custom POS-only shift permission sets from dashboard when dashboard.view is not granted', () => {
    const customUser = makeUser({ role: 'custom_shift_cashier' as User['role'], can_view_dashboard: true });
    const shiftOnlyPerms = new Set(['pos.open_shift', 'pos.close_shift']);

    expect(evaluatePermission('dashboard', 'view', 'custom_shift_cashier', shiftOnlyPerms, customUser)).toBe(false);
    expect(hasPosShiftPermission(shiftOnlyPerms)).toBe(true);
    expect(evaluatePermission('retail', 'view', 'custom_shift_cashier', shiftOnlyPerms, customUser)).toBe(true);
    expect(evaluatePermission('retail', 'pos', 'custom_shift_cashier', shiftOnlyPerms, customUser)).toBe(true);
    expect(evaluatePermission('pos', 'open_shift', 'custom_shift_cashier', shiftOnlyPerms, customUser)).toBe(true);
  });

  it('allows retail POS screen for bakery_cashier holding shift permissions', () => {
    const bakeryCashier = makeUser({ role: 'bakery_cashier' });
    const shiftPerms = new Set(['pos.open_shift', 'pos.close_shift']);

    expect(evaluatePermission('retail', 'view', 'bakery_cashier', shiftPerms, bakeryCashier)).toBe(true);
    expect(evaluatePermission('retail', 'pos', 'bakery_cashier', shiftPerms, bakeryCashier)).toBe(true);
    // Even if permissions set hasn't populated from DB yet, bakery_cashier can enter /retail-pos without redirect loops
    expect(evaluatePermission('retail', 'view', 'bakery_cashier', new Set(), bakeryCashier)).toBe(true);
    expect(evaluatePermission('pos', 'open_shift', 'bakery_cashier', new Set(), bakeryCashier)).toBe(true);
  });

  it('resolves default POS path to /retail-pos for confectionery/retail setups and respects restaurant overrides', () => {
    expect(
      resolveDefaultPosPath({
        activityType: 'confectionery',
        allowedModules: ['accounting', 'sales', 'inventory', 'retail', 'pos', 'restaurant'],
      })
    ).toBe('/retail-pos');

    expect(
      resolveDefaultPosPath({
        activityType: 'restaurant',
        allowedModules: ['restaurant'],
      })
    ).toBe('/pos');

    expect(
      resolveDefaultPosPath({
        localPref: 'restaurant',
        activityType: 'confectionery',
      })
    ).toBe('/pos');
  });
});

describe('POS Terminal Filtering via Allowed Treasuries', () => {
  const terminals = [
    { id: 't-morning', name: 'كاشير الجمهوريه الصباحى', cash_account_id: 'acc-gomhouria-1', warehouse_id: 'wh-gomhouria' },
    { id: 't-evening', name: 'كاشير فرع النيل', cash_account_id: 'acc-nile-2', warehouse_id: 'wh-nile' },
  ];

  it('matches the terminal linked to the cashier allowed_treasury_ids', () => {
    const result = filterTerminalsForUser(terminals, {
      role: 'bakery_cashier',
      allowed_treasury_ids: ['acc-gomhouria-1'],
    });

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('t-morning');
    expect(result[0].name).toBe('كاشير الجمهوريه الصباحى');
  });

  it('returns all terminals when user has no allowed_treasury_ids or is privileged', () => {
    expect(
      filterTerminalsForUser(terminals, { role: 'bakery_cashier', allowed_treasury_ids: [] })
    ).toHaveLength(2);

    expect(
      filterTerminalsForUser(terminals, { role: 'admin', allowed_treasury_ids: ['acc-gomhouria-1'] })
    ).toHaveLength(2);
  });

  it('falls back to all active terminals if allowed_treasury_ids matches none', () => {
    expect(
      filterTerminalsForUser(terminals, { role: 'bakery_cashier', allowed_treasury_ids: ['acc-unmatched'] })
    ).toHaveLength(2);
  });
});
