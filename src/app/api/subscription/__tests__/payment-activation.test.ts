/**
 * Багцын (Syncly plan) QPay төлбөрийг баталгаажуулдаг БҮХ зам багцыг ЯГ НЭГ удаа
 * идэвхжүүлдгийг шалгана. Route handler-уудыг шууд дуудаж, нэг санах ойн DB дээр
 * дараалуулан ажиллуулна — алдаа нь замуудын хооронд үүсдэг байсан.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { FakeDb, type Row } from '@/lib/billing/__tests__/fakeDb';

const db = new FakeDb();

vi.mock('@/lib/supabase', () => ({ supabaseAdmin: () => db.client }));
vi.mock('@/lib/utils/logger', () => ({
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock('@/lib/auth/auth', () => ({ getAuthUserShop: vi.fn(), getAuthUser: vi.fn() }));
vi.mock('@/lib/notifications', () => ({ sendPushNotification: vi.fn() }));
vi.mock('@/lib/notifications-prefs', () => ({ isNotificationEnabled: vi.fn(async () => true) }));
vi.mock('@/lib/services/StockService', () => ({ deductStockForOrder: vi.fn() }));
vi.mock('@/lib/operator/deliver', () => ({ deliver: vi.fn(async () => ({ status: 'sent' })) }));
vi.mock('@/lib/payment/qpay', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/payment/qpay')>()),
    checkPaymentStatus: vi.fn(),
}));

import { getAuthUser, getAuthUserShop } from '@/lib/auth/auth';
import { sendPushNotification } from '@/lib/notifications';
import { checkPaymentStatus } from '@/lib/payment/qpay';
import { deductStockForOrder } from '@/lib/services/StockService';
import { GET as cronRoute } from '@/app/api/cron/check-payments/route';
import { GET as payPageRoute } from '@/app/api/pay/[id]/route';
import { GET as statusRoute } from '@/app/api/payment/status/[paymentId]/route';
import { POST as webhookRoute } from '@/app/api/payment/webhook/route';
import { POST as checkPaymentRoute } from '@/app/api/subscription/check-payment/route';
import { POST as oldWebhookRoute } from '@/app/api/subscription/webhook/route';

// ─── Өгөгдөл ────────────────────────────────────────────────────
const USER = 'user-1';
const SHOP = 'shop-1';
const SECOND_SHOP = 'shop-2';
const PAYMENT = 'pay-1';
const INVOICE = 'inv-1';
const QPAY_ID = 'qpay-1';
const NOW = new Date('2026-12-22T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

const subscriptionPayment = (over: Row = {}): Row => ({
    id: PAYMENT,
    shop_id: SHOP,
    order_id: null,
    payment_type: 'subscription',
    payment_method: 'qpay',
    amount: 99000,
    status: 'pending',
    qpay_invoice_id: QPAY_ID,
    subscription_user_id: USER,
    subscription_plan_slug: 'pro',
    metadata: { invoice_id: INVOICE, billing_cycle: 'monthly', plan_name: 'Pro' },
    created_at: NOW.toISOString(),
    expires_at: new Date(NOW.getTime() + 15 * 60 * 1000).toISOString(),
    ...over,
});

/** Үнэгүй Lite дээр ажиллаж байсан дэлгүүр Pro худалдаж авч буй хамгийн түгээмэл байдал */
function seed(payments: Row[] = [subscriptionPayment()]) {
    const lite = { plan_id: 'plan-lite', subscription_plan: 'lite', subscription_status: 'active' };
    db.reset({
        plans: [
            { id: 'plan-lite', slug: 'lite', name: 'Lite' },
            { id: 'plan-pro', slug: 'pro', name: 'Pro' },
        ],
        shops: [
            { id: SHOP, user_id: USER, name: 'Дэлгүүр', ...lite },
            { id: SECOND_SHOP, user_id: USER, name: 'Салбар', ...lite },
        ],
        user_profiles: [{ id: USER, ...lite }],
        subscriptions: [
            {
                id: 'sub-1',
                user_id: USER,
                shop_id: SHOP,
                plan_id: 'plan-lite',
                status: 'active',
                billing_cycle: 'monthly',
                created_at: '2026-10-01T00:00:00.000Z',
                updated_at: '2026-10-01T00:00:00.000Z',
                current_period_end: '2027-01-01T00:00:00.000Z',
                tokens_used_in_period: 500,
                plans: { slug: 'lite' },
            },
        ],
        invoices: [
            {
                id: INVOICE,
                shop_id: SHOP,
                status: 'pending',
                amount: 99000,
                qpay_invoice_id: QPAY_ID,
                description: 'Pro - Сарын захиалга',
                created_at: NOW.toISOString(),
            },
        ],
        payments,
        promotions: [],
        payment_audit_logs: [],
        orders: [],
        order_items: [],
    });
}

