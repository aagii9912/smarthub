/**
 * Vertmon Hub холболт — утсаа үлдээсэн сонирхогчийг Hub-ийн тухайн төслийн лид болгон илгээнэ.
 *
 * Vertmon Hub нь Vertmon-ы төслүүдийн борлуулалтын CRM (тусдаа бүтээгдэхүүн). Тэнд DM-д
 * автоматаар хариулдаггүй; Syncly чатаар ярьж утас, шаардлагыг авна, менежерүүд Hub дээрээ
 * үргэлжлүүлнэ.
 *
 * ЗӨВХӨН ТОДОРХОЙ ТӨСЛҮҮД (эзний шийдвэр): холболт дэлгүүр бүрээр асна. `VERTMON_HUB_SHOPS`-д
 * жагсаагаагүй дэлгүүрт энэ модуль юу ч хийхгүй — DB рүү ч, сүлжээ рүү ч явахгүй. Hub тал мөн
 * төсөл бүрийн түлхүүрээр шалгана, тэгэхээр хоёр талын жагсаалт хоёулаа таарах ёстой.
 *
 * Тохиргоо env-д (DB-д биш): энэ бол эзний хоёр бүтээгдэхүүний хоорондын хувийн холболт,
 * Syncly-ийн бусад хэрэглэгчид зориулсан self-serve боломж биш. Нууц түлхүүр DB-д орохгүй.
 *
 * FAIL-SOFT: Hub унтарсан, удааширсан нь харилцагчид очих хариултыг саатуулах ёсгүй. Амжилтгүй
 * илгээлтийг `customers.hub_sync`-д тэмдэглэж, `retryFailedHubSyncs` (cron) дахин оролдоно.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { isMissingColumnError } from '@/lib/utils/optional-columns';
import { readLeadProfile, type LeadProfile } from '@/lib/leads/leadProfile';

const REQUEST_TIMEOUT_MS = 6000;
const MAX_ATTEMPTS = 8;
const GIVE_UP_COOLDOWN_MS = 60 * 60 * 1000;
const INQUIRY_SCAN = 40;
const MAX_QUESTIONS = 5;
const MAX_INTERESTS = 5;
const DEFAULT_APP_URL = 'https://www.syncly.mn';

// ── Тохиргоо ────────────────────────────────────────────────────────────────

export interface HubShopConfig {
    /** Hub-ийн `projects.id`. */
    projectId: string;
    /** Тухайн төслийн Bearer түлхүүр (Hub-ийн SYNCLY_LEAD_PROJECTS-тэй ижил). */
    secret: string;
}

export interface HubConfig {
    baseUrl: string;
    shops: Map<string, HubShopConfig>;
}

const shopsSchema = z.record(
    z.uuid(),
    z.object({ projectId: z.uuid(), secret: z.string().min(32) }).strict(),
);

/**
 * `VERTMON_HUB_URL` + `VERTMON_HUB_SHOPS` (`{ "<shops.id>": { projectId, secret } }`).
 * Тохируулаагүй эсвэл буруу хэлбэртэй бол null — холболт бүхэлдээ унтарна. Буруу тохиргоог
 * хагас ажиллуулснаас огт ажиллуулахгүй нь аюулгүй (буруу төсөл рүү лид явахаас сэргийлнэ).
 */
export function parseHubConfig(
    rawUrl: string | undefined = process.env.VERTMON_HUB_URL,
    rawShops: string | undefined = process.env.VERTMON_HUB_SHOPS,
): HubConfig | null {
    const url = rawUrl?.trim();
    const shops = rawShops?.trim();
    if (!url || !shops) return null;
    try {
        const parsedUrl = new URL(url);
        // Утас, нэр дамждаг тул зөвхөн https (localhost-оос бусад).
        const isLocal = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1';
        if (parsedUrl.protocol !== 'https:' && !isLocal) throw new Error('VERTMON_HUB_URL must be https');
        const parsed = shopsSchema.parse(JSON.parse(shops));
        const map = new Map(Object.entries(parsed).map(([shopId, cfg]) => [shopId.toLowerCase(), cfg]));
        if (map.size === 0) return null;
        return { baseUrl: parsedUrl.origin, shops: map };
    } catch (err) {
        logger.error('Vertmon Hub integration is misconfigured — disabled', {
            error: err instanceof Error ? err.message : String(err),
        });
        return null;
    }
}

