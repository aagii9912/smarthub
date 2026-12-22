import { logger } from '@/lib/utils/logger';
import { errorText } from './api';
import { say } from './context';
import { dateTime, esc, iso, ubTime } from './format';
import type { InlineKeyboard, TelegramContext, TelegramLessonRow, TgMessage } from './types';

export const LESSON_HOUR = 20; // хуваарьт нийтлэлийн цаг, Улаанбаатараар
const STUCK_MS = 10 * 60_000;

const MATERIAL_KINDS = ['video', 'document', 'photo', 'audio', 'animation', 'video_note', 'voice'];
export const isMaterial = (msg: TgMessage) => MATERIAL_KINDS.some((kind) => msg[kind]);

export type LessonAction = 'now' | 'today' | 'tomorrow' | 'cancel';

/** Эхний мөр нь гарчиг, үлдсэн нь тайлбар. */
function splitText(text: string) {
    const [first, ...rest] = text.trim().split('\n');
    return { title: first.trim().slice(0, 200), description: rest.join('\n').trim().slice(0, 700) };
}

const lessons = (ctx: TelegramContext) => ctx.db.from('telegram_lessons');

async function getLesson(ctx: TelegramContext, id: string): Promise<TelegramLessonRow | null> {
    const { data } = await lessons(ctx).select('*').eq('shop_id', ctx.bot.shop_id).eq('id', id).maybeSingle();
    return data as TelegramLessonRow | null;
}

export async function receiveMaterial(ctx: TelegramContext, msg: TgMessage) {
    const caption = msg.caption?.trim();
    const { data, error } = await lessons(ctx)
        .insert({
            shop_id: ctx.bot.shop_id,
            ...(caption && splitText(caption)),
            source_chat_id: msg.chat.id,
            source_message_id: msg.message_id,
        })
        .select('*')
        .single();
    if (error) {
        if (error.code === '23505') return; // Telegram мэдэгдлээ давтсан
        throw new Error(`telegram_lessons: ${error.message}`);
    }
    if (caption) return askWhen(ctx, msg.chat.id, data as TelegramLessonRow);
    return say(
        ctx,
        msg.chat.id,
        'Хичээлийг хүлээж авлаа. Гарчгийг нь бичээд илгээнэ үү. Эхний мөр нь гарчиг, дараагийн мөрүүд нь тайлбар болно.',
    );
}

/** Эзний энгийн бичвэр: гарчиггүй ноорог байвал түүний гарчиг болно. */
export async function receiveTitle(ctx: TelegramContext, msg: TgMessage): Promise<boolean> {
    const { data: draft } = await lessons(ctx)
        .select('id')
        .eq('shop_id', ctx.bot.shop_id)
        .eq('status', 'draft')
        .is('title', null)
        .order('created_at')
        .limit(1)
        .maybeSingle();
    if (!draft) return false;
    await lessons(ctx)
        .update({ ...splitText(msg.text ?? ''), custom_caption: true })
        .eq('id', draft.id);
    const lesson = await getLesson(ctx, draft.id);
    if (lesson) await askWhen(ctx, msg.chat.id, lesson);
    return true;
}

function askWhen(ctx: TelegramContext, chatId: number, lesson: TelegramLessonRow, intro = '') {
    const now = Date.now();
    const later: InlineKeyboard[number] = [];
    if (ubTime(now, 0, LESSON_HOUR) > now)
        later.push({ text: `Өнөөдөр ${LESSON_HOUR}:00`, callback_data: `lesson:today:${lesson.id}` });
    later.push({ text: `Маргааш ${LESSON_HOUR}:00`, callback_data: `lesson:tomorrow:${lesson.id}` });
    return say(ctx, chatId, `${intro}<b>${esc(lesson.title)}</b>\nХэзээ нийтлэх вэ?`, [
        [{ text: 'Одоо нийтлэх', callback_data: `lesson:now:${lesson.id}` }],
        later,
        [{ text: 'Болих', callback_data: `lesson:cancel:${lesson.id}` }],
    ]);
}

