import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createFakeDb } from './fakeDb';

let db: SupabaseClient;
vi.mock('@/lib/supabase', () => ({ supabaseAdmin: () => db }));
vi.mock('@/lib/utils/logger', () => ({
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock('@/lib/notifications', () => ({ sendPushNotification: vi.fn() }));
vi.mock('@/lib/notifications-prefs', () => ({ isNotificationEnabled: async () => true }));
vi.mock('@/lib/services/StockService', () => ({ deductStockForOrder: vi.fn() }));
vi.mock('@/lib/operator/deliver', () => ({ deliver: vi.fn() }));

const paidInvoices = new Set<string>();
const createInvoice = vi.fn();
vi.mock('@/lib/payment/qpay', () => ({
    createQPayInvoice: (...args: unknown[]) => createInvoice(...args),
    checkPaymentStatus: async (id: string) => ({ id, invoice_status: paidInvoices.has(id) ? 'PAID' : 'OPEN' }),
    isPaymentCompleted: (r: { invoice_status: string }) => r.invoice_status === 'PAID',
    getTransactionId: (r: { id: string }) => r.id,
}));

import { sendPushNotification } from '@/lib/notifications';
import { confirmOrderPayment } from '@/lib/services/PaymentConfirmationService';
import { updateTelegramSettingsSchema } from '@/lib/validations/telegram';
import { loadContext } from '../context';
import { runTelegramCron } from '../cron';
import { connectBot, disconnectBot, getDashboardState, updateSettings } from '../setup';
import type { TgUpdate } from '../types';
import { handleUpdate } from '../updates';

const TOKEN = '123456789:AAtesttesttesttesttesttesttesttest00';
const OWNER = { id: 900, first_name: 'Эзэн' };
const BUYER = { id: 777, first_name: 'Бат', username: 'bat' };
const PRIVATE = { id: -1001, type: 'channel' as const, title: 'AI хичээл' };
const PUBLIC = { id: -1002, type: 'channel' as const, title: 'AI мэдээ', username: 'ai_medee' };
const RIGHTS = { status: 'administrator', can_post_messages: true, can_invite_users: true, can_restrict_members: true };
const DAY = 86_400_000;

// ── Хуурамч Telegram ──
type Call = { method: string; params: Record<string, any> };
let calls: Call[] = [];
let respond: Record<string, (params: Record<string, any>) => unknown> = {};
class Reject {
    constructor(readonly code: number, readonly description: string) {}
}
vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const method = url.split('/').pop()!;
    const params = JSON.parse(String(init.body));
    calls.push({ method, params });
    const result = respond[method] ? respond[method](params) : true;
    return result instanceof Reject
        ? Response.json({ ok: false, error_code: result.code, description: result.description })
        : Response.json({ ok: true, result });
});
const sent = (method: string) => calls.filter((c) => c.method === method).map((c) => c.params);
const messagesTo = (chatId: number) => sent('sendMessage').filter((p) => p.chat_id === chatId).map((p) => p.text as string);
const buttonsTo = (chatId: number) =>
    sent('sendMessage').filter((p) => p.chat_id === chatId).flatMap((p) => p.reply_markup?.inline_keyboard.flat() ?? []);

let shopId: string;
let updateId = 0;
const update = async (body: Omit<TgUpdate, 'update_id'>) =>
    handleUpdate((await loadContext('shop_id', shopId))!, { update_id: ++updateId, ...body } as TgUpdate);
let messageId = 0;
const message = (from: typeof OWNER, extra: Record<string, unknown>) =>
    update({ message: { message_id: ++messageId, from, chat: { id: from.id, type: 'private' }, ...extra } });
const press = (from: typeof OWNER, data: string) => update({ callback_query: { id: 'q', from, data } });
const join = (from: typeof OWNER) => update({ chat_join_request: { chat: PRIVATE, from, user_chat_id: from.id } });
const makeAdmin = (chat: typeof PRIVATE, member: Record<string, unknown> = RIGHTS, from = OWNER) =>
    update({ my_chat_member: { chat, from, new_chat_member: member as typeof RIGHTS } });

const rows = async (table: string) => (await db.from(table).select('*')).data as Record<string, any>[];
const setExpiry = (ms: number) =>
    db.from('telegram_subscriptions').update({ expires_at: new Date(Date.now() + ms).toISOString() }).eq('shop_id', shopId);
const daysLeft = async () => (new Date((await rows('telegram_subscriptions'))[0].expires_at).getTime() - Date.now()) / DAY;

async function setUpShop() {
    await connectBot(shopId, TOKEN);
    const { bot } = await getDashboardState(shopId, true);
    await message(OWNER, { text: `/start ${bot!.owner_link!.split('start=')[1]}` });
    await makeAdmin(PRIVATE);
    await makeAdmin(PUBLIC);
    await updateSettings(shopId, { course_name: 'AI <хичээл>', price: 29000 });
    await updateSettings(shopId, { is_selling: true });
    calls = [];
}
const confirm = async (via: 'webhook' | 'pay_page_poll' = 'webhook', index = 0) => {
    const payment = (await rows('payments'))[index];
    await confirmOrderPayment({
        paymentId: payment.id, orderId: null, transactionId: 't', amount: Number(payment.amount), paymentMethod: 'qpay', confirmedVia: via,
    });
};
const buyAndPay = async () => {
    await press(BUYER, 'buy');
    await confirm('webhook', (await rows('payments')).length - 1);
};

beforeEach(async () => {
    db = (await createFakeDb()) as unknown as SupabaseClient;
    calls = [];
    paidInvoices.clear();
    vi.mocked(sendPushNotification).mockClear();
    let invoice = 0;
    createInvoice.mockReset().mockImplementation(async () => ({
        invoice_id: `inv-${++invoice}`, qr_text: 'qr', qr_image: 'img', urls: [{ name: 'Khan bank', description: '', logo: '', link: 'khanbank://q' }],
    }));
    respond = {
        getMe: () => ({ id: 123456789, username: 'ai_lesson_bot' }),
        getWebhookInfo: () => ({ url: '' }),
        createChatInviteLink: () => ({ invite_link: 'https://t.me/+secret' }),
    };
    const { data } = await db
        .from('shops')
        .insert({
            name: 'AI сургалт', qpay_status: 'active', qpay_merchant_id: '11111111-1111-4111-8111-111111111111',
            qpay_bank_code: '050000', qpay_account_number: '5000123456', qpay_account_name: 'Бат',
        })
        .select('id')
        .single();
    shopId = data!.id;
});

describe('холболт', () => {
    it('token-оор webhook-ийг нууц түлхүүртэй тохируулж, самбарт token буцаахгүй', async () => {
        await connectBot(shopId, TOKEN);
        const [bot] = await rows('telegram_bots');
        const [hook] = sent('setWebhook');
        expect(hook.url).toMatch(new RegExp(`/api/telegram/webhook/${bot.id}$`));
        expect(hook.secret_token).toBe(bot.webhook_secret);
        expect(hook.allowed_updates).toContain('chat_join_request');
        const state = JSON.stringify(await getDashboardState(shopId, true));
        expect(state).not.toContain(TOKEN);
        expect(state).not.toContain(bot.webhook_secret);
    });

    it('буруу token, өөр системийн бот, өөр дэлгүүрийн ботыг авахгүй', async () => {
        respond.getMe = () => new Reject(401, 'Unauthorized');
        await expect(connectBot(shopId, TOKEN)).rejects.toThrow('Token буруу');
        respond.getMe = () => ({ id: 123456789, username: 'ai_lesson_bot' });
        respond.getWebhookInfo = () => ({ url: 'https://other.example/hook' });
        await expect(connectBot(shopId, TOKEN)).rejects.toThrow('өөр системд');
        respond.getWebhookInfo = () => ({ url: '' });
        await connectBot(shopId, TOKEN);
        const { data: other } = await db.from('shops').insert({ name: 'Өөр' }).select('id').single();
        await expect(connectBot(other!.id, TOKEN)).rejects.toThrow('өөр дэлгүүрт');
        expect(await rows('telegram_bots')).toHaveLength(1);
    });

    it('эзний линк нэг л удаа ажиллана', async () => {
        await connectBot(shopId, TOKEN);
        const code = (await getDashboardState(shopId, true)).bot!.owner_link!.split('start=')[1];
        await message(BUYER, { text: '/start owner_guess' });
        expect((await rows('telegram_bots'))[0].owner_telegram_id).toBeNull();
        await message(OWNER, { text: `/start ${code}` });
        await message(BUYER, { text: `/start ${code}` });
        expect((await rows('telegram_bots'))[0].owner_telegram_id).toBe(OWNER.id);
    });

    it('тохируулах эрхгүй ажилтанд эзний линк, дансны мэдээлэл харуулахгүй', async () => {
        await connectBot(shopId, TOKEN);
        const state = await getDashboardState(shopId, false);
        expect(state.bot!.owner_link).toBeNull();
        expect(state.payout.form).toBeNull();
    });

    it('сувгийг эзэн нэмэхэд л, эрх нь бүтэн үед таньж холбоно', async () => {
        await connectBot(shopId, TOKEN);
        await db.from('telegram_bots').update({ owner_telegram_id: OWNER.id }).eq('shop_id', shopId);
        await makeAdmin(PRIVATE, RIGHTS, BUYER);
        expect((await rows('telegram_bots'))[0].private_channel_id).toBeNull();
        await makeAdmin(PRIVATE, { ...RIGHTS, can_invite_users: false });
        expect((await rows('telegram_bots'))[0].private_channel_id).toBeNull();
        expect(messagesTo(OWNER.id).at(-1)).toContain('хүн нэмэх');
        await makeAdmin(PRIVATE);
        await makeAdmin(PUBLIC);
        expect((await rows('telegram_bots'))[0]).toMatchObject({ private_channel_id: PRIVATE.id, public_channel_id: PUBLIC.id });
        await makeAdmin({ ...PRIVATE, id: -1003, title: 'Өөр' });
        expect((await rows('telegram_bots'))[0].private_channel_id).toBe(PRIVATE.id);
    });

    it('данс, суваг, үнэ бүрэн биш бол борлуулалт асахгүй', async () => {
        await connectBot(shopId, TOKEN);
        await expect(updateSettings(shopId, { is_selling: true })).rejects.toThrow('үнээ');
        await updateSettings(shopId, { course_name: 'AI', price: 29000 });
        await expect(updateSettings(shopId, { is_selling: true })).rejects.toThrow('сувгаа');
        await db.from('telegram_bots').update({ private_channel_id: PRIVATE.id }).eq('shop_id', shopId);
        await db.from('shops').update({ qpay_status: 'none' }).eq('id', shopId);
        await expect(updateSettings(shopId, { is_selling: true })).rejects.toThrow('дансаа');
    });

    it('бот хаалттай сувгаас гарвал борлуулалт зогсож, эзэнд мэдэгдэнэ', async () => {
        await setUpShop();
        await makeAdmin(PRIVATE, { status: 'left' });
        expect((await rows('telegram_bots'))[0]).toMatchObject({ private_channel_id: null, is_selling: false });
        expect(messagesTo(OWNER.id).at(-1)).toContain('борлуулалтыг зогсоолоо');
        await press(BUYER, 'buy');
        expect(createInvoice).not.toHaveBeenCalled();
    });

    it('тохиргооны утгыг шалгана', () => {
        const parse = (v: unknown) => updateTelegramSettingsSchema.safeParse(v);
        expect(parse({ price: 99 }).success).toBe(false);
        expect(parse({ price: 29000.5 }).success).toBe(false);
        expect(parse({ bot_token: 'x' }).success).toBe(false);
        expect(parse({ support_username: '@syncly_help' }).data).toEqual({ support_username: 'syncly_help' });
        expect(parse({ support_username: '' }).data).toEqual({ support_username: null });
    });
});

describe('худалдан авалт', () => {
    beforeEach(setUpShop);

    it('нэхэмжлэлийг дэлгүүрийн өөрийн данс руу үүсгэж, төлөх товч өгнө', async () => {
        await press(BUYER, 'buy');
        expect(createInvoice.mock.calls[0][0]).toMatchObject({
            merchantId: '11111111-1111-4111-8111-111111111111', amount: 29000,
            bankAccounts: [{ account_bank_code: '050000', account_number: '5000123456', account_name: 'Бат' }],
        });
        const [payment] = await rows('payments');
        expect(payment).toMatchObject({ shop_id: shopId, payment_type: 'telegram', status: 'pending', qpay_invoice_id: 'inv-1' });
        expect(payment.metadata.urls).toHaveLength(1);
        expect(buttonsTo(BUYER.id)[0].url).toMatch(new RegExp(`/pay/${payment.id}$`));
        expect(messagesTo(BUYER.id)[0]).toContain('AI &lt;хичээл&gt;');
    });

    it('төлөөгүй нэхэмжлэлийг дахин ашиглах ба үнэ өөрчлөгдвөл шинээр үүсгэнэ', async () => {
        await press(BUYER, 'buy');
        await press(BUYER, 'buy');
        expect(createInvoice).toHaveBeenCalledTimes(1);
        await updateSettings(shopId, { price: 35000 });
        await press(BUYER, 'buy');
        expect(createInvoice.mock.calls[1][0].amount).toBe(35000);
    });

    it('төлбөр ормогц эрх нээгдэж, линк нэг л удаа явна', async () => {
        await press(BUYER, 'buy');
        calls = [];
        await Promise.all([confirm('webhook'), confirm('pay_page_poll')]);
        await confirm('webhook');
        await runTelegramCron();
        expect(await daysLeft()).toBeCloseTo(30, 2);
        expect(messagesTo(BUYER.id).filter((t) => t.includes('Төлбөр орлоо'))).toHaveLength(1);
        expect(buttonsTo(BUYER.id)).toEqual([{ text: 'Хичээлийн суваг руу орох', url: 'https://t.me/+secret' }]);
        expect(sent('createChatInviteLink')[0]).toMatchObject({ chat_id: PRIVATE.id, creates_join_request: true });
        expect(vi.mocked(sendPushNotification).mock.calls[0][1].body).toContain('Telegram');
        expect((await rows('telegram_subscriptions'))[0]).toMatchObject({ first_name: 'Бат', username: 'bat' });
    });

    it('эрт сунгавал үлдсэн хоног дээр нэмэгдэнэ', async () => {
        await buyAndPay();
        await buyAndPay();
        expect(await daysLeft()).toBeCloseTo(60, 2);
    });

    it('линк илгээх түр алдааг cron нөхнө', async () => {
        await press(BUYER, 'buy');
        respond.sendMessage = (p) => (p.chat_id === BUYER.id ? new Reject(500, 'Internal') : true);
        await confirm();
        expect((await rows('telegram_orders'))[0].delivered_at).toBeNull();
        expect(await daysLeft()).toBeCloseTo(30, 2);
        expect((await getDashboardState(shopId, true)).bot!.problem).toContain('линк илгээж чадсангүй');

        delete respond.sendMessage;
        calls = [];
        await db.from('telegram_orders').update({ delivery_claimed_at: new Date(0).toISOString() }).eq('shop_id', shopId);
        await runTelegramCron();
        expect(messagesTo(BUYER.id)[0]).toContain('Төлбөр орлоо');
        expect((await getDashboardState(shopId, true)).bot!.problem).toBeNull();
    });

    it('"Төлсөн, шалгах": өөрийн захиалгыг л, ойр ойрхон биш шалгана', async () => {
        await press(BUYER, 'buy');
        const [payment] = await rows('payments');
        await press(BUYER, `check:${payment.id}`);
        expect(messagesTo(BUYER.id).at(-1)).toContain('хараахан ороогүй');
        paidInvoices.add('inv-1');
        await press({ id: 555, first_name: 'Өөр' }, `check:${payment.id}`);
        await press(BUYER, `check:${payment.id}`);
        expect(messagesTo(BUYER.id).at(-1)).toContain('Саяхан шалгасан');
        expect(await rows('telegram_subscriptions')).toHaveLength(0);

        await db.from('telegram_orders').update({ last_check_at: new Date(0).toISOString() }).eq('shop_id', shopId);
        await press(BUYER, `check:${payment.id}`);
        expect(messagesTo(BUYER.id).filter((t) => t.includes('Төлбөр орлоо'))).toHaveLength(1);
        expect(await daysLeft()).toBeCloseTo(30, 2);
    });

    it('QPay ажиллахгүй бол худалдан авагчид хэлж, эзэнд нэг удаа мэдэгдэнэ', async () => {
        createInvoice.mockResolvedValue(null);
        await press(BUYER, 'buy');
        await press(BUYER, 'buy');
        expect(messagesTo(BUYER.id).at(-1)).toContain('үүсгэж чадсангүй');
        expect(messagesTo(OWNER.id)).toHaveLength(1);
        expect((await rows('payments')).every((p) => p.status === 'failed')).toBe(true);
    });
});

describe('сувагт нэвтрэх, хугацаа', () => {
    beforeEach(setUpShop);

    it('эрхтэй хүнийг зөвшөөрч, эрхгүйг татгалзана', async () => {
        await join(BUYER);
        expect(sent('declineChatJoinRequest')).toHaveLength(1);
        expect(sent('approveChatJoinRequest')).toHaveLength(0);
        await buyAndPay();
        await join(BUYER);
        expect(sent('approveChatJoinRequest')).toEqual([{ chat_id: PRIVATE.id, user_id: BUYER.id }]);
        await setExpiry(-1000);
        await join(BUYER);
        expect(sent('declineChatJoinRequest')).toHaveLength(2);
    });

    it('3 ба 1 хоногийн өмнө тус бүр нэг удаа сануулна', async () => {
        await buyAndPay();
        const reminders = () => messagesTo(BUYER.id).filter((t) => t.includes('дуусна')).length;
        await runTelegramCron();
        expect(reminders()).toBe(0);
        await setExpiry(2.5 * DAY);
        await runTelegramCron();
        await runTelegramCron();
        expect(reminders()).toBe(1);
        await setExpiry(0.5 * DAY);
        await runTelegramCron();
        await runTelegramCron();
        expect(reminders()).toBe(2);
    });

    it('хугацаа дуусахад хасаж, дахин төлбөл буцааж оруулна', async () => {
        await buyAndPay();
        await setExpiry(-1000);
        calls = [];
        await runTelegramCron();
        await runTelegramCron();
        expect(sent('banChatMember')).toEqual([{ chat_id: PRIVATE.id, user_id: BUYER.id }]);
        expect(sent('unbanChatMember')).toHaveLength(1);
        expect((await rows('telegram_subscriptions'))[0].status).toBe('expired');
        expect(messagesTo(BUYER.id)).toEqual([expect.stringContaining('эрх дууслаа')]);
        await buyAndPay();
        expect(await daysLeft()).toBeCloseTo(30, 2);
        await join(BUYER);
        expect(sent('approveChatJoinRequest')).toHaveLength(1);
    });

    it('хасаж чадахгүй бол дууссан гэж тэмдэглэхгүй, эзэнд нэг удаа мэдэгдэнэ', async () => {
        await buyAndPay();
        await setExpiry(-1000);
        respond.banChatMember = () => new Reject(400, 'Bad Request: not enough rights');
        await runTelegramCron();
        await runTelegramCron();
        expect((await rows('telegram_subscriptions'))[0].status).toBe('active');
        expect(messagesTo(OWNER.id).filter((t) => t.includes('хасаж чадсангүй'))).toHaveLength(1);
        respond.banChatMember = () => new Reject(400, 'Bad Request: PARTICIPANT_ID_INVALID');
        await runTelegramCron();
        expect((await rows('telegram_subscriptions'))[0].status).toBe('expired');
    });

    it('/grant зөвхөн эзэнд ажиллана', async () => {
        await message(BUYER, { text: `/grant ${BUYER.id} 300` });
        expect(await rows('telegram_subscriptions')).toHaveLength(0);
        await message(OWNER, { text: `/grant ${BUYER.id} 7` });
        expect(await daysLeft()).toBeCloseTo(7, 2);
        await message(OWNER, { text: '/grant abc' });
        expect(messagesTo(OWNER.id).at(-1)).toContain('Ингэж бичнэ');
    });

    it('ботоо салгаад дахин холбоход гишүүдийн эрх хэвээр', async () => {
        await buyAndPay();
        await disconnectBot(shopId);
        expect(sent('deleteWebhook')).toHaveLength(1);
        expect((await getDashboardState(shopId, true)).bot).toBeNull();
        await connectBot(shopId, TOKEN);
        const state = await getDashboardState(shopId, true);
        expect(state.members).toHaveLength(1);
        expect(Number(state.stats!.active_count)).toBe(1);
        expect(Number(state.stats!.month_revenue)).toBe(29000);
    });
});

describe('хичээл', () => {
    beforeEach(setUpShop);
    const lessonButton = (kind: string) =>
        buttonsTo(OWNER.id).filter((b) => b.callback_data?.startsWith(`lesson:${kind}:`)).at(-1)!.callback_data;

    it('видеог хамгаалалттай нийтэлж, нээлттэй сувагт товчтой зарлана', async () => {
        await message(OWNER, { video: {}, caption: '1-р хичээл\nPrompt гэж юу вэ' });
        await press(BUYER, lessonButton('now'));
        expect(sent('copyMessage')).toHaveLength(0);
        await press(OWNER, lessonButton('now'));
        await press(OWNER, lessonButton('now'));
        expect(sent('copyMessage')).toEqual([
            { chat_id: PRIVATE.id, from_chat_id: OWNER.id, message_id: messageId, protect_content: true },
        ]);
        expect(messagesTo(PUBLIC.id)).toEqual(['<b>Шинэ хичээл: 1-р хичээл</b>\n\nPrompt гэж юу вэ']);
        expect(buttonsTo(PUBLIC.id)[0].url).toBe('https://t.me/ai_lesson_bot?start=channel');
    });

    it('гарчиггүй видеоны гарчгийг асууж, хуваарьт цагт нь нийтэлнэ', async () => {
        await message(OWNER, { video: {} });
        expect(messagesTo(OWNER.id).at(-1)).toContain('Гарчгийг');
        await message(OWNER, { text: '2-р хичээл' });
        await press(OWNER, lessonButton('tomorrow'));
        await runTelegramCron();
        expect(sent('copyMessage')).toHaveLength(0);
        await db.from('telegram_lessons').update({ publish_at: new Date(Date.now() - 1000).toISOString() }).eq('shop_id', shopId);
        await runTelegramCron();
        await runTelegramCron();
        expect(sent('copyMessage')).toEqual([expect.objectContaining({ caption: '2-р хичээл' })]);
        expect((await getDashboardState(shopId, true)).lessons).toEqual([expect.objectContaining({ status: 'published' })]);
    });

    it('Telegram мэдэгдлээ давтвал хичээл давхардахгүй', async () => {
        const video = { message_id: 50, from: OWNER, chat: { id: OWNER.id, type: 'private' as const }, video: {}, caption: 'A' };
        await update({ message: video });
        await update({ message: video });
        expect(await rows('telegram_lessons')).toHaveLength(1);
    });

    it('нийтэлж чадаагүй хичээл ноорог хэвээр, эзэн дахин оролдож болно', async () => {
        await message(OWNER, { video: {}, caption: 'A' });
        respond.copyMessage = () => new Reject(400, 'chat not found');
        await press(OWNER, lessonButton('now'));
        expect((await rows('telegram_lessons'))[0].status).toBe('draft');
        expect(messagesTo(PUBLIC.id)).toHaveLength(0);
        delete respond.copyMessage;
        await press(OWNER, lessonButton('now'));
        expect((await rows('telegram_lessons'))[0].status).toBe('published');
    });

    it('худалдан авагчийн илгээсэн видео хичээл болохгүй', async () => {
        await message(BUYER, { video: {}, caption: 'spam' });
        expect(await rows('telegram_lessons')).toHaveLength(0);
    });
});
