import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const CLOSING_SQL_PATH = path.resolve(
  __dirname,
  '../../sql_updates/2026-12-31_harden_year_end_closing_and_2027_opening.sql'
);

describe('🔒 Year-End Closing (2026) & New Year Opening (2027) Contract', () => {
  it('يتوافق ملف SQL مع حراس الحصانة المالية وتوازن قيد الإقفال وتجهيز 2027 دون الاعتماد على ON CONFLICT هش', () => {
    const sql = fs.readFileSync(CLOSING_SQL_PATH, 'utf8');

    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.close_financial_year(');
    expect(sql).toContain('p_year integer,');
    expect(sql).toContain('p_closing_date date,');
    expect(sql).toContain('p_org_id uuid DEFAULT public.get_my_org()');

    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.reopen_financial_year(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_check_closed_year()');

    // نمط draft -> lines -> posted مع app.allow_financial_ledger_mutation
    expect(sql).toContain("PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);");
    expect(sql).toContain("PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);");
    expect(sql).toContain("'draft', v_target_org, false, 'year_end_closing'");
    expect(sql).toContain('EXCEPTION WHEN OTHERS THEN');

    // تهيئة 2027 وتفادي ON CONFLICT على fiscal_years
    expect(sql).toContain('public.initialize_fiscal_year_periods(v_target_org, v_next_year)');
    expect(sql).toContain('public.initialize_fiscal_year_periods(v_org.id, 2027)');
    expect(sql).not.toMatch(/ON\s+CONFLICT\s*\(\s*organization_id\s*,\s*year\s*\)/i);
  });
});
