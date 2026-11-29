/**
 * Лидийн гүнзгий тайлан (зарын бизнес) — цэвэр тооцоолол.
 *
 * Оролт: тухайн хугацааны `listing_inquiries`, зарууд, сонирхогчид.
 * Гаралт: тайлангийн хуудас шууд зурах бүтэц — "юу асуусан", "AI хариулж
 * чадаагүй", "зар бүрээр", "эрэлт", "юүлүүр", "хэдэн цагт".
 *
 * DB, сүлжээ байхгүй: API route өгөгдлийг татаж, энд дамжуулна. Ингэснээр
 * тооцоолол бүхэлдээ unit тесттэй, тайлангийн тоо яагаад тийм гарсныг нэг
 * файлаас уншиж болно.
 */

import { currentLeadStage, LEAD_LOST_TAG, LEAD_STAGE_TAGS, LEAD_WON_TAG, type LeadStageTag } from '@/lib/dashboard/leadStages';
import { summariseListingAttributes } from '@/lib/constants/listing-attributes';
import { INQUIRY_TOPICS, isInquiryTopic, type InquiryTopic } from './inquiryTopics';
import { LEAD_PAYMENT_METHODS, LEAD_PURPOSES, readLeadProfile, type LeadPaymentMethod, type LeadPurpose } from './leadProfile';

const UB_OFFSET_MS = 8 * 60 * 60 * 1000;

// ── Оролт ───────────────────────────────────────────────────────────────────

export interface InsightInquiry {
    topic: string;
    question: string;
    product_id: string | null;
    customer_id: string | null;
    answered: boolean;
    channel: string;
    created_at: string;
}

export interface InsightListing {
    id: string;
    name: string;
    status?: string | null;
    attributes?: unknown;
}

export interface InsightLead {
    created_at: string;
    phone: string | null;
    tags: unknown;
    lead_profile?: unknown;
    lead_value?: number | string | null;
    lead_lost_reason?: string | null;
}

export interface LeadInsightsInput {
    periodStart: Date;
    inquiries: InsightInquiry[];
    listings: InsightListing[];
    /** Дэлгүүрийн бүх сонирхогч биш — хугацаанд үүссэн эсвэл шаардлага нь шинэчлэгдсэн. */
    leads: InsightLead[];
    /** Хугацаанд товлосон үзлэг. */
    viewings: number;
}

// ── Гаралт ──────────────────────────────────────────────────────────────────

export interface TopicStat {
    topic: InquiryTopic;
    count: number;
    pct: number;
    /** Тухайн сэдвээр хамгийн олон давтагдсан бодит асуултууд. */
    examples: string[];
}

export interface QuestionStat {
    question: string;
    topic: InquiryTopic;
    count: number;
    lastAt: string;
}

export interface ListingStat {
    id: string;
    name: string;
    /** "Ривер Гарден · 2 өрөө · 78 м² · ХУД" */
    summary: string;
    inquiries: number;
    /** Хэдэн өөр хүн асуусан. */
    people: number;
    unanswered: number;
    topTopic: InquiryTopic;
    lastAt: string;
}

export interface CountRow {
    key: string;
    count: number;
    /** Энэ эрэлтэд таарах идэвхтэй зарын тоо (дүүрэг, өрөө). */
    supply?: number;
}