/** Энэ дэлгүүр Hub-тай холбогдсон уу. */
export function hubConfigForShop(shopId: string, config: HubConfig | null = parseHubConfig()): (HubShopConfig & { baseUrl: string }) | null {
    const shop = config?.shops.get(shopId.toLowerCase());
    return shop && config ? { ...shop, baseUrl: config.baseUrl } : null;
}

// ── Payload ─────────────────────────────────────────────────────────────────

export interface HubLeadPayload {
    requestId: string;
    projectId: string;
    name?: string;
    phone: string;
    channel: 'messenger' | 'instagram';
    requirements?: {
        purpose?: LeadProfile['purpose'];
        propertyType?: string;
        districts?: string[];
        rooms?: number;
        areaMin?: number;
        budgetMin?: number;
        budgetMax?: number;
        paymentMethod?: LeadProfile['payment_method'];
        timeline?: string;
        note?: string;
    };
    interests?: string[];
    questions?: string[];
    conversationUrl?: string;
}

export interface HubLeadSource {
    customerId: string;
    name: string | null;
    phone: string;
    platform: string | null;
    profile: LeadProfile;
    /** Асуусан заруудын нэр, олон асуусан нь эхэндээ. */
    interests: string[];
    /** Харилцагчийн бичсэн сүүлийн асуултууд, шинэ нь эхэндээ. */
    questions: string[];
}

/** Hub-ийн API-ийн хүлээн авдаг хэлбэр. Хоосон талбарыг орхино (null илгээхгүй). */
export function buildHubLeadPayload(source: HubLeadSource, projectId: string, appUrl: string = process.env.NEXT_PUBLIC_APP_URL || DEFAULT_APP_URL): HubLeadPayload {
    const p = source.profile;
    const requirements: NonNullable<HubLeadPayload['requirements']> = {};
    if (p.purpose) requirements.purpose = p.purpose;
    if (p.property_type) requirements.propertyType = p.property_type.slice(0, 80);
    if (p.districts?.length) requirements.districts = p.districts.slice(0, 8).map((d) => d.slice(0, 60));
    if (p.rooms && Number.isInteger(p.rooms) && p.rooms >= 1 && p.rooms <= 30) requirements.rooms = p.rooms;
    if (p.area_min && p.area_min > 0) requirements.areaMin = p.area_min;
    if (p.budget_min && p.budget_min > 0) requirements.budgetMin = p.budget_min;
    if (p.budget_max && p.budget_max > 0) requirements.budgetMax = p.budget_max;
    if (p.payment_method) requirements.paymentMethod = p.payment_method;
    if (p.timeline) requirements.timeline = p.timeline.slice(0, 120);
    if (p.note) requirements.note = p.note.slice(0, 500);

    const payload: HubLeadPayload = {
        requestId: source.customerId,
        projectId,
        phone: source.phone.trim(),
        channel: source.platform === 'instagram' ? 'instagram' : 'messenger',
    };
    const name = source.name?.trim();
    if (name) payload.name = name.slice(0, 255);
    if (Object.keys(requirements).length > 0) payload.requirements = requirements;
    if (source.interests.length > 0) payload.interests = source.interests.slice(0, MAX_INTERESTS).map((i) => i.slice(0, 200));
    if (source.questions.length > 0) payload.questions = source.questions.slice(0, MAX_QUESTIONS).map((q) => q.slice(0, 500));
    // Hub зөвхөн https холбоос хүлээн авна.
    if (appUrl.startsWith('https://')) {
        payload.conversationUrl = `${appUrl.replace(/\/+$/, '')}/dashboard/inbox/${source.customerId}`;
    }
    return payload;
}

/**
 * Дахин илгээх эсэхийг шийдэх хурууны хээ. АСУУЛТУУД ОРОХГҮЙ: харилцагч мессеж бүрдээ шинэ
 * юм асуудаг тул тэднийг оруулбал Hub-ийн лидийн түүх мессеж бүрт нэг бичлэгээр дүүрнэ.
 * Нэр, утас, шаардлага, сонирхсон зар өөрчлөгдөхөд л дахин илгээнэ.
 */
export function hubPayloadFingerprint(payload: HubLeadPayload): string {
    const stable = {
        projectId: payload.projectId,
        name: payload.name ?? null,
        phone: payload.phone,
        requirements: payload.requirements
            ? Object.fromEntries(Object.entries(payload.requirements).sort(([a], [b]) => a.localeCompare(b)))
            : null,
        interests: payload.interests ? [...payload.interests].sort() : null,
    };
    return createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}

