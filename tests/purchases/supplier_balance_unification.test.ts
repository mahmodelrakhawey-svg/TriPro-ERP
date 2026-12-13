import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  cleanDocumentReference,
  isOpeningBalanceEntry,
  isSupplierControlAccount,
  isValidPaymentVoucher,
  matchesJournalEntryToSupplier,
  normalizeArabicName,
  normalizeDateOnly,
} from '../../utils/supplierMatching';
import {
  fetchAllSupplierBalances,
  fetchSingleSupplierBalance,
  fetchSupplierStatementLedger,
  invalidateBalanceCache,
} from '../../services/balanceService';
import { supabase } from '../../supabaseClient';

vi.mock('../../supabaseClient', () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(),
  },
}));

describe('Unification of Supplier Balance & Statement Engine (مورد نقدى & All Modules)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateBalanceCache();
  });

  describe('Pure Matching & Normalization Rules', () => {
    it('normalizes Arabic alef/teh/yeh and handles date timestamps safely', () => {
      expect(normalizeArabicName('مورد نقدى')).toBe('مورد نقدي');
      expect(normalizeArabicName('أحمد  إبراهيم   البركة')).toBe('احمد ابراهيم البركه');
      expect(normalizeDateOnly('2026-12-31T23:59:59.000Z')).toBe('2026-12-31');
    });

    it('excludes subledger documents, petty cash, POS, shift closings, and REV- reversals', () => {
      const cashSupplier = { id: 'supp-cash', name: 'مورد نقدى' };
      const docRefs = new Set(['00010']);

      expect(
        matchesJournalEntryToSupplier(
          {
            id: 'je-pos',
            reference: 'SHIFT-261212-dc0c',
            description: 'دفعة مورد نقدي فوري',
            related_document_type: 'shift_closing',
          },
          cashSupplier,
          docRefs
        )
      ).toBe(false);

      expect(
        matchesJournalEntryToSupplier(
          {
            id: 'je-petty',
            reference: 'PC-1',
            description: 'دفعة مورد نقدي فوري',
            related_document_type: 'petty_cash',
          },
          cashSupplier,
          docRefs
        )
      ).toBe(false);

      expect(
        matchesJournalEntryToSupplier(
          {
            id: 'je-rev-inv',
            reference: 'REV-PINV-00010',
            description: 'عكس فاتورة مشتريات مورد نقدي',
            related_document_id: null,
          },
          cashSupplier,
          docRefs
        )
      ).toBe(false);

      // Genuine unlinked manual entry for مورد نقدى/نقدي MUST match
      expect(
        matchesJournalEntryToSupplier(
          {
            id: 'je-manual',
            reference: 'JV-901',
            description: 'تسوية حساب مورد نقدي يدوياً',
            related_document_id: null,
          },
          cashSupplier,
          docRefs
        )
      ).toBe(true);

      // Unrelated generic entry MUST NOT match مورد نقدى
      expect(
        matchesJournalEntryToSupplier(
          {
            id: 'je-general',
            reference: 'JV-902',
            description: 'تسوية حساب مورد عام',
            related_document_id: null,
          },
          cashSupplier,
          docRefs
        )
      ).toBe(false);
    });

    it('awards unlinked manual entry to longest matching supplier name when suppliers overlap', () => {
      const allSuppliers = [
        { id: 's-short', name: 'شركة الأمل' },
        { id: 's-long', name: 'شركة الأمل للتوريدات' },
      ];
      const entry = {
        id: 'je-1',
        reference: 'JV-10',
        description: 'قيد تسوية شركة الامل للتوريدات',
        related_document_id: null,
      };

      expect(matchesJournalEntryToSupplier(entry, allSuppliers[1], undefined, allSuppliers)).toBe(true);
      expect(matchesJournalEntryToSupplier(entry, allSuppliers[0], undefined, allSuppliers)).toBe(false);
    });

    it('validates payment vouchers excluding cheques, rejected, draft, and deleted', () => {
      expect(isValidPaymentVoucher({ status: 'approved', payment_method: 'cash', voucher_number: 'PV-1' })).toBe(true);
      expect(isValidPaymentVoucher({ status: 'approved', payment_method: 'cheque', voucher_number: 'PV-2' })).toBe(false);
      expect(isValidPaymentVoucher({ status: 'approved', payment_method: 'cash', voucher_number: 'CHQ-100' })).toBe(false);
      expect(isValidPaymentVoucher({ status: 'rejected', voucher_number: 'PV-3' })).toBe(false);
      expect(isValidPaymentVoucher({ status: 'approved', notes: '[مرفوض] خطأ', voucher_number: 'PV-4' })).toBe(false);
      expect(isValidPaymentVoucher({ deleted_at: '2026-12-01', voucher_number: 'PV-5' })).toBe(false);
    });

    it('detects opening entries, control accounts, and clean prefixes', () => {
      expect(cleanDocumentReference('REV-PINV-0045')).toBe('0045');
      expect(isOpeningBalanceEntry({ reference: 'OP-SUPP-123', description: '' })).toBe(true);
      expect(isSupplierControlAccount({ code: '2101', name: 'حساب الموردين' })).toBe(true);
      expect(isSupplierControlAccount({ code: '20201', name: 'أوراق دفع' })).toBe(false);
    });
  });

  describe('100% Parity Across Statement, Single Balance (Invoice/Voucher), and All-Suppliers Engine', () => {
    function createSupabaseTableMock(dataset: Record<string, any[]>) {
      return (table: string) => {
        const rows = dataset[table] || [];
        let filtered = [...rows];
        let isSingle = false;

        const builder: any = {
          select: vi.fn(() => builder),
          eq: vi.fn((col: string, val: any) => {
            if (!col.includes('.')) {
              filtered = filtered.filter((r) => r[col] === val);
            } else if (col === 'journal_entries.related_document_id') {
              filtered = filtered.filter((r) => r.journal_entries?.related_document_id === val);
            } else if (col === 'journal_entries.status') {
              filtered = filtered.filter((r) => r.journal_entries?.status === val);
            } else if (col === 'journal_entries.related_document_type') {
              filtered = filtered.filter((r) => r.journal_entries?.related_document_type === val);
            }
            return builder;
          }),
          neq: vi.fn((col: string, val: any) => {
            filtered = filtered.filter((r) => r[col] !== val);
            return builder;
          }),
          in: vi.fn((col: string, vals: any[]) => {
            filtered = filtered.filter((r) => vals.includes(r[col]));
            return builder;
          }),
          not: vi.fn((col: string, op: string, val: any) => {
            if (op === 'is' && val === null) {
              filtered = filtered.filter((r) => r[col] !== null && r[col] !== undefined);
            } else if (op === 'in') {
              const excluded = String(val)
                .replace(/[()"]/g, '')
                .split(',')
                .map((s) => s.trim());
              filtered = filtered.filter((r) => !excluded.includes(r[col]));
            }
            return builder;
          }),
          is: vi.fn((col: string, val: any) => {
            if (col === 'journal_entries.related_document_id') {
              filtered = filtered.filter((r) => (r.journal_entries?.related_document_id ?? null) === val);
            } else {
              filtered = filtered.filter((r) => (r[col] ?? null) === val);
            }
            return builder;
          }),
          or: vi.fn((expr: string, opts?: { foreignTable?: string }) => {
            if (opts?.foreignTable === 'journal_entries' && expr.includes('description.ilike')) {
              const needles = expr
                .split(',')
                .map((part) => part.replace(/^description\.ilike\.%/, '').replace(/%$/, '').trim())
                .filter(Boolean);
              filtered = filtered.filter((r) =>
                needles.some((n) => (r.journal_entries?.description || '').includes(n))
              );
            }
            return builder;
          }),
          ilike: vi.fn(() => builder),
          match: vi.fn((obj: Record<string, any>) => {
            filtered = filtered.filter((r) =>
              Object.entries(obj).every(([k, v]) => r[k] === v)
            );
            return builder;
          }),
          range: vi.fn(async (from: number, to: number) => ({
            data: filtered.slice(from, to + 1),
            error: null,
          })),
          maybeSingle: vi.fn(async () => {
            isSingle = true;
            return { data: filtered[0] ?? null, error: null };
          }),
          then: (resolve: any, reject: any) =>
            Promise.resolve({ data: isSingle ? filtered[0] ?? null : filtered, error: null }).then(
              resolve,
              reject
            ),
        };
        return builder;
      };
    }

    it('preserves negative opening_balance (-116,872) when no GL opening entry exists and gives identical balance everywhere', async () => {
      const orgId = 'org-lenza';
      const cashSuppId = 'supp-cash-36';

      const mockDb = {
        suppliers: [
          {
            id: cashSuppId,
            organization_id: orgId,
            name: 'مورد نقدى',
            phone: '0100000',
            opening_balance: -116872,
            created_at: '2026-09-20T10:00:00Z',
            deleted_at: null,
          },
        ],
        purchase_invoices: [
          {
            id: 'inv-1',
            organization_id: orgId,
            supplier_id: cashSuppId,
            invoice_number: 'PINV-1001',
            invoice_date: '2026-10-05T12:00:00Z',
            total_amount: 142000,
            paid_amount: 0,
            status: 'posted',
          },
        ],
        purchase_returns: [],
        payment_vouchers: [
          // Should be excluded (cheque method, counted via cheques if any)
          {
            id: 'pv-chq',
            organization_id: orgId,
            supplier_id: cashSuppId,
            voucher_number: 'CHQ-77',
            payment_date: '2026-10-10',
            amount: 5000,
            payment_method: 'cheque',
            status: 'approved',
            deleted_at: null,
          },
        ],
        debit_notes: [],
        cheques: [
          {
            id: 'chq-1',
            organization_id: orgId,
            party_id: cashSuppId,
            cheque_number: 'CHQ-77',
            due_date: '2026-10-20',
            created_at: '2026-10-10T09:00:00Z',
            amount: 5000,
            type: 'outgoing',
            status: 'pending',
            deleted_at: null,
          },
        ],
        vendor_rebate_settlements: [],
        subcontractors: [],
        subcontractor_contracts: [],
        subcontractor_billings: [],
        journal_lines: [
          // Legitimate manual adjustment typed with ي instead of ى
          {
            debit: 0,
            credit: 5000,
            account_id: 'acc-201',
            accounts: { code: '20101', name: 'الموردين' },
            journal_entries: {
              id: 'je-manual-1',
              transaction_date: '2026-12-11',
              description: 'قيد تسوية لمصلحة مورد نقدي',
              reference: 'JV-2026-1',
              status: 'posted',
              related_document_id: null,
              related_document_type: null,
              organization_id: orgId,
            },
          },
          // Should NOT be pulled into مورد نقدى (POS/shift entry)
          {
            debit: 0,
            credit: 99999,
            account_id: 'acc-201',
            accounts: { code: '20101', name: 'الموردين' },
            journal_entries: {
              id: 'je-shift-noise',
              transaction_date: '2026-12-12',
              description: 'دفعة مورد نقدي فوري',
              reference: 'SHIFT-261212-dc0c',
              status: 'posted',
              related_document_id: null,
              related_document_type: 'shift_closing',
              organization_id: orgId,
            },
          },
        ],
      };

      // Force RPC fallback so both client engines run against identical dataset
      (supabase.rpc as any).mockResolvedValue({ data: null, error: { message: 'fallback' } });
      (supabase.from as any).mockImplementation(createSupabaseTableMock(mockDb));

      // Expected: -116,872 (negative opening) + 142,000 (invoice) - 5,000 (cheque) + 5,000 (manual credit) = 25,128
      const expectedBalance = 25128;

      const statement = await fetchSupplierStatementLedger(cashSuppId, orgId, {
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      });
      const singleBalance = await fetchSingleSupplierBalance(cashSuppId, orgId, undefined, true);
      const allBalances = await fetchAllSupplierBalances(orgId);

      expect(statement.closingBalance).toBe(expectedBalance);
      expect(singleBalance).toBe(expectedBalance);
      expect(allBalances.get(cashSuppId)).toBe(expectedBalance);
    });
  });
});
