import { logger } from '@/lib/utils/logger';
import { errorText, isBlocked } from './api';
import { courseName, reportProblem, say, updateBot } from './context';
import { DAY, dateTime, esc, iso } from './format';
import type { InlineKeyboard, TelegramContext, TelegramSubscriptionRow, TgUpdate, TgUser } from './types';

/** Нэг ажиллагаанд нэг дэлгүүрээс авах дээд тоо. Үлдсэнийг дараагийн cron авна. */
const BATCH = 50;

export const buyButton = (text: string): InlineKeyboard => [[{ text, callback_data: 'buy' }]];

export async function getSubscription(ctx: TelegramContext, userId: number): Promise<TelegramSubscriptionRow | null> {
    const { data, error } = await ctx.db
        .from('telegram_subscriptions')
        .select('*')
        .eq('shop_id', ctx.bot.shop_id)
        .eq('telegram_user_id', userId)
        .maybeSingle();
    if (error) throw new Error(`telegram_subscriptions: ${error.message}`);
    return data as TelegramSubscriptionRow | null;
}

export const isActive = (sub: Pick<TelegramSubscriptionRow, 'expires_at'> | null) =>
    !!sub && new Date(sub.expires_at).getTime() > Date.now();

/** Гараар эрх нээх. Төлбөрөөр нээгдэх эрхийг database trigger хийдэг. */
export async function grantAccess(ctx: TelegramContext, user: TgUser, days: number): Promise<string> {
    const { data, error } = await ctx.db.rpc('telegram_extend_subscription', {
        p_shop_id: ctx.bot.shop_id,
        p_user_id: user.id,
        p_days: days,
        p_username: user.username ?? null,
        p_first_name: user.first_name ?? null,
    });
    if (error) throw new Error(`telegram_extend_subscription: ${error.message}`);
    return data as string;
}

/** Эрхийг одоо дуусгана. Сувгаас хасах ажлыг removeExpired хийнэ. */
export async function revokeAccess(ctx: TelegramContext, userId: number): Promise<void> {
    const { error } = await ctx.db
        .from('telegram_subscriptions')
        .update({ expires_at: iso(Date.now()) })
        .eq('shop_id', ctx.bot.shop_id)
        .eq('telegram_user_id', userId)
        .gt('expires_at', iso(Date.now()));
    if (error) throw new Error(`telegram_subscriptions: ${error.message}`);
    await removeExpired(ctx);
}

/** Нэг линк хангалттай: хүсэлт бүрийг бот шалгадаг тул бусдад дамжуулаад нэмэргүй. */
async function inviteLink(ctx: TelegramContext): Promise<string> {
    if (ctx.bot.private_invite_link) return ctx.bot.private_invite_link;
    const { invite_link } = await ctx.tg.call<{ invite_link: string }>('createChatInviteLink', {
        chat_id: ctx.bot.private_channel_id,
        name: 'Syncly',
        creates_join_request: true,
    });
    await updateBot(ctx, { private_invite_link: invite_link });
    return invite_link;
}

export async function sendAccess(ctx: TelegramContext, userId: number, heading: string): Promise<void> {
    if (!ctx.bot.private_channel_id) throw new Error('Хаалттай суваг холбогдоогүй байна');
    const sub = await getSubscription(ctx, userId);
    if (!sub || !isActive(sub)) return;
    // Урьд нь хасагдсан хүн дахин орж чаддаг байхын тулд хоригийг нь арилгана.
    await ctx.tg
        .call('unbanChatMember', { chat_id: ctx.bot.private_channel_id, user_id: userId, only_if_banned: true })
        .catch((err) => logger.warn('Telegram unban failed', { error: errorText(err) }));
    await say(
        ctx,
        userId,
        `${heading}\n\nТаны эрх <b>${dateTime(sub.expires_at)}</b> хүртэл хүчинтэй.\n\n` +
            'Доорх товчийг дараад элсэх хүсэлт илгээнэ үү. Бот шууд зөвшөөрнө. ' +
            'Хэрэв та сувагт аль хэдийн орсон бол юу ч хийх шаардлагагүй.',
        [[{ text: 'Хичээлийн суваг руу орох', url: await inviteLink(ctx) }]],
    );
}

export async function handleJoinRequest(
    ctx: TelegramContext,
    req: NonNullable<TgUpdate['chat_join_request']>,
): Promise<void> {
    if (req.chat.id !== ctx.bot.private_channel_id) return;
    const target = { chat_id: req.chat.id, user_id: req.from.id };
    if (isActive(await getSubscription(ctx, req.from.id))) {
        await ctx.tg.call('approveChatJoinRequest', target);
        return;
    }
    // user_chat_id руу зөвхөн хүсэлтийг шийдэхээс өмнө бичиж болдог.
    await say(
        ctx,
        req.user_chat_id,
        'Энэ суваг сарын эрхтэй хүмүүст нээлттэй. Эрхээ авсны дараа линкээр дахин ороорой.',
        [[{ text: 'Сарын эрх авах', url: `https://t.me/${ctx.bot.bot_username}?start=join` }]],
    ).catch((err) => logger.warn('Telegram join reply failed', { error: errorText(err) }));
    await ctx.tg.call('declineChatJoinRequest', target);
}

