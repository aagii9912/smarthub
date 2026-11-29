import { NextResponse, NextRequest } from 'next/server';
import { getAuthUserShop } from '@/lib/auth/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { getAuthUser } from '@/lib/auth/auth';
import { LEAD_LOST_TAG, LEAD_WON_TAG, currentLeadStage, isLeadStageTag } from '@/lib/dashboard/leadStages';
import { logLeadActivity } from '@/lib/leads/activities';
import { isMissingColumnError } from '@/lib/utils/optional-columns';

/**
 * Record a pipeline move. Stage lives in `customers.tags`, which only says
 * where a lead is NOW; this row is what tells the funnel report when it moved
 * and — for a lost lead — why.
 */
async function recordStageChange(args: {
    shopId: string;
    customerId: string;
    before: string[];
    after: string[];
    reason?: string | null;
}) {
    const from = currentLeadStage(args.before);
    const to = currentLeadStage(args.after);
    if (from === to) return;
    await logLeadActivity({
        shopId: args.shopId,
        customerId: args.customerId,
        type: 'stage_change',
        meta: { from, to, ...(args.reason ? { reason: args.reason } : {}) },
        actorId: await getAuthUser(),
    });
}

// Add tag to customer
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        // `reason` (алдсан шалтгаан) ба `value` (гэрээний дүн, ₮) нь зөвхөн
        // "Татгалзсан" / "Хөрвүүлсэн" шатанд утгатай нэмэлт талбар.
        const { tag, reason, value } = await request.json();

        if (!tag) {
            return NextResponse.json({ error: 'Tag required' }, { status: 400 });
        }

        const supabase = supabaseAdmin();

        // Get current tags
        const { data: customer } = await supabase
            .from('customers')
            .select('tags')
            .eq('id', id)
            .eq('shop_id', authShop.id)
            .single();

        if (!customer) {
            return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
        }

        const currentTags: string[] = customer.tags || [];
        const lostReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : null;
        const dealValue = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

        // Don't add duplicate
        if (currentTags.includes(tag)) {
            return NextResponse.json({ message: 'Tag already exists', tags: currentTags });
        }

        const newTags = [...currentTags, tag];

        const { data, error } = await supabase
            .from('customers')
            .update({ tags: newTags })
            .eq('id', id)
            .select('tags')
            .single();

        if (error) throw error;

        if (isLeadStageTag(tag)) {
            await recordStageChange({
                shopId: authShop.id,
                customerId: id,
                before: currentTags,
                after: newTags,
                reason: tag === LEAD_LOST_TAG ? lostReason : null,
            });

            // Тайлангийн "алдсан шалтгаан" / "гэрээний дүн". Эдгээр багана
            // тусдаа migration-оор ирдэг тул байхгүй бол tag-ийг унагахгүй.
            const extra: Record<string, unknown> = {};
            if (tag === LEAD_LOST_TAG && lostReason) extra.lead_lost_reason = lostReason;
            if (tag === LEAD_WON_TAG && dealValue !== null) extra.lead_value = dealValue;
            if (Object.keys(extra).length > 0) {
                const { error: extraError } = await supabase
                    .from('customers')
                    .update(extra)
                    .eq('id', id)
                    .eq('shop_id', authShop.id);
                if (extraError && !isMissingColumnError(extraError)) {
                    logger.warn('Lead close details not saved', { error: extraError.message });
                }
            }
        }

        return NextResponse.json({ message: 'Tag added', tags: data.tags });
    } catch (error: unknown) {
        logger.error('Add tag error:', { error: error });
        return NextResponse.json({ error: 'Failed to add tag' }, { status: 500 });
    }
}

// Remove tag from customer
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const { tag } = await request.json();

        if (!tag) {
            return NextResponse.json({ error: 'Tag required' }, { status: 400 });
        }

        const supabase = supabaseAdmin();

        // Get current tags
        const { data: customer } = await supabase
            .from('customers')
            .select('tags')
            .eq('id', id)
            .eq('shop_id', authShop.id)
            .single();

        if (!customer) {
            return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
        }

        const currentTags: string[] = customer.tags || [];
        const newTags = currentTags.filter(t => t !== tag);

        const { data, error } = await supabase
            .from('customers')
            .update({ tags: newTags })
            .eq('id', id)
            .select('tags')
            .single();

        if (error) throw error;

        if (isLeadStageTag(tag)) {
            await recordStageChange({ shopId: authShop.id, customerId: id, before: currentTags, after: newTags });
        }

        return NextResponse.json({ message: 'Tag removed', tags: data.tags });
    } catch (error: unknown) {
        logger.error('Remove tag error:', { error: error });
        return NextResponse.json({ error: 'Failed to remove tag' }, { status: 500 });
    }
}
