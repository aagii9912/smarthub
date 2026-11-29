import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthUserShop } from '@/lib/auth/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { isMissingRelationError } from '@/lib/utils/optional-columns';
import { readFlowGraph } from '@/lib/flows/types';
import { emptyFlowGraph, starterFlowGraph } from '@/lib/flows/template';

/**
 * Товчтой мессежийн урсгалууд.
 *   GET  → дэлгүүрийн урсгалын жагсаалт
 *   POST → шинэ урсгал (загвараас эсвэл хоосон). Идэвхгүй үүснэ — эзэн
 *          canvas дээр хянаж үзээд өөрөө асаана.
 */

const createSchema = z.object({
    name: z.string().trim().min(1, 'Нэр оруулна уу').max(80),
    template: z.enum(['starter', 'empty']).optional(),
});

export async function GET() {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { data, error } = await supabaseAdmin()
            .from('chat_flows')
            .select('id, name, is_active, trigger_type, trigger_keywords, graph, updated_at')
            .eq('shop_id', authShop.id)
            .order('updated_at', { ascending: false });

        if (error) {
            if (isMissingRelationError(error)) {
                return NextResponse.json({ flows: [], needsMigration: true });
            }
            throw new Error(error.message);
        }

        return NextResponse.json({
            needsMigration: false,
            flows: (data ?? []).map(({ graph, ...flow }) => ({
                ...flow,
                trigger_keywords: flow.trigger_keywords ?? [],
                // Жагсаалтад граф бүхлээрээ хэрэггүй — алхмын тоо л.
                steps: Math.max(0, readFlowGraph(graph).nodes.length - 1),
            })),
        });
    } catch (error: unknown) {
        logger.error('Flows list error:', { error });
        return NextResponse.json({ error: 'Failed to fetch flows' }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const parsed = createSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
            return NextResponse.json(
                { error: 'Invalid input', details: parsed.error.issues.map((i) => i.message) },
                { status: 400 },
            );
        }

        const { data, error } = await supabaseAdmin()
            .from('chat_flows')
            .insert({
                shop_id: authShop.id,
                name: parsed.data.name,
                is_active: false,
                trigger_type: 'first_message',
                graph: parsed.data.template === 'empty' ? emptyFlowGraph() : starterFlowGraph(),
            })
            .select('id')
            .single();

        if (error) {
            if (isMissingRelationError(error)) {
                return NextResponse.json(
                    { error: 'Migration тавигдаагүй байна', details: ['chat_flows хүснэгт алга'] },
                    { status: 503 },
                );
            }
            throw new Error(error.message);
        }

        return NextResponse.json({ id: data.id }, { status: 201 });
    } catch (error: unknown) {
        logger.error('Flow create error:', { error });
        return NextResponse.json({ error: 'Failed to create flow' }, { status: 500 });
    }
}