const REMINDER_DAYS = [1, 3]; // дуусахаас өмнөх хоног, багаас их рүү

export async function sendReminders(ctx: TelegramContext): Promise<void> {
    const now = Date.now();
    const { data, error } = await ctx.db
        .from('telegram_subscriptions')
        .select('*')
        .eq('shop_id', ctx.bot.shop_id)
        .eq('status', 'active')
        .gt('expires_at', iso(now))
        .lte('expires_at', iso(now + Math.max(...REMINDER_DAYS) * DAY))
        .order('expires_at')
        .limit(500);
    if (error) throw new Error(`telegram_subscriptions: ${error.message}`);

    let sent = 0;
    for (const sub of (data ?? []) as TelegramSubscriptionRow[]) {
        const due = REMINDER_DAYS.find((d) => new Date(sub.expires_at).getTime() <= now + d * DAY)!;
        if (sub.reminded_days !== null && sub.reminded_days <= due) continue;
        if (++sent > BATCH) return;
        try {
            await say(
                ctx,
                sub.telegram_user_id,
                `<b>${esc(courseName(ctx))}</b>: таны эрх ${dateTime(sub.expires_at)}-д дуусна. ` +
                    'Одоо сунгавал үлдсэн хоног дээр чинь нэмэгдэнэ.',
                buyButton('Эрхээ сунгах'),
            );
        } catch (err: unknown) {
            logger.warn('Telegram reminder failed', { error: errorText(err) });
            if (!isBlocked(err)) continue; // түр зуурын алдаа бол дараа дахина
        }
        await ctx.db
            .from('telegram_subscriptions')
            .update({ reminded_days: due })
            .eq('id', sub.id)
            .eq('expires_at', sub.expires_at);
    }
}

// Хүн сувагт байхгүй, эсвэл өөрөө админ бол хасах зүйл алга.
const NOTHING_TO_REMOVE = /PARTICIPANT|user not found|USER_ID_INVALID|user is an administrator|remove chat owner/i;

export async function removeExpired(ctx: TelegramContext): Promise<void> {
    if (!ctx.bot.private_channel_id) return;
    const { data, error } = await ctx.db
        .from('telegram_subscriptions')
        .select('id, telegram_user_id')
        .eq('shop_id', ctx.bot.shop_id)
        .eq('status', 'active')
        .lte('expires_at', iso(Date.now()))
        .order('expires_at')
        .limit(BATCH);
    if (error) throw new Error(`telegram_subscriptions: ${error.message}`);

    for (const { telegram_user_id: userId } of data ?? []) {
        if (isActive(await getSubscription(ctx, userId))) continue; // дөнгөж сая сунгасан
        const target = { chat_id: ctx.bot.private_channel_id, user_id: userId };
        try {
            await ctx.tg.call('banChatMember', target);
        } catch (err: unknown) {
            if (!NOTHING_TO_REMOVE.test(errorText(err))) {
                await reportProblem(
                    ctx,
                    `Эрх нь дууссан хүнийг сувгаас хасаж чадсангүй: ${errorText(err)}. Бот хаалттай сувагтаа админ эсэхийг шалгана уу. Бот өөрөө дахин оролдоно.`,
                );
                return;
            }
        }
        // Хориг биш, зөвхөн хасалт: дахин төлбөл орж чадна.
        await ctx.tg
            .call('unbanChatMember', { ...target, only_if_banned: true })
            .catch((err) => logger.warn('Telegram unban failed', { error: errorText(err) }));

        const { data: expired } = await ctx.db
            .from('telegram_subscriptions')
            .update({ status: 'expired' })
            .eq('shop_id', ctx.bot.shop_id)
            .eq('telegram_user_id', userId)
            .lte('expires_at', iso(Date.now()))
            .select('id')
            .maybeSingle();
        if (!expired) {
            // Хасаж байх хооронд сунгасан: шинэ линкийг нь явуулна.
            await sendAccess(ctx, userId, 'Таны эрх сунгагдсан байна.').catch((err) =>
                logger.warn('Telegram access resend failed', { error: errorText(err) }),
            );
            continue;
        }
        await say(
            ctx,
            userId,
            'Таны сарын эрх дууслаа. Дахин авбал хуучин, шинэ хичээлүүд бүгд нээгдэнэ.',
            buyButton('Эрхээ сэргээх'),
        ).catch((err) => logger.warn('Telegram expiry notice failed', { error: errorText(err) }));
    }
}
