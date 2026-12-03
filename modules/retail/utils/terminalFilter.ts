export interface PosTerminalCandidate {
  id: string;
  name?: string | null;
  cash_account_id?: string | null;
  warehouse_id?: string | null;
  status?: string | null;
}

export interface TerminalUserScope {
  role?: string | null;
  allowed_treasury_ids?: string[] | null;
}

const PRIVILEGED_TERMINAL_ROLES = new Set(['super_admin', 'admin', 'owner', 'manager', 'demo']);

/**
 * تصفية نقاط البيع (pos_terminals) بناءً على الخزائن المصرح بها للمستخدم (allowed_treasury_ids)
 * حتى يتم ربط مستخدم الكاشير تلقائياً بنقطة البيع المرتبطة بخزينته من الإعدادات.
 */
export function filterTerminalsForUser<T extends PosTerminalCandidate>(
  terminals: T[],
  user?: TerminalUserScope | null
): T[] {
  if (!Array.isArray(terminals) || terminals.length === 0) return [];

  const role = String(user?.role || '').toLowerCase().trim();
  if (PRIVILEGED_TERMINAL_ROLES.has(role)) return terminals;

  const allowedIds = Array.isArray(user?.allowed_treasury_ids)
    ? user.allowed_treasury_ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : [];

  if (allowedIds.length === 0) return terminals;

  const allowedSet = new Set(allowedIds);
  const matched = terminals.filter((term) => Boolean(term.cash_account_id && allowedSet.has(term.cash_account_id)));
  return matched.length > 0 ? matched : terminals;
}
