import { NextRequest, NextResponse } from 'next/server';
import { getAuthUserShop } from '@/lib/auth/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { isMissingRelationError } from '@/lib/utils/optional-columns';
import { flowUpsertSchema, readFlowGraph } from '@/lib/flows/types';

/**
 * Нэг урсгал.
 *   GET    → граф + сүүлийн 30 хоногийн статистик (алхам бүрд хэдэн хүн хүрсэн,
 *            товч бүрийг хэд дарсан)
 *   PATCH  → нэр / эхлэх нөхцөл / идэвх / граф
 *   DELETE → устгах
 */

const STATS_DAYS = 30;
const STATS_LIMIT = 20000;
const FLOW_COLUMNS = 'id, name, is_active, trigger_type, trigger_keywords, graph, created_at, updated_at';

type Params = { params: Promise<{ id: string }> };

/** Алхам / товч бүрийн тоо. Түлхүүр: `nodeId` ба `nodeId:buttonId`. */
async function loadStats(shopId: string, flowId: string) {
    const since = new Date(Date.now() - STATS_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabaseAdmin()
        .from('chat_flow_events')
        .select('event, node_id, button_id')
        .eq('shop_id', shopId)
        .eq('flow_id', flowId)
        .gte('created_at', since)
        .limit(STATS_LIMIT);
    if (error) {
        if (!isMissingRelationError(error)) logger.warn('flow stats failed', { error: error.message });
        return { days: STATS_DAYS, entered: {}, clicked: {} };
    }
    const entered: Record<string, number> = {};
    const clicked: Record<string, number> = {};
    for (const row of data ?? []) {
        if (row.event === 'enter') entered[row.node_id] = (entered[row.node_id] ?? 0) + 1;
        else if (row.button_id) {
            const key = `${row.node_id}:${row.button_id}`;
            clicked[key] = (clicked[key] ?? 0) + 1;
        }
    }
    return { days: STATS_DAYS, entered, clicked };
}

export async function GET(_request: NextRequest, { params }: Params) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        const { id } = await params;

        const { data, error } = await supabaseAdmin()
            .from('chat_flows')
            .select(FLOW_COLUMNS)
            .eq('id', id)
            .eq('shop_id', authShop.id)
            .maybeSingle();
        if (error) throw new Error(error.message);
        if (!data) {
            return NextResponse.json({ error: 'Flow not found' }, { status: 404 });
        }

        return NextResponse.json({
            flow: { ...data, trigger_keywords: data.trigger_keywords ?? [], graph: readFlowGraph(data.graph) },
            stats: await loadStats(authShop.id, id),
        });
    } catch (error: unknown) {
        logger.error('Flow fetch error:', { error });
        return NextResponse.json({ error: 'Failed to fetch flow' }, { status: 500 });
    }
}

export async function PATCH(request: NextRequest, { params }: Params) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        const { id } = await params;

        const parsed = flowUpsertSchema.partial().safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
            return NextResponse.json(
                { error: 'Invalid input', details: parsed.error.issues.map((i) => i.message) },
                { status: 400 },
            );
        }
        const input = parsed.data;
        if (Object.keys(input).length === 0) {
            return NextResponse.json({ error: 'Nothing to update' }, { status: 400 });
        }

        const supabase = supabaseAdmin();
        const { data: existing } = await supabase
            .from('chat_flows')
            .select('id, trigger_type, is_active')
            .eq('id', id)
            .eq('shop_id', authShop.id)
            .maybeSingle();
        if (!existing) {
            return NextResponse.json({ error: 'Flow not found' }, { status: 404 });
        }

        const update: Record<string, unknown> = { ...input, updated_at: new Date().toISOString() };
        const { data, error } = await supabase
            .from('chat_flows')
            .update(update)
            .eq('id', id)
            .eq('shop_id', authShop.id)
            .select(FLOW_COLUMNS)
            .single();
        if (error) throw new Error(error.message);

        // Анхны мессежид зөвхөн НЭГ урсгал хариулна. Хоёр идэвхтэй байвал аль
        // нь явах нь "сүүлд зассан"-аас хамаарч, эзэнд ойлгомжгүй болно — шинийг
        // асаахад хуучныг унтраана.
        let deactivated = 0;
        if (data.is_active && data.trigger_type === 'first_message') {
            const { data: others } = await supabase
                .from('chat_flows')
                .update({ is_active: false })
                .eq('shop_id', authShop.id)
                .eq('trigger_type', 'first_message')
                .eq('is_active', true)
                .neq('id', id)
                .select('id');
            deactivated = others?.length ?? 0;
        }

        return NextResponse.json({
            flow: { ...data, trigger_keywords: data.trigger_keywords ?? [], graph: readFlowGraph(data.graph) },
            deactivated,
        });
    } catch (error: unknown) {
        logger.error('Flow update error:', { error });
        return NextResponse.json({ error: 'Failed to update flow' }, { status: 500 });
    }
}

export async function DELETE(_request: NextRequest, { params }: Params) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        const { id } = await params;

        const { data, error } = await supabaseAdmin()
            .from('chat_flows')
            .delete()
            .eq('id', id)
            .eq('shop_id', authShop.id)
            .select('id');
        if (error) throw new Error(error.message);
        if (!data || data.length === 0) {
            return NextResponse.json({ error: 'Flow not found' }, { status: 404 });
        }

        return NextResponse.json({ success: true });
    } catch (error: unknown) {
        logger.error('Flow delete error:', { error });
        return NextResponse.json({ error: 'Failed to delete flow' }, { status: 500 });
    }
}
