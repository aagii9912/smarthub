/**
 * Сонирхогчийн асуултыг `listing_inquiries`-д бүртгэх (зарын бизнес).
 *
 * Энэ бол тайлангийн "Юу асуусан бэ", "Зар бүрээр", "AI хариулж чадаагүй"
 * хэсгүүдийн цорын ганц эх сурвалж. Ангилал нь `inquiryTopics.ts` дахь цэвэр
 * дүрмүүд; энэ файл зөвхөн хаана, хэзээ бичихийг шийднэ.
 *
 * FAIL-SOFT: энд гарсан ямар ч алдаа харилцагчид очих хариултыг зогсоох ёсгүй.
 * Migration тавигдаагүй (хүснэгт байхгүй) үед чимээгүй алгасна.
 */

import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { isMissingRelationError } from '@/lib/utils/optional-columns';
import { isListingCatalog } from '@/lib/industry-packs/registry';
import {
    classifyInquiry,
    cleanQuestionText,
    matchListing,
    wasAnswered,
    type InquiryTopic,
    type ListingRef,
} from './inquiryTopics';

export type InquiryChannel = 'dm' | 'button' | 'comment';

/** Нэр дурдаагүй дараагийн асуултыг өмнөх зартай холбох цонх. */
const LISTING_CONTEXT_WINDOW_MS = 2 * 60 * 60 * 1000;

export interface InquiryRow {
    shop_id: string;
    customer_id: string | null;
    product_id: string | null;
    chat_history_id: string | null;
    topic: InquiryTopic;
    topics: InquiryTopic[];
    question: string;
    channel: InquiryChannel;
    platform: string | null;
    answered: boolean;
    created_at?: string;
}

export interface BuildInquiryInput {
    shopId: string;
    customerId?: string | null;
    message: string;
    response?: string | null;
    listings: ListingRef[];
    channel?: InquiryChannel;
    platform?: string | null;
    chatHistoryId?: string | null;
    /** Товчны payload зэргээс шууд мэдэгдэж буй зар. */
    productId?: string | null;
    /** AI энэ хариултдаа зургаар үзүүлсэн зарууд (яг нэг бол тэр зар). */
    shownListingNames?: string[];
    /** Нэр дурдаагүй үед залгах: харилцагчийн сүүлд асуусан зар. */
    contextProductId?: string | null;
    createdAt?: string;
}

/**
 * Мессеж → мөр (эсвэл бүртгэх зүйлгүй бол null). Цэвэр функц — live зам ба
 * backfill хоёулаа яг ижил логикоор мөр үүсгэхийн тулд тусад нь гаргасан.
 */
export function buildInquiryRow(input: BuildInquiryInput): InquiryRow | null {
    const classified = classifyInquiry(input.message);
    if (!classified) return null;

    let productId = input.productId ?? matchListing(input.message, input.listings);
    if (!productId && input.shownListingNames && input.shownListingNames.length === 1) {
        const shown = input.shownListingNames[0];
        productId = input.listings.find((l) => l.id && l.name === shown)?.id ?? null;
    }
    if (!productId) productId = input.contextProductId ?? null;

    return {
        shop_id: input.shopId,
        customer_id: input.customerId ?? null,
        product_id: productId ?? null,
        chat_history_id: input.chatHistoryId ?? null,
        topic: classified.topic,
        topics: classified.topics,
        question: cleanQuestionText(input.message),
        channel: input.channel ?? 'dm',
        platform: input.platform ?? null,
        answered: wasAnswered(classified.topic, input.response),
        ...(input.createdAt ? { created_at: input.createdAt } : {}),
    };
}

export interface RecordInquiryInput extends Omit<BuildInquiryInput, 'contextProductId' | 'createdAt'> {
    businessType: string | null | undefined;
}

/**
 * Нэг мессежийг бүртгэнэ. Зарын бизнес биш бол юу ч хийхгүй. Хэзээ ч throw
 * хийхгүй.
 */
export async function recordInquiry(input: RecordInquiryInput): Promise<void> {
    try {
        if (!isListingCatalog(input.businessType)) return;
        // Хямд шалгалт эхлээд — бүртгэх зүйлгүй мессежид DB рүү огт явахгүй.
        if (!classifyInquiry(input.message)) return;

        const supabase = supabaseAdmin();

        let contextProductId: string | null = null;
        const named = input.productId ?? matchListing(input.message, input.listings);
        if (!named && input.customerId) {
            const since = new Date(Date.now() - LISTING_CONTEXT_WINDOW_MS).toISOString();
            const { data: last } = await supabase
                .from('listing_inquiries')
                .select('product_id')
                .eq('customer_id', input.customerId)
                .not('product_id', 'is', null)
                .gte('created_at', since)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
            contextProductId = (last?.product_id as string | null) ?? null;
        }

        const row = buildInquiryRow({ ...input, contextProductId });
        if (!row) return;

        const { error } = await supabase.from('listing_inquiries').insert(row);
        if (error && !isMissingRelationError(error)) {
            logger.warn('recordInquiry: insert failed', { error: error.message, shopId: input.shopId });
        }
    } catch (err) {
        logger.warn('recordInquiry: unexpected error', { error: err instanceof Error ? err.message : String(err) });
    }
}

