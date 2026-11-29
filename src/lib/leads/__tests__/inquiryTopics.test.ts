import { describe, it, expect } from 'vitest';
import {
    classifyInquiry,
    matchListing,
    wasAnswered,
    cleanQuestionText,
    INQUIRY_TOPICS,
    INQUIRY_TOPIC_LABELS,
} from '../inquiryTopics';

const topicOf = (m: string) => classifyInquiry(m)?.topic ?? null;

describe('classifyInquiry — кирилл', () => {
    it.each([
        ['Үнэ хэд вэ?', 'price'],
        ['энэ байр хэдээр зарж байгаа вэ', 'price'],
        ['мкв нь хэдэн төгрөг вэ', 'price'],
        ['Ипотекийн зээлд хамрагдах уу', 'mortgage'],
        ['6%-ийн зээлээр авч болох уу', 'mortgage'],
        ['Банкаар авбал яах вэ', 'mortgage'],
        ['Урьдчилгаа хэдэн хувь вэ', 'payment_terms'],
        ['хувааж төлж болох уу', 'payment_terms'],
        ['бартер авах уу', 'payment_terms'],
        ['Хаана байдаг вэ', 'location'],
        ['аль дүүрэгт вэ', 'location'],
        ['Хэдэн давхарт байгаа вэ', 'layout'],
        ['3 өрөө байгаа юу', 'layout'],
        ['талбай нь хэд вэ', 'layout'],
        ['Очиж үзэж болох уу', 'viewing'],
        ['загварын байр байгаа юу', 'viewing'],
        ['Хэзээ ашиглалтад орох вэ', 'handover'],
        ['Гэрчилгээ гарсан уу', 'documents'],
        ['зогсоол үнэд орсон уу', 'amenities'],
        ['тавилгатай юу', 'amenities'],
        ['зарагдсан уу', 'availability'],
        ['Менежертэй холбогдмоор байна', 'contact'],
    ])('%s → %s', (message, expected) => {
        expect(topicOf(message)).toBe(expected);
    });
});

describe('classifyInquiry — латин галиг', () => {
    it.each([
        ['une hed ve', 'price'],
        ['zeeleer avch boloh uu', 'mortgage'],
        ['ipotek bolhuu', 'mortgage'],
        ['uridchilgaa hed ve', 'payment_terms'],
        ['haana baidag ve', 'location'],
        ['ochij uzej boloh uu', 'viewing'],
        ['zogsool baigaa yu', 'amenities'],
    ])('%s → %s', (message, expected) => {
        expect(topicOf(message)).toBe(expected);
    });

    it('латин хэв загвар үгийн хил шаарддаг', () => {
        // "tune", "shed" дотор "une", "hed" таарах ёсгүй.
        expect(topicOf('I will tune the shed')).toBeNull();
    });
});

describe('classifyInquiry — бүртгэхгүй мессежүүд', () => {
    it.each([
        'Сайн байна уу',
        'sain baina uu',
        'Баярлалаа',
        'за',
        '99112233',
        'миний утас 9911-2233',
        'ок',
        '',
    ])('%s → null', (message) => {
        expect(classifyInquiry(message)).toBeNull();
    });

    it('null / undefined-д унахгүй', () => {
        expect(classifyInquiry(null)).toBeNull();
        expect(classifyInquiry(undefined)).toBeNull();
    });

    it('"үнэхээр", "үнэн" нь үнийн асуулт биш', () => {
        expect(topicOf('үнэхээр гоё байна')).toBeNull();
        expect(topicOf('үнэн үү')).not.toBe('price');
    });

    it('төсвийн мэдэгдэл нь үнийн асуулт биш', () => {
        expect(topicOf('ХУД орчим, 200 саяын дотор')).toBeNull();
    });

    it('хуулж тавьсан урт текстийг алгасна', () => {
        expect(classifyInquiry('үнэ хэд вэ '.repeat(200))).toBeNull();
    });
});

