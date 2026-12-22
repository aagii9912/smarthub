import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { createTelegram, errorText } from './api';
import { HOUR, esc } from './format';
import type { InlineKeyboard, TelegramBotRow, TelegramContext } from './types';

export const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://www.syncly.mn').replace(/\/$/, '');

export function createContext(bot: TelegramBotRow): TelegramContext {
    return { db: supabaseAdmin(), tg: createTelegram(bot.bot_token), bot, hadProblem: false };
}

export async function loadContext(column: 'id' | 'shop_id', value: string): Promise<TelegramContext | null> {
    const { data, error } = await supabaseAdmin().from('telegram_bots').select('*').eq(column, value).maybeSingle();
    if (error) throw new Error(`telegram_bots: ${error.message}`);
    return data ? createContext(data as TelegramBotRow) : null;
}

export async function updateBot(ctx: TelegramContext, patch: Partial<TelegramBotRow>): Promise<void> {
    const { error } = await ctx.db
        .from('telegram_bots')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', ctx.bot.id);
    if (error) throw new Error(`telegram_bots: ${error.message}`);
    Object.assign(ctx.bot, patch);
}

export function say(ctx: TelegramContext, chatId: number, text: string, keyboard?: InlineKeyboard) {
    return ctx.tg.call('sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        ...(keyboard && { reply_markup: { inline_keyboard: keyboard } }),
    });
}

/**
 * Эзний анхаарах асуудлыг самбарт үлдээж, Telegram-аар мэдэгдэнэ.
 * Ижил асуудлыг 6 цагт нэг л удаа явуулна.
 */
export async function reportProblem(ctx: TelegramContext, text: string): Promise<void> {
    ctx.hadProblem = true;
    logger.error('Telegram channel problem', { shopId: ctx.bot.shop_id, problem: text });
    const { last_error, last_error_at, owner_telegram_id } = ctx.bot;
    if (last_error === text && last_error_at && Date.now() - new Date(last_error_at).getTime() < 6 * HOUR) return;
    await updateBot(ctx, { last_error: text, last_error_at: new Date().toISOString() });
    if (!owner_telegram_id) return;
    await say(ctx, owner_telegram_id, `⚠️ ${esc(text)}`).catch((err) =>
        logger.warn('Telegram owner alert failed', { shopId: ctx.bot.shop_id, error: errorText(err) }),
    );
}

export const courseName = (ctx: TelegramContext) => ctx.bot.course_name || 'Сарын эрх';
