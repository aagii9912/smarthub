import { logger } from '@/lib/utils/logger';
import { errorText } from './api';
import { APP_URL, courseName, reportProblem, say, updateBot } from './context';
import { dateTime, esc, money } from './format';
import {
    isMaterial,
    lessonAction,
    receiveMaterial,
    receiveTitle,
    subscribeButton,
    type LessonAction,
} from './lessons';
import { checkOrder, createOrder, payUrl } from './payments';
import { buyButton, getSubscription, grantAccess, handleJoinRequest, isActive, sendAccess } from './subscriptions';
import type { TelegramContext, TgMessage, TgUpdate, TgUser } from './types';

const OWNER_HELP = `<b>Танд зориулсан</b>
Видео, PDF, зураг илгээвэл хичээл болгож нийтэлнэ.
/promo текст: нээлттэй сувагт худалдан авах товчтой пост тавина
/grant ID хоног: эрх гараар нээнэ
Борлуулалт, гишүүдээ эндээс харна: ${APP_URL}/dashboard/telegram`;

const isOwner = (ctx: TelegramContext, userId: number) => ctx.bot.owner_telegram_id === userId;

export async function handleUpdate(ctx: TelegramContext, update: TgUpdate): Promise<void> {
    if (update.my_chat_member) await onBotRights(ctx, update.my_chat_member);
    else if (update.chat_join_request) await handleJoinRequest(ctx, update.chat_join_request);
    else if (update.callback_query) await onButton(ctx, update.callback_query);
    else if (update.message?.chat.type === 'private' && update.message.from)
        await onMessage(ctx, update.message, update.message.from);
}

/** Эзэн ботыг сувагт админ болгоход сувгийг өөрөө таньж холбоно. */
async function onBotRights(
    ctx: TelegramContext,
    { chat, from, new_chat_member: member }: NonNullable<TgUpdate['my_chat_member']>,
) {
    if (chat.type !== 'channel') return;
    const { bot } = ctx;
    const known = chat.id === bot.private_channel_id ? 'private' : chat.id === bot.public_channel_id ? 'public' : null;

    if (member.status !== 'administrator') {
        if (known === 'private') {
            await updateBot(ctx, {
                private_channel_id: null,
                private_channel_title: null,
                private_invite_link: null,
                is_selling: false,
            });
            await reportProblem(ctx, `Бот "${chat.title}" хаалттай сувгийн админ биш болсон тул борлуулалтыг зогсоолоо.`);
        } else if (known === 'public') {
            await updateBot(ctx, { public_channel_id: null, public_channel_title: null, public_channel_username: null });
            await reportProblem(ctx, `Бот "${chat.title}" нээлттэй сувгийн админ биш болсон.`);
        }
        return;
    }
    if (!isOwner(ctx, from.id)) return;

    const title = esc(chat.title);
    const kind = chat.username ? 'public' : 'private';
    const missing = [
        !member.can_post_messages && 'пост нийтлэх',
        kind === 'private' && !member.can_invite_users && 'хүн нэмэх',
        kind === 'private' && !member.can_restrict_members && 'хүн хасах',
    ].filter(Boolean);
    if (missing.length) {
        await say(ctx, from.id, `"${title}" сувагт надад эрх дутуу байна: ${missing.join(', ')}. Админы тохиргооноос асаана уу.`);
        return;
    }

    const current = kind === 'private' ? bot.private_channel_id : bot.public_channel_id;
    if (current && current !== chat.id) {
        await say(
            ctx,
            from.id,
            `${kind === 'private' ? 'Хаалттай' : 'Нээлттэй'} суваг аль хэдийн холбогдсон байна. "${title}" сувгаар солих бол эхлээд Syncly самбараас хуучныг нь салгана уу.`,
        );
        return;
    }

    if (kind === 'private') {
        await updateBot(ctx, {
            private_channel_id: chat.id,
            private_channel_title: chat.title ?? null,
            private_invite_link: null, // бот гараад буцаж орсон бол хуучин линк хүчингүй
        });
        await say(ctx, from.id, `"${title}" сувгийг <b>хичээлийн хаалттай суваг</b> болгож холболоо.`);
    } else {
        await updateBot(ctx, {
            public_channel_id: chat.id,
            public_channel_title: chat.title ?? null,
            public_channel_username: chat.username ?? null,
        });
        await say(ctx, from.id, `"${title}" сувгийг <b>нээлттэй суваг</b> болгож холболоо. Шинэ хичээлийн зарлал энд гарна.`);
    }
}