export async function lessonAction(ctx: TelegramContext, chatId: number, action: LessonAction, id: string) {
    const lesson = await getLesson(ctx, id);
    if (!lesson || !['draft', 'scheduled'].includes(lesson.status))
        return say(ctx, chatId, 'Энэ хичээл аль хэдийн нийтлэгдсэн эсвэл цуцлагдсан байна.');

    if (action === 'now') return publish(ctx, id);
    if (action === 'cancel') {
        await lessons(ctx).update({ status: 'cancelled' }).eq('id', id).in('status', ['draft', 'scheduled']);
        return say(ctx, chatId, `Цуцаллаа: ${esc(lesson.title)}`);
    }

    const at = ubTime(Date.now(), action === 'today' ? 0 : 1, LESSON_HOUR);
    if (at <= Date.now()) return askWhen(ctx, chatId, lesson, 'Тэр цаг өнгөрсөн байна.\n\n');
    await lessons(ctx)
        .update({ status: 'scheduled', publish_at: iso(at) })
        .eq('id', id)
        .in('status', ['draft', 'scheduled']);
    return say(ctx, chatId, `<b>${esc(lesson.title)}</b>\n${dateTime(at)}-д нийтэлнэ.`, [
        [{ text: 'Цуцлах', callback_data: `lesson:cancel:${id}` }],
    ]);
}

export const subscribeButton = (ctx: TelegramContext) => ({
    text: 'Сарын эрх авах',
    url: `https://t.me/${ctx.bot.bot_username}?start=channel`,
});

export async function publish(ctx: TelegramContext, id: string): Promise<void> {
    // Нэг хичээл хоёр удаа гарахаас сэргийлж эхлээд төлвийг нь авна.
    const { data } = await lessons(ctx)
        .update({ status: 'publishing', claimed_at: iso(Date.now()) })
        .eq('shop_id', ctx.bot.shop_id)
        .eq('id', id)
        .in('status', ['draft', 'scheduled'])
        .select('*')
        .maybeSingle();
    if (!data) return;
    const lesson = data as TelegramLessonRow;
    const ownerId = ctx.bot.owner_telegram_id ?? lesson.source_chat_id;

    try {
        if (!ctx.bot.private_channel_id) throw new Error('хаалттай суваг холбогдоогүй байна');
        await ctx.tg.call('copyMessage', {
            chat_id: ctx.bot.private_channel_id,
            from_chat_id: lesson.source_chat_id,
            message_id: lesson.source_message_id,
            protect_content: true,
            ...(lesson.custom_caption && {
                caption: [lesson.title, lesson.description].filter(Boolean).join('\n\n'),
            }),
        });
    } catch (err: unknown) {
        await lessons(ctx).update({ status: 'draft' }).eq('id', id);
        logger.error('Telegram lesson publish failed', { shopId: ctx.bot.shop_id, error: errorText(err) });
        await askWhen(ctx, ownerId, lesson, `⚠️ Хаалттай сувагт нийтэлж чадсангүй: ${esc(errorText(err))}\n\n`);
        return;
    }
    await lessons(ctx)
        .update({ status: 'published', published_at: iso(Date.now()) })
        .eq('id', id);

    let note = '';
    if (ctx.bot.public_channel_id) {
        try {
            await say(
                ctx,
                ctx.bot.public_channel_id,
                `<b>Шинэ хичээл: ${esc(lesson.title)}</b>${lesson.description ? `\n\n${esc(lesson.description)}` : ''}`,
                [[subscribeButton(ctx)]],
            );
            note = '\nНээлттэй сувагт зарлал нь гарлаа.';
        } catch (err: unknown) {
            note = `\n⚠️ Харин нээлттэй сувагт зарлал гаргаж чадсангүй: ${esc(errorText(err))}`;
        }
    }
    await say(ctx, ownerId, `Нийтэллээ: <b>${esc(lesson.title)}</b>${note}`);
}

export async function publishDue(ctx: TelegramContext): Promise<void> {
    const { data, error } = await lessons(ctx)
        .select('id')
        .eq('shop_id', ctx.bot.shop_id)
        .eq('status', 'scheduled')
        .lte('publish_at', iso(Date.now()))
        .order('publish_at')
        .limit(20);
    if (error) throw new Error(`telegram_lessons: ${error.message}`);
    for (const { id } of data ?? []) await publish(ctx, id);
}

/** Нийтлэх дундуур тасарсан бол давхар гаргахгүйн тулд эзнээс асууна. */
export async function recoverStuckLessons(ctx: TelegramContext): Promise<void> {
    const { data } = await lessons(ctx)
        .update({ status: 'draft' })
        .eq('shop_id', ctx.bot.shop_id)
        .eq('status', 'publishing')
        .lt('claimed_at', iso(Date.now() - STUCK_MS))
        .select('*');
    for (const lesson of (data ?? []) as TelegramLessonRow[])
        await askWhen(
            ctx,
            ctx.bot.owner_telegram_id ?? lesson.source_chat_id,
            lesson,
            '⚠️ Энэ хичээлийг нийтлэх явцад тасалдсан. Сувагт гарсан эсэхийг эхлээд шалгаарай.\n\n',
        );
}
