import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { createFakeDb } from './fakeDb';

let db: SupabaseClient;
vi.mock('@/lib/supabase', () => ({ supabaseAdmin: () => db }));
vi.mock('@/lib/utils/logger', () => ({
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock('@/lib/notifications', () => ({ sendPushNotification: vi.fn() }));
vi.mock('@/lib/notifications-prefs', () => ({ isNotificationEnabled: async () => false }));
vi.mock('@/lib/services/StockService', () => ({ deductStockForOrder: vi.fn() }));
vi.mock('@/lib/operator/deliver', () => ({ deliver: vi.fn() }));

let role: 'owner' | 'admin' | 'staff' | null = 'owner';
let shopId = '';
vi.mock('@/lib/auth/membership', async () => {
    const { roleCan } = await import('@/lib/auth/permissions');
    class ForbiddenError extends Error {
        status = 403;
    }
    const access = () => (role ? { shop: { id: shopId }, role, userId: 'u' } : null);
    return {
        ForbiddenError,
        roleCan,
        getAuthUserShopAccess: async () => access(),
        requirePermission: async (perm: 'settings:write') => {
            const a = access();
            if (!a || !roleCan(a.role, perm)) throw new ForbiddenError('Эрх хүрэлцэхгүй');
            return a;
        },
    };
});
vi.mock('@/lib/payment/qpay', () => ({
    createQPayInvoice: vi.fn(),
    checkPaymentStatus: async (id: string) => ({ id, invoice_status: 'PAID' }),
    isPaymentCompleted: () => true,
    getTransactionId: (r: { id: string }) => r.id,
}));

import { GET as checkPaymentsCron } from '@/app/api/cron/check-payments/route';
import { GET as telegramCron } from '@/app/api/cron/telegram-channels/route';
import * as dashboard from '@/app/api/dashboard/telegram/route';
import * as members from '@/app/api/dashboard/telegram/members/route';
import { GET as payPage } from '@/app/api/pay/[id]/route';
import { POST as qpayWebhook } from '@/app/api/payment/webhook/route';
import { POST as telegramWebhook } from '@/app/api/telegram/webhook/[botId]/route';

const BUYER = 777;
let botId = '';
let methods: string[] = [];
let failing: string[] = [];
vi.stubGlobal('fetch', async (url: string) => {
    const method = String(url).split('/').pop()!;
    methods.push(method);
    if (failing.includes(method)) return Response.json({ ok: false, error_code: 500, description: 'x' });
    return Response.json({ ok: true, result: { invite_link: 'https://t.me/+x' } });
});

const req = (url: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`http://localhost${url}`, init);
const hook = (id: string, secret: string | null, body: unknown) =>
    telegramWebhook(
        req(`/api/telegram/webhook/${id}`, {
            method: 'POST',
            headers: secret === null ? {} : { 'x-telegram-bot-api-secret-token': secret },
            body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ botId: id }) },
    );
const START = { update_id: 1, message: { message_id: 1, from: { id: BUYER }, chat: { id: BUYER, type: 'private' }, text: '/start' } };
const JOIN = { update_id: 2, chat_join_request: { chat: { id: -1001, type: 'channel' }, from: { id: BUYER }, user_chat_id: BUYER } };

beforeEach(async () => {
    db = (await createFakeDb()) as unknown as SupabaseClient;
    role = 'owner';
    methods = [];
    failing = [];
    process.env.CRON_SECRET = 'cron-secret';
    const shop = await db.from('shops').insert({ name: 'S' }).select('id').single();
    shopId = shop.data!.id;
    const bot = await db
        .from('telegram_bots')
        .insert({ shop_id: shopId, bot_id: 1, bot_username: 'b', bot_token: 'secret-token', webhook_secret: 'hook-secret', private_channel_id: -1001 })
        .select('id')
        .single();
    botId = bot.data!.id;
});

describe('POST /api/telegram/webhook/[botId]', () => {
    it('нууц түлхүүр буруу, байхгүй, эсвэл бот олдохгүй бол юу ч хийхгүй', async () => {
        expect((await hook(botId, 'hook-secreX', START)).status).toBe(401);
        expect((await hook(botId, null, START)).status).toBe(401);
        expect((await hook('00000000-0000-4000-8000-000000000000', 'hook-secret', START)).status).toBe(401);
        expect((await hook('abc', 'hook-secret', START)).status).toBe(401);
        expect(methods).toEqual([]);
        expect((await hook(botId, 'hook-secret', START)).status).toBe(200);
        expect(methods).toEqual(['sendMessage']);
    });

    it('зөвхөн элсэх хүсэлтийн алдааг Telegram-аар давтуулна', async () => {
        failing = ['sendMessage', 'declineChatJoinRequest'];
        expect((await hook(botId, 'hook-secret', JOIN)).status).toBe(500);
        expect((await hook(botId, 'hook-secret', START)).status).toBe(200);
    });
});

describe('төлбөр баталгаажих зам бүр эрхийг нээнэ', () => {
    let paymentId = '';
    beforeEach(async () => {
        const payment = await db
            .from('payments')
            .insert({ shop_id: shopId, payment_type: 'telegram', payment_method: 'qpay', amount: 29000, qpay_invoice_id: 'inv-1' })
            .select('id')
            .single();
        paymentId = payment.data!.id;
        await db.from('telegram_orders').insert({ payment_id: paymentId, shop_id: shopId, telegram_user_id: BUYER, days: 30 });
    });

    const paths: Record<string, () => Promise<Response>> = {
        'QPay webhook': () =>
            qpayWebhook(req('/api/payment/webhook?type=telegram', { method: 'POST', body: JSON.stringify({ invoice_id: 'inv-1' }) })),
        'төлбөрийн хуудас': () => payPage(req(`/api/pay/${paymentId}`), { params: Promise.resolve({ id: paymentId }) }),
        'check-payments cron': () => checkPaymentsCron(req('/api/cron/check-payments')),
    };
    it.each(Object.keys(paths))('%s', async (name) => {
        expect((await paths[name]()).status).toBe(200);
        const { data: sub } = await db.from('telegram_subscriptions').select('*').eq('telegram_user_id', BUYER).single();
        expect(new Date(sub!.expires_at).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
        const { data: order } = await db.from('telegram_orders').select('*').eq('payment_id', paymentId).single();
        expect(order!.delivered_at).not.toBeNull();
        expect(methods.filter((m) => m === 'sendMessage')).toHaveLength(1);
    });
});

describe('самбар ба cron', () => {
    const json = (method: string, body?: unknown) =>
        req('/api/dashboard/telegram', { method, ...(body !== undefined && { body: JSON.stringify(body) }) });

    it('нэвтрээгүй хүн уншихгүй, ажилтан өөрчлөхгүй', async () => {
        role = null;
        expect((await dashboard.GET()).status).toBe(401);
        role = 'staff';
        expect((await dashboard.GET()).status).toBe(200);
        expect((await dashboard.POST(json('POST', { token: 'x' }))).status).toBe(403);
        expect((await dashboard.PATCH(json('PATCH', { price: 500 }))).status).toBe(403);
        expect((await dashboard.DELETE()).status).toBe(403);
        expect((await members.POST(json('POST', { action: 'grant', telegram_user_id: 1, days: 30 }))).status).toBe(403);
    });

    it('буруу утгад 400 буцаана', async () => {
        expect((await dashboard.POST(json('POST', { token: 'abc' }))).status).toBe(400);
        expect((await dashboard.PATCH(json('PATCH', { bot_token: 'x' }))).status).toBe(400);
        expect((await members.POST(json('POST', { action: 'grant', telegram_user_id: 1, days: 0 }))).status).toBe(400);
    });

    it('гараар эрх нээж, хаана', async () => {
        failing = ['sendMessage'];
        const granted = await (await members.POST(json('POST', { action: 'grant', telegram_user_id: BUYER, days: 5 }))).json();
        expect(granted.members).toHaveLength(1);
        expect(granted.telegram_ok).toBe(false);
        failing = [];
        const revoke = async () => (await members.POST(json('POST', { action: 'revoke', telegram_user_id: BUYER }))).json();
        failing = ['banChatMember'];
        expect((await revoke()).telegram_ok).toBe(false);
        failing = [];
        expect((await revoke()).telegram_ok).toBe(true);
        const { data: sub } = await db.from('telegram_subscriptions').select('*').eq('telegram_user_id', BUYER).single();
        expect(sub!.status).toBe('expired');
    });

    it('cron нууц түлхүүргүйгээр ажиллахгүй', async () => {
        const run = (auth?: string) => telegramCron(req('/api/cron/telegram-channels', { headers: auth ? { authorization: auth } : {} }));
        expect((await run()).status).toBe(401);
        expect(await (await run('Bearer cron-secret')).json()).toEqual({ bots: 1, failures: 0 });
        delete process.env.CRON_SECRET;
        expect((await run('Bearer undefined')).status).toBe(401);
    });
});
