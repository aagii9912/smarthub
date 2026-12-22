import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { errorText } from '@/lib/telegram/api';
import { loadContext } from '@/lib/telegram/context';
import type { TgUpdate } from '@/lib/telegram/types';
import { handleUpdate } from '@/lib/telegram/updates';
import { logger } from '@/lib/utils/logger';

export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function secretMatches(received: string | null, expected: string): boolean {
    const a = Buffer.from(received ?? '');
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * POST /api/telegram/webhook/[botId]
 * Дэлгүүрүүдийн ботын мэдэгдэл. setWebhook-д өгсөн secret_token-оор баталгаажна.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ botId: string }> }) {
    const { botId } = await params;
    const ctx = UUID.test(botId) ? await loadContext('id', botId) : null;
    if (!ctx || !secretMatches(request.headers.get('x-telegram-bot-api-secret-token'), ctx.bot.webhook_secret))
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const update = (await request.json().catch(() => null)) as TgUpdate | null;
    if (!update) return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });

    try {
        await handleUpdate(ctx, update);
    } catch (err: unknown) {
        logger.error('Telegram update failed', { shopId: ctx.bot.shop_id, updateId: update.update_id, error: errorText(err) });
        // 5xx өгвөл Telegram давтан явуулна. Элсэх хүсэлтийг давтах аюулгүй бөгөөд
        // давтахгүй бол төлсөн хүн гацна. Бусдыг давтвал пост, эрх давхардаж болзошгүй.
        if (update.chat_join_request) return NextResponse.json({ error: 'Retry' }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
}
