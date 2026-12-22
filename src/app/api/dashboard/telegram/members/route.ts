import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth/membership';
import { errorText } from '@/lib/telegram/api';
import { loadContext } from '@/lib/telegram/context';
import { telegramErrorResponse } from '@/lib/telegram/http';
import { getDashboardState, TelegramSetupError } from '@/lib/telegram/setup';
import { grantAccess, revokeAccess, sendAccess } from '@/lib/telegram/subscriptions';
import { logger } from '@/lib/utils/logger';
import { telegramMemberActionSchema } from '@/lib/validations/telegram';

// POST /api/dashboard/telegram/members — гишүүний эрхийг гараар сунгах / хаах
export async function POST(request: NextRequest) {
    try {
        const { shop } = await requirePermission('settings:write');
        const parsed = telegramMemberActionSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success)
            return NextResponse.json({ error: parsed.error.issues[0].message, details: parsed.error.issues }, { status: 400 });

        const ctx = await loadContext('shop_id', shop.id);
        if (!ctx) throw new TelegramSetupError('Эхлээд ботоо холбоно уу.', 404);

        const input = parsed.data;
        // Эрх өөрчлөгдсөн ч Telegram тал нь амжилтгүй байж болно. UI үүнийг ялгаж хэлнэ.
        let telegram_ok = true;
        if (input.action === 'grant') {
            await grantAccess(ctx, { id: input.telegram_user_id }, input.days);
            try {
                await sendAccess(ctx, input.telegram_user_id, 'Танд эрх нээгдлээ.');
            } catch (err: unknown) {
                // Ботыг эхлүүлээгүй хүнд бот бичиж чадахгүй. Эрх нь нээгдсэн, /status-аар линкээ авна.
                telegram_ok = false;
                logger.warn('Telegram grant notice failed', { shopId: shop.id, error: errorText(err) });
            }
        } else {
            await revokeAccess(ctx, input.telegram_user_id);
            telegram_ok = !ctx.hadProblem;
        }
        return NextResponse.json({ ...(await getDashboardState(shop.id, true)), telegram_ok });
    } catch (error: unknown) {
        return telegramErrorResponse(error, 'members');
    }
}
