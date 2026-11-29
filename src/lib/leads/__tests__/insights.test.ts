import { describe, it, expect } from 'vitest';
import { budgetBucket, buildLeadInsights, questionKey, type InsightInquiry, type InsightLead } from '../insights';

const periodStart = new Date('2026-11-01T00:00:00.000Z');
const IN = '2026-11-10T04:00:00.000Z'; // 12:00 УБ
const BEFORE = '2026-10-15T04:00:00.000Z';

const listings = [
    { id: 'l1', name: 'Ривер Гарден 2 өрөө', status: 'active', attributes: { kind: 'realestate', project: 'Ривер Гарден', rooms: 2, district: 'ХУД' } },
    { id: 'l2', name: 'Зайсан 3 өрөө', status: 'active', attributes: { kind: 'realestate', rooms: 3, district: 'ХУД', khoroo: 'Зайсан' } },
    { id: 'l3', name: 'Чимээгүй зар', status: 'active', attributes: { kind: 'realestate', rooms: 1, district: 'БЗД' } },
    { id: 'l4', name: 'Зарагдсан', status: 'discontinued', attributes: null },
];

const q = (over: Partial<InsightInquiry>): InsightInquiry => ({
    topic: 'price',
    question: 'Үнэ хэд вэ?',
    product_id: 'l1',
    customer_id: 'c1',
    answered: true,
    channel: 'dm',
    created_at: IN,
    ...over,
});

const lead = (over: Partial<InsightLead>): InsightLead => ({
    created_at: IN,
    phone: null,
    tags: [],
    lead_profile: {},
    ...over,
});

const build = (inquiries: InsightInquiry[], leads: InsightLead[] = [], viewings = 0) =>
    buildLeadInsights({ periodStart, inquiries, listings, leads, viewings });

describe('questionKey', () => {
    it('том жижиг үсэг, цэг тэмдгийг үл тооно', () => {
        expect(questionKey('Үнэ хэд вэ?')).toBe(questionKey('үнэ   хэд вэ'));
        expect(questionKey('???')).toBe('');
    });
});

describe('budgetBucket', () => {
    it('шатлалын хил дээр доод талдаа орно', () => {
        expect(budgetBucket(90_000_000)).toBe('100 сая хүртэл');
        expect(budgetBucket(150_000_000)).toBe('100–150 сая');
        expect(budgetBucket(200_000_001)).toBe('200–300 сая');
        expect(budgetBucket(2_000_000_000)).toBe('500 саяас дээш');
    });
});

describe('buildLeadInsights — хоосон', () => {
    it('өгөгдөлгүй үед тэгүүд, унахгүй', () => {
        const r = build([]);
        expect(r.summary).toMatchObject({ inquiries: 0, askers: 0, unanswered: 0, answeredPct: 0, newLeads: 0 });
        expect(r.topics).toEqual([]);
        expect(r.listings).toEqual([]);
        expect(r.hours).toHaveLength(24);
        expect(r.funnel.stages.map((s) => s.stage)).toEqual(['new', 'Холбогдсон', 'Үзлэг', 'Хэлэлцээр', 'Хөрвүүлсэн', 'Татгалзсан']);
        // Идэвхтэй 3 зар бүгд "чимээгүй"; зогссон нь тооцогдохгүй.
        expect(r.quietListings.total).toBe(3);
    });
});

