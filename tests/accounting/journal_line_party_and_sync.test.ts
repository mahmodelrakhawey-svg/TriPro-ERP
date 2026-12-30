import { describe, it, expect, vi, beforeEach } from 'vitest';
import { detectAccountPartyRule, getPartyTypeBadgeLabel } from '../../utils/journalLineParty';
import { matchesJournalEntryToSupplier, normalizeArabicName } from '../../utils/supplierMatching';
import { buildArabicSearchVariants } from '../../utils/formatters';
import { fetchSupplierStatementLedger, fetchSingleSupplierBalance, invalidateBalanceCache } from '../../services/balanceService';
import { supabase } from '../../supabaseClient';

vi.mock('../../supabaseClient', () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(),
  },
}));

describe('Journal Line Party Subledger & Balance Sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateBalanceCache();
  });

  it('detects correct party rules for supplier, customer, employee, asset, and regular accounts', () => {
    expect(detectAccountPartyRule({ id: 'a1', code: '20101', name: 'الموردين' })?.partyType).toBe('supplier');
    expect(detectAccountPartyRule({ id: 'a1', code: '20101', name: 'الموردين' })?.required).toBe(true);

    expect(detectAccountPartyRule({ id: 'a2', code: '1221', name: 'العملاء' })?.partyType).toBe('customer');
    expect(detectAccountPartyRule({ id: 'a2', code: '1221', name: 'العملاء' })?.required).toBe(true);

    expect(detectAccountPartyRule({ id: 'a3', code: '1223', name: 'سلف الموظفين' })?.partyType).toBe('employee');
    expect(detectAccountPartyRule({ id: 'a3', code: '1223', name: 'سلف الموظفين' })?.required).toBe(true);

    expect(detectAccountPartyRule({ id: 'a4', code: '2251', name: 'رواتب وأجور مستحقة' })?.partyType).toBe('employee');
    expect(detectAccountPartyRule({ id: 'a4', code: '2251', name: 'رواتب وأجور مستحقة' })?.required).toBe(false);

    expect(detectAccountPartyRule({ id: 'a5', code: '11101', name: 'معدات وأصول ثابتة' })?.partyType).toBe('asset');
    expect(detectAccountPartyRule({ id: 'a5', code: '11101', name: 'معدات وأصول ثابتة' })?.required).toBe(false);

    expect(detectAccountPartyRule({ id: 'a6', code: '5301', name: 'مصروف كهرباء ومياه' })).toBeNull();
    expect(getPartyTypeBadgeLabel('supplier')).toBe('مورد');
    expect(getPartyTypeBadgeLabel('employee')).toBe('موظف');
  });

  it('matches supplier via explicit line party_id even without name in description, and isolates compound entries', () => {
    const supplier = { id: 'supp-maher', name: 'ماهر مؤمن فاكو' };
    const entry = {
      id: 'je-compound',
      reference: 'MAN-100',
      description: 'قيد تسوية مجمع',
      related_document_id: null,
    };

    // Direct party link matches even though description has no supplier name
    expect(
      matchesJournalEntryToSupplier(entry, supplier, undefined, undefined, {
        party_type: 'supplier',
        party_id: 'supp-maher',
        description: 'تسوية رصيد',
      })
    ).toBe(true);

    // Another supplier's line in the same compound entry must NOT match supp-maher
    expect(
      matchesJournalEntryToSupplier(entry, supplier, undefined, undefined, {
        party_type: 'supplier',
        party_id: 'supp-other',
        description: 'ماهر مؤمن فاكو',
      })
    ).toBe(false);

    // Legacy entry with hamza variation (مومن vs مؤمن) in line description matches
    expect(normalizeArabicName('ماهر مومن فاكو')).toBe(normalizeArabicName('ماهر مؤمن فاكو'));
    expect(buildArabicSearchVariants('ماهر مؤمن فاكو')).toContain('ماهر مومن فاكو');
    expect(
      matchesJournalEntryToSupplier(entry, supplier, undefined, undefined, {
        description: 'سداد لحساب ماهر مومن فاكو',
      })
    ).toBe(true);
  });

  it('includes party-linked manual journal lines and line descriptions in fetchSupplierStatementLedger & fetchSingleSupplierBalance', async () => {
    const orgId = 'org-lenza';
    const suppId = 'supp-maher';

    const dataset: Record<string, any[]> = {
      suppliers: [
        { id: suppId, organization_id: orgId, name: 'ماهر مؤمن فاكو', opening_balance: 284365, deleted_at: null },
      ],
      purchase_invoices: [],
      purchase_returns: [],
      payment_vouchers: [],
      debit_notes: [],
      cheques: [],
      vendor_rebate_settlements: [],
      subcontractors: [],
      journal_lines: [
        {
          id: 'jl-15537',
          debit: 0,
          credit: 15537,
          description: 'تسوية فاتورة خارجية',
          party_type: 'supplier',
          party_id: suppId,
          account_id: 'acc-201',
          accounts: { code: '201', name: 'الموردين' },
          journal_entries: {
            id: 'je-15537',
            transaction_date: '2026-12-30',
            description: 'قيد تسوية يدوي',
            reference: 'MAN-15537',
            status: 'posted',
            related_document_id: null,
            related_document_type: null,
            organization_id: orgId,
          },
        },
      ],
    };

    (supabase.from as any).mockImplementation((table: string) => {
      let filtered = [...(dataset[table] || [])];
      let isSingle = false;
      const builder: any = {
        select: vi.fn(() => builder),
        eq: vi.fn((col: string, val: any) => {
          if (!col.includes('.')) filtered = filtered.filter((r) => r[col] === val);
          else if (col === 'journal_entries.status') filtered = filtered.filter((r) => r.journal_entries?.status === val);
          else if (col === 'journal_entries.related_document_id') filtered = filtered.filter((r) => r.journal_entries?.related_document_id === val);
          return builder;
        }),
        neq: vi.fn(() => builder),
        in: vi.fn(() => builder),
        not: vi.fn(() => builder),
        is: vi.fn((col: string, val: any) => {
          if (col === 'journal_entries.related_document_id') filtered = filtered.filter((r) => (r.journal_entries?.related_document_id ?? null) === val);
          else filtered = filtered.filter((r) => (r[col] ?? null) === val);
          return builder;
        }),
        or: vi.fn((expr: string, opts?: { foreignTable?: string }) => {
          if (opts?.foreignTable === 'journal_entries' && expr.includes('description.ilike')) {
            const needles = expr
              .split(',')
              .filter((p) => p.startsWith('description.ilike.'))
              .map((p) => p.replace(/^description\.ilike\.%/, '').replace(/%$/, '').trim())
              .filter(Boolean);
            filtered = filtered.filter((r) => needles.some((n) => (r.journal_entries?.description || '').includes(n)));
          } else if (!opts?.foreignTable && expr.includes('description.ilike')) {
            const needles = expr
              .split(',')
              .map((p) => p.replace(/^description\.ilike\.%/, '').replace(/%$/, '').trim())
              .filter(Boolean);
            filtered = filtered.filter((r) => needles.some((n) => (r.description || '').includes(n)));
          }
          return builder;
        }),
        range: vi.fn(async (from: number, to: number) => ({ data: filtered.slice(from, to + 1), error: null })),
        maybeSingle: vi.fn(async () => {
          isSingle = true;
          return { data: filtered[0] ?? null, error: null };
        }),
        then: (resolve: any, reject: any) =>
          Promise.resolve({ data: isSingle ? filtered[0] ?? null : filtered, error: null }).then(resolve, reject),
      };
      return builder;
    });

    const ledger = await fetchSupplierStatementLedger(suppId, orgId, {
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });
    expect(ledger.closingBalance).toBe(299902);
    expect(ledger.transactions.some((t) => t.description.includes('تسوية فاتورة خارجية'))).toBe(true);

    const singleBal = await fetchSingleSupplierBalance(suppId, orgId, undefined, false);
    expect(singleBal).toBe(299902);

    // Mutate dataset and verify invalidateBalanceCache forces immediate recomputation
    dataset.journal_lines[0].credit = 20000;
    expect(await fetchSingleSupplierBalance(suppId, orgId, undefined, false)).toBe(299902);
    invalidateBalanceCache(orgId);
    expect(await fetchSingleSupplierBalance(suppId, orgId, undefined, false)).toBe(304365);
  });

  it('matches legacy unlinked manual entries for supplier names containing parentheses like مؤمن ماهر(فاكو)', async () => {
    const orgId = 'org-lenza';
    const suppId = 'supp-faco';

    const dataset: Record<string, any[]> = {
      suppliers: [
        { id: suppId, organization_id: orgId, name: 'مؤمن ماهر(فاكو)', opening_balance: 248275, deleted_at: null },
      ],
      purchase_invoices: [
        { id: 'pi-1', organization_id: orgId, supplier_id: suppId, invoice_number: '286355', invoice_date: '2026-11-05', total_amount: 128150, paid_amount: 0, status: 'posted' },
        { id: 'pi-2', organization_id: orgId, supplier_id: suppId, invoice_number: '286854', invoice_date: '2026-12-27', total_amount: 89015, paid_amount: 0, status: 'posted' },
      ],
      purchase_returns: [],
      payment_vouchers: [
        { id: 'pv-1', organization_id: orgId, supplier_id: suppId, voucher_number: '177447', payment_date: '2026-10-03', amount: 50000, payment_method: 'cash', status: 'approved', deleted_at: null },
        { id: 'pv-2', organization_id: orgId, supplier_id: suppId, voucher_number: '312840', payment_date: '2026-11-01', amount: 50000, payment_method: 'cash', status: 'approved', deleted_at: null },
        { id: 'pv-3', organization_id: orgId, supplier_id: suppId, voucher_number: '623779', payment_date: '2026-12-02', amount: 50000, payment_method: 'cash', status: 'approved', deleted_at: null },
      ],
      debit_notes: [
        { id: 'dn-1', organization_id: orgId, supplier_id: suppId, debit_note_number: '310757', note_date: '2026-12-22', total_amount: 31075, status: 'posted' },
      ],
      cheques: [],
      vendor_rebate_settlements: [],
      subcontractors: [],
      journal_lines: [
        {
          id: 'jl-legacy-faco',
          debit: 0,
          credit: 15537,
          description: 'تسوية إشعار مدين مؤمن ماهر(فاكو)',
          party_type: null,
          party_id: null,
          account_id: 'acc-201',
          accounts: { code: '201', name: 'الموردين' },
          journal_entries: {
            id: 'je-legacy-faco',
            transaction_date: '2026-12-29',
            description: 'تسوية إشعار مدين مؤمن ماهر(فاكو)',
            reference: 'MAN-999',
            status: 'posted',
            related_document_id: null,
            related_document_type: null,
            organization_id: orgId,
          },
        },
      ],
    };

    const ilikeToRegex = (pattern: string) => {
      const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*');
      return new RegExp(`^${escaped}$`, 'i');
    };

    (supabase.from as any).mockImplementation((table: string) => {
      let filtered = [...(dataset[table] || [])];
      let isSingle = false;
      const builder: any = {
        select: vi.fn(() => builder),
        eq: vi.fn((col: string, val: any) => {
          if (!col.includes('.')) filtered = filtered.filter((r) => r[col] === val);
          else if (col === 'journal_entries.status') filtered = filtered.filter((r) => r.journal_entries?.status === val);
          else if (col === 'journal_entries.related_document_id') filtered = filtered.filter((r) => r.journal_entries?.related_document_id === val);
          return builder;
        }),
        neq: vi.fn(() => builder),
        in: vi.fn(() => builder),
        not: vi.fn(() => builder),
        is: vi.fn((col: string, val: any) => {
          if (col === 'journal_entries.related_document_id') filtered = filtered.filter((r) => (r.journal_entries?.related_document_id ?? null) === val);
          else filtered = filtered.filter((r) => (r[col] ?? null) === val);
          return builder;
        }),
        or: vi.fn((expr: string, opts?: { foreignTable?: string }) => {
          if (opts?.foreignTable === 'journal_entries' && expr.includes('ilike')) {
            const regexes = expr
              .split(',')
              .map((p) => {
                const m = p.match(/^(?:description|reference)\.ilike\.(.+)$/);
                return m ? { field: p.startsWith('reference.') ? 'reference' : 'description', rx: ilikeToRegex(m[1]) } : null;
              })
              .filter(Boolean) as Array<{ field: 'description' | 'reference'; rx: RegExp }>;
            filtered = filtered.filter((r) => regexes.some((item) => item.rx.test(r.journal_entries?.[item.field] || '')));
          } else if (!opts?.foreignTable && expr.includes('description.ilike')) {
            const regexes = expr
              .split(',')
              .map((p) => p.replace(/^description\.ilike\./, '').trim())
              .filter(Boolean)
              .map(ilikeToRegex);
            filtered = filtered.filter((r) => regexes.some((rx) => rx.test(r.description || '')));
          }
          return builder;
        }),
        range: vi.fn(async (from: number, to: number) => ({ data: filtered.slice(from, to + 1), error: null })),
        maybeSingle: vi.fn(async () => {
          isSingle = true;
          return { data: filtered[0] ?? null, error: null };
        }),
        then: (resolve: any, reject: any) =>
          Promise.resolve({ data: isSingle ? filtered[0] ?? null : filtered, error: null }).then(resolve, reject),
      };
      return builder;
    });

    const ledger = await fetchSupplierStatementLedger(suppId, orgId, {
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });
    expect(ledger.closingBalance).toBe(299902);
    expect(await fetchSingleSupplierBalance(suppId, orgId, undefined, true)).toBe(299902);
  });
});