// ─── Замууд ─────────────────────────────────────────────────────
const request = (url: string, body?: unknown) =>
    new Request(`http://localhost${url}`, {
        method: body ? 'POST' : 'GET',
        ...(body ? { body: JSON.stringify(body) } : {}),
    }) as unknown as NextRequest;

const cron = () => cronRoute(request('/api/cron/check-payments'));
const webhook = () => webhookRoute(request('/api/payment/webhook?type=subscription', { invoice_id: QPAY_ID }));
const oldWebhook = () => oldWebhookRoute(request('/api/subscription/webhook', { invoice_id: QPAY_ID }));
const clientCheck = (extra: Row = {}) =>
    checkPaymentRoute(request('/api/subscription/check-payment', { invoice_id: INVOICE, ...extra }));
const payPage = () => payPageRoute(request(`/api/pay/${PAYMENT}`), { params: Promise.resolve({ id: PAYMENT }) });
const status = () =>
    statusRoute(request(`/api/payment/status/${PAYMENT}`), { params: Promise.resolve({ paymentId: PAYMENT }) });

const paths = { cron, webhook, oldWebhook, clientCheck, payPage, status };
type PathName = keyof typeof paths;
const pathNames = Object.keys(paths) as PathName[];

// ─── Шалгуур ────────────────────────────────────────────────────
const activations = () =>
    db.writes.filter((w) => w.table === 'subscriptions' && w.payload.status === 'active' && w.ids.length > 0);

const activationPushes = () =>
    vi.mocked(sendPushNotification).mock.calls.filter(([, p]) => String(p.tag).startsWith('subscription-activated'));

function expectActivatedOnce(periodStart = NOW, months = 1) {
    expect(activations()).toHaveLength(1);

    const end = new Date(periodStart);
    end.setMonth(end.getMonth() + months);
    expect(db.row('subscriptions', 'sub-1')).toMatchObject({
        plan_id: 'plan-pro',
        status: 'active',
        current_period_start: periodStart.toISOString(),
        current_period_end: end.toISOString(),
        tokens_used_in_period: 0,
    });

    const pro = { plan_id: 'plan-pro', subscription_plan: 'pro', subscription_status: 'active' };
    expect(db.row('shops', SHOP)).toMatchObject(pro);
    expect(db.row('shops', SECOND_SHOP)).toMatchObject(pro);
    expect(db.row('user_profiles', USER)).toMatchObject(pro);
    expect(db.row('payments', PAYMENT).status).toBe('paid');
    expect(db.row('invoices', INVOICE).status).toBe('paid');
    // Дэлгүүр бүрт нэг л мэдэгдэл
    expect(activationPushes()).toHaveLength(2);
}

const qpaySays = (invoice_status: 'PAID' | 'OPEN') =>
    vi.mocked(checkPaymentStatus).mockResolvedValue({ id: 'txn-1', invoice_status });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.clearAllMocks();
    vi.mocked(getAuthUser).mockResolvedValue(USER);
    vi.mocked(getAuthUserShop).mockResolvedValue({ id: SHOP } as never);
    qpaySays('PAID');
    seed();
});
afterEach(() => vi.useRealTimers());

// ─── Тест ───────────────────────────────────────────────────────
describe('багцын төлбөр — зам бүр дангаараа идэвхжүүлнэ', () => {
    it.each(pathNames)('%s', async (name) => {
        await paths[name]();
        expectActivatedOnce();
    });

    it.each(pathNames)('%s: QPay төлөгдөөгүй гэвэл юу ч өөрчлөхгүй', async (name) => {
        qpaySays('OPEN');
        await paths[name]();
        expect(activations()).toHaveLength(0);
        expect(db.row('payments', PAYMENT).status).toBe('pending');
        expect(db.row('invoices', INVOICE).status).toBe('pending');
        expect(db.row('shops', SHOP).subscription_plan).toBe('lite');
    });
});

