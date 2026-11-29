/**
 * Сонирхогчийн бүтэцтэй шаардлага — `customers.lead_profile` (JSONB).
 *
 * WHY: AI өмнө нь төсөв / байршил / өрөөний тоог `remember_preference`-ээр
 * чөлөөт `key = value` болгон хадгалдаг байсан ("budget" = "200 саяын дотор").
 * AI өөрөө эргэж уншихад хангалттай ч тоолох, шүүх, тайлагнах боломжгүй — нэг
 * дэлгүүрт ч "budget", "төсөв", "price_range" гурван түлхүүр зэрэг гарна.
 * Энэ модуль нэг тогтсон хэлбэрийг тодорхойлж, AI-ийн өгсөн утгыг цэвэрлэнэ.
 *
 * Цэвэр функцүүд — DB байхгүй. Бичих тал нь CustomerHandlers.
 */

export const LEAD_PURPOSES = ['buy', 'rent', 'invest'] as const;
export type LeadPurpose = (typeof LEAD_PURPOSES)[number];

export const LEAD_PAYMENT_METHODS = ['cash', 'mortgage', 'installment', 'barter', 'undecided'] as const;
export type LeadPaymentMethod = (typeof LEAD_PAYMENT_METHODS)[number];

export const LEAD_PURPOSE_LABELS: Record<LeadPurpose, string> = {
    buy: 'Худалдаж авах',
    rent: 'Түрээслэх',
    invest: 'Хөрөнгө оруулалт',
};

export const LEAD_PAYMENT_LABELS: Record<LeadPaymentMethod, string> = {
    cash: 'Бэлнээр',
    mortgage: 'Ипотек / банкны зээл',
    installment: 'Хуваан төлөх',
    barter: 'Бартер',
    undecided: 'Шийдээгүй',
};

export interface LeadProfile {
    purpose?: LeadPurpose;
    /** Орон сууц, хаус, газар ... (авто бол марк / загвар) */
    property_type?: string;
    /** Сонирхож буй дүүрэг / бүсүүд */
    districts?: string[];
    rooms?: number;
    /** Доод талбай, м² */
    area_min?: number;
    /** Төсөв, ₮ (бүтэн тоо) */
    budget_min?: number;
    budget_max?: number;
    payment_method?: LeadPaymentMethod;
    /** Хэзээ авах гэж байгаа: "яаралтай", "3 сарын дотор" ... */
    timeline?: string;
    note?: string;
    updated_at?: string;
}

/** AI-ийн tool дуудлагаар ирэх түүхий утгууд. */
export interface LeadRequirementsInput {
    purpose?: string | null;
    property_type?: string | null;
    districts?: string[] | string | null;
    // Загвар тоог мөр болгон ("200") өгөх нь бий — normalize хийхдээ хөрвүүлнэ.
    rooms?: number | string | null;
    area_min?: number | string | null;
    budget_min?: number | string | null;
    budget_max?: number | string | null;
    payment_method?: string | null;
    timeline?: string | null;
    note?: string | null;
}

/**
 * Төсвийг бүтэн төгрөг болгоно. Загвар "200 сая"-ыг заавар байсан ч 200 гэж
 * дамжуулах нь бий; 100,000-аас бага төсөвтэй үл хөдлөх, машин гэж байхгүй тул
 * тийм утгыг сая гэж уншина (түрээсийн "1.5" → 1,500,000 ч мөн адил).
 */
export function normalizeBudget(value: unknown): number | undefined {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    const mnt = n < 100_000 ? n * 1_000_000 : n;
    // 1 их наяд ₮-өөс дээш бол буруу оролт.
    if (mnt > 1_000_000_000_000) return undefined;
    return Math.round(mnt);
}

function cleanText(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    const text = value.replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, max) : undefined;
}

function cleanDistricts(value: unknown): string[] | undefined {
    const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;/]|\sба\s|\sболон\s/) : [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        const text = cleanText(item, 60);
        if (!text) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(text);
    }
    return out.length > 0 ? out.slice(0, 8) : undefined;
}

function positiveNumber(value: unknown, max: number): number | undefined {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) && n > 0 && n <= max ? n : undefined;
}

/**
 * AI-ийн оролтыг цэвэр `LeadProfile` болгоно. Зөвхөн үнэхээр өгөгдсөн
 * талбарууд буцна — `mergeLeadProfile` тэдгээрийг л дарж бичнэ.
 */