async function onMessage(ctx: TelegramContext, msg: TgMessage, from: TgUser) {
    const [first, ...args] = (msg.text ?? '').trim().split(/\s+/);
    const command = first.startsWith('/') ? first.split('@')[0].toLowerCase() : null;

    if (command === '/start' && args[0]?.startsWith('owner_')) return linkOwner(ctx, from, args[0].slice(6));
    if (command === '/id') return say(ctx, from.id, `Таны Telegram ID: <code>${from.id}</code>`);

    if (isOwner(ctx, from.id)) {
        if (isMaterial(msg)) return receiveMaterial(ctx, msg);
        if (command === '/grant') return grant(ctx, args);
        if (command === '/promo') return promo(ctx, (msg.text ?? '').trim().slice(first.length).trim());
        if (!command && msg.text && (await receiveTitle(ctx, msg))) return;
    }
    if (command === '/status') return status(ctx, from.id);
    return welcome(ctx, from.id);
}

/** Самбараас өгсөн нэг удаагийн линкээр орж ирсэн хүнийг эзэн болгоно. */
async function linkOwner(ctx: TelegramContext, from: TgUser, code: string) {
    const { data } = await ctx.db
        .from('telegram_bots')
        .update({ owner_telegram_id: from.id, owner_name: from.first_name ?? from.username ?? null, owner_link_code: null })
        .eq('id', ctx.bot.id)
        .eq('owner_link_code', code)
        .select('id')
        .maybeSingle();
    if (data) ctx.bot.owner_telegram_id = from.id;
    else if (!isOwner(ctx, from.id)) return say(ctx, from.id, 'Энэ линк хүчингүй болсон. Syncly самбараас шинээр нээнэ үү.');
    return say(ctx, from.id, `Холбогдлоо. Одоо Syncly самбартаа буцаж сувгуудаа холбоно уу.\n\n${OWNER_HELP}`);
}

async function welcome(ctx: TelegramContext, userId: number) {
    const { bot } = ctx;
    const sub = await getSubscription(ctx, userId);
    const active = sub && isActive(sub);
    const canBuy = bot.is_selling && bot.price;
    const buttons = [
        ...(canBuy ? buyButton(active ? 'Эрхээ сунгах' : 'Сарын эрх авах') : []),
        ...(active ? [[{ text: 'Хичээлийн суваг руу орох', callback_data: 'access' }]] : []),
    ];
    await say(
        ctx,
        userId,
        [
            `<b>${esc(courseName(ctx))}</b>`,
            canBuy
                ? `Шинэ хичээл тогтмол нэмэгдэнэ. Эрхтэй байх хугацаандаа бүх хичээлийг үзнэ.\n\nҮнэ: <b>${money(bot.price!)}</b>, ${bot.period_days} хоног. Автоматаар сунгагдахгүй.`
                : 'Борлуулалт одоогоор хаалттай байна.',
            active ? `Таны эрх ${dateTime(sub.expires_at)} хүртэл хүчинтэй.` : '',
            bot.support_username ? `Асуух зүйл байвал @${esc(bot.support_username)}` : '',
        ]
            .filter(Boolean)
            .join('\n\n'),
        buttons.length ? buttons : undefined,
    );
    if (isOwner(ctx, userId)) await say(ctx, userId, OWNER_HELP);
}

async function status(ctx: TelegramContext, userId: number) {
    if (isActive(await getSubscription(ctx, userId))) return sendAccess(ctx, userId, 'Таны эрх идэвхтэй байна.');
    return say(ctx, userId, 'Танд идэвхтэй эрх алга.', buyButton('Сарын эрх авах'));
}