describe('classifyInquiry — олон сэдэв, дараалал', () => {
    it('мэндчилгээний араас ирсэн асуултыг барина', () => {
        expect(topicOf('Сайн байна уу, үнэ хэд вэ?')).toBe('price');
    });

    it('тусгай сэдэв ерөнхийгөөс түрүүлнэ', () => {
        const r = classifyInquiry('зээлээр авбал үнэ хэд болох вэ');
        expect(r?.topic).toBe('mortgage');
        expect(r?.topics).toContain('price');
    });

    it('"холбоо барих" өөр сэдэв байвал гол сэдэв болохгүй', () => {
        const r = classifyInquiry('утсаа үлдээе, урьдчилгаа хэд вэ');
        expect(r?.topic).toBe('payment_terms');
        expect(r?.topics).toContain('contact');
    });

    it('сэдэв танигдаагүй асуулт "бусад" болно', () => {
        expect(topicOf('Танайх амралтын өдөр ажилладаг уу?')).toBe('other');
    });

    it('гол сэдэв үргэлж topics[0]', () => {
        const r = classifyInquiry('Хаана байдаг вэ, үнэ хэд вэ');
        expect(r?.topics[0]).toBe(r?.topic);
    });
});

describe('matchListing', () => {
    const listings = [
        { id: 'a', name: 'Ривер Гарден' },
        { id: 'b', name: 'Ривер Гарден 2 өрөө' },
        { id: 'c', name: 'А' },
        { name: 'ID-гүй зар' },
    ];

    it('нэр бүтнээрээ дурдагдсан зарыг олно', () => {
        expect(matchListing('Ривер Гарден-ий үнэ хэд вэ', listings)).toBe('a');
    });

    it('хэд хэд таарвал хамгийн тодорхойг нь авна', () => {
        expect(matchListing('ривер гарден 2 өрөө байгаа юу', listings)).toBe('b');
    });

    it('хэт богино нэр, ID-гүй зарыг алгасна', () => {
        expect(matchListing('А блок хаана вэ', listings)).toBeNull();
        expect(matchListing('ID-гүй зар сонирхож байна', listings)).toBeNull();
    });

    it('таарахгүй бол null', () => {
        expect(matchListing('үнэ хэд вэ', listings)).toBeNull();
        expect(matchListing(null, listings)).toBeNull();
    });
});

describe('wasAnswered', () => {
    it('AI менежерт түлхсэн бол хариулаагүй', () => {
        expect(wasAnswered('amenities', 'Зогсоолын талаар менежер тодруулж хэлнэ.')).toBe(false);
        expect(wasAnswered('price', 'Энэ мэдээлэл надад алга байна.')).toBe(false);
    });

    it('бодит хариулт бол хариулсан', () => {
        expect(wasAnswered('price', 'Энэ байр 245 сая төгрөг.')).toBe(true);
    });

    it('утас авсны дараах хэвийн дамжуулалт цоорхой биш', () => {
        expect(wasAnswered('price', 'Баярлалаа! Манай менежер удахгүй тантай холбогдоно.')).toBe(true);
    });

    it('үзлэг / холбоо барих сэдэвт дамжуулалт хэвийн', () => {
        expect(wasAnswered('viewing', 'Цагийг менежер тодруулж хэлнэ.')).toBe(true);
        expect(wasAnswered('contact', 'Менежерээс асуугаарай.')).toBe(true);
    });

    it('хоосон хариу (AI унтарсан) цоорхой биш', () => {
        expect(wasAnswered('price', '')).toBe(true);
        expect(wasAnswered('price', null)).toBe(true);
    });
});

describe('cleanQuestionText', () => {
    it('story тэмдэглэгээг авч, нэг мөр болгож, тасална', () => {
        expect(cleanQuestionText('[Story-д хариулсан] үнэ\n\nхэд   вэ')).toBe('үнэ хэд вэ');
        expect(cleanQuestionText('а'.repeat(900))).toHaveLength(500);
    });
});

describe('сэдвийн шошго', () => {
    it('сэдэв бүр монгол шошготой', () => {
        for (const t of INQUIRY_TOPICS) {
            expect(INQUIRY_TOPIC_LABELS[t]).toBeTruthy();
        }
    });
});
