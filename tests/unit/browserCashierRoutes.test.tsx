import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CommandPalette } from '../../components/CommandPalette';
import { TopMenuBar } from '../../components/TopMenuBar';
import { MobileBottomNav } from '../../components/MobileBottomNav';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import { evaluatePermission } from '../../utils/permissionEngine';

vi.mock('../../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: vi.fn(),
}));

vi.mock('../../utils/useNotifications', () => ({
  useNotifications: () => ({ unreadCount: 0 }),
}));

describe('Browser Frontline Cashier Isolation Guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prevents CommandPalette (Ctrl+K), TopMenuBar, and MobileBottomNav from exposing backoffice navigation to bakery_cashier', () => {
    const cashierUser = {
      id: 'u-lenza-cashier',
      name: 'كاشير الجمهوريه صباحى',
      username: 'cashier@lenza.test',
      role: 'bakery_cashier' as const,
      is_active: true,
      can_view_dashboard: false,
    };

    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      currentUser: cashierUser,
      can: () => false,
      logout: vi.fn(),
    });

    (useAccounting as ReturnType<typeof vi.fn>).mockReturnValue({
      currentUser: cashierUser,
      organization: { id: 'org-lenza', name: 'حلواني لينزا' },
      organizations: [],
      currentSelectedOrgId: 'org-lenza',
      setCurrentSelectedOrgId: vi.fn(),
    });

    const { container: topMenuContainer } = render(
      <MemoryRouter>
        <TopMenuBar />
      </MemoryRouter>
    );
    expect(topMenuContainer.innerHTML).toBe('');

    const { container: mobileNavContainer } = render(
      <MemoryRouter>
        <MobileBottomNav onToggleMobileSidebar={vi.fn()} />
      </MemoryRouter>
    );
    expect(mobileNavContainer.innerHTML).toBe('');

    render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>
    );
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('denies dashboard and settings access for bakery_cashier in permission engine', () => {
    const cashierUser = {
      id: 'u-lenza-cashier',
      name: 'كاشير الجمهوريه صباحى',
      username: 'cashier@lenza.test',
      role: 'bakery_cashier' as const,
      is_active: true,
      can_view_dashboard: true,
    };
    const perms = new Set(['pos.open_shift', 'pos.close_shift']);

    expect(evaluatePermission('dashboard', 'view', 'bakery_cashier', perms, cashierUser)).toBe(false);
    expect(evaluatePermission('settings', 'view', 'bakery_cashier', perms, cashierUser)).toBe(false);
    expect(evaluatePermission('retail', 'view', 'bakery_cashier', perms, cashierUser)).toBe(true);
    expect(evaluatePermission('retail', 'pos', 'bakery_cashier', perms, cashierUser)).toBe(true);
  });
});