// ── Backfill ────────────────────────────────────────────────────────────────

const BACKFILL_PAGE = 1000;
const BACKFILL_MAX_ROWS = 20000;
const BACKFILL_INSERT_CHUNK = 500;

export interface BackfillResult {
    scanned: number;
    inserted: number;
    /** Migration тавигдаагүй тул юу ч хийгээгүй. */
    tableMissing: boolean;
}

interface ChatHistoryRow {
    id: string;
    customer_id: string | null;
    message: string | null;
    response: string | null;
    intent: string | null;
    created_at: string;
}

/**
 * Хуучин `chat_history`-г ангилж `listing_inquiries` руу нөхнө, ингэснээр тайлан
 * capture асаасан өдрөөс биш, дэлгүүрийн анхны ярианаас эхэлж өгөгдөлтэй болно.
 *
 * ДАХИН АЖИЛЛУУЛЖ БОЛНО: `chat_history_id` дээрх UNIQUE индекс давхардлыг
 * алгасдаг тул хоёр дахь удаад зөвхөн шинээр нэмэгдсэн яриа орно.
 */
export async function backfillInquiries(
    shopId: string,
    listings: ListingRef[],
): Promise<BackfillResult> {
    const supabase = supabaseAdmin();
    const result: BackfillResult = { scanned: 0, inserted: 0, tableMissing: false };

    // Хүснэгт байгаа эсэхийг эхлээд шалгана — байхгүй бол мянга мянган мөр
    // уншаад дэмий.
    const probe = await supabase.from('listing_inquiries').select('id').eq('shop_id', shopId).limit(1);
    if (probe.error) {
        if (isMissingRelationError(probe.error)) return { ...result, tableMissing: true };
        throw new Error(probe.error.message);
    }

    // Харилцагч бүрийн "сүүлд дурдсан зар" — нэр дурдаагүй дараагийн асуултад.
    const lastListing = new Map<string, { productId: string; at: number }>();
    const pending: InquiryRow[] = [];

    const flush = async () => {
        while (pending.length > 0) {
            const chunk = pending.splice(0, BACKFILL_INSERT_CHUNK);
            const { data, error } = await supabase
                .from('listing_inquiries')
                .upsert(chunk, { onConflict: 'chat_history_id', ignoreDuplicates: true })
                .select('id');
            if (error) throw new Error(error.message);
            result.inserted += data?.length ?? 0;
        }
    };

    for (let offset = 0; offset < BACKFILL_MAX_ROWS; offset += BACKFILL_PAGE) {
        const { data, error } = await supabase
            .from('chat_history')
            .select('id, customer_id, message, response, intent, created_at')
            .eq('shop_id', shopId)
            // Хуучнаас шинэ рүү — зарын контекст цаг хугацааны дарааллаар залгагдана.
            .order('created_at', { ascending: true })
            .range(offset, offset + BACKFILL_PAGE - 1);
        if (error) throw new Error(error.message);

        const rows = (data ?? []) as ChatHistoryRow[];
        for (const h of rows) {
            result.scanned += 1;
            if (!h.message || h.intent === 'IMAGE_ANALYSIS') continue;

            const at = new Date(h.created_at).getTime();
            const ctx = h.customer_id ? lastListing.get(h.customer_id) : undefined;
            const contextProductId = ctx && at - ctx.at <= LISTING_CONTEXT_WINDOW_MS ? ctx.productId : null;

            const row = buildInquiryRow({
                shopId,
                customerId: h.customer_id,
                message: h.message,
                response: h.response,
                listings,
                channel: h.intent === 'POSTBACK' ? 'button' : 'dm',
                chatHistoryId: h.id,
                contextProductId,
                createdAt: h.created_at,
            });
            if (!row) continue;

            if (row.product_id && h.customer_id) {
                lastListing.set(h.customer_id, { productId: row.product_id, at });
            }
            pending.push(row);
        }

        if (pending.length >= BACKFILL_INSERT_CHUNK) await flush();
        if (rows.length < BACKFILL_PAGE) break;
    }

    await flush();
    return result;
}
