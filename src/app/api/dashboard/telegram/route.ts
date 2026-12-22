import { NextRequest, NextResponse } from 'next/server';
import { getAuthUserShopAccess, requirePermission, roleCan } from '@/lib/auth/membership';
import { telegramErrorResponse } from '@/lib/telegram/http';
import { connectBot, disconnectBot, getDashboardState, updateSettings } from '@/lib/telegram/setup';
import { connectTelegramBotSchema, updateTelegramSettingsSchema } from '@/lib/validations/telegram';

// GET /api/dashboard/telegram — холболт, тохиргоо, гишүүд, хичээл
export async function GET() {
    try {
        const access = await getAuthUserShopAccess();
        if (!access) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        return NextResponse.json(await getDashboardState(access.shop.id, roleCan(access.role, 'settings:write')));
    } catch (error: unknown) {
        return telegramErrorResponse(error, 'GET');
    }
}

// POST /api/dashboard/telegram { token } — ботоо холбох
export async function POST(request: NextRequest) {
    try {
        const { shop } = await requirePermission('settings:write');
        const parsed = connectTelegramBotSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success)
            return NextResponse.json({ error: parsed.error.issues[0].message, details: parsed.error.issues }, { status: 400 });
        await connectBot(shop.id, parsed.data.token);
        return NextResponse.json(await getDashboardState(shop.id, true));
    } catch (error: unknown) {
        return telegramErrorResponse(error, 'POST');
    }
}

// PATCH /api/dashboard/telegram — үнэ, нэр, борлуулалт асаах, холболт солих
export async function PATCH(request: NextRequest) {
    try {
        const { shop } = await requirePermission('settings:write');
        const parsed = updateTelegramSettingsSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success)
            return NextResponse.json({ error: parsed.error.issues[0].message, details: parsed.error.issues }, { status: 400 });
        await updateSettings(shop.id, parsed.data);
        return NextResponse.json(await getDashboardState(shop.id, true));
    } catch (error: unknown) {
        return telegramErrorResponse(error, 'PATCH');
    }
}

// DELETE /api/dashboard/telegram — ботоо салгах. Гишүүдийн эрхийн бүртгэл үлдэнэ.
export async function DELETE() {
    try {
        const { shop } = await requirePermission('settings:write');
        await disconnectBot(shop.id);
        return NextResponse.json(await getDashboardState(shop.id, true));
    } catch (error: unknown) {
        return telegramErrorResponse(error, 'DELETE');
    }
}
