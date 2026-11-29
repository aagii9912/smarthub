import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ChatFlow, FlowEdge, FlowNode, FlowState } from '../types';

// ─── Хуурамч DB ─────────────────────────────────────────────────
const db: {
    flows: ChatFlow[];
    flowsMissing: boolean;
    customer: { flow_state: FlowState | null; lead_profile: unknown };
    historyCount: number;
    events: Array<Record<string, unknown>>;
} = { flows: [], flowsMissing: false, customer: { flow_state: null, lead_profile: {} }, historyCount: 0, events: [] };

vi.mock('@/lib/supabase', () => ({
    supabaseAdmin: vi.fn(() => ({
        from: vi.fn((table: string) => {
            const filters: Record<string, unknown> = {};
            let op: 'select' | 'update' | 'insert' = 'select';
            let payload: unknown;

            const resolve = () => {
                if (table === 'chat_flows') {
                    if (db.flowsMissing) return { data: null, error: { code: '42P01', message: 'relation "chat_flows" does not exist' } };
                    if (filters.id) return { data: db.flows.find((f) => f.id === filters.id) ?? null, error: null };
                    return { data: db.flows.filter((f) => f.is_active), error: null };
                }
                if (table === 'customers') {
                    if (op === 'update') {
                        Object.assign(db.customer, payload as object);
                        return { error: null };
                    }
                    return { data: { ...db.customer }, error: null };
                }
                if (table === 'chat_history') return { count: db.historyCount, error: null };
                if (table === 'chat_flow_events') {
                    db.events.push(...(payload as Array<Record<string, unknown>>));
                    return { error: null };
                }
                return { data: null, error: null };
            };

            const builder = {
                select: () => builder,
                update: (p: unknown) => ((op = 'update'), (payload = p), builder),
                insert: (p: unknown) => ((op = 'insert'), (payload = p), builder),
                eq: (col: string, val: unknown) => ((filters[col] = val), builder),
                maybeSingle: async () => resolve(),
                then: (ok: (v: unknown) => unknown) => Promise.resolve(resolve()).then(ok),
            };
            return builder;
        }),
    })),
}));
vi.mock('@/lib/utils/logger', () => ({
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock('@/lib/notifications', () => ({ sendPushNotification: vi.fn().mockResolvedValue({ success: 1, failed: 0 }) }));
vi.mock('@/lib/facebook/messenger', () => ({
    sendTextMessage: vi.fn().mockResolvedValue({}),
    sendButtonTemplate: vi.fn().mockResolvedValue({}),
    sendImageGallery: vi.fn().mockResolvedValue({}),
}));

import { beginFlowTurn, handleFlowClick, type FlowTurnContext } from '../runtime';
import { sendButtonTemplate, sendImageGallery, sendTextMessage } from '@/lib/facebook/messenger';
import { sendPushNotification } from '@/lib/notifications';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';

const node = (id: string, type: FlowNode['type'], data: FlowNode['data'] = {}): FlowNode => ({ id, type, position: { x: 0, y: 0 }, data });
const edge = (source: string, target: string, sourceHandle: string | null = null): FlowEdge => ({
    id: `${source}-${sourceHandle ?? 'next'}-${target}`,
    source,
    sourceHandle,
    target,
});

function makeFlow(over: Partial<ChatFlow> = {}): ChatFlow {
    return {
        id: 'flow1',
        shop_id: 's1',
        name: 'Цэс',
        is_active: true,
        trigger_type: 'first_message',
        trigger_keywords: [],
        graph: {
            nodes: [
                node('start', 'start'),
                node('menu', 'message', {
                    text: 'Юу сонирхож байна?',
                    buttons: [
                        { id: 'b1', label: 'Байр үзэх', save: { field: 'rooms', value: '2 өрөө' } },
                        { id: 'b2', label: 'Менежер' },
                        { id: 'b3', label: 'Үнэ' },
                    ],
                }),
                node('list', 'listings', { productIds: [P1, P2] }),
                node('phone', 'ask_phone', { text: 'Утсаа үлдээнэ үү' }),
                node('mgr', 'handoff', { text: 'Менежер залгана.' }),
            ],
            edges: [edge('start', 'menu'), edge('menu', 'list', 'b1'), edge('list', 'phone'), edge('menu', 'mgr', 'b2'), edge('phone', 'mgr')],
        },
        created_at: '2026-11-01T00:00:00.000Z',
        updated_at: '2026-11-01T00:00:00.000Z',
        ...over,
    };
}

const ctx: FlowTurnContext = {
    shopId: 's1',
    customerId: 'c1',
    customerName: 'Бат',
    recipientId: 'psid',
    accessToken: 'token',
    listings: [
        { id: P1, name: 'Ривер Гарден', price: 245_000_000, images: ['https://x/1.jpg'] },
        // Зураггүй зар carousel-д орохгүй.
        { id: P2, name: 'Зураггүй', price: 0, images: [] },
    ],
    leadMode: true,
};

const liveState = (nodeId: string, resends = 0): FlowState => ({
    flow_id: 'flow1',
    node_id: nodeId,
    at: new Date().toISOString(),
    resends,
});

beforeEach(() => {
    db.flows = [makeFlow()];
    db.flowsMissing = false;
    db.customer = { flow_state: null, lead_profile: {} };
    db.historyCount = 0;
    db.events = [];
    vi.clearAllMocks();
});

describe('beginFlowTurn', () => {
    it('урсгалгүй дэлгүүрт юу ч хийхгүй', async () => {
        db.flows = [];
        const turn = await beginFlowTurn(ctx, { message: 'Сайн байна уу', isFirstMessage: true });
        expect(turn).toEqual({ handled: false });
        expect(sendButtonTemplate).not.toHaveBeenCalled();
    });

    it('migration тавигдаагүй (хүснэгт алга) үед AI зам руу буцна', async () => {
        db.flowsMissing = true;
        const turn = await beginFlowTurn(ctx, { message: 'цэс', isFirstMessage: true });
        expect(turn.handled).toBe(false);
    });

    it('анхны мессеж мэндчилгээ бол урсгал өөрөө хариулна', async () => {
        const turn = await beginFlowTurn(ctx, { message: 'Сайн байна уу', isFirstMessage: true });

        expect(turn.handled).toBe(true);
        expect(turn.reply).toContain('Юу сонирхож байна?');
        expect(sendButtonTemplate).toHaveBeenCalledTimes(1);
        expect(vi.mocked(sendButtonTemplate).mock.calls[0][0].buttons).toEqual([
            { type: 'postback', title: 'Байр үзэх', payload: 'FLOW:flow1:menu:b1' },
            { type: 'postback', title: 'Менежер', payload: 'FLOW:flow1:menu:b2' },
            { type: 'postback', title: 'Үнэ', payload: 'FLOW:flow1:menu:b3' },
        ]);
        expect(db.customer.flow_state).toMatchObject({ flow_id: 'flow1', node_id: 'menu' });
        expect(db.events.map((e) => `${e.event}:${e.node_id}`)).toEqual(['enter:start', 'enter:menu']);
    });

    it('анхны мессеж тодорхой асуулт бол эхлээд AI, ДАРАА нь урсгал', async () => {
        const turn = await beginFlowTurn(ctx, { message: 'Ривер Гарден үнэ хэд вэ', isFirstMessage: true });

        expect(turn.handled).toBe(false);
        expect(sendButtonTemplate).not.toHaveBeenCalled();
        await turn.afterAi?.();
        expect(sendButtonTemplate).toHaveBeenCalledTimes(1);
        expect(db.customer.flow_state).toMatchObject({ node_id: 'menu' });
    });

    it('message_count 0 ч өмнөх яриа байвал "анхны мессеж" биш', async () => {
        db.historyCount = 12;
        const turn = await beginFlowTurn(ctx, { message: 'Сайн байна уу', isFirstMessage: true });
        expect(turn).toEqual({ handled: false });
    });

    it('түлхүүр үг урсгалыг хэзээ ч эхлүүлнэ', async () => {
        db.flows = [makeFlow({ trigger_type: 'keyword', trigger_keywords: ['цэс'] })];
        db.historyCount = 5;
        const turn = await beginFlowTurn(ctx, { message: 'ЦЭС үзье', isFirstMessage: false });
        expect(turn.handled).toBe(true);
        expect(sendButtonTemplate).toHaveBeenCalledTimes(1);
    });

    it('урсгал дундуур чөлөөт текст: AI хариулсны дараа товчнууд дахин гарна', async () => {
        db.customer.flow_state = liveState('menu');
        db.historyCount = 3;

        const turn = await beginFlowTurn(ctx, { message: 'зогсоол байгаа юу', isFirstMessage: false });
        expect(turn.handled).toBe(false);
        expect(sendButtonTemplate).not.toHaveBeenCalled();

        await turn.afterAi?.();
        expect(sendButtonTemplate).toHaveBeenCalledTimes(1);
        expect(vi.mocked(sendButtonTemplate).mock.calls[0][0].text).toContain('үргэлжлүүлээрэй');
        expect(db.customer.flow_state).toMatchObject({ node_id: 'menu', resends: 1 });
    });

    it('хоёр удаа сануулсны дараа дахиж залхаахгүй', async () => {
        db.customer.flow_state = liveState('menu', 2);
        const turn = await beginFlowTurn(ctx, { message: 'өөр асуулт байна уу', isFirstMessage: false });
        expect(turn).toEqual({ handled: false });
    });

    it('хуучирсан (24ц+) байршлыг үл тооно', async () => {
        db.customer.flow_state = { ...liveState('menu'), at: new Date(Date.now() - 30 * 3600_000).toISOString() };
        const turn = await beginFlowTurn(ctx, { message: 'зогсоол байгаа юу', isFirstMessage: false });
        expect(turn).toEqual({ handled: false });
    });

    it('утас асуусан алхам дээр утас ирвэл урсгал үргэлжилж менежерт мэдэгдэнэ', async () => {
        db.customer.flow_state = liveState('phone');
        const turn = await beginFlowTurn(ctx, { message: 'миний дугаар 99112233', isFirstMessage: false });

        expect(turn.handled).toBe(true);
        expect(sendTextMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'Менежер залгана.' }));
        expect(sendPushNotification).toHaveBeenCalledTimes(1);
        expect(db.customer.flow_state).toBeNull();
    });

    it('утас асуусан алхам дээр утасгүй текст ирвэл AI хариулна', async () => {
        db.customer.flow_state = liveState('phone');
        const turn = await beginFlowTurn(ctx, { message: 'яагаад хэрэгтэй юм', isFirstMessage: false });
        expect(turn).toEqual({ handled: false });
        expect(sendTextMessage).not.toHaveBeenCalled();
    });
});

describe('handleFlowClick', () => {
    const click = (buttonId: string, nodeId = 'menu') => handleFlowClick(ctx, { flowId: 'flow1', nodeId, buttonId });

    it('холбогдсон товч: зар үзүүлж, утас асууж, шаардлагыг хадгална', async () => {
        const outcome = await click('b1');

        expect(outcome).toMatchObject({ label: 'Байр үзэх' });
        expect(outcome?.aiPrompt).toBeUndefined();
        // Зураггүй зар алгасагдаж, нэг карт л явна.
        expect(vi.mocked(sendImageGallery).mock.calls[0][0].products.map((p) => p.name)).toEqual(['Ривер Гарден']);
        expect(vi.mocked(sendImageGallery).mock.calls[0][0].leadMode).toBe(true);
        expect(sendTextMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'Утсаа үлдээнэ үү' }));
        expect(db.customer.flow_state).toMatchObject({ node_id: 'phone' });
        expect(db.customer.lead_profile).toMatchObject({ rooms: 2 });
        expect(db.events.map((e) => `${e.event}:${e.node_id}:${e.button_id ?? ''}`)).toEqual([
            'click:menu:b1',
            'enter:list:',
            'enter:phone:',
        ]);
    });

    it('менежер товч: мэдэгдэл явж урсгал дуусна', async () => {
        const outcome = await click('b2');
        expect(outcome?.reply).toBe('Менежер залгана.');
        expect(sendPushNotification).toHaveBeenCalledTimes(1);
        expect(db.customer.flow_state).toBeNull();
    });

    it('холбоогүй товч: нэрийг AI-д өгч, AI-ийн дараа товчнуудыг дахин гаргана', async () => {
        const outcome = await click('b3');

        expect(outcome).toMatchObject({ label: 'Үнэ', aiPrompt: 'Үнэ', reply: '' });
        expect(sendButtonTemplate).not.toHaveBeenCalled();
        expect(db.events).toEqual([expect.objectContaining({ event: 'click', button_id: 'b3' })]);

        await outcome?.afterAi?.();
        expect(sendButtonTemplate).toHaveBeenCalledTimes(1);
        expect(db.customer.flow_state).toMatchObject({ node_id: 'menu', resends: 1 });
    });

    it('идэвхгүй болгосон урсгалын хуучин товч ажилласаар байна', async () => {
        db.flows = [makeFlow({ is_active: false })];
        expect((await click('b2'))?.reply).toBe('Менежер залгана.');
    });

    it('засагдаж алга болсон товч: урсгалыг эхнээс нь', async () => {
        const outcome = await click('устсан');
        expect(outcome).toMatchObject({ label: '' });
        expect(sendButtonTemplate).toHaveBeenCalledTimes(1);
        expect(db.customer.flow_state).toMatchObject({ node_id: 'menu' });
    });

    it('устгагдсан урсгалд null', async () => {
        db.flows = [];
        expect(await click('b1')).toBeNull();
    });
});
