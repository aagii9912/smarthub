import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { errorText } from './api';
import { createContext, updateBot } from './context';
import { publishDue, recoverStuckLessons } from './lessons';
import { retryDeliveries } from './payments';
import { removeExpired, sendReminders } from './subscriptions';
import type { TelegramBotRow } from './types';

const CONCURRENCY = 5;

/** Мөнгө төлсөн хүний линк хамгийн түрүүнд, сувгаас хасах нь хамгийн сүүлд. */
const STEPS = { retryDeliveries, recoverStuckLessons, publishDue, sendReminders, removeExpired };

async function runBot(bot: TelegramBotRow, deadline: number): Promise<number> {
    const ctx = createContext(bot);
    let failures = 0;
    for (const [step, run] of Object.entries(STEPS)) {
        if (Date.now() > deadline) return failures;
        try {
            await run(ctx);
        } catch (err: unknown) {
            // Нэг алхмын алдаа бусад алхам, бусад дэлгүүрийг зогсоохгүй.
            failures++;
            logger.error('Telegram cron step failed', { shopId: bot.shop_id, step, error: errorText(err) });
        }
    }
    if (!failures && !ctx.hadProblem && bot.last_error) await updateBot(ctx, { last_error: null, last_error_at: null });
    return failures;
}

export async function runTelegramCron(budgetMs = 45_000): Promise<{ bots: number; failures: number }> {
    const { data, error } = await supabaseAdmin().from('telegram_bots').select('*').order('created_at');
    if (error) throw new Error(`telegram_bots: ${error.message}`);
    const bots = (data ?? []) as TelegramBotRow[];
    const deadline = Date.now() + budgetMs;

    let next = 0;
    let failures = 0;
    const worker = async () => {
        while (next < bots.length && Date.now() < deadline) failures += await runBot(bots[next++], deadline);
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return { bots: next, failures };
}
