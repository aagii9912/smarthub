import { NextResponse, NextRequest } from 'next/server';
import { z } from 'zod';
import { getAuthUser, getAuthUserShop } from '@/lib/auth/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { listLeadActivities, logLeadActivity } from '@/lib/leads/activities';

/**
 * Лидийн түүх: шат солилт, утасны дуудлага, тэмдэглэл.
 *
 * GET  → шинээс хуучин руу жагсаалт
 * POST → менежерийн тэмдэглэл нэмэх (шат солилт, дуудлага нь өөрийн үйлдлээс
 *        автоматаар бичигддэг: tags route, PATCH contacted)
 */

const noteSchema = z.object({
    body: z.string().trim().min(1, 'Тэмдэглэл хоосон байна').max(2000),
});

/** Лид энэ дэлгүүрийнх мөн үү (service-role клиент RLS-ийг алгасдаг тул заавал). */
async function ownsCustomer(shopId: string, customerId: string): Promise<boolean> {
    const { data } = await supabaseAdmin()
        .from('customers')
        .select('id')
        .eq('id', customerId)
        .eq('shop_id', shopId)
        .maybeSingle();
    return !!data;
}

export async function GET(
    _request: NextRequest,
    { params }: { params: Promise<{ id: string }> },
) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        if (!(await ownsCustomer(authShop.id, id))) {
            return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
        }

        const result = await listLeadActivities(authShop.id, id);
        return NextResponse.json(result);
    } catch (error: unknown) {
        logger.error('Lead activities fetch error:', { error });
        return NextResponse.json({ error: 'Failed to fetch activities' }, { status: 500 });
    }
}

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> },
) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const parsed = noteSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
            return NextResponse.json(
                { error: 'Invalid input', details: parsed.error.issues.map((i) => i.message) },
                { status: 400 },
            );
        }

        if (!(await ownsCustomer(authShop.id, id))) {
            return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
        }

        const activity = await logLeadActivity({
            shopId: authShop.id,
            customerId: id,
            type: 'note',
            body: parsed.data.body,
            actorId: await getAuthUser(),
        });

        // logLeadActivity нь fail-soft — null бол хүснэгт байхгүй эсвэл бичиж
        // чадаагүй. Тэмдэглэл алдагдсаныг хэрэглэгчид нуухгүй.
        if (!activity) {
            return NextResponse.json({ error: 'Тэмдэглэл хадгалагдсангүй' }, { status: 503 });
        }

        return NextResponse.json({ activity }, { status: 201 });
    } catch (error: unknown) {
        logger.error('Lead note create error:', { error });
        return NextResponse.json({ error: 'Failed to add note' }, { status: 500 });
    }
}
