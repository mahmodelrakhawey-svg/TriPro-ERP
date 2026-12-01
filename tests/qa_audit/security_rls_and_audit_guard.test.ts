import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { isValidUUID, getActiveOrgIdSync } from '../../services/tenantContext';
import { secureStorage } from '../../utils/securityMiddleware';

describe('🛡️ QA Audit — Multi-Tenancy, SQL Immutability & Security Guards', () => {
  beforeEach(() => {
    secureStorage.removeItem('tripro_active_org_id');
    secureStorage.removeItem('tripro_last_valid_org_id');
  });

  it('يرفض معرفات المنظمات المزيفة أو غير الصالحة بصيغة UUID', () => {
    expect(isValidUUID('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(isValidUUID('org-hacked-123')).toBe(false);
    expect(isValidUUID("' OR 1=1 --")).toBe(false);
    expect(isValidUUID(null)).toBe(false);

    expect(getActiveOrgIdSync('invalid-org-id')).toBeNull();
  });

  it('يتحقق من وجود محفزات النزاهة المالية وحماية الصلاحيات والقفل المتشائم في ملفات SQL', () => {
    const immutabilitySql = fs.readFileSync(
      path.resolve(process.cwd(), 'sql_updates/2026-11-24_security_hardening_financial_immutability_and_pos.sql'),
      'utf8'
    );
    const rlsSql = fs.readFileSync(
      path.resolve(process.cwd(), 'sql_updates/2026-11-24_security_hardening_critical_rls_and_rpcs.sql'),
      'utf8'
    );
    const lockingSql = fs.readFileSync(
      path.resolve(process.cwd(), 'sql_updates/2026-09-12_enterprise_pessimistic_stock_locking.sql'),
      'utf8'
    );

    expect(immutabilitySql).toContain('trg_guard_journal_lines_immutability');
    expect(immutabilitySql).toContain('trg_guard_journal_insert_posted');
    expect(immutabilitySql).toContain('trg_guard_%I_status_downgrade');
    expect(rlsSql).toContain('trg_guard_profile_role_tampering');
    expect(lockingSql).toContain('FOR UPDATE');

    const atomicJeSql = fs.readFileSync(
      path.resolve(process.cwd(), 'sql_updates/2026-12-01_atomic_update_journal_entry_rpc.sql'),
      'utf8'
    );
    const schemaRpcs = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'supabase/schema_rpcs.json'), 'utf8')
    );

    expect(atomicJeSql).toContain('update_journal_entry_atomic');
    expect(atomicJeSql).toContain('FOR UPDATE');
    expect(atomicJeSql).toContain('TRIPRO_BALANCE_GUARD');
    expect(atomicJeSql).toContain('FROM PUBLIC, anon');
    expect(schemaRpcs.update_journal_entry_atomic).toContain('p_entry_id');
    expect(schemaRpcs.update_journal_entry_atomic).toContain('p_org_id');
  });
});
