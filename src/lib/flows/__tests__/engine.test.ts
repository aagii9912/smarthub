import { describe, it, expect } from 'vitest';
import {
    clickButton,
    DEFAULT_ASK_PHONE_TEXT,
    DEFAULT_BUTTONS_TEXT,
    isAwaitingPhone,
    isLiveState,
    lintFlow,
    matchTrigger,
    MAX_RESENDS,
    MAX_STEPS,
    REPROMPT_TEXT,
    repromptFor,
    resumeAfterPhone,
    startFlow,
} from '../engine';
import {
    decodeFlowPayload,
    encodeFlowPayload,
    flowGraphSchema,
    readFlowGraph,
    readFlowState,
    type ChatFlow,
    type FlowEdge,
    type FlowNode,
} from '../types';

const now = new Date('2026-11-29T10:00:00.000Z');
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';

const node = (id: string, type: FlowNode['type'], data: FlowNode['data'] = {}): FlowNode => ({
    id,
    type,
    position: { x: 0, y: 0 },
    data,
});
const edge = (source: string, target: string, sourceHandle: string | null = null): FlowEdge => ({
    id: `${source}-${sourceHandle ?? 'next'}-${target}`,
    source,
    sourceHandle,
    target,
});

function flow(nodes: FlowNode[], edges: FlowEdge[], over: Partial<ChatFlow> = {}): ChatFlow {
    return {
        id: 'flow1',
        shop_id: 's1',
        name: 'Тест',
        is_active: true,
        trigger_type: 'first_message',
        trigger_keywords: [],
        graph: { nodes, edges },
        created_at: '2026-11-01T00:00:00.000Z',
        updated_at: '2026-11-01T00:00:00.000Z',
        ...over,
    };
}

/** Эхлэл → цэс(3 товч) → [зар → утас → менежер] / [AI] / (холбоогүй) */
const menu = flow(
    [
        node('start', 'start'),
        node('menu', 'message', {
            text: 'Сайн байна уу! Юу сонирхож байна?',
            buttons: [
                { id: 'b1', label: 'Байр үзэх', save: { field: 'purpose', value: 'buy' } },
                { id: 'b2', label: 'Асуулт асуух' },
                { id: 'b3', label: 'Үнэ' },
            ],
        }),
        node('list', 'listings', { text: 'Манай байрууд:', productIds: [P1, P2] }),
        node('phone', 'ask_phone', {}),
        node('mgr', 'handoff', { text: 'Менежер залгана.' }),
        node('ai', 'ai', { text: 'Асуултаа бичээрэй.' }),
    ],
    [
        edge('start', 'menu'),
        edge('menu', 'list', 'b1'),
        edge('menu', 'ai', 'b2'),
        edge('list', 'phone'),
        edge('phone', 'mgr'),
    ],
);

describe('payload', () => {
    it('кодлож, буцааж задална', () => {
        const p = encodeFlowPayload('f', 'n', 'b');
        expect(p).toBe('FLOW:f:n:b');
        expect(decodeFlowPayload(p)).toEqual({ flowId: 'f', nodeId: 'n', buttonId: 'b' });
    });

    it('өөр payload-ыг таньдаггүй', () => {
        expect(decodeFlowPayload('CONTACT_Байр')).toBeNull();
        expect(decodeFlowPayload('FLOW:f:n')).toBeNull();
        expect(decodeFlowPayload('FLOW:f:n:b:extra')).toBeNull();
    });
});

