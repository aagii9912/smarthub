/**
 * Урсгалын сервер тал: DB унших/бичих, Meta руу илгээх, үйлдэл гүйцэтгэх.
 *
 * Шийдвэр гаргах логик `engine.ts`-д (цэвэр, тесттэй). Энэ файл нь webhook-оос
 * дуудагдах гурван оролт өгнө:
 *   • `beginFlowTurn`   — текст мессеж ирлээ: урсгал өөрөө хариулах уу, AI юу
 *   • `handleFlowClick` — урсгалын товч дарагдлаа
 *   • тэдгээрийн буцаах `afterAi` — AI хариулсны дараа урсгалыг үргэлжлүүлнэ
 *
 * FAIL-SOFT: урсгалын алдаа харилцагчийг хариугүй үлдээх ёсгүй. Алдаа гарвал
 * "урсгал байхгүй" мэт аашилж, ердийн AI зам руу буцна. Migration тавигдаагүй
 * (хүснэгт / багана байхгүй) үед чимээгүй.
 */

import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { isMissingColumnError, isMissingRelationError } from '@/lib/utils/optional-columns';
import { extractMongolianPhone } from '@/lib/utils/phone';
import { sendPushNotification } from '@/lib/notifications';
import { sendButtonTemplate, sendImageGallery, sendTextMessage, type IgAuthType } from '@/lib/facebook/messenger';
import { classifyInquiry } from '@/lib/leads/inquiryTopics';
import { mergeLeadProfile, normalizeLeadRequirements, isEmptyLeadProfile, type LeadRequirementsInput } from '@/lib/leads/leadProfile';
import {
    clickButton,
    isAwaitingPhone,
    isLiveState,
    matchTrigger,
    repromptFor,
    resumeAfterPhone,
    startFlow,
    type FlowEffect,
    type FlowOutgoing,
    type FlowStepResult,
} from './engine';
import { readFlowGraph, readFlowState, type ChatFlow, type FlowSaveField, type FlowState } from './types';

// ── Контекст ────────────────────────────────────────────────────────────────

export interface FlowListing {
    id?: string;
    name: string;
    price: number;
    description?: string | null;
    images?: string[] | null;
    image_url?: string | null;
}

export interface FlowTurnContext {
    shopId: string;
    customerId: string;
    customerName?: string | null;
    recipientId: string;
    accessToken: string;
    authType?: IgAuthType;
    listings: FlowListing[];
    /** Зарын carousel-д "Захиалах" биш "Холбоо барих" товч гаргах эсэх. */
    leadMode: boolean;
}

// ── DB ──────────────────────────────────────────────────────────────────────

type FlowRow = Omit<ChatFlow, 'graph'> & { graph: unknown };

const FLOW_COLUMNS = 'id, shop_id, name, is_active, trigger_type, trigger_keywords, graph, created_at, updated_at';

function toFlow(row: FlowRow): ChatFlow {
    return { ...row, trigger_keywords: row.trigger_keywords ?? [], graph: readFlowGraph(row.graph) };
}

/** Дэлгүүрийн идэвхтэй урсгалууд. Хүснэгт байхгүй бол хоосон. */
export async function loadActiveFlows(shopId: string): Promise<ChatFlow[]> {
    const { data, error } = await supabaseAdmin()
        .from('chat_flows')
        .select(FLOW_COLUMNS)
        .eq('shop_id', shopId)
        .eq('is_active', true);
    if (error) {
        if (!isMissingRelationError(error)) logger.warn('loadActiveFlows failed', { error: error.message });
        return [];
    }
    return ((data ?? []) as FlowRow[]).map(toFlow);
}

/** Нэг урсгал (идэвхгүй ч байж болно — хуучин мессежийн товч ажиллах ёстой). */
export async function loadFlow(shopId: string, flowId: string): Promise<ChatFlow | null> {
    const { data, error } = await supabaseAdmin()
        .from('chat_flows')
        .select(FLOW_COLUMNS)
        .eq('shop_id', shopId)
        .eq('id', flowId)
        .maybeSingle();
    if (error || !data) return null;
    return toFlow(data as FlowRow);
}

