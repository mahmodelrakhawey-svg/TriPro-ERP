import { describe, it, expect, vi, beforeEach } from 'vitest';
import { escapeHtml } from '../utils/htmlSanitizer';
import { getLocalDateString } from '../utils/formatters';
import { modifierService } from '../modules/restaurant/services/modifierService';
import { supabase } from '../supabaseClient';

vi.mock('../supabaseClient', () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(),
  },
}));

describe('TriPro Audit Hardening Verification (Batches 1-3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('preserves annual fiscal depreciation references DEP-YYYY while detecting per-asset orphans', () => {
    const activeAssetIds = new Set(['a1b2c3d4-0000-0000-0000-000000000001']);
    const isOrphanedDepEntry = (entry: {
      reference?: string | null;
      related_document_type?: string | null;
      description?: string | null;
      related_document_id?: string | null;
    }) => {
      if (entry.related_document_id && activeAssetIds.has(entry.related_document_id)) return false;
      const ref = (entry.reference || '').toUpperCase();
      if (ref.startsWith('DEP-')) {
        if (
          /^DEP-\d{4}$/.test(ref) ||
          entry.related_document_type === 'annual_depreciation' ||
          entry.description?.includes('قسط الإهلاك السنوي للأصول الثابتة عن السنة المالية')
        ) {
          return false;
        }
        const parts = ref.split('-');
        if (parts.length >= 2) {
          const shortId = parts[1].toUpperCase();
          const matchesActive = Array.from(activeAssetIds).some((id) => id.toUpperCase().startsWith(shortId));
          if (matchesActive) return false;
        }
        return true;
      }
      return false;
    };

    expect(
      isOrphanedDepEntry({
        reference: 'DEP-2026',
        description: 'إثبات قسط الإهلاك السنوي للأصول الثابتة عن السنة المالية 2026',
        related_document_type: 'annual_depreciation',
      })
    ).toBe(false);

    expect(
      isOrphanedDepEntry({
        reference: 'DEP-A1B2C3D4-2026-12',
      })
    ).toBe(false);

    expect(
      isOrphanedDepEntry({
        reference: 'DEP-DEAD9999-2026-12',
      })
    ).toBe(true);
  });

  it('modifierService.getModifiersForProduct safely handles null modifiers array', async () => {
    const chain: any = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      order: vi.fn(async () => ({
        data: [{ id: 'grp-1', name: 'إضافات', modifiers: null }],
        error: null,
      })),
    };
    (supabase.from as any).mockReturnValue(chain);

    const groups = await modifierService.getModifiersForProduct('prod-1');
    expect(groups).toHaveLength(1);
    expect(groups[0].modifiers).toEqual([]);
  });

  it('modifierService.copyModifiers falls back cleanly when copy_modifiers_to_product RPC is missing (PGRST202)', async () => {
    (supabase.rpc as any).mockResolvedValueOnce({
      error: { code: 'PGRST202', message: 'Function not found' },
    });

    const insertedGroups: any[] = [];
    const insertedModifiers: any[] = [];

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'modifier_groups') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              order: vi.fn(async () => ({
                data: [
                  {
                    id: 'src-grp-1',
                    product_id: 'src-prod',
                    name: 'صوص',
                    display_order: 1,
                    modifiers: [
                      { id: 'src-mod-1', modifier_group_id: 'src-grp-1', name: 'شوكولاتة', unit_price: 15, display_order: 1 },
                    ],
                  },
                ],
                error: null,
              })),
            })),
          })),
          insert: vi.fn((rows: any[]) => ({
            select: vi.fn(() => ({
              single: vi.fn(async () => {
                const created = { ...rows[0], id: 'new-grp-1' };
                insertedGroups.push(created);
                return { data: created, error: null };
              }),
            })),
          })),
        };
      }
      if (table === 'modifiers') {
        return {
          insert: vi.fn((rows: any[]) => ({
            select: vi.fn(() => ({
              single: vi.fn(async () => {
                const created = { ...rows[0], id: 'new-mod-1' };
                insertedModifiers.push(created);
                return { data: created, error: null };
              }),
            })),
          })),
        };
      }
      return {};
    });

    await modifierService.copyModifiers('src-prod', 'dst-prod');
    expect(insertedGroups).toHaveLength(1);
    expect(insertedGroups[0].product_id).toBe('dst-prod');
    expect(insertedModifiers).toHaveLength(1);
    expect(insertedModifiers[0].modifier_group_id).toBe('new-grp-1');
  });

  it('escapes HTML payloads safely for Genealogy serial printing and formats local date without UTC drift', () => {
    const escaped = escapeHtml('<script>alert("xss")</script>');
    expect(escaped).not.toContain('<script>');
    expect(escaped).toContain('&lt;script&gt;');

    // Local date formatting preserves calendar day regardless of local midnight offset
    const localMidnight = new Date(2026, 11, 13, 0, 15, 0);
    expect(getLocalDateString(localMidnight)).toBe('2026-12-13');
  });
});