describe('startFlow', () => {
    it('эхлэлээс эхний товчтой мессеж хүртэл явж хүлээнэ', () => {
        const r = startFlow(menu, now);
        expect(r.entered).toEqual(['start', 'menu']);
        expect(r.outgoing).toEqual([
            {
                kind: 'buttons',
                text: 'Сайн байна уу! Юу сонирхож байна?',
                buttons: [
                    { title: 'Байр үзэх', payload: 'FLOW:flow1:menu:b1' },
                    { title: 'Асуулт асуух', payload: 'FLOW:flow1:menu:b2' },
                    { title: 'Үнэ', payload: 'FLOW:flow1:menu:b3' },
                ],
            },
        ]);
        expect(r.state).toEqual({ flow_id: 'flow1', node_id: 'menu', at: now.toISOString(), resends: 0 });
    });

    it('товчгүй мессежүүд дараалан илгээгдэж, төгсгөлд урсгал дуусна', () => {
        const f = flow(
            [node('start', 'start'), node('a', 'message', { text: 'Нэг' }), node('b', 'message', { text: 'Хоёр' })],
            [edge('start', 'a'), edge('a', 'b')],
        );
        const r = startFlow(f, now);
        expect(r.outgoing).toEqual([
            { kind: 'text', text: 'Нэг' },
            { kind: 'text', text: 'Хоёр' },
        ]);
        expect(r.state).toBeNull();
    });

    it('текстгүй товчтой мессежид анхдагч текст тавина', () => {
        const f = flow(
            [node('start', 'start'), node('a', 'message', { buttons: [{ id: 'x', label: 'Тийм' }] })],
            [edge('start', 'a')],
        );
        expect(startFlow(f, now).outgoing[0]).toMatchObject({ kind: 'buttons', text: DEFAULT_BUTTONS_TEXT });
    });

    it('гогцоотой граф хязгааргүй эргэхгүй', () => {
        const f = flow(
            [node('start', 'start'), node('a', 'message', { text: 'A' }), node('b', 'message', { text: 'B' })],
            [edge('start', 'a'), edge('a', 'b'), edge('b', 'a')],
        );
        const r = startFlow(f, now);
        expect(r.entered.length).toBe(MAX_STEPS);
        expect(r.outgoing.length).toBeLessThanOrEqual(MAX_STEPS);
    });

    it('эхлэлгүй / холбоогүй графт хоосон үр дүн', () => {
        expect(startFlow(flow([], []), now)).toEqual({ outgoing: [], effects: [], entered: [], state: null });
        const r = startFlow(flow([node('start', 'start')], []), now);
        expect(r.outgoing).toEqual([]);
        expect(r.state).toBeNull();
    });

    it('20-оос урт товчны нэрийг тасална, 3-аас илүү товчийг хаяна', () => {
        const f = flow(
            [
                node('start', 'start'),
                node('a', 'message', {
                    text: 'x',
                    buttons: [
                        { id: '1', label: 'Маш урт нэртэй товч энэ байна' },
                        { id: '2', label: 'B' },
                        { id: '3', label: 'C' },
                        { id: '4', label: 'D' },
                    ],
                }),
            ],
            [edge('start', 'a')],
        );
        const out = startFlow(f, now).outgoing[0];
        if (out.kind !== 'buttons') throw new Error('buttons expected');
        expect(out.buttons).toHaveLength(3);
        expect(out.buttons[0].title).toHaveLength(20);
    });
});

describe('clickButton', () => {
    it('холбоосоор явж: зар үзүүлээд утас асууж хүлээнэ', () => {
        const r = clickButton(menu, 'menu', 'b1', now);
        expect(r?.button.label).toBe('Байр үзэх');
        expect(r?.entered).toEqual(['list', 'phone']);
        expect(r?.outgoing).toEqual([
            { kind: 'text', text: 'Манай байрууд:' },
            { kind: 'listings', productIds: [P1, P2] },
            { kind: 'text', text: DEFAULT_ASK_PHONE_TEXT },
        ]);
        expect(r?.state?.node_id).toBe('phone');
    });

    it('товчны «хадгалах» утгыг effect болгон гаргана', () => {
        expect(clickButton(menu, 'menu', 'b1', now)?.effects).toEqual([{ kind: 'save', field: 'purpose', value: 'buy' }]);
    });

    it('AI зангилаа урсгалыг дуусгана', () => {
        const r = clickButton(menu, 'menu', 'b2', now);
        expect(r?.outgoing).toEqual([{ kind: 'text', text: 'Асуултаа бичээрэй.' }]);
        expect(r?.state).toBeNull();
        expect(r?.aiPrompt).toBeUndefined();
    });

    it('холбоогүй товч: нэрийг AI-д өгч, байрандаа үлдэнэ', () => {
        const r = clickButton(menu, 'menu', 'b3', now);
        expect(r?.aiPrompt).toBe('Үнэ');
        expect(r?.outgoing).toEqual([]);
        expect(r?.state).toMatchObject({ node_id: 'menu', resends: 0 });
    });

    it('устсан зангилаа / товчинд null', () => {
        expect(clickButton(menu, 'алга', 'b1', now)).toBeNull();
        expect(clickButton(menu, 'menu', 'алга', now)).toBeNull();
    });
});