/** Энэ харилцагчтай өмнө нь ярьж байсан уу (ярианы түүхэнд мөр бий юу). */
async function hasChatHistory(shopId: string, customerId: string): Promise<boolean> {
    const { count, error } = await supabaseAdmin()
        .from('chat_history')
        .select('id', { count: 'exact', head: true })
        .eq('shop_id', shopId)
        .eq('customer_id', customerId);
    // Мэдэхгүй бол "ярьж байсан" гэж үзнэ — эргэлзээтэй үед цэсээр дайрахгүй.
    return error ? true : (count ?? 0) > 0;
}

async function getFlowState(customerId: string): Promise<FlowState | null> {
    const { data, error } = await supabaseAdmin()
        .from('customers')
        .select('flow_state')
        .eq('id', customerId)
        .maybeSingle();
    if (error) return null;
    return readFlowState(data?.flow_state);
}

async function setFlowState(customerId: string, state: FlowState | null): Promise<void> {
    const { error } = await supabaseAdmin().from('customers').update({ flow_state: state }).eq('id', customerId);
    if (error && !isMissingColumnError(error)) {
        logger.warn('setFlowState failed', { error: error.message });
    }
}

async function logEvents(
    ctx: FlowTurnContext,
    flowId: string,
    entered: string[],
    click?: { nodeId: string; buttonId: string },
): Promise<void> {
    const base = { shop_id: ctx.shopId, flow_id: flowId, customer_id: ctx.customerId };
    const rows = [
        ...(click ? [{ ...base, event: 'click', node_id: click.nodeId, button_id: click.buttonId }] : []),
        ...entered.map((nodeId) => ({ ...base, event: 'enter', node_id: nodeId, button_id: null })),
    ];
    if (rows.length === 0) return;
    const { error } = await supabaseAdmin().from('chat_flow_events').insert(rows);
    if (error && !isMissingRelationError(error)) {
        logger.warn('flow events insert failed', { error: error.message });
    }
}

// ── Илгээх ──────────────────────────────────────────────────────────────────

function listingImage(listing: FlowListing): string | null {
    return listing.images?.[0] || listing.image_url || null;
}

/** Хөдөлгүүрийн гаргасан мессежүүдийг дарааллаар нь Meta руу илгээнэ. */
async function deliver(ctx: FlowTurnContext, outgoing: FlowOutgoing[]): Promise<string> {
    const transcript: string[] = [];
    for (const item of outgoing) {
        if (item.kind === 'text') {
            await sendTextMessage({
                recipientId: ctx.recipientId,
                message: item.text,
                pageAccessToken: ctx.accessToken,
                authType: ctx.authType,
            });
            transcript.push(item.text);
        } else if (item.kind === 'buttons') {
            await sendButtonTemplate({
                recipientId: ctx.recipientId,
                text: item.text,
                buttons: item.buttons.map((b) => ({ type: 'postback' as const, title: b.title, payload: b.payload })),
                pageAccessToken: ctx.accessToken,
                authType: ctx.authType,
            });
            transcript.push(`${item.text}\n${item.buttons.map((b) => `[${b.title}]`).join(' ')}`);
        } else {
            // Carousel-д зурагтай зар л орно (Meta image_url шаарддаг); эзэн
            // устгасан эсвэл зураггүй зарыг чимээгүй алгасна.
            const cards = item.productIds
                .map((id) => ctx.listings.find((l) => l.id === id))
                .filter((l): l is FlowListing => !!l && !!listingImage(l))
                .map((l) => ({
                    name: l.name,
                    price: Number(l.price) || 0,
                    imageUrl: listingImage(l) as string,
                    description: l.description ? l.description.slice(0, 60) : undefined,
                }));
            if (cards.length === 0) continue;
            await sendImageGallery({
                recipientId: ctx.recipientId,
                products: cards,
                pageAccessToken: ctx.accessToken,
                leadMode: ctx.leadMode,
                authType: ctx.authType,
            });
            transcript.push(`[Зар: ${cards.map((c) => c.name).join(', ')}]`);
        }
    }
    return transcript.join('\n');
}

// ── Үйлдэл ──────────────────────────────────────────────────────────────────

/** Товчны «хадгалах» талбарыг `save_lead_requirements`-тэй ижил хэлбэрт буулгана. */
function saveInput(field: FlowSaveField, value: string): LeadRequirementsInput {
    switch (field) {
        case 'rooms':
            return { rooms: value.replace(/[^\d.]/g, '') };
        case 'district':
            return { districts: [value] };
        case 'budget_max':
            return { budget_max: value.replace(/[^\d.]/g, '') };
        case 'payment_method':
            return { payment_method: value };
        case 'purpose':
            return { purpose: value };
        case 'property_type':
            return { property_type: value };
    }
}