export function normalizeLeadRequirements(input: LeadRequirementsInput): LeadProfile {
    const out: LeadProfile = {};

    if (typeof input.purpose === 'string' && (LEAD_PURPOSES as readonly string[]).includes(input.purpose)) {
        out.purpose = input.purpose as LeadPurpose;
    }
    const propertyType = cleanText(input.property_type, 80);
    if (propertyType) out.property_type = propertyType;

    const districts = cleanDistricts(input.districts);
    if (districts) out.districts = districts;

    const rooms = positiveNumber(input.rooms, 30);
    if (rooms !== undefined) out.rooms = Math.round(rooms);

    const area = positiveNumber(input.area_min, 100_000);
    if (area !== undefined) out.area_min = area;

    let min = normalizeBudget(input.budget_min);
    let max = normalizeBudget(input.budget_max);
    // "150-200 сая"-ыг буруу дарааллаар өгсөн бол солино.
    if (min !== undefined && max !== undefined && min > max) [min, max] = [max, min];
    if (min !== undefined) out.budget_min = min;
    if (max !== undefined) out.budget_max = max;

    if (
        typeof input.payment_method === 'string' &&
        (LEAD_PAYMENT_METHODS as readonly string[]).includes(input.payment_method)
    ) {
        out.payment_method = input.payment_method as LeadPaymentMethod;
    }

    const timeline = cleanText(input.timeline, 120);
    if (timeline) out.timeline = timeline;

    const note = cleanText(input.note, 500);
    if (note) out.note = note;

    return out;
}

/** Stored JSONB → `LeadProfile` (буруу хэлбэртэй бол хоосон). */
export function readLeadProfile(value: unknown): LeadProfile {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return value as LeadProfile;
}

/** Шинэ талбарууд хуучнаа дарна; дурдаагүй талбар хэвээр үлдэнэ. */
export function mergeLeadProfile(existing: unknown, update: LeadProfile, now: Date = new Date()): LeadProfile {
    return { ...readLeadProfile(existing), ...update, updated_at: now.toISOString() };
}

export function isEmptyLeadProfile(profile: LeadProfile): boolean {
    return Object.keys(profile).filter((k) => k !== 'updated_at').length === 0;
}

/** 245000000 → "245 сая", 1500000000 → "1.5 тэрбум", 1500000 → "1.5 сая". */
export function formatMnt(amount: number): string {
    const trim = (n: number) => String(Math.round(n * 10) / 10);
    if (amount >= 1_000_000_000) return `${trim(amount / 1_000_000_000)} тэрбум`;
    if (amount >= 1_000_000) return `${trim(amount / 1_000_000)} сая`;
    return `${amount.toLocaleString('en-US')}₮`;
}

export function formatBudget(profile: LeadProfile): string | null {
    const { budget_min: min, budget_max: max } = profile;
    if (min !== undefined && max !== undefined) {
        return min === max ? formatMnt(max) : `${formatMnt(min)} – ${formatMnt(max)}`;
    }
    if (max !== undefined) return `${formatMnt(max)} хүртэл`;
    if (min !== undefined) return `${formatMnt(min)}-аас дээш`;
    return null;
}

/**
 * Шаардлагыг нэг мөр болгоно: "Худалдаж авах · Орон сууц · 2 өрөө · ХУД, БЗД ·
 * 150 сая – 200 сая · Ипотек / банкны зээл · 3 сарын дотор". Лидийн карт,
 * push мэдэгдэл, AI-ийн санах ойд ашиглана.
 */
export function summariseLeadProfile(profile: LeadProfile): string {
    const parts: string[] = [];
    if (profile.purpose) parts.push(LEAD_PURPOSE_LABELS[profile.purpose]);
    if (profile.property_type) parts.push(profile.property_type);
    if (profile.rooms) parts.push(`${profile.rooms} өрөө`);
    if (profile.area_min) parts.push(`${profile.area_min} м²-аас`);
    if (profile.districts?.length) parts.push(profile.districts.join(', '));
    const budget = formatBudget(profile);
    if (budget) parts.push(budget);
    if (profile.payment_method) parts.push(LEAD_PAYMENT_LABELS[profile.payment_method]);
    if (profile.timeline) parts.push(profile.timeline);
    return parts.join(' · ');
}