async function onButton(ctx: TelegramContext, query: NonNullable<TgUpdate['callback_query']>) {
    await ctx.tg
        .call('answerCallbackQuery', { callback_query_id: query.id })
        .catch((err) => logger.warn('Telegram answerCallbackQuery failed', { error: errorText(err) }));
    const data = query.data ?? '';
    if (data === 'buy') return buy(ctx, query.from);
    if (data === 'access') return status(ctx, query.from.id);

    const check = data.match(/^check:([0-9a-f-]{36})$/);
    if (check) return manualCheck(ctx, query.from.id, check[1]);

    const lesson = data.match(/^lesson:(now|today|tomorrow|cancel):([0-9a-f-]{36})$/);
    if (lesson && isOwner(ctx, query.from.id))
        return lessonAction(ctx, query.from.id, lesson[1] as LessonAction, lesson[2]);
}

async function buy(ctx: TelegramContext, user: TgUser) {
    if (!ctx.bot.is_selling) return say(ctx, user.id, 'Борлуулалт одоогоор хаалттай байна. Түр хүлээгээрэй.');
    let order;
    try {
        order = await createOrder(ctx, user);
    } catch (err: unknown) {
        await say(ctx, user.id, 'Төлбөрийн линк үүсгэж чадсангүй. Хэдэн минутын дараа дахин оролдоно уу.', buyButton('Дахин оролдох'));
        return reportProblem(ctx, `Худалдан авагчид төлбөрийн линк үүсгэж чадсангүй: ${errorText(err)}`);
    }
    return say(
        ctx,
        user.id,
        `${esc(courseName(ctx))}: <b>${money(order.amount)}</b>, ${order.days} хоног.\n\nТөлбөр ормогц сувагт орох линкийг энд илгээнэ.`,
        [
            [{ text: 'QPay-ээр төлөх', url: payUrl(order) }],
            [{ text: 'Төлсөн, шалгах', callback_data: `check:${order.paymentId}` }],
        ],
    );
}

async function manualCheck(ctx: TelegramContext, userId: number, paymentId: string) {
    let result;
    try {
        result = await checkOrder(ctx, paymentId, userId);
    } catch (err: unknown) {
        logger.error('Telegram manual payment check failed', { paymentId, error: errorText(err) });
        return say(ctx, userId, 'QPay-ээс хариу ирсэнгүй. Төлсөн бол бот өөрөө шалгаад линкийг тань илгээнэ.');
    }
    if (result === 'wait') return say(ctx, userId, 'Саяхан шалгасан. Хэдэн секундын дараа дахин дарна уу.');
    if (result === 'pending')
        return say(ctx, userId, 'Төлбөр хараахан ороогүй байна. Төлсөн бол бот өөрөө шалгаад линкийг тань илгээнэ.');
    // 'confirmed' үед линк нь аль хэдийн явсан.
    if (result === 'already') return status(ctx, userId);
}

async function promo(ctx: TelegramContext, text: string) {
    const ownerId = ctx.bot.owner_telegram_id!;
    if (!ctx.bot.public_channel_id) return say(ctx, ownerId, 'Нээлттэй суваг холбогдоогүй байна. Syncly самбараас холбоно уу.');
    if (!text) return say(ctx, ownerId, 'Постын текстээ хамт бичнэ үү. Жишээ нь:\n/promo AI хичээлийн сарын эрх нээгдлээ');
    await say(ctx, ctx.bot.public_channel_id, esc(text), [[subscribeButton(ctx)]]);
    return say(ctx, ownerId, 'Нээлттэй сувагт нийтэллээ. Сувгийнхаа дээд хэсэгт pin хийгээрэй.');
}

async function grant(ctx: TelegramContext, [idText, daysText]: string[]) {
    const ownerId = ctx.bot.owner_telegram_id!;
    const userId = Number(idText);
    const days = daysText === undefined ? ctx.bot.period_days : Number(daysText);
    if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isInteger(days) || days < 1 || days > 366)
        return say(ctx, ownerId, 'Ингэж бичнэ: /grant 123456789 30\nХүн өөрийн ID-г ботод /id гэж бичээд авна.');
    const expires = await grantAccess(ctx, { id: userId }, days);
    let note = 'Линкийг нь илгээлээ.';
    try {
        await sendAccess(ctx, userId, 'Танд эрх нээгдлээ.');
    } catch (err: unknown) {
        note = `Гэхдээ линк илгээж чадсангүй (${esc(errorText(err))}). Тэр хүн ботод /status гэж бичээд авна.`;
    }
    return say(ctx, ownerId, `${userId}: ${dateTime(expires)} хүртэл эрх нээлээ. ${note}`);
}