describe('buildLeadInsights — сэдэв, асуулт', () => {
    const r = build([
        q({}),
        q({ question: 'үнэ хэд вэ', customer_id: 'c2', created_at: '2026-11-11T04:00:00.000Z' }),
        q({ topic: 'mortgage', question: 'Ипотекоор авч болох уу', customer_id: 'c2' }),
        q({ topic: 'amenities', question: 'Зогсоол үнэд орсон уу', answered: false, customer_id: 'c3' }),
        q({ topic: 'contact', question: 'Ривер Гарден-ийг сонирхож байна, менежертэй холбогдмоор байна', channel: 'button' }),
        q({ topic: 'мэдэгдэхгүй сэдэв', question: 'Сонин асуулт уу', product_id: null }),
    ]);

    it('гол тоонууд', () => {
        expect(r.summary.inquiries).toBe(6);
        expect(r.summary.askers).toBe(3);
        expect(r.summary.unanswered).toBe(1);
        expect(r.summary.answeredPct).toBe(83);
        expect(r.summary.fromButtons).toBe(1);
    });

    it('сэдвүүд тоогоор эрэмбэлэгдэж хувьтай гарна', () => {
        expect(r.topics[0]).toMatchObject({ topic: 'price', count: 2, pct: 33 });
        expect(r.topics.map((t) => t.topic)).toContain('mortgage');
    });

    it('танигдаагүй сэдэв "бусад" болно', () => {
        expect(r.topics.find((t) => t.topic === 'other')?.count).toBe(1);
    });

    it('ижил асуултыг бүлэглэж, сүүлийн хэлбэрийг үзүүлнэ', () => {
        expect(r.topQuestions[0]).toMatchObject({ question: 'үнэ хэд вэ', count: 2, topic: 'price' });
    });

    it('товчны автомат текст жишээ, шилдэг асуултад орохгүй', () => {
        const all = [...r.topQuestions.map((x) => x.question), ...r.topics.flatMap((t) => t.examples)];
        expect(all.some((x) => x.includes('менежертэй холбогдмоор'))).toBe(false);
        // Гэхдээ сэдвийн тоонд орсон.
        expect(r.topics.find((t) => t.topic === 'contact')?.count).toBe(1);
    });

    it('хариулж чадаагүй асуултууд', () => {
        expect(r.unanswered).toHaveLength(1);
        expect(r.unanswered[0]).toMatchObject({ question: 'Зогсоол үнэд орсон уу', topic: 'amenities' });
    });
});

describe('buildLeadInsights — зар бүрээр', () => {
    const r = build([
        q({}),
        q({ customer_id: 'c2', topic: 'location', question: 'хаана вэ' }),
        q({ customer_id: 'c2', topic: 'location', question: 'аль дүүрэг вэ', answered: false }),
        q({ product_id: 'l2', customer_id: 'c3' }),
        q({ product_id: null }),
        q({ product_id: 'устгагдсан-зар' }),
    ]);

    it('асуулт, хүний тоо, гол сэдэв', () => {
        expect(r.listings[0]).toMatchObject({
            id: 'l1',
            inquiries: 3,
            people: 2,
            unanswered: 1,
            topTopic: 'location',
            summary: 'Ривер Гарден · 2 өрөө · ХУД',
        });
        expect(r.listings[1]).toMatchObject({ id: 'l2', inquiries: 1 });
    });

    it('зар нь тодорхойгүй / устсан асуултыг тусад нь тоолно', () => {
        expect(r.unattributed).toBe(2);
    });

    it('төслөөр нэгтгэнэ', () => {
        expect(r.projects).toEqual([{ key: 'Ривер Гарден', count: 3 }]);
    });

    it('асуулт ирээгүй идэвхтэй зар', () => {
        expect(r.quietListings.total).toBe(1);
        expect(r.quietListings.items[0].id).toBe('l3');
    });
});