export interface LeadInsights {
    summary: {
        inquiries: number;
        askers: number;
        unanswered: number;
        /** AI өөрөө хариулсан хувь. */
        answeredPct: number;
        newLeads: number;
        phones: number;
        viewings: number;
        won: number;
        wonValue: number;
        fromButtons: number;
    };
    topics: TopicStat[];
    topQuestions: QuestionStat[];
    unanswered: QuestionStat[];
    listings: ListingStat[];
    /** Аль зарын тухай нь тодорхойгүй асуултын тоо. */
    unattributed: number;
    /** Төсөл / хотхоноор (зар дээрх `project` талбар). */
    projects: CountRow[];
    /** Хугацаанд нэг ч асуулт ирээгүй идэвхтэй зарууд. */
    quietListings: { total: number; items: Array<{ id: string; name: string; summary: string }> };
    demand: {
        /** Шаардлагаа хэлсэн сонирхогчийн тоо. */
        profiled: number;
        byDistrict: CountRow[];
        byRooms: CountRow[];
        byBudget: CountRow[];
        byPayment: Array<{ key: LeadPaymentMethod; count: number }>;
        byPurpose: Array<{ key: LeadPurpose; count: number }>;
    };
    funnel: {
        /** 'new' = шатны tag-гүй. */
        stages: Array<{ stage: LeadStageTag | 'new'; count: number }>;
        lostReasons: CountRow[];
    };
    /** УБ-ын цагаар, 0–23: асуулт ирсэн тоо. */
    hours: number[];
}

// ── Туслахууд ───────────────────────────────────────────────────────────────

/** Ижил асуултыг бүлэглэх түлхүүр: жижиг үсэг, цэг тэмдэггүй. */
export function questionKey(question: string): string {
    return question
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

const asTopic = (value: string): InquiryTopic => (isInquiryTopic(value) ? value : 'other');

function ubHour(iso: string): number {
    return new Date(new Date(iso).getTime() + UB_OFFSET_MS).getUTCHours();
}

function bump(map: Map<string, number>, key: string, by = 1) {
    map.set(key, (map.get(key) ?? 0) + by);
}

function topRows(map: Map<string, number>, limit: number): CountRow[] {
    return Array.from(map.entries())
        .map(([key, count]) => ({ key, count }))
        .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
        .slice(0, limit);
}

/** Асуултуудыг ижил текстээр бүлэглэж, олон давтагдсанаас нь эрэмбэлнэ. */
function groupQuestions(rows: InsightInquiry[], limit: number): QuestionStat[] {
    const groups = new Map<string, QuestionStat>();
    for (const r of rows) {
        const key = questionKey(r.question);
        if (!key) continue;
        const existing = groups.get(key);
        if (existing) {
            existing.count += 1;
            // Хамгийн сүүлийн бичлэгийн хэлбэрийг үзүүлнэ.
            if (r.created_at > existing.lastAt) {
                existing.lastAt = r.created_at;
                existing.question = r.question;
            }
        } else {
            groups.set(key, { question: r.question, topic: asTopic(r.topic), count: 1, lastAt: r.created_at });
        }
    }
    return Array.from(groups.values())
        .sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt))
        .slice(0, limit);
}

/** Худалдан авалтын төсвийн шатлал (₮). Түрээсийн төсөв энд орохгүй. */
export const BUDGET_BUCKETS: Array<{ key: string; max: number }> = [
    { key: '100 сая хүртэл', max: 100_000_000 },
    { key: '100–150 сая', max: 150_000_000 },
    { key: '150–200 сая', max: 200_000_000 },
    { key: '200–300 сая', max: 300_000_000 },
    { key: '300–500 сая', max: 500_000_000 },
    { key: '500 саяас дээш', max: Infinity },
];

export function budgetBucket(amount: number): string {
    return (BUDGET_BUCKETS.find((b) => amount <= b.max) ?? BUDGET_BUCKETS[BUDGET_BUCKETS.length - 1]).key;
}

const isLive = (l: InsightListing) => l.status !== 'draft' && l.status !== 'discontinued';

function attr(listing: InsightListing, key: string): unknown {
    const a = listing.attributes;
    return a && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, unknown>)[key] : undefined;
}

// ── Гол функц ───────────────────────────────────────────────────────────────

