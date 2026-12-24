import { describe, it, expect } from 'vitest';
import {
  evaluatePermission,
  hasPosShiftPermission,
  resolveDefaultPosPath,
  resolveDefaultHomePath,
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

  it('routes non-cashier sales/payroll users to ERP pages instead of cashier POS when dashboard is disabled', () => {
    const salesAndHrUser = makeUser({
      id: 'u-mohamed',
      name: 'محمد محسن',
      role: 'user' as User['role'],
      can_view_dashboard: false,
    });
    const salesHrPerms = new Set(['sales.view', 'hr.view']);
    const canSalesHr = (mod: string, act: string) =>
      evaluatePermission(mod, act, 'user', salesHrPerms, salesAndHrUser);

    expect(
      resolveDefaultHomePath({
        role: salesAndHrUser.role,
        can: canSalesHr,
        defaultPosRoute: '/retail-pos',
      })
    ).toBe('/invoices-list');

    const hrOnlyPerms = new Set(['hr.view']);
    const canHrOnly = (mod: string, act: string) =>
      evaluatePermission(mod, act, 'user', hrOnlyPerms, salesAndHrUser);

    expect(
      resolveDefaultHomePath({
        role: salesAndHrUser.role,
        can: canHrOnly,
        defaultPosRoute: '/retail-pos',
      })
    ).toBe('/payroll-run');

    // Custom POS-only user without backoffice permissions still lands on POS
    const posOnlyPerms = new Set(['pos.open_shift', 'pos.close_shift']);
    const canPosOnly = (mod: string, act: string) =>
      evaluatePermission(mod, act, 'custom_shift_cashier', posOnlyPerms, makeUser({ role: 'custom_shift_cashier' as User['role'] }));

    expect(
      resolveDefaultHomePath({
        role: 'custom_shift_cashier',
        can: canPosOnly,
        defaultPosRoute: '/retail-pos',
      })
    ).toBe('/retail-pos');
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

  it('blocks access across unmatched branches when allowed_treasury_ids matches none (fail-closed)', () => {
    expect(
      filterTerminalsForUser(terminals, { role: 'bakery_cashier', allowed_treasury_ids: ['acc-unmatched'] })
    ).toHaveLength(0);
  });
});
