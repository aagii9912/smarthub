import { NextResponse } from 'next/server';
import { ForbiddenError } from '@/lib/auth/membership';
import { logger } from '@/lib/utils/logger';
import { TelegramSetupError } from './setup';

/** Самбарын Telegram маршрутуудын нэгдсэн алдааны хариу. */
export function telegramErrorResponse(error: unknown, action: string): NextResponse {
    if (error instanceof ForbiddenError || error instanceof TelegramSetupError)
        return NextResponse.json({ error: error.message }, { status: error.status });
    logger.error(`Telegram dashboard: ${action}`, { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: 'Алдаа гарлаа. Дахин оролдоно уу.' }, { status: 500 });
}
