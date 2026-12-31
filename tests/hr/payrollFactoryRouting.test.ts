import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../sql_updates/2026-12-31_route_factory_payroll_to_513_and_harden_payroll_rpcs.sql'
);

interface RawPayrollItem {
  employee_id: string;
  department?: string;
  gross_salary: number;
  effective_salary?: number;
  additions?: number;
  other_deductions?: number;
  advances_deducted?: number;
  payroll_tax?: number;
  social_insurance?: number;
}

const FACTORY_DEPTS = new Set([
  'المصنع',
  'مصنع',
  'factory',
  'الانتاج',
  'الإنتاج',
  'انتاج',
  'production',
]);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function simulatePayrollSplit(items: RawPayrollItem[]) {
  let factoryGross = 0;
  let adminGross = 0;
  let totalGross = 0;
  let totalAdditions = 0;
  let totalDeductions = 0;
  let totalAdvances = 0;
  let totalTax = 0;
  let totalIns = 0;
  let totalNet = 0;

  for (const item of items) {
    const gross = round2(item.effective_salary ?? item.gross_salary ?? 0);
    const add = round2(item.additions ?? 0);
    const rawDed = round2(item.other_deductions ?? 0);
    const adv = round2(item.advances_deducted ?? 0);
    const tax = round2(item.payroll_tax ?? 0);
    const ins = round2(item.social_insurance ?? 0);

    const earnings = round2(gross + add);
    const ded = Math.min(rawDed, Math.max(0, round2(earnings - adv - tax - ins)));
    const net = Math.max(0, round2(earnings - ded - adv - tax - ins));

    const deptNorm = String(item.department || '').trim().toLowerCase();
    if (FACTORY_DEPTS.has(deptNorm)) {
      factoryGross = round2(factoryGross + gross);
    } else {
      adminGross = round2(adminGross + gross);
    }

    totalGross = round2(totalGross + gross);
    totalAdditions = round2(totalAdditions + add);
    totalDeductions = round2(totalDeductions + ded);
    totalAdvances = round2(totalAdvances + adv);
    totalTax = round2(totalTax + tax);
    totalIns = round2(totalIns + ins);
    totalNet = round2(totalNet + net);
  }

  const totalDebits = round2(factoryGross + adminGross + totalAdditions);
  const totalCredits = round2(totalAdvances + totalDeductions + totalTax + totalIns + totalNet);

  return {
    factoryGross,
    adminGross,
    totalGross,
    totalDebits,
    totalCredits,
  };
}

describe('🏭 513 Factory Payroll Routing & Safe SQL Migration Contract', () => {
  it('يحافظ ملف الترحيل على توقيعات الدوال وأسماء الأعمدة دون أي تعديل هيكلي في الجداول', () => {
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

    // لا تغيير في بنية جداول الموظفين أو الرواتب
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+public\.(employees|payrolls|payroll_items)/i);

    // الحفاظ على توقيع الدالتين كما هو مستدعى في HrContext.tsx
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.run_payroll_accrual_rpc(');
    expect(sql).toContain('p_month integer,');
    expect(sql).toContain('p_year integer,');
    expect(sql).toContain('p_date date,');
    expect(sql).toContain('p_items jsonb,');
    expect(sql).toContain('p_org_id uuid DEFAULT NULL');

    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.pay_accrued_payroll_rpc(');
    expect(sql).toContain('p_payroll_id uuid DEFAULT NULL,');
    expect(sql).toContain('p_payment_date date DEFAULT CURRENT_DATE,');
    expect(sql).toContain('p_treasury_acc uuid DEFAULT NULL,');

    // التحقق من وجود حارس الحصانة المالية وإعادة ضبطه عند الاستثناء
    expect(sql).toContain("PERFORM set_config('app.allow_financial_ledger_mutation', 'true', true);");
    expect(sql).toContain("PERFORM set_config('app.allow_financial_ledger_mutation', 'false', true);");
    expect(sql).toContain('EXCEPTION WHEN OTHERS THEN');

    // التحقق من فصل 513 عن PURCHASE_DISCOUNT (5102)
    expect(sql).toContain("'{PURCHASE_DISCOUNT}'");
    expect(sql).toContain("'5102'");
    expect(sql).toContain("'{LABOR_COST_ALLOCATED}'");
  });

  it('يقسم الرواتب الأساسية بين المصنع (513) والإدارة والفروع (531) بتوازن 0.00 تام', () => {
    const result = simulatePayrollSplit([
      {
        employee_id: 'emp-1',
        department: 'المصنع',
        gross_salary: 6000,
        effective_salary: 5833.33,
        additions: 250.5,
        advances_deducted: 1000,
        other_deductions: 300,
      },
      {
        employee_id: 'emp-2',
        department: 'factory',
        gross_salary: 4500,
        other_deductions: 9000, // خصم يتجاوز الراتب (يُقص لمنع اختلال التوازن)
      },
      {
        employee_id: 'emp-3',
        department: 'فرع طلخا',
        gross_salary: 7000,
        additions: 400,
        payroll_tax: 125.75,
        social_insurance: 330,
      },
    ]);

    expect(result.factoryGross).toBe(10333.33);
    expect(result.adminGross).toBe(7000);
    expect(round2(result.factoryGross + result.adminGross)).toBe(result.totalGross);
    expect(result.totalDebits).toBe(result.totalCredits);
  });
});