async function applyEffects(ctx: FlowTurnContext, effects: FlowEffect[]): Promise<void> {
    const supabase = supabaseAdmin();

    const saves = effects.filter((e): e is Extract<FlowEffect, { kind: 'save' }> => e.kind === 'save');
    if (saves.length > 0) {
        let update = {};
        for (const s of saves) update = { ...update, ...normalizeLeadRequirements(saveInput(s.field, s.value)) };
        if (!isEmptyLeadProfile(update)) {
            const { data, error } = await supabase
                .from('customers')
                .select('lead_profile')
                .eq('id', ctx.customerId)
                .maybeSingle();
            // lead_profile багана өөр migration-оор ирдэг — байхгүй бол алгасна.
            if (!error) {
                await supabase
                    .from('customers')
                    .update({ lead_profile: mergeLeadProfile(data?.lead_profile, update) })
                    .eq('id', ctx.customerId);
            } else if (!isMissingColumnError(error)) {
                logger.warn('flow save effect failed', { error: error.message });
            }
        }
    }

    if (effects.some((e) => e.kind === 'handoff')) {
        await sendPushNotification(ctx.shopId, {
            title: '🔴 Менежертэй холбогдох хүсэлт',
            body: `${ctx.customerName || 'Харилцагч'} урсгалаар дамжин менежер хүслээ`,
            url: `/dashboard/inbox/${ctx.customerId}`,
            tag: `flow-handoff-${ctx.customerId}`,
        }).catch((err: unknown) => logger.warn('flow handoff push failed', { error: String(err) }));
    }
}

/** Хөдөлгүүрийн нэг алхмын үр дүнг бодитоор гүйцэтгэнэ. Илгээсэн текстийг буцаана. */
async function execute(
    ctx: FlowTurnContext,
    flow: ChatFlow,
    result: FlowStepResult,
    click?: { nodeId: string; buttonId: string },
): Promise<string> {
    const transcript = await deliver(ctx, result.outgoing);
    await Promise.all([
        setFlowState(ctx.customerId, result.state),
        applyEffects(ctx, result.effects),
        logEvents(ctx, flow.id, result.entered, click),
    ]);
    return transcript;
}

// ── Webhook-ийн оролтууд ────────────────────────────────────────────────────

export interface FlowTurn {
    /** true = урсгал өөрөө хариуллаа, AI-г дуудах шаардлагагүй. */
    handled: boolean;
    /** `handled` үед харилцагчид илгээсэн текст (ярианы түүхэнд). */
    reply?: string;
    /** AI хариулсны ДАРАА дуудна: урсгалыг эхлүүлэх эсвэл товчнуудыг дахин санал болгоно. */
    afterAi?: () => Promise<void>;
}

const NOT_HANDLED: FlowTurn = { handled: false };

/** `afterAi`-г fail-soft болгож боох — AI аль хэдийн хариулсан, алдаа үүнийг эвдэхгүй. */
function safely(label: string, fn: () => Promise<unknown>): () => Promise<void> {
    return async () => {
        try {
            await fn();
        } catch (err) {
            logger.warn(`flow ${label} failed`, { error: err instanceof Error ? err.message : String(err) });
        }
    };
}

/**
 * Текст мессеж ирлээ. Дараалал:
 *   1. Утас асуусан алхам дээр хүлээж байгаад утас ирвэл → урсгал үргэлжилнэ
 *   2. Түлхүүр үг таарвал → урсгал эхэлнэ
 *   3. Анхны мессеж: мэндчилгээ бол урсгал эхэлнэ; тодорхой асуулт бол эхлээд
 *      AI хариулж, ДАРАА нь урсгал эхэлнэ (асуултыг нь цэсээр дарж болохгүй)
 *   4. Урсгал дундуур чөлөөт текст → AI хариулж, дараа нь товчнууд дахин гарна
 */
