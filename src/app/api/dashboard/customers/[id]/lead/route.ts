import { NextResponse, NextRequest } from 'next/server';
import { getAuthUserShop } from '@/lib/auth/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { isMissingColumnError, isMissingRelationError } from '@/lib/utils/optional-columns';
import { currentLeadStage } from '@/lib/dashboard/leadStages';
import { listLeadActivities } from '@/lib/leads/activities';
import { readLeadProfile } from '@/lib/leads/leadProfile';
import { hubConfigForShop, readHubSyncState } from '@/lib/integrations/vertmonHub';

/**
 * Нэг лидийн борлуулалтын зураглал: одоогийн шат, хаалтын мэдээлэл, хайж буй
 * зүйл (AI-ийн бүртгэсэн шаардлага), асуусан зарууд ба асуултууд, түүх.
 *
 * Суурь migration (20261129120000) тавигдаагүй бол байгаа хэсгийг нь буцааж,
 * `needsMigration`-оор UI-д мэдэгдэнэ — шат солих нь тэгсэн ч ажиллана.
 */

const INQUIRY_LIMIT = 40;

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
        const supabase = supabaseAdmin();

        let needsMigration = false;
        let row: Record<string, unknown> | null = null;
        {
            const full = await supabase
                .from('customers')
                .select('tags, phone, last_contact_at, lead_profile, lead_value, lead_lost_reason')
                .eq('id', id)
                .eq('shop_id', authShop.id)
                .maybeSingle();
            if (full.error && isMissingColumnError(full.error)) {
                needsMigration = true;
                const basic = await supabase
                    .from('customers')
                    .select('tags, phone, last_contact_at')
                    .eq('id', id)
                    .eq('shop_id', authShop.id)
                    .maybeSingle();
                if (basic.error) throw new Error(basic.error.message);
                row = basic.data;
            } else if (full.error) {
                throw new Error(full.error.message);
            } else {
                row = full.data;
            }
        }
        if (!row) {
            return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
        }

        const [activitiesResult, inquiriesResult] = await Promise.all([
            listLeadActivities(authShop.id, id),
            supabase
                .from('listing_inquiries')
                .select('id, topic, question, product_id, answered, channel, created_at')
                .eq('shop_id', authShop.id)
                .eq('customer_id', id)
                .order('created_at', { ascending: false })
                .limit(INQUIRY_LIMIT),
        ]);

        if (activitiesResult.tableMissing) needsMigration = true;
        if (inquiriesResult.error) {
            if (isMissingRelationError(inquiriesResult.error)) needsMigration = true;
            else throw new Error(inquiriesResult.error.message);
        }
        const inquiries = inquiriesResult.data ?? [];

        // Асуусан зарууд — нэр + хэдэн удаа, сүүлд хэзээ.
        const productIds = Array.from(new Set(inquiries.map((q) => q.product_id).filter((v): v is string => !!v)));
        const names = new Map<string, string>();
        if (productIds.length > 0) {
            const { data: products } = await supabase
                .from('products')
                .select('id, name')
                .eq('shop_id', authShop.id)
                .in('id', productIds);
            for (const p of products ?? []) names.set(p.id, p.name);
        }
        const listingMap = new Map<string, { id: string; name: string; count: number; lastAt: string }>();
        for (const q of inquiries) {
            if (!q.product_id || !names.has(q.product_id)) continue;
            const existing = listingMap.get(q.product_id);
            if (existing) existing.count += 1;
            else {
                // inquiries шинээс хуучин руу эрэмбэлэгдсэн тул эхний тааралт нь хамгийн сүүлийнх.
                listingMap.set(q.product_id, {
                    id: q.product_id,
                    name: names.get(q.product_id) as string,
                    count: 1,
                    lastAt: q.created_at,
                });
            }
        }

        // Vertmon Hub холболт: зөвхөн холбосон дэлгүүрт төлөв харуулна. hub_sync багана
        // тусдаа migration-оор ирдэг тул тусад нь, алдааг үл тоон уншина.
        let hub: { state: 'sent' | 'failed' | 'pending' | 'no_phone'; at: string | null } | null = null;
        if (hubConfigForShop(authShop.id)) {
            const { data: syncRow } = await supabase.from('customers').select('hub_sync').eq('id', id).maybeSingle();
            const sync = readHubSyncState(syncRow?.hub_sync);
            hub = sync
                ? { state: sync.status === 'ok' ? 'sent' : 'failed', at: sync.at }
                : { state: row.phone ? 'pending' : 'no_phone', at: null };
        }

        const value = Number(row.lead_value);
        return NextResponse.json({
            needsMigration,
            hub,
            stage: currentLeadStage(row.tags),
            lastContactAt: (row.last_contact_at as string | null) ?? null,
            value: Number.isFinite(value) && value > 0 ? value : null,
            lostReason: (row.lead_lost_reason as string | null) ?? null,
            profile: readLeadProfile(row.lead_profile),
            listings: Array.from(listingMap.values()).sort((a, b) => b.count - a.count),
            questions: inquiries
                // Товчны автомат текст хүний асуулт биш.
                .filter((q) => q.channel !== 'button')
                .slice(0, 12)
                .map((q) => ({
                    id: q.id,
                    topic: q.topic,
                    question: q.question,
                    answered: q.answered,
                    listing: q.product_id ? names.get(q.product_id) ?? null : null,
                    createdAt: q.created_at,
                })),
            activities: activitiesResult.activities,
        });
    } catch (error: unknown) {
        logger.error('Lead detail error:', { error });
        return NextResponse.json({ error: 'Failed to fetch lead' }, { status: 500 });
    }
}