describe('багцын төлбөр — дараалал', () => {
    it('cron эхэлж, дараа нь webhook ирэхэд', async () => {
        await cron();
        expectActivatedOnce();

        vi.setSystemTime(NOW.getTime() + DAY);
        const res = await webhook();
        expect(res.status).toBe(200);
        expectActivatedOnce();
    });

    it('webhook эхэлж, дараа нь cron ажиллахад', async () => {
        await webhook();
        expectActivatedOnce();

        vi.setSystemTime(NOW.getTime() + DAY / 2);
        await cron();
        expectActivatedOnce();
    });

    it.each(pathNames.flatMap((first) => pathNames.map((second) => [first, second] as const)))(
        '%s → %s: хугацаа сунахгүй, мэдэгдэл давхардахгүй',
        async (first, second) => {
            await paths[first]();
            vi.setSystemTime(NOW.getTime() + DAY / 2);
            await paths[second]();
            await paths[second]();
            expectActivatedOnce();
        },
    );

    it('бүх зам зэрэг орж ирэхэд нэг л удаа идэвхжинэ', async () => {
        await Promise.all([...Object.values(paths), ...Object.values(paths)].map((run) => run()));
        expectActivatedOnce();
    });
});

describe('багцын төлбөр — идэвхжүүлэлт унавал өөрөө сэргэнэ', () => {
    it('webhook унавал 500 буцааж мөрийг pending орхино, QPay-ийн дахин дуудлага засна', async () => {
        db.fail('shops', 'update', { times: 2 });
        const failed = await webhook();
        expect(failed.status).toBe(500);
        expect(db.row('payments', PAYMENT)).toMatchObject({
            status: 'pending',
            qpay_transaction_id: 'txn-1',
            metadata: { invoice_id: INVOICE, activation_error: 'shop_update_failed' },
        });
        expect(db.row('invoices', INVOICE).status).toBe('pending');
        expect(activationPushes()).toHaveLength(0);

        db.writes = [];
        expect((await webhook()).status).toBe(200);
        expectActivatedOnce();
        expect(db.row('payments', PAYMENT).metadata).not.toHaveProperty('activation_error');
    });

    it('webhook унасны дараа cron засна', async () => {
        db.fail('subscriptions', 'update');
        await webhook();
        await cron();
        expectActivatedOnce();
    });

    it('идэвхжүүлж байх үед бусад зам хүлээнэ, процесс тасарсан бол дараа нь үргэлжлүүлнэ', async () => {
        const claimed = { invoice_id: INVOICE, billing_cycle: 'monthly', activation_claimed_at: NOW.toISOString() };
        seed([subscriptionPayment({ metadata: claimed })]);

        const res = await clientCheck();
        expect((await res.json()).status).toBe('pending');
        await cron();
        expect(activations()).toHaveLength(0);

        const later = new Date(NOW.getTime() + 5 * 60 * 1000);
        vi.setSystemTime(later);
        await cron();
        expectActivatedOnce(later);
    });

    it('төлбөрийн мөрийг хаах бичилт нэг унасан ч paid болно', async () => {
        db.fail('payments', 'update', { skip: 1 }); // 1 дэх нь барьж авах, 2 дахь нь хаах бичилт
        await webhook();
        expectActivatedOnce();
    });

    it('/pay: мөнгө орсон ч идэвхжүүлэлт унавал дахин төлүүлэхгүй, cron засна', async () => {
        db.fail('shops', 'update', { times: 2 });
        expect((await (await payPage()).json()).status).toBe('paid');
        expect(db.row('payments', PAYMENT).status).toBe('pending');

        db.writes = [];
        await cron();
        expectActivatedOnce();
    });
});

