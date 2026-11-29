/**
 * Товчтой мессежийн урсгал (ManyChat маягийн) — графын төрөл ба шалгалт.
 *
 * Урсгал = зангилаа (node) + холбоос (edge). Эзэн canvas дээр зурж, харилцагч
 * товч дарахад хөдөлгүүр (`engine.ts`) холбоосоор дараагийн зангилаа руу явна.
 * AI-тай хамт амьдарна: урсгал дундуур чөлөөт текст ирвэл AI хариулж, урсгал
 * зогссон газраасаа үргэлжилнэ.
 *
 * Энэ файл client болон server хоёуланд импортлогдоно — зөвхөн төрөл, Zod,
 * тогтмол. DB, сүлжээ байхгүй.
 */

import { z } from 'zod';

// ── Meta-гийн хязгаарууд ────────────────────────────────────────────────────
/** Button template: хамгийн ихдээ 3 товч. */
export const MAX_BUTTONS = 3;
/** Товчны гарчиг: 20 тэмдэгт (хэтэрвэл Meta тасална). */
export const MAX_BUTTON_LABEL = 20;
/** Button template-ийн текст: 640 тэмдэгт. */
export const MAX_TEXT = 640;
/** Generic template (carousel): хамгийн ихдээ 10 элемент. */
export const MAX_LISTINGS = 10;
export const MAX_NODES = 60;

export const FLOW_NODE_TYPES = ['start', 'message', 'listings', 'ask_phone', 'handoff', 'ai'] as const;
export type FlowNodeType = (typeof FLOW_NODE_TYPES)[number];

export const FLOW_TRIGGER_TYPES = ['first_message', 'keyword', 'manual'] as const;
export type FlowTriggerType = (typeof FLOW_TRIGGER_TYPES)[number];

/**
 * Товч дарахад сонирхогчийн шаардлагад (`customers.lead_profile`) бичих утга.
 * "2 өрөө", "Зээлээр" гэх мэт товч нь асуулт биш, ХАРИУЛТ — тайлангийн "эрэлт"
 * хэсэгт шууд, алдаагүй орно.
 */
export const FLOW_SAVE_FIELDS = ['rooms', 'district', 'payment_method', 'purpose', 'budget_max', 'property_type'] as const;
export type FlowSaveField = (typeof FLOW_SAVE_FIELDS)[number];

export interface FlowButton {
    id: string;
    label: string;
    save?: { field: FlowSaveField; value: string } | null;
}

// `type` (interface биш): canvas сан (React Flow) зангилааны data-г
// `Record<string, unknown>`-д оноодог бөгөөд interface-д далд index signature
// байдаггүй тул таарахгүй.
export type FlowNodeData = {
    /** message / ask_phone / handoff / ai / listings (оршил текст) */
    text?: string;
    /** message */
    buttons?: FlowButton[];
    /** listings — үзүүлэх заруудын `products.id` */
    productIds?: string[];
};

export interface FlowNode {
    id: string;
    type: FlowNodeType;
    position: { x: number; y: number };
    data: FlowNodeData;
}

export interface FlowEdge {
    id: string;
    source: string;
    /** Товчны id; `null` бол зангилааны "дараагийн" (анхдагч) гаралт. */
    sourceHandle?: string | null;
    target: string;
}

export interface FlowGraph {
    nodes: FlowNode[];
    edges: FlowEdge[];
}

export interface ChatFlow {
    id: string;
    shop_id: string;
    name: string;
    is_active: boolean;
    trigger_type: FlowTriggerType;
    trigger_keywords: string[];
    graph: FlowGraph;
    created_at: string;
    updated_at: string;
}

/** Харилцагчийн урсгал доторх байршил — `customers.flow_state`. */
export interface FlowState {
    flow_id: string;
    node_id: string;
    /** Энэ зангилаанд хүрсэн цаг (ISO). */
    at: string;
    /** Чөлөөт текстийн дараа товчнуудыг хэдэн удаа дахин илгээсэн. */
    resends: number;
}

// ── Zod ─────────────────────────────────────────────────────────────────────

const idSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'ID буруу');

const buttonSchema = z.object({
    id: idSchema,
    label: z.string().trim().min(1, 'Товчны нэр хоосон').max(MAX_BUTTON_LABEL, `Товчны нэр ${MAX_BUTTON_LABEL} тэмдэгтээс хэтрэхгүй`),
    save: z
        .object({
            field: z.enum(FLOW_SAVE_FIELDS),
            value: z.string().trim().min(1).max(80),
        })
        .nullable()
        .optional(),
});

