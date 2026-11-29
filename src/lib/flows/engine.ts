/**
 * Урсгалын хөдөлгүүр — цэвэр логик.
 *
 * Граф + үйл явдал (эхлэх / товч дарах / утас ирэх) → илгээх мессежүүд, хийх
 * үйлдлүүд, харилцагчийн шинэ байршил. DB ч, Meta API ч энд байхгүй: runtime
 * (`runtime.ts`) үр дүнг авч бодитоор илгээнэ. Ингэснээр урсгалын бүх зан
 * төлөв unit тесттэй.
 *
 * AI-ТАЙ ХАМТРАХ ДҮРЭМ (эзний сонголт): урсгал дундуур чөлөөт текст ирвэл AI
 * хариулна, дараа нь хөдөлгүүр хүлээж байсан товчнуудаа дахин санал болгоно
 * (`repromptFor`). Холбоогүй товч ч мөн адил: товчны нэрийг AI-д асуулт болгон
 * өгч, урсгал байрандаа үлдэнэ.
 */

import {
    encodeFlowPayload,
    MAX_BUTTONS,
    MAX_BUTTON_LABEL,
    MAX_LISTINGS,
    MAX_TEXT,
    type ChatFlow,
    type FlowButton,
    type FlowEdge,
    type FlowGraph,
    type FlowNode,
    type FlowSaveField,
    type FlowState,
} from './types';

/** Нэг гүйлтэд дамжих зангилааны дээд тоо — товчгүй мессежүүдийн гогцооноос хамгаална. */
export const MAX_STEPS = 12;
/** Чөлөөт текстийн дараа товчнуудыг дахин илгээх дээд тоо (залхаахгүйн тулд). */
export const MAX_RESENDS = 2;
/** Энэ хугацаанаас хойш байршлыг хүчингүйд тооцно (Meta-гийн 24 цагийн цонх). */
export const STATE_TTL_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_BUTTONS_TEXT = 'Сонголтоо хийнэ үү 👇';
export const DEFAULT_ASK_PHONE_TEXT = 'Утасны дугаараа үлдээнэ үү 📱';
export const DEFAULT_HANDOFF_TEXT = 'Манай менежер тантай удахгүй холбогдоно.';
export const REPROMPT_TEXT = 'Доорх сонголтоос үргэлжлүүлээрэй 👇';

export type FlowOutgoing =
    | { kind: 'text'; text: string }
    | { kind: 'buttons'; text: string; buttons: Array<{ title: string; payload: string }> }
    | { kind: 'listings'; productIds: string[] };

export type FlowEffect =
    | { kind: 'handoff'; text: string }
    | { kind: 'save'; field: FlowSaveField; value: string };

export interface FlowStepResult {
    outgoing: FlowOutgoing[];
    effects: FlowEffect[];
    /** Энэ гүйлтэд орсон зангилаанууд, дарааллаар (статистикт). */
    entered: string[];
    /** Харилцагч одоо хүлээж буй газар; `null` = урсгал дууссан. */
    state: FlowState | null;
    /** Тогтоогдсон бол: энэ текстийг AI-д хэрэглэгчийн мессеж болгон өг. */
    aiPrompt?: string;
}

const clean = (text: string | undefined): string => (text ?? '').trim().slice(0, MAX_TEXT);

function nodeById(graph: FlowGraph, id: string): FlowNode | undefined {
    return graph.nodes.find((n) => n.id === id);
}

/** Зангилааны анхдагч ("дараагийн") гаралтын холбоос. */
function defaultEdge(graph: FlowGraph, nodeId: string): FlowEdge | undefined {
    return graph.edges.find((e) => e.source === nodeId && (e.sourceHandle === null || e.sourceHandle === undefined));
}

function buttonEdge(graph: FlowGraph, nodeId: string, buttonId: string): FlowEdge | undefined {
    return graph.edges.find((e) => e.source === nodeId && e.sourceHandle === buttonId);
}

function validButtons(node: FlowNode): FlowButton[] {
    return (node.data.buttons ?? []).filter((b) => b.label?.trim()).slice(0, MAX_BUTTONS);
}

function buttonsMessage(flowId: string, node: FlowNode, text: string): FlowOutgoing {
    return {
        kind: 'buttons',
        text: text || DEFAULT_BUTTONS_TEXT,
        buttons: validButtons(node).map((b) => ({
            title: b.label.trim().slice(0, MAX_BUTTON_LABEL),
            payload: encodeFlowPayload(flowId, node.id, b.id),
        })),
    };
}

