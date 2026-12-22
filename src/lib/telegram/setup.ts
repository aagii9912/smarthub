/** Самбараас бот, суваг, үнээ тохируулах урсгал. */

import crypto from 'crypto';
import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import type { UpdateTelegramSettingsInput } from '@/lib/validations/telegram';
import { createTelegram, errorText, TelegramError } from './api';
import { APP_URL, loadContext, updateBot } from './context';
import { iso, monthStart } from './format';
import type { TelegramBotRow, TelegramContext, TelegramLessonRow, TelegramSubscriptionRow, TgUser } from './types';

const WEBHOOK_PATH = '/api/telegram/webhook/';
const ALLOWED_UPDATES = ['message', 'callback_query', 'chat_join_request', 'my_chat_member'];

/** Хэрэглэгчид шууд харуулж болох алдаа. */
export class TelegramSetupError extends Error {
    constructor(
        message: string,
        readonly status = 400,
    ) {
        super(message);
        this.name = 'TelegramSetupError';
    }
}

const randomKey = () => crypto.randomBytes(24).toString('base64url');

export async function connectBot(shopId: string, token: string): Promise<void> {
    const tg = createTelegram(token);
    let me: TgUser;
    try {
        me = await tg.call<TgUser>('getMe');
    } catch (err: unknown) {
        if (err instanceof TelegramError && (err.code === 401 || err.code === 404))
            throw new TelegramSetupError('Token буруу байна. @BotFather-ийн өгсөн мөрийг бүтнээр нь хуулна уу.');
        throw new TelegramSetupError('Telegram-аас хариу ирсэнгүй. Дахин оролдоно уу.', 502);
    }

    const db = supabaseAdmin();
    const { data: sameBot } = await db.from('telegram_bots').select('shop_id').eq('bot_id', me.id).maybeSingle();
    if (sameBot && sameBot.shop_id !== shopId)
        throw new TelegramSetupError('Энэ бот өөр дэлгүүрт холбогдсон байна.', 409);

    const { url: currentUrl } = await tg.call<{ url: string }>('getWebhookInfo');
    if (currentUrl && !currentUrl.includes(WEBHOOK_PATH))
        throw new TelegramSetupError(
            'Энэ бот өөр системд холбогдсон байна. @BotFather-ээс шинэ бот үүсгээд түүнийхээ token-ыг оруулна уу.',
            409,
        );

    const { data: existing } = await db.from('telegram_bots').select('id, bot_id').eq('shop_id', shopId).maybeSingle();
    const id = existing?.id ?? crypto.randomUUID();
    const secret = randomKey();
    try {
        await tg.call('setWebhook', {
            url: `${APP_URL}${WEBHOOK_PATH}${id}`,
            secret_token: secret,
            allowed_updates: ALLOWED_UPDATES,
        });
    } catch (err: unknown) {
        logger.error('Telegram setWebhook failed', { shopId, error: errorText(err) });
        throw new TelegramSetupError(`Ботыг холбож чадсангүй: ${errorText(err)}`, 502);
    }

    const { error } = await db.from('telegram_bots').upsert(
        {
            id,
            shop_id: shopId,
            bot_id: me.id,
            bot_username: me.username,
            bot_token: token,
            webhook_secret: secret,
            last_error: null,
            last_error_at: null,
            updated_at: iso(Date.now()),
            // Өөр бот болсон бол хуучин ботын суваг, эзний холболт хүчингүй. Үнэ, нэр хэвээр.
            ...(existing?.bot_id !== me.id && {
                owner_telegram_id: null,
                owner_name: null,
                owner_link_code: randomKey(),
                private_channel_id: null,
                private_channel_title: null,
                private_invite_link: null,
                public_channel_id: null,
                public_channel_title: null,
                public_channel_username: null,
                is_selling: false,
            }),
        },
        { onConflict: 'shop_id' },
    );
    if (error) throw new Error(`telegram_bots: ${error.message}`);

    await tg
        .call('setMyCommands', {
            commands: [
                { command: 'start', description: 'Сарын эрх авах' },
                { command: 'status', description: 'Эрхээ шалгах, сувагт орох' },
            ],
        })
        .catch((err) => logger.warn('Telegram setMyCommands failed', { error: errorText(err) }));
}

export async function disconnectBot(shopId: string): Promise<void> {
    const ctx = await loadContext('shop_id', shopId);
    if (!ctx) return;
    await ctx.tg
        .call('deleteWebhook')
        .catch((err) => logger.warn('Telegram deleteWebhook failed', { shopId, error: errorText(err) }));
    const { error } = await ctx.db.from('telegram_bots').delete().eq('id', ctx.bot.id);
    if (error) throw new Error(`telegram_bots: ${error.message}`);
}

async function qpayStatus(ctx: Pick<TelegramContext, 'db'>, shopId: string) {
    const { data: shop } = await ctx.db
        .from('shops')
        .select(
            'phone, qpay_status, qpay_merchant_id, qpay_account_number, bank_name, account_name, account_number, register_number, merchant_type',
        )
        .eq('id', shopId)
        .single();
    return { shop, active: !!shop?.qpay_merchant_id && shop.qpay_status === 'active' };
}