export function buildLeadInsights(input: LeadInsightsInput): LeadInsights {
    const { inquiries, listings, leads, viewings, periodStart } = input;
    const periodStartIso = periodStart.toISOString();
    const listingById = new Map(listings.map((l) => [l.id, l]));
    const liveListings = listings.filter(isLive);

    // ── Сэдэв ──
    const byTopic = new Map<InquiryTopic, InsightInquiry[]>();
    for (const q of inquiries) {
        const topic = asTopic(q.topic);
        const list = byTopic.get(topic);
        if (list) list.push(q);
        else byTopic.set(topic, [q]);
    }
    const total = inquiries.length;
    const topics: TopicStat[] = INQUIRY_TOPICS.filter((t) => byTopic.has(t))
        .map((topic) => {
            const rows = byTopic.get(topic) ?? [];
            return {
                topic,
                count: rows.length,
                pct: total > 0 ? Math.round((rows.length / total) * 100) : 0,
                // Товчны автомат текст ("…-ийг сонирхож байна, менежертэй
                // холбогдмоор байна") жишээ болж гарах ёсгүй — хүний бичсэн биш.
                examples: groupQuestions(rows.filter((r) => r.channel !== 'button'), 3).map((g) => g.question),
            };
        })
        .sort((a, b) => b.count - a.count);

    const typed = inquiries.filter((q) => q.channel !== 'button');

    // ── Зар бүрээр ──
    const perListing = new Map<string, InsightInquiry[]>();
    let unattributed = 0;
    for (const q of inquiries) {
        if (!q.product_id || !listingById.has(q.product_id)) {
            unattributed += 1;
            continue;
        }
        const list = perListing.get(q.product_id);
        if (list) list.push(q);
        else perListing.set(q.product_id, [q]);
    }

    const listingStats: ListingStat[] = Array.from(perListing.entries())
        .map(([id, rows]) => {
            const listing = listingById.get(id) as InsightListing;
            const topicCounts = new Map<string, number>();
            let lastAt = rows[0].created_at;
            for (const r of rows) {
                bump(topicCounts, asTopic(r.topic));
                if (r.created_at > lastAt) lastAt = r.created_at;
            }
            return {
                id,
                name: listing.name,
                summary: summariseListingAttributes(listing.attributes),
                inquiries: rows.length,
                people: new Set(rows.map((r) => r.customer_id).filter(Boolean)).size,
                unanswered: rows.filter((r) => !r.answered).length,
                topTopic: asTopic(topRows(topicCounts, 1)[0].key),
                lastAt,
            };
        })
        .sort((a, b) => b.inquiries - a.inquiries || b.lastAt.localeCompare(a.lastAt));

    const projectCounts = new Map<string, number>();
    for (const [id, rows] of perListing) {
        const project = attr(listingById.get(id) as InsightListing, 'project');
        if (typeof project === 'string' && project.trim()) bump(projectCounts, project.trim(), rows.length);
    }

    const quiet = liveListings.filter((l) => !perListing.has(l.id));

    // ── Эрэлт (сонирхогчийн шаардлага) ──
    const districtCounts = new Map<string, number>();
    const districtLabels = new Map<string, string>();
    const roomCounts = new Map<string, number>();
    const budgetCounts = new Map<string, number>();
    const paymentCounts = new Map<string, number>();
    const purposeCounts = new Map<string, number>();
    let profiled = 0;

    for (const lead of leads) {
        const profile = readLeadProfile(lead.lead_profile);
        // Зөвхөн энэ хугацаанд хэлсэн / шинэчилсэн шаардлага.
        if (!profile.updated_at || profile.updated_at < periodStartIso) continue;
        profiled += 1;

        for (const d of profile.districts ?? []) {
            const key = d.trim().toLowerCase();
            if (!key) continue;
            bump(districtCounts, key);
            if (!districtLabels.has(key)) districtLabels.set(key, d.trim());
        }
        if (profile.rooms) bump(roomCounts, String(profile.rooms));
        if (profile.payment_method) bump(paymentCounts, profile.payment_method);
        if (profile.purpose) bump(purposeCounts, profile.purpose);

        const budget = profile.budget_max ?? profile.budget_min;
        if (budget && profile.purpose !== 'rent') bump(budgetCounts, budgetBucket(budget));
    }

    const byDistrict: CountRow[] = topRows(districtCounts, 8).map((row) => ({
        key: districtLabels.get(row.key) ?? row.key,
        count: row.count,
        supply: liveListings.filter((l) => {
            const where = `${attr(l, 'district') ?? ''} ${attr(l, 'khoroo') ?? ''}`.toLowerCase();
            return where.includes(row.key);
        }).length,
    }));

    const byRooms: CountRow[] = topRows(roomCounts, 8)
        .sort((a, b) => Number(a.key) - Number(b.key))
        .map((row) => ({
            ...row,
            supply: liveListings.filter((l) => Number(attr(l, 'rooms')) === Number(row.key)).length,
        }));

    // Шатлалын дарааллаар (тоогоор биш) — график нь төсвийн тархалтыг харуулна.
    const byBudget: CountRow[] = BUDGET_BUCKETS.filter((b) => budgetCounts.has(b.key)).map((b) => ({
        key: b.key,
        count: budgetCounts.get(b.key) ?? 0,
    }));

    // ── Юүлүүр (хугацаанд орж ирсэн сонирхогчид одоо аль шатанд байна) ──
    const fresh = leads.filter((l) => l.created_at >= periodStartIso);
    const stageCounts = new Map<string, number>();
    const lostReasons = new Map<string, number>();
    let won = 0;
    let wonValue = 0;
    for (const lead of fresh) {
        const stage = currentLeadStage(lead.tags);
        bump(stageCounts, stage ?? 'new');
        if (stage === LEAD_WON_TAG) {
            won += 1;
            const value = Number(lead.lead_value);
            if (Number.isFinite(value) && value > 0) wonValue += value;
        }
        if (stage === LEAD_LOST_TAG && lead.lead_lost_reason?.trim()) {
            bump(lostReasons, lead.lead_lost_reason.trim());
        }
    }
    const stages: LeadInsights['funnel']['stages'] = [
        { stage: 'new' as const, count: stageCounts.get('new') ?? 0 },
        ...LEAD_STAGE_TAGS.map((stage) => ({ stage, count: stageCounts.get(stage) ?? 0 })),
    ];

    // ── Цаг ──
    const hours = new Array<number>(24).fill(0);
    for (const q of inquiries) hours[ubHour(q.created_at)] += 1;

    const unansweredRows = typed.filter((q) => !q.answered);
    const unansweredTotal = inquiries.filter((q) => !q.answered).length;

    return {
        summary: {
            inquiries: total,
            askers: new Set(inquiries.map((q) => q.customer_id).filter(Boolean)).size,
            unanswered: unansweredTotal,
            answeredPct: total > 0 ? Math.round(((total - unansweredTotal) / total) * 100) : 0,
            newLeads: fresh.length,
            phones: fresh.filter((l) => !!l.phone).length,
            viewings,
            won,
            wonValue,
            fromButtons: total - typed.length,
        },
        topics,
        topQuestions: groupQuestions(typed, 10),
        unanswered: groupQuestions(unansweredRows, 15),
        listings: listingStats.slice(0, 15),
        unattributed,
        projects: topRows(projectCounts, 8),
        quietListings: {
            total: quiet.length,
            items: quiet.slice(0, 8).map((l) => ({
                id: l.id,
                name: l.name,
                summary: summariseListingAttributes(l.attributes),
            })),
        },
        demand: {
            profiled,
            byDistrict,
            byRooms,
            byBudget,
            byPayment: LEAD_PAYMENT_METHODS.filter((m) => paymentCounts.has(m)).map((m) => ({
                key: m,
                count: paymentCounts.get(m) ?? 0,
            })),
            byPurpose: LEAD_PURPOSES.filter((p) => purposeCounts.has(p)).map((p) => ({
                key: p,
                count: purposeCounts.get(p) ?? 0,
            })),
        },
        funnel: { stages, lostReasons: topRows(lostReasons, 8) },
        hours,
    };
}