// ── Төлөв (`customers.hub_sync`) ────────────────────────────────────────────

export interface HubSyncState {
    status: 'ok' | 'failed';
    /** Hub-ийн лидийн id. */
    lead_id?: string | null;
    /** Амжилттай илгээсэн сүүлийн payload-ийн хурууны хээ. */
    hash?: string | null;
    /** Сүүлийн оролдлогын цаг (ISO). */
    at: string;
    attempts?: number;
    /** Сүүлийн алдаа: HTTP код эсвэл 'network' — нууц, хувийн мэдээлэлгүй. */
    error?: string | null;
}

export function readHubSyncState(value: unknown): HubSyncState | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    if ((v.status !== 'ok' && v.status !== 'failed') || typeof v.at !== 'string') return null;
    return v as unknown as HubSyncState;
}

// ── Илгээх ──────────────────────────────────────────────────────────────────

export type HubSyncOutcome =
    | { status: 'disabled' }
    | { status: 'unavailable' }
    | { status: 'no_phone' }
    | { status: 'unchanged' }
    | { status: 'sent'; leadId: string | null; duplicate: boolean }
    | { status: 'failed'; error: string }
    | { status: 'gave_up' };

interface CustomerRow {
    id: string;
    name: string | null;
    phone: string | null;
    platform: string | null;
    lead_profile: unknown;
    hub_sync: unknown;
}

/** Харилцагчийн асуусан зарууд ба сүүлийн асуултууд. Хүснэгт байхгүй бол хоосон. */
async function loadInquiryContext(shopId: string, customerId: string): Promise<{ interests: string[]; questions: string[] }> {
    const supabase = supabaseAdmin();
    const { data, error } = await supabase
        .from('listing_inquiries')
        .select('question, product_id, channel')
        .eq('shop_id', shopId)
        .eq('customer_id', customerId)
        .order('created_at', { ascending: false })
        .limit(INQUIRY_SCAN);
    if (error || !data) return { interests: [], questions: [] };

    const counts = new Map<string, number>();
    for (const row of data) if (row.product_id) counts.set(row.product_id, (counts.get(row.product_id) ?? 0) + 1);
    let interests: string[] = [];
    if (counts.size > 0) {
        const { data: products } = await supabase
            .from('products')
            .select('id, name')
            .eq('shop_id', shopId)
            .in('id', Array.from(counts.keys()));
        interests = (products ?? [])
            .sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || a.name.localeCompare(b.name))
            .map((p) => p.name as string);
    }
    // Товчны автомат текст хүний асуулт биш.
    const questions = data.filter((r) => r.channel !== 'button').map((r) => r.question as string);
    return { interests, questions };
}

async function saveState(customerId: string, state: HubSyncState): Promise<void> {
    const { error } = await supabaseAdmin().from('customers').update({ hub_sync: state }).eq('id', customerId);
    if (error) logger.warn('Vertmon Hub: could not save sync state', { error: error.message });
}

/**
 * Нэг сонирхогчийг Hub руу илгээнэ (шаардлагатай бол). Хэзээ ч throw хийхгүй.
 *
 * Ярианы эргэлт бүрийн төгсгөлд дуудагдана; ихэнх тохиолдолд нэг SELECT-ээр "өөрчлөгдөөгүй"
 * гэж буцна. Утасгүй хүн илгээгдэхгүй — Hub-д залгах боломжгүй лид хэрэггүй.
 */