describe('багцын төлбөр — зөвхөн төлсөн зүйлээ авна', () => {
    it.each(pathNames)('%s: жилийн төлбөр 12 сар нээнэ (хуучин багц сарын байсан ч)', async (name) => {
        seed([subscriptionPayment({ metadata: { invoice_id: INVOICE, billing_cycle: 'yearly' } })]);
        await paths[name]();
        expectActivatedOnce(NOW, 12);
    });

    it('force: хуучин төлбөрөөр хугацаа дахин сунахгүй', async () => {
        await clientCheck();
        vi.setSystemTime(NOW.getTime() + 60 * DAY);
        const res = await clientCheck({ force: true });
        expect((await res.json()).status).toBe('paid');
        expectActivatedOnce();
    });

    it('буцаагдсан төлбөр багц нээхгүй', async () => {
        seed([subscriptionPayment({ status: 'refunded' })]);
        await webhook();
        await clientCheck({ force: true });
        expect(activations()).toHaveLength(0);
    });

    it('ажилтан QR-ыг шалгасан ч багц нь төлбөрийн эзэнд нээгдэнэ', async () => {
        vi.mocked(getAuthUser).mockResolvedValue('staff-1');
        await clientCheck();
        expectActivatedOnce();
        expect(db.tables.subscriptions).toHaveLength(1);
    });

    it('хуучин webhook: захиалгын төлбөрөөр багц нээхгүй', async () => {
        seed([subscriptionPayment({ payment_type: 'order', order_id: 'order-1' })]);
        const res = await oldWebhook();
        expect(res.status).toBe(404);
        expect(activations()).toHaveLength(0);
        expect(db.row('payments', PAYMENT).status).toBe('pending');
    });
});

describe('багцын төлбөр — засвараас өмнөх мөрүүд', () => {
    const paidBefore = (metadata: Row) =>
        subscriptionPayment({
            status: 'paid',
            paid_at: '2026-12-22T09:55:00.000Z',
            metadata: { invoice_id: INVOICE, billing_cycle: 'monthly', ...metadata },
        });

    it.each(['webhook', 'oldWebhook', 'clientCheck'] as const)(
        'cron paid болгоод орхисон мөрийг %s нэг удаа нээнэ',
        async (name) => {
            seed([paidBefore({ confirmed_via: 'cron_check_payments' })]);
            await paths[name]();
            await paths[name]();
            expectActivatedOnce();
            expect(db.row('payments', PAYMENT).paid_at).toBe('2026-12-22T09:55:00.000Z');
        },
    );

    it('аль хэдийн нээгдсэн хуучин төлбөр дахин нээгдэхгүй', async () => {
        seed([paidBefore({ confirmed_via: 'webhook' })]);
        db.row('invoices', INVOICE).status = 'paid';
        await webhook();
        await clientCheck({ force: true });
        expect(activations()).toHaveLength(0);
    });

    it.each(['clientCheck', 'oldWebhook'] as const)(
        'payments мөр дутуу бол нэхэмжлэхээс нөхнө (%s)',
        async (name) => {
            seed([]);
            db.row('invoices', INVOICE).description = 'Pro - Жилийн захиалга';
            await Promise.all([paths[name](), paths[name]()]);
            await paths[name]();

            expect(db.tables.payments).toHaveLength(1);
            expect(db.tables.payments[0]).toMatchObject({
                status: 'paid',
                payment_type: 'subscription',
                subscription_plan_slug: 'pro',
                subscription_user_id: USER,
            });
            expect(activations()).toHaveLength(1);
            expect(db.row('subscriptions', 'sub-1')).toMatchObject({
                plan_id: 'plan-pro',
                billing_cycle: 'yearly',
                current_period_end: '2027-12-22T10:00:00.000Z',
            });
        },
    );
});

describe('захиалгын төлбөр өөрчлөгдөөгүй', () => {
    beforeEach(() => {
        seed([
            subscriptionPayment({
                payment_type: 'order',
                order_id: 'order-1',
                subscription_user_id: null,
                subscription_plan_slug: null,
                metadata: {},
            }),
        ]);
        db.tables.orders.push({ id: 'order-1', shop_id: SHOP, status: 'pending', payment_status: 'pending' });
    });

    it.each(['cron', 'webhook', 'payPage', 'status'] as const)('%s', async (name) => {
        await paths[name]();
        expect(db.row('payments', PAYMENT)).toMatchObject({ status: 'paid', qpay_transaction_id: 'txn-1' });
        expect(db.row('orders', 'order-1')).toMatchObject({ status: 'confirmed', payment_status: 'paid' });
        expect(deductStockForOrder).toHaveBeenCalledExactlyOnceWith('order-1');
        expect(activations()).toHaveLength(0);
        expect(db.row('shops', SHOP).subscription_plan).toBe('lite');
    });
});
