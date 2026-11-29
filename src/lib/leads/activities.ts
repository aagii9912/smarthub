/**
 * Лидийн түүх — `lead_activities`.
 *
 * Үе шат нь одоогоор `customers.tags` дээр амьдардаг (lib/dashboard/leadStages)
 * бөгөөд tag нь "одоо хаана байна"-г л хэлдэг: хэзээ шилжсэн, хэдэн өдөр гацсан,
 * яагаад алдсан гэдгийг хэлдэггүй. Энэ хүснэгт tag өөрчлөгдөх бүрт мөр бичиж
 * юүлүүрийн тайланд хугацаа, шалтгаан өгнө. Мөн утсаар холбогдсон дуудлага,
 * менежерийн тэмдэглэл энд орно.
 *
 * FAIL-SOFT: түүх бичиж чадаагүйгээс болж үндсэн үйлдэл (tag нэмэх, "холбогдсон"
 * дарах) унах ёсгүй. Migration тавигдаагүй үед чимээгүй алгасна.
 */

import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { isMissingRelationError } from '@/lib/utils/optional-columns';

export const LEAD_ACTIVITY_TYPES = ['note', 'call', 'stage_change', 'viewing', 'system'] as const;
export type LeadActivityType = (typeof LEAD_ACTIVITY_TYPES)[number];

export interface LeadActivityInput {
    shopId: string;
    customerId: string;
    type: LeadActivityType;
    body?: string | null;
    meta?: Record<string, unknown>;
    actorType?: 'user' | 'ai' | 'system';
    actorId?: string | null;
}

export interface LeadActivity {
    id: string;
    type: LeadActivityType;
    body: string | null;
    meta: Record<string, unknown>;
    actor_type: 'user' | 'ai' | 'system';
    actor_id: string | null;
    created_at: string;
}

/** Нэг мөр бичнэ. Хэзээ ч throw хийхгүй; амжилттай бол мөрийг буцаана. */
export async function logLeadActivity(input: LeadActivityInput): Promise<LeadActivity | null> {
    try {
        const { data, error } = await supabaseAdmin()
            .from('lead_activities')
            .insert({
                shop_id: input.shopId,
                customer_id: input.customerId,
                type: input.type,
                body: input.body?.trim() ? input.body.trim().slice(0, 2000) : null,
                meta: input.meta ?? {},
                actor_type: input.actorType ?? 'user',
                actor_id: input.actorId ?? null,
            })
            .select('id, type, body, meta, actor_type, actor_id, created_at')
            .single();
        if (error) {
            if (!isMissingRelationError(error)) {
                logger.warn('logLeadActivity: insert failed', { error: error.message, type: input.type });
            }
            return null;
        }
        return data as LeadActivity;
    } catch (err) {
        logger.warn('logLeadActivity: unexpected error', { error: err instanceof Error ? err.message : String(err) });
        return null;
    }
}

/**
 * Лидийн түүхийг шинээс хуучин руу. Хүснэгт байхгүй бол хоосон жагсаалт +
 * `tableMissing` — UI "migration хэрэгтэй" гэдгийг ялгаж харуулж чадна.
 */
export async function listLeadActivities(
    shopId: string,
    customerId: string,
    limit = 100,
): Promise<{ activities: LeadActivity[]; tableMissing: boolean }> {
    const { data, error } = await supabaseAdmin()
        .from('lead_activities')
        .select('id, type, body, meta, actor_type, actor_id, created_at')
        .eq('shop_id', shopId)
        .eq('customer_id', customerId)
        .order('created_at', { ascending: false })
        .limit(limit);
    if (error) {
        if (isMissingRelationError(error)) return { activities: [], tableMissing: true };
        throw new Error(error.message);
    }
    return { activities: (data ?? []) as LeadActivity[], tableMissing: false };
}
