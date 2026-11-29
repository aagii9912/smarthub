/**
 * save_lead_requirements — сонирхогчийн шаардлагыг бүтэцтэй хадгалах.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockContext } from './fixtures';

// ─── Supabase mock ──────────────────────────────────────────────
// `customers` дээр select(...).eq().eq().maybeSingle() ба update(...).eq().eq().
const db: {
    row: Record<string, unknown> | null;
    /** true → lead_profile багана байхгүй (migration тавигдаагүй). */
    profileColumnMissing: boolean;
    updates: Array<Record<string, unknown>>;
    updateError: { message: string } | null;
} = { row: null, profileColumnMissing: false, updates: [], updateError: null };

vi.mock('@/lib/supabase', () => ({
    supabaseAdmin: vi.fn(() => ({
        from: vi.fn(() => ({
            select: vi.fn((columns: string) => {
                const wantsProfile = columns.includes('lead_profile');
                const result =
                    wantsProfile && db.profileColumnMissing
                        ? { data: null, error: { code: 'PGRST204', message: "Could not find the 'lead_profile' column of 'customers' in the schema cache" } }
                        : { data: db.row, error: null };
                const chain = { eq: () => chain, maybeSingle: async () => result };
                return chain;
            }),
            update: vi.fn((payload: Record<string, unknown>) => {
                db.updates.push(payload);
                const result = { error: db.updateError };
                // .eq().eq() — хоёр дахь нь await хийгдэнэ.
                const chain = { eq: () => chain, then: (resolve: (v: typeof result) => void) => resolve(result) };
                return chain;
            }),
        })),
    })),
}));
vi.mock('@/lib/utils/logger', () => ({
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock('@/lib/notifications', () => ({
    sendPushNotification: vi.fn().mockResolvedValue({ success: 1, failed: 0 }),
}));

import { executeSaveLeadRequirements, LEAD_REQUIREMENTS_MEMORY_KEY } from '@/lib/ai/tools/handlers/CustomerHandlers';

describe('executeSaveLeadRequirements', () => {
    const ctx = createMockContext();

    beforeEach(() => {
        db.row = { ai_memory: { size: 'L' }, lead_profile: { districts: ['ХУД'] }, phone: null };
        db.profileColumnMissing = false;
        db.updates = [];
        db.updateError = null;
    });

    it('харилцагчгүй контекстэд алдаа', async () => {
        const result = await executeSaveLeadRequirements({ rooms: 2 }, { ...ctx, customerId: undefined });
        expect(result.success).toBe(false);
    });

    it('хоосон оролтод DB рүү бичихгүй', async () => {
        const result = await executeSaveLeadRequirements({ purpose: 'nonsense' }, ctx);
        expect(result.success).toBe(true);
        expect(db.updates).toHaveLength(0);
    });

    it('хуучин шаардлагатай нийлүүлж lead_profile + санах ойд бичнэ', async () => {
        const result = await executeSaveLeadRequirements({ rooms: 2, budget_max: 200, payment_method: 'mortgage' }, ctx);

        expect(result.success).toBe(true);
        expect(db.updates).toHaveLength(1);
        const payload = db.updates[0];
        expect(payload.lead_profile).toMatchObject({
            districts: ['ХУД'], // хуучин утга үлдсэн
            rooms: 2,
            budget_max: 200_000_000,
            payment_method: 'mortgage',
        });
        const memory = payload.ai_memory as Record<string, unknown>;
        // Бусад санах ой устаагүй.
        expect(memory.size).toBe('L');
        expect(memory[LEAD_REQUIREMENTS_MEMORY_KEY]).toBe('2 өрөө · ХУД · 200 сая хүртэл · Ипотек / банкны зээл');
    });

    it('утасгүй бол утас асуухыг, утастай бол зар санал болгохыг заана', async () => {
        const noPhone = await executeSaveLeadRequirements({ rooms: 2 }, ctx);
        expect(noPhone.message).toContain('collect_contact_info');

        db.row = { ai_memory: null, lead_profile: {}, phone: '99112233' };
        const withPhone = await executeSaveLeadRequirements({ rooms: 2 }, ctx);
        expect(withPhone.message).not.toContain('collect_contact_info');
    });

    it('lead_profile багана байхгүй үед санах ой руу л бичээд амжилттай', async () => {
        db.profileColumnMissing = true;
        db.row = { ai_memory: {}, phone: null };

        const result = await executeSaveLeadRequirements({ rooms: 3 }, ctx);

        expect(result.success).toBe(true);
        expect(db.updates[0]).not.toHaveProperty('lead_profile');
        expect((db.updates[0].ai_memory as Record<string, unknown>)[LEAD_REQUIREMENTS_MEMORY_KEY]).toBe('3 өрөө');
    });

    it('харилцагч олдоогүй бол алдаа', async () => {
        db.row = null;
        const result = await executeSaveLeadRequirements({ rooms: 2 }, ctx);
        expect(result.success).toBe(false);
        expect(db.updates).toHaveLength(0);
    });

    it('update алдааг буцаана', async () => {
        db.updateError = { message: 'boom' };
        const result = await executeSaveLeadRequirements({ rooms: 2 }, ctx);
        expect(result.success).toBe(false);
        expect(result.error).toBe('boom');
    });
});
