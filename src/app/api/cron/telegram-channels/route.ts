import { NextRequest, NextResponse } from 'next/server';
import { runTelegramCron } from '@/lib/telegram/cron';
import { logger } from '@/lib/utils/logger';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/cron/telegram-channels (5 минут тутам)
 * Илгээгдээгүй линк, хуваарьт хичээл, дуусах сануулга, хугацаа дууссан гишүүнийг хасах.
 */
export async function GET(request: NextRequest) {
    const secret = process.env.CRON_SECRET;
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`)
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    try {
        return NextResponse.json(await runTelegramCron());
    } catch (error: unknown) {
        logger.error('Cron telegram-channels error', { error: error instanceof Error ? error.message : String(error) });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