const nodeSchema = z.object({
    id: idSchema,
    type: z.enum(FLOW_NODE_TYPES),
    position: z.object({ x: z.number().finite(), y: z.number().finite() }),
    data: z.object({
        text: z.string().max(MAX_TEXT, `Текст ${MAX_TEXT} тэмдэгтээс хэтрэхгүй`).optional(),
        buttons: z.array(buttonSchema).max(MAX_BUTTONS, `Нэг мессежид ${MAX_BUTTONS} хүртэл товч`).optional(),
        productIds: z.array(z.string().uuid()).max(MAX_LISTINGS, `${MAX_LISTINGS} хүртэл зар`).optional(),
    }),
});

const edgeSchema = z.object({
    id: z.string().min(1).max(200),
    source: idSchema,
    sourceHandle: idSchema.nullable().optional(),
    target: idSchema,
});

export const flowGraphSchema = z
    .object({
        nodes: z.array(nodeSchema).max(MAX_NODES, `${MAX_NODES} хүртэл алхам`),
        edges: z.array(edgeSchema).max(MAX_NODES * 4),
    })
    .superRefine((graph, ctx) => {
        const ids = new Set<string>();
        for (const n of graph.nodes) {
            if (ids.has(n.id)) ctx.addIssue({ code: 'custom', message: `Давхардсан алхам: ${n.id}` });
            ids.add(n.id);
        }
        const starts = graph.nodes.filter((n) => n.type === 'start');
        if (starts.length !== 1) ctx.addIssue({ code: 'custom', message: 'Яг нэг «Эхлэл» алхам байх ёстой' });
        for (const e of graph.edges) {
            if (!ids.has(e.source) || !ids.has(e.target)) {
                ctx.addIssue({ code: 'custom', message: 'Холбоос байхгүй алхам руу зааж байна' });
            }
        }
    });

export const flowUpsertSchema = z.object({
    name: z.string().trim().min(1, 'Нэр оруулна уу').max(80),
    is_active: z.boolean().optional(),
    trigger_type: z.enum(FLOW_TRIGGER_TYPES).optional(),
    trigger_keywords: z.array(z.string().trim().min(2).max(40)).max(20).optional(),
    graph: flowGraphSchema.optional(),
});

export type FlowUpsertInput = z.infer<typeof flowUpsertSchema>;

// ── Товчны payload ──────────────────────────────────────────────────────────

const PAYLOAD_PREFIX = 'FLOW:';

/** `FLOW:<flowId>:<nodeId>:<buttonId>` — Meta-гийн postback payload (≤1000 тэмдэгт). */
export function encodeFlowPayload(flowId: string, nodeId: string, buttonId: string): string {
    return `${PAYLOAD_PREFIX}${flowId}:${nodeId}:${buttonId}`;
}

export function decodeFlowPayload(payload: string): { flowId: string; nodeId: string; buttonId: string } | null {
    if (!payload.startsWith(PAYLOAD_PREFIX)) return null;
    const [flowId, nodeId, buttonId, ...rest] = payload.slice(PAYLOAD_PREFIX.length).split(':');
    if (!flowId || !nodeId || !buttonId || rest.length > 0) return null;
    return { flowId, nodeId, buttonId };
}

/** Stored JSONB → `FlowGraph`; буруу хэлбэртэй бол хоосон граф. */
export function readFlowGraph(value: unknown): FlowGraph {
    const parsed = flowGraphSchema.safeParse(value);
    if (parsed.success) return parsed.data as FlowGraph;
    // Хадгалагдсан граф дүрэм чангарсны дараа шалгалт давахгүй болж магадгүй —
    // хөдөлгүүр тэгсэн ч ажиллах боломжтой хэсгийг нь уншина.
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const v = value as { nodes?: unknown; edges?: unknown };
        return {
            nodes: Array.isArray(v.nodes) ? (v.nodes as FlowNode[]) : [],
            edges: Array.isArray(v.edges) ? (v.edges as FlowEdge[]) : [],
        };
    }
    return { nodes: [], edges: [] };
}

export function readFlowState(value: unknown): FlowState | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    if (typeof v.flow_id !== 'string' || typeof v.node_id !== 'string' || typeof v.at !== 'string') return null;
    return { flow_id: v.flow_id, node_id: v.node_id, at: v.at, resends: typeof v.resends === 'number' ? v.resends : 0 };
}