export async function syncLeadToHub(shopId: string, customerId: string | null | undefined, options: { retry?: boolean } = {}): Promise<HubSyncOutcome> {
    try {
        const config = hubConfigForShop(shopId);
        if (!config || !customerId) return { status: 'disabled' };

        const { data, error } = await supabaseAdmin()
            .from('customers')
            .select('id, name, phone, platform, lead_profile, hub_sync')
            .eq('id', customerId)
            .eq('shop_id', shopId)
            .maybeSingle();
        if (error) {
            // hub_sync / lead_profile багана байхгүй = migration тавигдаагүй. Төлөв хадгалах
            // газаргүйгээр илгээвэл мессеж бүрт дахин илгээнэ, тиймээс огт илгээхгүй.
            if (isMissingColumnError(error)) {
                logger.warn('Vertmon Hub: migration 20261129140000 is not applied — sync skipped');
                return { status: 'unavailable' };
            }
            logger.warn('Vertmon Hub: customer read failed', { error: error.message });
            return { status: 'unavailable' };
        }
        const customer = data as CustomerRow | null;
        if (!customer?.phone?.trim()) return { status: 'no_phone' };

        const previous = readHubSyncState(customer.hub_sync);
        if (
            previous?.status === 'failed' &&
            (previous.attempts ?? 0) >= MAX_ATTEMPTS &&
            !options.retry &&
            Date.now() - Date.parse(previous.at) < GIVE_UP_COOLDOWN_MS
        ) {
            // Олон удаа бүтэлгүйтсэн (Hub унтарсан, түлхүүр буруу): ярианы эргэлт бүрт 6 секунд
            // хүлээлгэхгүй. Цагт нэг удаа л дахин оролдоно.
            return { status: 'gave_up' };
        }

        const context = await loadInquiryContext(shopId, customer.id);
        const payload = buildHubLeadPayload(
            {
                customerId: customer.id,
                name: customer.name,
                phone: customer.phone,
                platform: customer.platform,
                profile: readLeadProfile(customer.lead_profile),
                ...context,
            },
            config.projectId,
        );
        const hash = hubPayloadFingerprint(payload);
        if (previous?.status === 'ok' && previous.hash === hash) return { status: 'unchanged' };

        const now = new Date().toISOString();
        let failure: string;
        try {
            const response = await fetch(`${config.baseUrl}/api/integrations/syncly/leads`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.secret}` },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
            if (response.ok) {
                const body = (await response.json().catch(() => ({}))) as { leadId?: unknown; duplicate?: unknown };
                const leadId = typeof body.leadId === 'string' ? body.leadId : previous?.lead_id ?? null;
                await saveState(customer.id, { status: 'ok', lead_id: leadId, hash, at: now });
                logger.info('Vertmon Hub: lead synced', { shopId, customerId: customer.id, duplicate: body.duplicate === true });
                return { status: 'sent', leadId, duplicate: body.duplicate === true };
            }
            failure = `http_${response.status}`;
        } catch (err) {
            failure = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network';
        }

        await saveState(customer.id, {
            status: 'failed',
            lead_id: previous?.lead_id ?? null,
            // Амжилттай илгээсэн сүүлийн хээ хэвээр — дахин оролдоход өөрчлөлтийг зөв танина.
            hash: previous?.hash ?? null,
            at: now,
            attempts: (previous?.status === 'failed' ? previous.attempts ?? 0 : 0) + 1,
            error: failure,
        });
        logger.warn('Vertmon Hub: lead sync failed', { shopId, customerId: customer.id, error: failure });
        return { status: 'failed', error: failure };
    } catch (err) {
        logger.warn('Vertmon Hub: unexpected sync error', { error: err instanceof Error ? err.message : String(err) });
        return { status: 'failed', error: 'unexpected' };
    }
}

/**
 * Амжилтгүй болсон илгээлтүүдийг дахин оролдоно (cron). Холболт тохируулаагүй бол DB рүү
 * огт явахгүй. `MAX_ATTEMPTS` хүрсэн мөрийг орхино — эзэн тохиргоогоо засаад лидийн
 * самбараас харна.
 */
export async function retryFailedHubSyncs(limit = 25): Promise<{ retried: number; sent: number }> {
    const summary = { retried: 0, sent: 0 };
    try {
        const config = parseHubConfig();
        if (!config) return summary;

        const { data, error } = await supabaseAdmin()
            .from('customers')
            .select('id, shop_id, hub_sync')
            .in('shop_id', Array.from(config.shops.keys()))
            .eq('hub_sync->>status', 'failed')
            .limit(limit);
        if (error) {
            if (!isMissingColumnError(error)) logger.warn('Vertmon Hub: retry scan failed', { error: error.message });
            return summary;
        }

        for (const row of data ?? []) {
            if ((readHubSyncState(row.hub_sync)?.attempts ?? 0) >= MAX_ATTEMPTS) continue;
            summary.retried += 1;
            const outcome = await syncLeadToHub(row.shop_id as string, row.id as string, { retry: true });
            if (outcome.status === 'sent') summary.sent += 1;
        }
    } catch (err) {
        logger.warn('Vertmon Hub: retry failed', { error: err instanceof Error ? err.message : String(err) });
    }
    return summary;
}