function waitingAt(flowId: string, nodeId: string, now: Date): FlowState {
    return { flow_id: flowId, node_id: nodeId, at: now.toISOString(), resends: 0 };
}

/** `fromNodeId`-аас эхлэн хүлээх эсвэл дуусах хүртэл гүйнэ. */
function run(flow: ChatFlow, fromNodeId: string | undefined, now: Date): FlowStepResult {
    const result: FlowStepResult = { outgoing: [], effects: [], entered: [], state: null };
    let currentId = fromNodeId;

    for (let step = 0; step < MAX_STEPS && currentId; step += 1) {
        const node = nodeById(flow.graph, currentId);
        if (!node) break;
        result.entered.push(node.id);
        const text = clean(node.data.text);

        switch (node.type) {
            case 'start':
                break;

            case 'message': {
                if (validButtons(node).length > 0) {
                    result.outgoing.push(buttonsMessage(flow.id, node, text));
                    result.state = waitingAt(flow.id, node.id, now);
                    return result;
                }
                if (text) result.outgoing.push({ kind: 'text', text });
                break;
            }

            case 'listings': {
                if (text) result.outgoing.push({ kind: 'text', text });
                const ids = (node.data.productIds ?? []).slice(0, MAX_LISTINGS);
                if (ids.length > 0) result.outgoing.push({ kind: 'listings', productIds: ids });
                break;
            }

            case 'ask_phone':
                result.outgoing.push({ kind: 'text', text: text || DEFAULT_ASK_PHONE_TEXT });
                result.state = waitingAt(flow.id, node.id, now);
                return result;

            case 'handoff': {
                const message = text || DEFAULT_HANDOFF_TEXT;
                result.outgoing.push({ kind: 'text', text: message });
                result.effects.push({ kind: 'handoff', text: message });
                return result;
            }

            case 'ai':
                // Урсгал дуусч, цаашдын яриаг AI авна.
                if (text) result.outgoing.push({ kind: 'text', text });
                return result;
        }

        currentId = defaultEdge(flow.graph, node.id)?.target;
    }

    return result;
}

/** Урсгалыг «Эхлэл» зангилаанаас эхлүүлнэ. */
export function startFlow(flow: ChatFlow, now: Date = new Date()): FlowStepResult {
    const start = flow.graph.nodes.find((n) => n.type === 'start');
    return run(flow, start?.id, now);
}

export interface ClickResult extends FlowStepResult {
    /** Дарагдсан товч (статистик, асуултын бүртгэлд). */
    button: FlowButton;
}

/**
 * Товч дарагдлаа. Товчны payload нь урсгал + зангилаа + товчийг өөртөө
 * агуулдаг тул хуучин мессеж дээрх товч ч зөв ажиллана (төлөвөөс хамаарахгүй).
 *
 * `null` = зангилаа эсвэл товч олдсонгүй (урсгал засагдсан). Дуудагч
 * урсгалыг эхнээс нь эхлүүлж, харилцагчийг мухардалд оруулахгүй.
 */
export function clickButton(flow: ChatFlow, nodeId: string, buttonId: string, now: Date = new Date()): ClickResult | null {
    const node = nodeById(flow.graph, nodeId);
    const button = node ? validButtons(node).find((b) => b.id === buttonId) : undefined;
    if (!node || !button) return null;

    const effects: FlowEffect[] = [];
    if (button.save?.value?.trim()) {
        effects.push({ kind: 'save', field: button.save.field, value: button.save.value.trim() });
    }

    const edge = buttonEdge(flow.graph, nodeId, buttonId);
    if (!edge) {
        // Холбоогүй товч: нэрийг нь AI-д асуулт болгон өгнө ("Үнэ" → AI үнийг
        // хариулна). Байршил хэвээр — AI хариулсны дараа товчнууд дахин гарна.
        return {
            outgoing: [],
            effects,
            entered: [],
            state: waitingAt(flow.id, nodeId, now),
            aiPrompt: button.label.trim(),
            button,
        };
    }

    const next = run(flow, edge.target, now);
    return { ...next, effects: [...effects, ...next.effects], button };
}

/** Байршил хүчинтэй хэвээр үү (TTL, урсгал таарч байгаа эсэх). */
export function isLiveState(state: FlowState | null, flow: ChatFlow | null | undefined, now: Date = new Date()): state is FlowState {
    if (!state || !flow || state.flow_id !== flow.id) return false;
    const age = now.getTime() - new Date(state.at).getTime();
    return Number.isFinite(age) && age >= 0 && age <= STATE_TTL_MS;
}

