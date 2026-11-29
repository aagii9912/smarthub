import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ─── Хуурамч DB ─────────────────────────────────────────────────
const SHOP = '0a000000-0000-4000-8000-000000000001';
const OTHER_SHOP = '0b000000-0000-4000-8000-000000000002';
const PROJECT = '7e96e44e-32e3-4fec-b1f7-2205d2064e7c';
const SECRET = 'hub-secret-0123456789-0123456789-0123456789';
const CUSTOMER = 'c0000000-0000-4000-8000-000000000001';

const db: {
    customer: Record<string, unknown> | null;
    customerError: { code?: string; message: string } | null;
    inquiries: Array<{ question: string; product_id: string | null; channel: string }>;
    products: Array<{ id: string; name: string }>;
    failedRows: Array<{ id: string; shop_id: string; hub_sync: unknown }>;
    reads: string[];
} = { customer: null, customerError: null, inquiries: [], products: [], failedRows: [], reads: [] };

vi.mock('@/lib/supabase', () => ({
    supabaseAdmin: vi.fn(() => ({
        from: vi.fn((table: string) => {
            let op: 'select' | 'update' = 'select';
            let payload: Record<string, unknown> | undefined;
            let scanningFailed = false;
            const resolve = () => {
                db.reads.push(`${table}:${op}`);
                if (table === 'customers') {
                    if (op === 'update') {
                        if (db.customer) Object.assign(db.customer, payload);
                        return { error: null };
                    }
                    if (scanningFailed) return { data: db.failedRows, error: null };
                    return { data: db.customer, error: db.customerError };
                }
                if (table === 'listing_inquiries') return { data: db.inquiries, error: null };
                if (table === 'products') return { data: db.products, error: null };
                return { data: null, error: null };
            };
            const builder = {
                select: () => builder,
                update: (p: Record<string, unknown>) => ((op = 'update'), (payload = p), builder),
                eq: (column: string) => ((scanningFailed ||= column === 'hub_sync->>status'), builder),
                in: () => builder,
                order: () => builder,
                limit: () => builder,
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

import {
    buildHubLeadPayload,
    hubConfigForShop,
    hubPayloadFingerprint,
    parseHubConfig,
    readHubSyncState,
    retryFailedHubSyncs,
    syncLeadToHub,
    type HubLeadSource,
} from '../vertmonHub';

const shopsEnv = (shops: Record<string, unknown> = { [SHOP]: { projectId: PROJECT, secret: SECRET } }) => JSON.stringify(shops);

const fetchMock = vi.fn();

function hubAnswers(status: number, body: unknown = { ok: true, leadId: 'hub-lead-1', duplicate: false }) {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => {
    vi.stubEnv('VERTMON_HUB_URL', 'https://www.vertmon.mn');
    vi.stubEnv('VERTMON_HUB_SHOPS', shopsEnv());
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://www.syncly.mn');
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    db.customer = { id: CUSTOMER, name: 'Бат', phone: '99112233', platform: 'messenger', lead_profile: {}, hub_sync: null };
    db.customerError = null;
    db.inquiries = [];
    db.products = [];
    db.failedRows = [];
    db.reads = [];
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe('parseHubConfig — зөвхөн жагсаасан дэлгүүр', () => {
    it('reads the listed shops', () => {
        const config = parseHubConfig();
        expect(config?.baseUrl).toBe('https://www.vertmon.mn');
        expect(hubConfigForShop(SHOP, config)).toEqual({ projectId: PROJECT, secret: SECRET, baseUrl: 'https://www.vertmon.mn' });
        expect(hubConfigForShop(SHOP.toUpperCase(), config)?.projectId).toBe(PROJECT);
    });

    it('a shop that is not listed is not connected', () => {
        expect(hubConfigForShop(OTHER_SHOP)).toBeNull();
    });

    it('is disabled when either variable is missing', () => {
        expect(parseHubConfig('', shopsEnv())).toBeNull();
        expect(parseHubConfig('https://www.vertmon.mn', '')).toBeNull();
        expect(parseHubConfig('https://www.vertmon.mn', '{}')).toBeNull();
    });

    it.each([
        ['malformed JSON', '{oops'],
        ['a non-uuid shop id', JSON.stringify({ mandala: { projectId: PROJECT, secret: SECRET } })],
        ['a non-uuid project id', shopsEnv({ [SHOP]: { projectId: 'mandala', secret: SECRET } })],
        ['a short secret', shopsEnv({ [SHOP]: { projectId: PROJECT, secret: 'short' } })],
        ['an unknown key', shopsEnv({ [SHOP]: { projectId: PROJECT, secret: SECRET, extra: 1 } })],
    ])('is disabled entirely on %s', (_label, shops) => {
        expect(parseHubConfig('https://www.vertmon.mn', shops)).toBeNull();
    });

    it('refuses to send phone numbers over plain http', () => {
        expect(parseHubConfig('http://www.vertmon.mn', shopsEnv())).toBeNull();
        expect(parseHubConfig('http://localhost:3001', shopsEnv())?.baseUrl).toBe('http://localhost:3001');
    });

    it('uses only the origin of the URL', () => {
        expect(parseHubConfig('https://www.vertmon.mn/some/path?x=1', shopsEnv())?.baseUrl).toBe('https://www.vertmon.mn');
    });
});

describe('buildHubLeadPayload', () => {
    const source = (over: Partial<HubLeadSource> = {}): HubLeadSource => ({
        customerId: CUSTOMER, name: 'Бат', phone: ' 99112233 ', platform: 'instagram', profile: {}, interests: [], questions: [], ...over,
    });

    it('sends only what is known', () => {
        expect(buildHubLeadPayload(source({ name: null, platform: null }), PROJECT, 'https://www.syncly.mn')).toEqual({
            requestId: CUSTOMER,
            projectId: PROJECT,
            phone: '99112233',
            channel: 'messenger',
            conversationUrl: `https://www.syncly.mn/dashboard/inbox/${CUSTOMER}`,
        });
    });

    it('maps the lead profile to the Hub contract', () => {
        const payload = buildHubLeadPayload(
            source({
                profile: {
                    purpose: 'buy', property_type: 'Орон сууц', districts: ['ХУД', 'Зайсан'], rooms: 2, area_min: 60,
                    budget_min: 180_000_000, budget_max: 220_000_000, payment_method: 'mortgage', timeline: '3 сарын дотор',
                    note: 'Зогсоолтой', updated_at: '2026-11-29T00:00:00.000Z',
                },
                interests: ['A блок 2 өрөө'],
                questions: ['үнэ хэд вэ'],
            }),
            PROJECT,
            'https://www.syncly.mn/',
        );
        expect(payload.channel).toBe('instagram');
        expect(payload.requirements).toEqual({
            purpose: 'buy', propertyType: 'Орон сууц', districts: ['ХУД', 'Зайсан'], rooms: 2, areaMin: 60,
            budgetMin: 180_000_000, budgetMax: 220_000_000, paymentMethod: 'mortgage', timeline: '3 сарын дотор', note: 'Зогсоолтой',
        });
        expect(payload.interests).toEqual(['A блок 2 өрөө']);
        expect(payload.questions).toEqual(['үнэ хэд вэ']);
        expect(payload.conversationUrl).toBe(`https://www.syncly.mn/dashboard/inbox/${CUSTOMER}`);
    });

    it('drops values the Hub would reject and caps list sizes', () => {
        const payload = buildHubLeadPayload(
            source({
                profile: { rooms: 2.5, budget_max: 0 },
                interests: Array.from({ length: 9 }, (_, i) => `Зар ${i}`),
                questions: Array.from({ length: 9 }, (_, i) => `Асуулт ${i}`),
            }),
            PROJECT,
            'http://localhost:4001',
        );
        expect(payload.requirements).toBeUndefined();
        expect(payload.interests).toHaveLength(5);
        expect(payload.questions).toHaveLength(5);
        // http холбоосыг Hub хүлээн авахгүй тул илгээхгүй.
        expect(payload).not.toHaveProperty('conversationUrl');
    });
});

describe('hubPayloadFingerprint', () => {
    const base = { requestId: CUSTOMER, projectId: PROJECT, phone: '99112233', channel: 'messenger' as const };

    it('ignores questions, so a chatty customer does not flood the Hub timeline', () => {
        expect(hubPayloadFingerprint({ ...base, questions: ['a'] })).toBe(hubPayloadFingerprint({ ...base, questions: ['b', 'c'] }));
    });

    it('changes when requirements, interests, name or phone change', () => {
        const fp = hubPayloadFingerprint(base);
        expect(hubPayloadFingerprint({ ...base, requirements: { rooms: 2 } })).not.toBe(fp);
        expect(hubPayloadFingerprint({ ...base, interests: ['A'] })).not.toBe(fp);
        expect(hubPayloadFingerprint({ ...base, name: 'Бат' })).not.toBe(fp);
        expect(hubPayloadFingerprint({ ...base, phone: '88112233' })).not.toBe(fp);
    });

    it('is stable across key and interest order', () => {
        expect(hubPayloadFingerprint({ ...base, requirements: { rooms: 2, purpose: 'buy' }, interests: ['A', 'B'] })).toBe(
            hubPayloadFingerprint({ ...base, requirements: { purpose: 'buy', rooms: 2 }, interests: ['B', 'A'] }),
        );
    });
});

describe('syncLeadToHub', () => {
    it('does nothing at all for a shop that is not connected', async () => {
        expect(await syncLeadToHub(OTHER_SHOP, CUSTOMER)).toEqual({ status: 'disabled' });
        expect(db.reads).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does nothing when the integration is not configured', async () => {
        vi.stubEnv('VERTMON_HUB_SHOPS', '');
        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'disabled' });
        expect(db.reads).toEqual([]);
    });

    it('waits for a phone number', async () => {
        db.customer!.phone = null;
        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'no_phone' });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends the lead to the mapped project with that project\'s key and records the result', async () => {
        hubAnswers(200);
        db.customer!.lead_profile = { rooms: 2, updated_at: 'x' };
        db.inquiries = [
            { question: 'үнэ хэд вэ', product_id: 'p1', channel: 'dm' },
            { question: 'A блок-ийг сонирхож байна, менежертэй холбогдмоор байна', product_id: 'p1', channel: 'button' },
            { question: 'хаана вэ', product_id: 'p2', channel: 'dm' },
        ];
        db.products = [{ id: 'p2', name: 'B блок' }, { id: 'p1', name: 'A блок' }];

        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'sent', leadId: 'hub-lead-1', duplicate: false });

        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://www.vertmon.mn/api/integrations/syncly/leads');
        expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRET}`);
        const body = JSON.parse(init.body as string);
        expect(body).toMatchObject({ requestId: CUSTOMER, projectId: PROJECT, phone: '99112233', name: 'Бат', requirements: { rooms: 2 } });
        // Олон асуусан зар эхэндээ; товчны автомат текст асуултад орохгүй.
        expect(body.interests).toEqual(['A блок', 'B блок']);
        expect(body.questions).toEqual(['үнэ хэд вэ', 'хаана вэ']);

        expect(readHubSyncState(db.customer!.hub_sync)).toMatchObject({ status: 'ok', lead_id: 'hub-lead-1' });
    });

    it('does not send again until something changes', async () => {
        hubAnswers(200);
        await syncLeadToHub(SHOP, CUSTOMER);
        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'unchanged' });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        db.customer!.lead_profile = { rooms: 3, updated_at: 'y' };
        hubAnswers(200, { ok: true, leadId: 'hub-lead-1', duplicate: true });
        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'sent', leadId: 'hub-lead-1', duplicate: true });
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('records a failure without throwing, keeping the last good fingerprint', async () => {
        hubAnswers(200);
        await syncLeadToHub(SHOP, CUSTOMER);
        const good = readHubSyncState(db.customer!.hub_sync)!;

        db.customer!.name = 'Бат-Эрдэнэ';
        hubAnswers(503, { error: 'Service unavailable' });
        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'failed', error: 'http_503' });
        expect(readHubSyncState(db.customer!.hub_sync)).toMatchObject({
            status: 'failed', attempts: 1, error: 'http_503', hash: good.hash, lead_id: 'hub-lead-1',
        });

        fetchMock.mockRejectedValue(new TypeError('fetch failed'));
        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'failed', error: 'network' });
        expect(readHubSyncState(db.customer!.hub_sync)?.attempts).toBe(2);
    });

    it('never puts the secret or the phone in stored state', async () => {
        hubAnswers(401, { error: 'Unauthorized' });
        await syncLeadToHub(SHOP, CUSTOMER);
        const stored = JSON.stringify(db.customer!.hub_sync);
        expect(stored).not.toContain(SECRET);
        expect(stored).not.toContain('99112233');
    });

    it('after repeated failures it stops delaying every chat turn', async () => {
        db.customer!.hub_sync = { status: 'failed', attempts: 8, at: new Date().toISOString(), error: 'http_401' };
        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'gave_up' });
        expect(fetchMock).not.toHaveBeenCalled();

        // Цагийн дараа дахин нэг оролдоно.
        db.customer!.hub_sync = { status: 'failed', attempts: 8, at: new Date(Date.now() - 2 * 3600_000).toISOString(), error: 'http_401' };
        hubAnswers(200);
        expect((await syncLeadToHub(SHOP, CUSTOMER)).status).toBe('sent');
    });

    it('refuses to send when the state column is missing (migration not applied)', async () => {
        db.customerError = { code: 'PGRST204', message: "Could not find the 'hub_sync' column of 'customers' in the schema cache" };
        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'unavailable' });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('a missing customer is not sent', async () => {
        db.customer = null;
        expect(await syncLeadToHub(SHOP, CUSTOMER)).toEqual({ status: 'no_phone' });
        expect(await syncLeadToHub(SHOP, null)).toEqual({ status: 'disabled' });
    });
});

describe('retryFailedHubSyncs', () => {
    it('does not touch the database when the integration is off', async () => {
        vi.stubEnv('VERTMON_HUB_URL', '');
        expect(await retryFailedHubSyncs()).toEqual({ retried: 0, sent: 0 });
        expect(db.reads).toEqual([]);
    });

    it('retries failed rows and skips the ones that gave up', async () => {
        db.customer!.hub_sync = { status: 'failed', attempts: 2, at: new Date().toISOString(), error: 'timeout' };
        db.failedRows = [
            { id: CUSTOMER, shop_id: SHOP, hub_sync: db.customer!.hub_sync },
            { id: 'c-gave-up', shop_id: SHOP, hub_sync: { status: 'failed', attempts: 8, at: new Date().toISOString() } },
        ];
        hubAnswers(200);

        expect(await retryFailedHubSyncs()).toEqual({ retried: 1, sent: 1 });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(readHubSyncState(db.customer!.hub_sync)?.status).toBe('ok');
    });
});