export async function updateSettings(shopId: string, input: UpdateTelegramSettingsInput): Promise<void> {
    const ctx = await loadContext('shop_id', shopId);
    if (!ctx) throw new TelegramSetupError('Эхлээд ботоо холбоно уу.', 404);
    const { reset_owner, reset_channel, ...settings } = input;
    const patch: Partial<TelegramBotRow> = { ...settings };

    if (reset_owner) Object.assign(patch, { owner_telegram_id: null, owner_name: null, owner_link_code: randomKey() });
    if (reset_channel === 'private')
        Object.assign(patch, {
            private_channel_id: null,
            private_channel_title: null,
            private_invite_link: null,
            is_selling: false,
        });
    if (reset_channel === 'public')
        Object.assign(patch, { public_channel_id: null, public_channel_title: null, public_channel_username: null });

    if (patch.is_selling) {
        const next = { ...ctx.bot, ...patch };
        if (!next.price || !next.course_name) throw new TelegramSetupError('Эхлээд нэр, үнээ оруулна уу.');
        if (!next.private_channel_id) throw new TelegramSetupError('Эхлээд хаалттай сувгаа холбоно уу.');
        if (!(await qpayStatus(ctx, shopId)).active) throw new TelegramSetupError('Эхлээд орлогын дансаа холбоно уу.');
    }
    await updateBot(ctx, patch);
}

const addBotUrl = (username: string, rights: string) => `https://t.me/${username}?startchannel&admin=${rights}`;

type Member = Pick<TelegramSubscriptionRow, 'telegram_user_id' | 'username' | 'first_name' | 'expires_at'>;
type Lesson = Pick<TelegramLessonRow, 'id' | 'title' | 'status' | 'publish_at' | 'published_at'>;

/** Самбарт харуулах бүх зүйл. Token, нууцыг хэзээ ч оруулахгүй. */
export async function getDashboardState(shopId: string, canManage: boolean) {
    const db = supabaseAdmin();
    const [{ shop, active: qpayActive }, { data: row, error }] = await Promise.all([
        qpayStatus({ db }, shopId),
        db.from('telegram_bots').select('*').eq('shop_id', shopId).maybeSingle(),
    ]);
    if (error) throw new Error(`telegram_bots: ${error.message}`);

    const payout = {
        active: qpayActive,
        account_last4: qpayActive ? String(shop?.qpay_account_number ?? '').slice(-4) : null,
        // Дансны мэдээллийг зөвхөн тохируулах эрхтэй хүнд урьдчилж бөглөнө.
        form: canManage
            ? {
                  bank_name: shop?.bank_name ?? '',
                  account_name: shop?.account_name ?? '',
                  account_number: shop?.account_number ?? '',
                  register_number: shop?.register_number ?? '',
                  merchant_type: shop?.merchant_type === 'company' ? 'company' : 'person',
                  phone: shop?.phone ?? '',
              }
            : null,
    };
    if (!row) return { can_manage: canManage, payout, bot: null, stats: null, members: [] as Member[], lessons: [] as Lesson[] };

    const bot = row as TelegramBotRow;
    const [stats, members, lessons] = await Promise.all([
        db.rpc('telegram_channel_stats', { p_shop_id: shopId, p_month_start: iso(monthStart(Date.now())) }).single(),
        db
            .from('telegram_subscriptions')
            .select('telegram_user_id, username, first_name, expires_at')
            .eq('shop_id', shopId)
            .order('expires_at', { ascending: false })
            .limit(200),
        db
            .from('telegram_lessons')
            .select('id, title, status, publish_at, published_at')
            .eq('shop_id', shopId)
            .in('status', ['scheduled', 'published'])
            .order('created_at', { ascending: false })
            .limit(10),
    ]);
    const failed = stats.error ?? members.error ?? lessons.error;
    if (failed) throw new Error(failed.message);

    return {
        can_manage: canManage,
        payout,
        bot: {
            username: bot.bot_username,
            owner_name: bot.owner_telegram_id ? (bot.owner_name ?? '') : null,
            owner_link:
                canManage && !bot.owner_telegram_id && bot.owner_link_code
                    ? `https://t.me/${bot.bot_username}?start=owner_${bot.owner_link_code}`
                    : null,
            private_channel: bot.private_channel_id ? { title: bot.private_channel_title } : null,
            public_channel: bot.public_channel_id
                ? { title: bot.public_channel_title, username: bot.public_channel_username }
                : null,
            add_private_url: addBotUrl(bot.bot_username, 'post_messages+invite_users+restrict_members'),
            add_public_url: addBotUrl(bot.bot_username, 'post_messages'),
            course_name: bot.course_name,
            price: bot.price,
            period_days: bot.period_days,
            support_username: bot.support_username,
            is_selling: bot.is_selling,
            problem: bot.last_error,
        },
        stats: stats.data as {
            active_count: number;
            expiring_count: number;
            month_sales: number;
            month_revenue: number;
        },
        members: (members.data ?? []) as Member[],
        lessons: (lessons.data ?? []) as Lesson[],
    };
}

export type TelegramDashboardState = Awaited<ReturnType<typeof getDashboardState>>;

