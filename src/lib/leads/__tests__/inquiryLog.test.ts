import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Supabase mock ──────────────────────────────────────────────
// Нэг chainable builder: дуудлага бүрийг бүртгэж, `result`-ыг буцаана.
const state: {
    inserted: unknown[];
    contextProductId: string | null;
    insertError: { code?: string; message?: string } | null;
} = { inserted: [], contextProductId: null, insertError: null };

vi.mock('@/lib/supabase', () => ({
    supabaseAdmin: vi.fn(() => ({
        from: vi.fn(() => {
            const builder: Record<string, unknown> = {};
            const chain = () => builder;
            Object.assign(builder, {
                select: chain,
                eq: chain,
                not: chain,
                gte: chain,
                order: chain,
                limit: chain,
                maybeSingle: vi.fn(async () => ({
                    data: state.contextProductId ? { product_id: state.contextProductId } : null,
                    error: null,
                })),
                insert: vi.fn(async (row: unknown) => {
                    if (!state.insertError) state.inserted.push(row);
                    return { error: state.insertError };
                }),
            });
            return builder;
        }),
    })),
}));
vi.mock('@/lib/utils/logger', () => ({
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

import { buildInquiryRow, recordInquiry } from '../inquiryLog';
import { logger } from '@/lib/utils/logger';

const listings = [
    { id: 'l1', name: 'Ривер Гарден 2 өрөө' },
    { id: 'l2', name: 'Зайсан хаус' },
];

describe('buildInquiryRow', () => {
    const base = { shopId: 's1', customerId: 'c1', listings };

    it('бүртгэх зүйлгүй мессежид null', () => {
        expect(buildInquiryRow({ ...base, message: 'Сайн байна уу' })).toBeNull();
    });

    it('сэдэв, асуулт, анхдагч сувгийг бөглөнө', () => {
        const row = buildInquiryRow({ ...base, message: 'Үнэ хэд вэ?', response: '245 сая.' });
        expect(row).toMatchObject({
            shop_id: 's1',
            customer_id: 'c1',
            topic: 'price',
            topics: ['price'],
            question: 'Үнэ хэд вэ?',
            channel: 'dm',
            answered: true,
            product_id: null,
            chat_history_id: null,
        });
    });

    it('зарыг тодорхойлох дараалал: шууд ID → нэр → AI үзүүлсэн → өмнөх яриа', () => {
        const msg = 'Зайсан хаус үнэ хэд вэ';
        expect(buildInquiryRow({ ...base, message: msg, productId: 'l1' })?.product_id).toBe('l1');
        expect(buildInquiryRow({ ...base, message: msg, contextProductId: 'l1' })?.product_id).toBe('l2');
        expect(
            buildInquiryRow({ ...base, message: 'үнэ хэд вэ', shownListingNames: ['Зайсан хаус'], contextProductId: 'l1' })
                ?.product_id,
        ).toBe('l2');
        expect(buildInquiryRow({ ...base, message: 'үнэ хэд вэ', contextProductId: 'l1' })?.product_id).toBe('l1');
    });

    it('AI хэд хэдэн зар үзүүлсэн бол аль нь гэдгийг таамаглахгүй', () => {
        const row = buildInquiryRow({
            ...base,
            message: 'үнэ хэд вэ',
            shownListingNames: ['Зайсан хаус', 'Ривер Гарден 2 өрөө'],
        });
        expect(row?.product_id).toBeNull();
    });

    it('AI менежерт түлхсэн бол answered=false', () => {
        const row = buildInquiryRow({
            ...base,
            message: 'зогсоол үнэд орсон уу',
            response: 'Үүнийг менежер тодруулж хэлнэ.',
        });
        expect(row?.answered).toBe(false);
    });

    it('backfill-д created_at-ыг хадгална, live-д орхино', () => {
        expect(buildInquiryRow({ ...base, message: 'үнэ хэд вэ', createdAt: '2026-01-01T00:00:00Z' })?.created_at).toBe(
            '2026-01-01T00:00:00Z',
        );
        expect(buildInquiryRow({ ...base, message: 'үнэ хэд вэ' })).not.toHaveProperty('created_at');
    });
});

describe('recordInquiry', () => {
    beforeEach(() => {
        state.inserted = [];
        state.contextProductId = null;
        state.insertError = null;
        vi.clearAllMocks();
    });

    const input = {
        shopId: 's1',
        customerId: 'c1',
        businessType: 'realestate',
        message: 'Үнэ хэд вэ?',
        response: '245 сая.',
        listings,
    };

    it('зарын бизнес биш бол юу ч бичихгүй', async () => {
        await recordInquiry({ ...input, businessType: 'retail' });
        await recordInquiry({ ...input, businessType: 'education' });
        await recordInquiry({ ...input, businessType: null });
        expect(state.inserted).toHaveLength(0);
    });

    it('үл хөдлөх болон хуучин холимог багц хоёуланд бичнэ', async () => {
        await recordInquiry(input);
        await recordInquiry({ ...input, businessType: 'realestate_auto' });
        expect(state.inserted).toHaveLength(2);
    });

    it('бүртгэх зүйлгүй мессежид бичихгүй', async () => {
        await recordInquiry({ ...input, message: 'Баярлалаа' });
        expect(state.inserted).toHaveLength(0);
    });

    it('нэр дурдаагүй асуултыг харилцагчийн өмнөх зартай холбоно', async () => {
        state.contextProductId = 'l2';
        await recordInquiry(input);
        expect(state.inserted[0]).toMatchObject({ product_id: 'l2', topic: 'price' });
    });

    it('хүснэгт байхгүй (migration тавигдаагүй) үед чимээгүй', async () => {
        state.insertError = { code: '42P01', message: 'relation "listing_inquiries" does not exist' };
        await expect(recordInquiry(input)).resolves.toBeUndefined();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    it('бусад алдааг лог хийгээд throw хийхгүй', async () => {
        state.insertError = { code: '23503', message: 'fk violation' };
        await expect(recordInquiry(input)).resolves.toBeUndefined();
        expect(logger.warn).toHaveBeenCalled();
    });
});