describe('утас асуух', () => {
    const state = { flow_id: 'flow1', node_id: 'phone', at: now.toISOString(), resends: 0 };

    it('хүлээж буйг таньж, утас ирэхэд цааш үргэлжлүүлнэ', () => {
        expect(isAwaitingPhone(menu, state)).toBe(true);
        expect(isAwaitingPhone(menu, { ...state, node_id: 'menu' })).toBe(false);

        const r = resumeAfterPhone(menu, state, now);
        expect(r.outgoing).toEqual([{ kind: 'text', text: 'Менежер залгана.' }]);
        expect(r.effects).toEqual([{ kind: 'handoff', text: 'Менежер залгана.' }]);
        expect(r.state).toBeNull();
    });

    it('цааш холбоосгүй бол чимээгүй дуусна', () => {
        const f = flow([node('start', 'start'), node('p', 'ask_phone')], [edge('start', 'p')]);
        const r = resumeAfterPhone(f, { ...state, node_id: 'p' }, now);
        expect(r.outgoing).toEqual([]);
        expect(r.state).toBeNull();
    });
});

describe('repromptFor — AI хариулсны дараа урсгал үргэлжилнэ', () => {
    const state = { flow_id: 'flow1', node_id: 'menu', at: now.toISOString(), resends: 0 };

    it('хүлээж байсан товчнуудыг богино текстээр дахин илгээнэ', () => {
        const r = repromptFor(menu, state);
        expect(r?.outgoing).toMatchObject({ kind: 'buttons', text: REPROMPT_TEXT });
        if (r?.outgoing.kind !== 'buttons') throw new Error('buttons expected');
        expect(r.outgoing.buttons.map((b) => b.title)).toEqual(['Байр үзэх', 'Асуулт асуух', 'Үнэ']);
        expect(r.state.resends).toBe(1);
    });

    it(`${MAX_RESENDS} удаагаас илүү залхаахгүй`, () => {
        expect(repromptFor(menu, { ...state, resends: MAX_RESENDS })).toBeNull();
    });

    it('товчгүй зангилаанд дахин илгээх зүйлгүй', () => {
        expect(repromptFor(menu, { ...state, node_id: 'phone' })).toBeNull();
        expect(repromptFor(menu, { ...state, node_id: 'алга' })).toBeNull();
    });
});

describe('isLiveState', () => {
    const state = { flow_id: 'flow1', node_id: 'menu', at: now.toISOString(), resends: 0 };

    it('24 цагийн дотор, ижил урсгалд хүчинтэй', () => {
        expect(isLiveState(state, menu, new Date(now.getTime() + 60_000))).toBe(true);
        expect(isLiveState(state, menu, new Date(now.getTime() + 25 * 3600_000))).toBe(false);
        expect(isLiveState({ ...state, flow_id: 'өөр' }, menu, now)).toBe(false);
        expect(isLiveState(null, menu, now)).toBe(false);
        expect(isLiveState(state, null, now)).toBe(false);
        expect(isLiveState({ ...state, at: 'буруу огноо' }, menu, now)).toBe(false);
    });
});

describe('matchTrigger', () => {
    const first = flow([], [], { id: 'first', trigger_type: 'first_message' });
    const kw = flow([], [], { id: 'kw', trigger_type: 'keyword', trigger_keywords: ['Цэс', 'menu'] });
    const kwNewer = flow([], [], { id: 'kw2', trigger_type: 'keyword', trigger_keywords: ['цэс'], updated_at: '2026-11-20T00:00:00.000Z' });
    const manual = flow([], [], { id: 'manual', trigger_type: 'manual' });
    const off = flow([], [], { id: 'off', trigger_type: 'keyword', trigger_keywords: ['цэс'], is_active: false });

    it('түлхүүр үг том жижиг үсэг үл харгалзан таарна', () => {
        expect(matchTrigger([first, kw], { message: 'ЦЭС харуулаач', isFirstMessage: false })).toMatchObject({
            flow: { id: 'kw' },
            reason: 'keyword',
        });
    });

    it('хэд хэд таарвал сүүлд зассан нь', () => {
        expect(matchTrigger([kw, kwNewer], { message: 'цэс', isFirstMessage: false })?.flow.id).toBe('kw2');
    });

    it('түлхүүр үг анхны мессежийн урсгалаас түрүүлнэ', () => {
        expect(matchTrigger([first, kw], { message: 'menu', isFirstMessage: true })?.reason).toBe('keyword');
    });

    it('анхны мессежид first_message урсгал', () => {
        expect(matchTrigger([first, kw], { message: 'Сайн байна уу', isFirstMessage: true })).toMatchObject({
            flow: { id: 'first' },
            reason: 'first_message',
        });
        expect(matchTrigger([first, kw], { message: 'Сайн байна уу', isFirstMessage: false })).toBeNull();
    });

    it('идэвхгүй болон manual урсгал өөрөө эхлэхгүй', () => {
        expect(matchTrigger([off, manual], { message: 'цэс', isFirstMessage: true })).toBeNull();
    });
});

