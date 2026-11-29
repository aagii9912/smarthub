import { NextResponse, NextRequest } from 'next/server';
import { z } from 'zod';
import { getAuthUser, getAuthUserShop } from '@/lib/auth/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { isMissingColumnError, missingColumnName } from '@/lib/utils/optional-columns';
import {
    LEAD_LOST_TAG,
    LEAD_STAGE_TAGS,
    LEAD_WON_TAG,
    currentLeadStage,
    withLeadStage,
} from '@/lib/dashboard/leadStages';
import { logLeadActivity } from '@/lib/leads/activities';

/**
 * Лидийн үе шатыг тогтооно (урагш ч, хойш ч).
 *
 * Tags route-оос ялгаатай нь: шатны бүх хуучин tag-ийг нэг үйлдлээр сольж,
 * хаалтын мэдээллийг (гэрээний дүн / алдсан шалтгаан) хамт хадгалж, шилжилтийг
 * `lead_activities`-д бүртгэнэ. Тайлангийн юүлүүр, алдсан шалтгаан, гэрээний
 * дүн бүгд эндээс тэжээгдэнэ.
 */

const stageSchema = z.object({
    // null = "Шинэ" (шатны tag-гүй).
    stage: z.enum(LEAD_STAGE_TAGS).nullable(),
    reason: z.string().trim().max(300).optional().nullable(),
    // Гэрээний дүн, ₮.
    value: z.number().positive().max(1_000_000_000_000).optional().nullable(),
});

export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> },
) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const parsed = stageSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
            return NextResponse.json(
                { error: 'Invalid input', details: parsed.error.issues.map((i) => i.message) },
                { status: 400 },
            );
        }
        const { stage } = parsed.data;
        const reason = stage === LEAD_LOST_TAG ? parsed.data.reason?.trim() || null : null;
        const value = stage === LEAD_WON_TAG ? parsed.data.value ?? null : null;

        const supabase = supabaseAdmin();
        const { data: customer } = await supabase
            .from('customers')
            .select('tags')
            .eq('id', id)
            .eq('shop_id', authShop.id)
            .maybeSingle();
        if (!customer) {
            return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
        }

        const before = currentLeadStage(customer.tags);
        const tags = withLeadStage(customer.tags, stage);

        // Хаалтын талбарууд: зөвхөн тухайн шатанд утгатай, бусад үед цэвэрлэнэ —
        // эс бол буцааж нээсэн лид хуучин "алдсан шалтгаан"-аа тайланд авч явна.
        // Утга өгөөгүй бол хуучин дүнг хэвээр үлдээнэ (шатаа л дахин дарсан).
        const update: Record<string, unknown> = { tags };
        if (stage !== LEAD_LOST_TAG) update.lead_lost_reason = null;
        else if (reason) update.lead_lost_reason = reason;
        if (stage !== LEAD_WON_TAG) update.lead_value = null;
        else if (value !== null) update.lead_value = value;

        let { error } = await supabase.from('customers').update(update).eq('id', id).eq('shop_id', authShop.id);
        // lead_* баганууд тусдаа migration-оор ирдэг. Байхгүй бол шатыг нь л хадгална.
        let detailsSaved = true;
        if (error && isMissingColumnError(error)) {
            logger.warn('Lead close columns missing — saving stage only', { column: missingColumnName(error) });
            detailsSaved = false;
            ({ error } = await supabase.from('customers').update({ tags }).eq('id', id).eq('shop_id', authShop.id));
        }
        if (error) throw new Error(error.message);

        if (before !== stage || reason || value !== null) {
            await logLeadActivity({
                shopId: authShop.id,
                customerId: id,
                type: 'stage_change',
                meta: {
                    from: before,
                    to: stage,
                    ...(reason ? { reason } : {}),
                    ...(value !== null ? { value } : {}),
                },
                actorId: await getAuthUser(),
            });
        }

        return NextResponse.json({ tags, stage, detailsSaved });
    } catch (error: unknown) {
        logger.error('Lead stage update error:', { error });
        return NextResponse.json({ error: 'Failed to update stage' }, { status: 500 });
    }
}
