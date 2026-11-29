import { describe, it, expect } from 'vitest';
import {
    formatBudget,
    formatMnt,
    isEmptyLeadProfile,
    mergeLeadProfile,
    normalizeBudget,
    normalizeLeadRequirements,
    summariseLeadProfile,
} from '../leadProfile';

describe('normalizeBudget', () => {
    it('бүтэн төгрөгийг хэвээр үлдээнэ', () => {
        expect(normalizeBudget(200_000_000)).toBe(200_000_000);
    });

    it('"200" гэж ирсэн утгыг сая гэж уншина', () => {
        expect(normalizeBudget(200)).toBe(200_000_000);
        expect(normalizeBudget('150')).toBe(150_000_000);
        // Түрээс: 1.5 сая
        expect(normalizeBudget(1.5)).toBe(1_500_000);
    });

    it('утгагүй оролтыг хаяна', () => {
        expect(normalizeBudget(0)).toBeUndefined();
        expect(normalizeBudget(-5)).toBeUndefined();
        expect(normalizeBudget('олон')).toBeUndefined();
        expect(normalizeBudget(null)).toBeUndefined();
        expect(normalizeBudget(9e15)).toBeUndefined();
    });
});

describe('normalizeLeadRequirements', () => {
    it('зөвхөн өгөгдсөн талбарыг буцаана', () => {
        expect(normalizeLeadRequirements({ rooms: 2 })).toEqual({ rooms: 2 });
        expect(normalizeLeadRequirements({})).toEqual({});
    });

    it('бүтэн оролтыг цэвэрлэнэ', () => {
        expect(
            normalizeLeadRequirements({
                purpose: 'buy',
                property_type: '  Орон   сууц ',
                districts: ['ХУД', 'худ', ' Зайсан '],
                rooms: '3',
                area_min: 70,
                budget_min: 150,
                budget_max: 200,
                payment_method: 'mortgage',
                timeline: '3 сарын дотор',
            }),
        ).toEqual({
            purpose: 'buy',
            property_type: 'Орон сууц',
            districts: ['ХУД', 'Зайсан'],
            rooms: 3,
            area_min: 70,
            budget_min: 150_000_000,
            budget_max: 200_000_000,
            payment_method: 'mortgage',
            timeline: '3 сарын дотор',
        });
    });

    it('дүүргийг мөрөөр өгсөн бол задална', () => {
        expect(normalizeLeadRequirements({ districts: 'ХУД, БЗД болон СБД' }).districts).toEqual(['ХУД', 'БЗД', 'СБД']);
    });

    it('буруу дарааллаар өгсөн төсвийг солино', () => {
        const p = normalizeLeadRequirements({ budget_min: 200, budget_max: 150 });
        expect(p.budget_min).toBe(150_000_000);
        expect(p.budget_max).toBe(200_000_000);
    });

    it('танигдаагүй enum утгыг хаяна', () => {
        expect(normalizeLeadRequirements({ purpose: 'steal', payment_method: 'crypto' })).toEqual({});
    });

    it('тэг / сөрөг тоог хаяна', () => {
        expect(normalizeLeadRequirements({ rooms: 0, area_min: -3 })).toEqual({});
    });
});

describe('mergeLeadProfile', () => {
    const now = new Date('2026-11-29T00:00:00.000Z');

    it('шинэ талбар хуучныг дарж, дурдаагүй нь үлдэнэ', () => {
        const merged = mergeLeadProfile({ rooms: 2, districts: ['ХУД'] }, { rooms: 3 }, now);
        expect(merged).toEqual({ rooms: 3, districts: ['ХУД'], updated_at: now.toISOString() });
    });

    it('буруу хэлбэртэй хадгалагдсан утгад унахгүй', () => {
        expect(mergeLeadProfile(null, { rooms: 2 }, now).rooms).toBe(2);
        expect(mergeLeadProfile(['x'], { rooms: 2 }, now).rooms).toBe(2);
        expect(mergeLeadProfile('x', { rooms: 2 }, now).rooms).toBe(2);
    });
});

describe('isEmptyLeadProfile', () => {
    it('updated_at-ыг тоолохгүй', () => {
        expect(isEmptyLeadProfile({})).toBe(true);
        expect(isEmptyLeadProfile({ updated_at: 'x' })).toBe(true);
        expect(isEmptyLeadProfile({ rooms: 2 })).toBe(false);
    });
});

describe('формат', () => {
    it('formatMnt', () => {
        expect(formatMnt(245_000_000)).toBe('245 сая');
        expect(formatMnt(1_500_000_000)).toBe('1.5 тэрбум');
        expect(formatMnt(1_500_000)).toBe('1.5 сая');
        expect(formatMnt(850_000)).toBe('850,000₮');
    });

    it('formatBudget', () => {
        expect(formatBudget({ budget_min: 150_000_000, budget_max: 200_000_000 })).toBe('150 сая – 200 сая');
        expect(formatBudget({ budget_max: 200_000_000 })).toBe('200 сая хүртэл');
        expect(formatBudget({ budget_min: 150_000_000 })).toBe('150 сая-аас дээш');
        expect(formatBudget({ budget_min: 2e8, budget_max: 2e8 })).toBe('200 сая');
        expect(formatBudget({})).toBeNull();
    });

    it('summariseLeadProfile нэг мөр гаргана', () => {
        expect(
            summariseLeadProfile({
                purpose: 'buy',
                property_type: 'Орон сууц',
                rooms: 2,
                districts: ['ХУД', 'БЗД'],
                budget_max: 200_000_000,
                payment_method: 'mortgage',
                timeline: '3 сарын дотор',
            }),
        ).toBe('Худалдаж авах · Орон сууц · 2 өрөө · ХУД, БЗД · 200 сая хүртэл · Ипотек / банкны зээл · 3 сарын дотор');
        expect(summariseLeadProfile({})).toBe('');
    });
});