describe('lintFlow', () => {
    it('зөв графт анхааруулгагүй', () => {
        expect(lintFlow(menu.graph)).toEqual([]);
    });

    it('холбогдоогүй эхлэл, хүрэх замгүй алхам, хоосон мессеж, зар сонгоогүй', () => {
        const g = {
            nodes: [
                node('start', 'start'),
                node('a', 'message', {}),
                node('orphan', 'message', { text: 'x' }),
                node('l', 'listings', {}),
            ],
            edges: [edge('start', 'a'), edge('a', 'l')],
        };
        const messages = lintFlow(g).map((w) => `${w.nodeId}:${w.message}`);
        expect(messages).toContain('a:Хоосон мессеж');
        expect(messages).toContain('orphan:Энэ алхам руу хүрэх зам алга');
        expect(messages).toContain('l:Үзүүлэх зар сонгоогүй');
        expect(lintFlow({ nodes: [node('start', 'start')], edges: [] })[0].message).toContain('холбогдоогүй');
        expect(lintFlow({ nodes: [], edges: [] })[0].nodeId).toBeNull();
    });
});

describe('schema', () => {
    it('зөв графыг зөвшөөрнө', () => {
        expect(flowGraphSchema.safeParse(menu.graph).success).toBe(true);
    });

    it('эхлэлгүй, давхар эхлэлтэй, давхар ID-тай, байхгүй алхам руу заасан графыг буцаана', () => {
        const bad = (g: unknown) => flowGraphSchema.safeParse(g).success;
        expect(bad({ nodes: [node('a', 'message')], edges: [] })).toBe(false);
        expect(bad({ nodes: [node('s', 'start'), node('t', 'start')], edges: [] })).toBe(false);
        expect(bad({ nodes: [node('s', 'start'), node('s', 'message')], edges: [] })).toBe(false);
        expect(bad({ nodes: [node('s', 'start')], edges: [edge('s', 'алга')] })).toBe(false);
    });

    it('Meta-гийн хязгаар: 3 товч, 20 тэмдэгт', () => {
        const withButtons = (buttons: Array<{ id: string; label: string }>) =>
            flowGraphSchema.safeParse({ nodes: [node('s', 'start'), node('m', 'message', { buttons })], edges: [] }).success;
        expect(withButtons([{ id: '1', label: 'a' }, { id: '2', label: 'b' }, { id: '3', label: 'c' }, { id: '4', label: 'd' }])).toBe(false);
        expect(withButtons([{ id: '1', label: 'х'.repeat(21) }])).toBe(false);
        expect(withButtons([{ id: '1', label: 'х'.repeat(20) }])).toBe(true);
    });
});

describe('хадгалагдсан утгыг унших', () => {
    it('readFlowGraph буруу хэлбэрт хоосон граф', () => {
        expect(readFlowGraph(null)).toEqual({ nodes: [], edges: [] });
        expect(readFlowGraph('x')).toEqual({ nodes: [], edges: [] });
        expect(readFlowGraph(menu.graph).nodes).toHaveLength(6);
    });

    it('readFlowState', () => {
        expect(readFlowState({ flow_id: 'f', node_id: 'n', at: 'x' })).toEqual({ flow_id: 'f', node_id: 'n', at: 'x', resends: 0 });
        expect(readFlowState({ flow_id: 'f' })).toBeNull();
        expect(readFlowState(null)).toBeNull();
    });
});

describe('эхлэл загвар', () => {
    it('шалгалт давж, анхааруулгагүй', async () => {
        const { starterFlowGraph, emptyFlowGraph } = await import('../template');
        expect(flowGraphSchema.safeParse(starterFlowGraph()).success).toBe(true);
        expect(lintFlow(starterFlowGraph())).toEqual([]);
        expect(flowGraphSchema.safeParse(emptyFlowGraph()).success).toBe(true);
    });

    it('цэсээс эхэлж, "Байр сонирхох" → өрөө → төлбөр → утас гэж явна', async () => {
        const { starterFlowGraph } = await import('../template');
        const f = flow([], []);
        f.graph = starterFlowGraph();
        expect(startFlow(f, now).state?.node_id).toBe('menu');
        expect(clickButton(f, 'menu', 'm1', now)?.state?.node_id).toBe('rooms');
        const rooms = clickButton(f, 'rooms', 'r2', now);
        expect(rooms?.effects).toEqual([{ kind: 'save', field: 'rooms', value: '2' }]);
        expect(rooms?.state?.node_id).toBe('pay');
        expect(clickButton(f, 'pay', 'p2', now)?.state?.node_id).toBe('phone');
    });
});