export async function beginFlowTurn(
    ctx: FlowTurnContext,
    input: { message: string; isFirstMessage: boolean },
): Promise<FlowTurn> {
    try {
        const flows = await loadActiveFlows(ctx.shopId);
        const state = await getFlowState(ctx.customerId);
        if (flows.length === 0 && !state) return NOT_HANDLED;

        const now = new Date();
        // Хүлээж буй урсгал идэвхгүй болсон байж болно — тэгсэн ч дуусгах ёстой.
        const current = state
            ? flows.find((f) => f.id === state.flow_id) ?? (await loadFlow(ctx.shopId, state.flow_id))
            : null;
        const live = isLiveState(state, current, now) ? state : null;

        if (live && current && isAwaitingPhone(current, live) && extractMongolianPhone(input.message)) {
            const reply = await execute(ctx, current, resumeAfterPhone(current, live, now));
            return { handled: true, reply };
        }

        // `message_count` сар бүр тэглэгддэг тул дангаараа "анхны мессеж" гэж
        // итгэж болохгүй — эс бол байнгын харилцагч сар бүрийн эхэнд цэс авна.
        // Ярианы түүхээр баталгаажуулна (зөвхөн тийм урсгал байгаа үед л асууна).
        const mayBeFirst =
            input.isFirstMessage && flows.some((f) => f.trigger_type === 'first_message');
        const isFirstMessage = mayBeFirst ? !(await hasChatHistory(ctx.shopId, ctx.customerId)) : false;

        const trigger = matchTrigger(flows, { message: input.message, isFirstMessage });
        if (trigger?.reason === 'keyword') {
            return { handled: true, reply: await execute(ctx, trigger.flow, startFlow(trigger.flow, now)) };
        }
        if (trigger?.reason === 'first_message') {
            if (!classifyInquiry(input.message)) {
                return { handled: true, reply: await execute(ctx, trigger.flow, startFlow(trigger.flow, now)) };
            }
            return {
                handled: false,
                afterAi: safely('start-after-ai', () => execute(ctx, trigger.flow, startFlow(trigger.flow, new Date()))),
            };
        }

        if (live && current) {
            const reprompt = repromptFor(current, live);
            if (reprompt) {
                return {
                    handled: false,
                    afterAi: safely('reprompt', async () => {
                        await deliver(ctx, [reprompt.outgoing]);
                        await setFlowState(ctx.customerId, reprompt.state);
                    }),
                };
            }
        }

        return NOT_HANDLED;
    } catch (err) {
        logger.warn('beginFlowTurn failed — falling back to AI', { error: err instanceof Error ? err.message : String(err) });
        return NOT_HANDLED;
    }
}

export interface FlowClickOutcome {
    /** Дарагдсан товчны нэр — ярианы түүх, асуултын бүртгэлд "хэрэглэгчийн мессеж". */
    label: string;
    /** Урсгалын илгээсэн текст (AI-д шилжүүлсэн бол хоосон). */
    reply: string;
    /** Тогтоогдсон бол: энэ текстийг AI-д өг (холбоогүй товч). */
    aiPrompt?: string;
    afterAi?: () => Promise<void>;
}

/**
 * Урсгалын товч дарагдлаа. `null` = урсгал олдсонгүй (устгагдсан) — дуудагч
 * payload-ыг ердийн замаар боловсруулна.
 */
export async function handleFlowClick(
    ctx: FlowTurnContext,
    click: { flowId: string; nodeId: string; buttonId: string },
): Promise<FlowClickOutcome | null> {
    try {
        const flow = await loadFlow(ctx.shopId, click.flowId);
        if (!flow) return null;

        const now = new Date();
        const result = clickButton(flow, click.nodeId, click.buttonId, now);
        if (!result) {
            // Урсгал засагдаж, энэ товч байхгүй болсон. Мухардуулахгүй — эхнээс нь.
            const reply = await execute(ctx, flow, startFlow(flow, now));
            return { label: '', reply };
        }

        const reply = await execute(ctx, flow, result, { nodeId: click.nodeId, buttonId: click.buttonId });
        if (!result.aiPrompt) return { label: result.button.label, reply };

        const waiting = result.state;
        return {
            label: result.button.label,
            reply,
            aiPrompt: result.aiPrompt,
            afterAi: safely('reprompt-after-button', async () => {
                const reprompt = waiting ? repromptFor(flow, waiting) : null;
                if (!reprompt) return;
                await deliver(ctx, [reprompt.outgoing]);
                await setFlowState(ctx.customerId, reprompt.state);
            }),
        };
    } catch (err) {
        logger.warn('handleFlowClick failed', { error: err instanceof Error ? err.message : String(err) });
        return null;
    }
}