/** Харилцагч утас асуусан зангилаан дээр хүлээж байна уу. */
export function isAwaitingPhone(flow: ChatFlow, state: FlowState): boolean {
    return nodeById(flow.graph, state.node_id)?.type === 'ask_phone';
}

/** Утас ирлээ: `ask_phone` зангилаанаас цааш үргэлжлүүлнэ. */
export function resumeAfterPhone(flow: ChatFlow, state: FlowState, now: Date = new Date()): FlowStepResult {
    return run(flow, defaultEdge(flow.graph, state.node_id)?.target, now);
}

/**
 * AI чөлөөт текстэд хариулсны дараа: хүлээж байсан товчнуудыг дахин санал
 * болгоно. `null` = дахин илгээх зүйлгүй (товчгүй зангилаа, эсвэл аль хэдийн
 * `MAX_RESENDS` удаа илгээсэн).
 */
export function repromptFor(flow: ChatFlow, state: FlowState): { outgoing: FlowOutgoing; state: FlowState } | null {
    if (state.resends >= MAX_RESENDS) return null;
    const node = nodeById(flow.graph, state.node_id);
    if (!node || node.type !== 'message' || validButtons(node).length === 0) return null;
    return {
        outgoing: buttonsMessage(flow.id, node, REPROMPT_TEXT),
        state: { ...state, resends: state.resends + 1 },
    };
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().trim();

/**
 * Ирсэн мессежид аль урсгал эхлэх вэ.
 *   1. Түлхүүр үг таарсан идэвхтэй урсгал (хамгийн сүүлд зассан нь түрүүлнэ)
 *   2. Харилцагчийн анхны мессеж бол `first_message` урсгал
 * `manual` урсгал өөрөө эхэлдэггүй.
 */
export function matchTrigger(
    flows: ChatFlow[],
    input: { message: string; isFirstMessage: boolean },
): { flow: ChatFlow; reason: 'keyword' | 'first_message' } | null {
    const active = flows
        .filter((f) => f.is_active)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const text = normalize(input.message);

    if (text) {
        for (const flow of active) {
            if (flow.trigger_type !== 'keyword') continue;
            const hit = flow.trigger_keywords.some((k) => {
                const key = normalize(k);
                return key.length >= 2 && text.includes(key);
            });
            if (hit) return { flow, reason: 'keyword' };
        }
    }

    if (input.isFirstMessage) {
        const first = active.find((f) => f.trigger_type === 'first_message');
        if (first) return { flow: first, reason: 'first_message' };
    }

    return null;
}

// ── Засварлагчид зориулсан анхааруулга ──────────────────────────────────────

export interface FlowWarning {
    nodeId: string | null;
    message: string;
}

/**
 * Хадгалахад саад болохгүй ч харилцагчид муу туршлага өгөх зүйлс. Засварлагч
 * эдгээрийг зангилаан дээр шар тэмдгээр харуулна.
 */
export function lintFlow(graph: FlowGraph): FlowWarning[] {
    const warnings: FlowWarning[] = [];
    const start = graph.nodes.find((n) => n.type === 'start');
    if (!start) return [{ nodeId: null, message: '«Эхлэл» алхам алга' }];
    if (!defaultEdge(graph, start.id)) warnings.push({ nodeId: start.id, message: '«Эхлэл» юутай ч холбогдоогүй' });

    const reachable = new Set<string>();
    const queue = [start.id];
    while (queue.length > 0) {
        const id = queue.pop() as string;
        if (reachable.has(id)) continue;
        reachable.add(id);
        for (const e of graph.edges) if (e.source === id) queue.push(e.target);
    }

    for (const node of graph.nodes) {
        if (!reachable.has(node.id)) {
            warnings.push({ nodeId: node.id, message: 'Энэ алхам руу хүрэх зам алга' });
            continue;
        }
        const text = (node.data.text ?? '').trim();
        if (node.type === 'message') {
            const buttons = node.data.buttons ?? [];
            if (!text && buttons.length === 0) warnings.push({ nodeId: node.id, message: 'Хоосон мессеж' });
            if (buttons.some((b) => !b.label.trim())) warnings.push({ nodeId: node.id, message: 'Нэргүй товч байна' });
        }
        if (node.type === 'listings' && (node.data.productIds ?? []).length === 0) {
            warnings.push({ nodeId: node.id, message: 'Үзүүлэх зар сонгоогүй' });
        }
    }
    return warnings;
}