describe('buildLeadInsights — эрэлт', () => {
    const profile = (over: Record<string, unknown>) => ({ updated_at: IN, ...over });
    const r = build(
        [],
        [
            lead({ lead_profile: profile({ districts: ['ХУД'], rooms: 2, budget_max: 180_000_000, payment_method: 'mortgage', purpose: 'buy' }) }),
            lead({ lead_profile: profile({ districts: ['худ', 'Яармаг'], rooms: 2, budget_min: 250_000_000, payment_method: 'cash' }) }),
            lead({ lead_profile: profile({ rooms: 4, budget_max: 1_500_000, purpose: 'rent' }) }),
            // Хуучин шаардлага — энэ хугацаанд тооцогдохгүй.
            lead({ lead_profile: { updated_at: BEFORE, rooms: 5, districts: ['СБД'] } }),
            lead({ lead_profile: {} }),
        ],
    );

    it('шаардлагаа энэ хугацаанд хэлсэн сонирхогчийг л тоолно', () => {
        expect(r.demand.profiled).toBe(3);
        expect(r.demand.byRooms.map((x) => x.key)).not.toContain('5');
    });

    it('дүүргийг том жижиг үсэг үл харгалзан нэгтгэж, нөөцтэй харьцуулна', () => {
        expect(r.demand.byDistrict[0]).toEqual({ key: 'ХУД', count: 2, supply: 2 });
        // "Яармаг" дүүрэг / хороонд нэг ч зар алга → нөөцийн цоорхой.
        expect(r.demand.byDistrict.find((x) => x.key === 'Яармаг')).toMatchObject({ count: 1, supply: 0 });
    });

    it('өрөөгөөр, тоон дарааллаар, нөөцтэй', () => {
        expect(r.demand.byRooms).toEqual([
            { key: '2', count: 2, supply: 1 },
            { key: '4', count: 1, supply: 0 },
        ]);
    });

    it('төсөв шатлалын дарааллаар; түрээсийн төсөв орохгүй', () => {
        expect(r.demand.byBudget).toEqual([
            { key: '150–200 сая', count: 1 },
            { key: '200–300 сая', count: 1 },
        ]);
    });

    it('төлбөрийн хэлбэр, зорилго', () => {
        expect(r.demand.byPayment).toEqual([
            { key: 'cash', count: 1 },
            { key: 'mortgage', count: 1 },
        ]);
        expect(r.demand.byPurpose).toEqual([
            { key: 'buy', count: 1 },
            { key: 'rent', count: 1 },
        ]);
    });
});

describe('buildLeadInsights — юүлүүр', () => {
    const r = build(
        [],
        [
            lead({ phone: '99112233' }),
            lead({ tags: ['Холбогдсон'], phone: '99112244' }),
            lead({ tags: ['Холбогдсон', 'Үзлэг'] }),
            lead({ tags: ['Хөрвүүлсэн'], lead_value: 245_000_000 }),
            lead({ tags: ['Хөрвүүлсэн'], lead_value: '180000000' }),
            lead({ tags: ['Татгалзсан'], lead_lost_reason: 'Үнэ өндөр' }),
            lead({ tags: ['Татгалзсан'], lead_lost_reason: 'Үнэ өндөр' }),
            lead({ tags: ['Татгалзсан'], lead_lost_reason: '  ' }),
            // Хугацаанаас өмнө орж ирсэн — юүлүүрт орохгүй.
            lead({ created_at: BEFORE, tags: ['Хөрвүүлсэн'], lead_value: 999 }),
        ],
        7,
    );

    it('одоогийн шатаар тоолно (хамгийн ахисан tag)', () => {
        const count = (stage: string) => r.funnel.stages.find((s) => s.stage === stage)?.count;
        expect(count('new')).toBe(1);
        expect(count('Холбогдсон')).toBe(1);
        expect(count('Үзлэг')).toBe(1);
        expect(count('Хөрвүүлсэн')).toBe(2);
        expect(count('Татгалзсан')).toBe(3);
    });

    it('гэрээ, дүн, үзлэг, утас', () => {
        expect(r.summary).toMatchObject({ newLeads: 8, phones: 2, viewings: 7, won: 2, wonValue: 425_000_000 });
    });

    it('алдсан шалтгаан — хоосныг алгасна', () => {
        expect(r.funnel.lostReasons).toEqual([{ key: 'Үнэ өндөр', count: 2 }]);
    });
});

describe('buildLeadInsights — цаг', () => {
    it('Улаанбаатарын цагаар (UTC+8) тоолно', () => {
        const r = build([
            q({ created_at: '2026-11-10T12:30:00.000Z' }), // 20:30 УБ
            q({ created_at: '2026-11-10T12:59:00.000Z' }),
            q({ created_at: '2026-11-10T17:00:00.000Z' }), // 01:00 УБ (маргааш)
        ]);
        expect(r.hours[20]).toBe(2);
        expect(r.hours[1]).toBe(1);
        expect(r.hours.reduce((a, b) => a + b, 0)).toBe(3);
    });
});
