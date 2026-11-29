import { describe, it, expect } from 'vitest';
import {
    LEAD_LOST_TAG,
    LEAD_WON_TAG,
    currentLeadStage,
    isClosedLead,
    isLeadStageTag,
    isWonLead,
    withLeadStage,
} from './leadStages';

describe('currentLeadStage', () => {
    it('хамгийн ахисан шатны tag-ийг буцаана', () => {
        expect(currentLeadStage(['VIP', 'Холбогдсон', 'Үзлэг'])).toBe('Үзлэг');
        expect(currentLeadStage(['Үзлэг', 'Холбогдсон'])).toBe('Үзлэг');
    });

    it('шатны tag-гүй бол null ("Шинэ")', () => {
        expect(currentLeadStage(['VIP'])).toBeNull();
        expect(currentLeadStage(null)).toBeNull();
        expect(currentLeadStage('буруу')).toBeNull();
    });
});

describe('withLeadStage', () => {
    it('хуучин шатны бүх tag-ийг шинээр солино, бусад tag хэвээр', () => {
        expect(withLeadStage(['VIP', 'Холбогдсон', 'Үзлэг', 'Problem'], 'Хэлэлцээр')).toEqual(['VIP', 'Problem', 'Хэлэлцээр']);
    });

    it('шатыг ХОЙШ нь буцааж болно', () => {
        const tags = withLeadStage(['Холбогдсон', 'Үзлэг', 'Хэлэлцээр'], 'Холбогдсон');
        expect(tags).toEqual(['Холбогдсон']);
        expect(currentLeadStage(tags)).toBe('Холбогдсон');
    });

    it('null бол "Шинэ" рүү буцаана — шатны tag бүгд арилна', () => {
        const tags = withLeadStage(['VIP', LEAD_WON_TAG], null);
        expect(tags).toEqual(['VIP']);
        expect(currentLeadStage(tags)).toBeNull();
    });

    it('хаагдсан лидийг дахин нээхэд хаалтын тэмдэг арилна', () => {
        const reopened = withLeadStage([LEAD_LOST_TAG], 'Хэлэлцээр');
        expect(isClosedLead(reopened)).toBe(false);
        expect(isWonLead(withLeadStage(reopened, LEAD_WON_TAG))).toBe(true);
    });

    it('буруу хэлбэртэй tags-д унахгүй', () => {
        expect(withLeadStage(null, 'Үзлэг')).toEqual(['Үзлэг']);
        expect(withLeadStage([1, 'VIP', null], null)).toEqual(['VIP']);
    });
});

describe('isLeadStageTag', () => {
    it('зөвхөн шатны tag-ийг таньна', () => {
        expect(isLeadStageTag('Үзлэг')).toBe(true);
        expect(isLeadStageTag('VIP')).toBe(false);
        expect(isLeadStageTag(null)).toBe(false);
    });
});
