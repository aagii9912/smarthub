import { NextRequest, NextResponse } from 'next/server';
import { getAuthUserShop } from '@/lib/auth/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { getStartOfPeriod } from '@/lib/utils/date';
import { logger } from '@/lib/utils/logger';
import { isListingCatalog } from '@/lib/industry-packs/registry';
import { isMissingColumnError, isMissingRelationError } from '@/lib/utils/optional-columns';
import {
    buildLeadInsights,
    type InsightInquiry,
    type InsightLead,
    type InsightListing,
} from '@/lib/leads/insights';

/**
 * Зарын бизнесийн (үл хөдлөх, авто) гүнзгий тайлан: юу асуусан, AI юунд
 * хариулж чадаагүй, аль зар эрэлттэй, сонирхогчид ямар байр хайж байна.
 *
 * Тооцоолол `lib/leads/insights.ts`-д; энэ route зөвхөн эрх шалгаж, өгөгдлөө
 * татна. Суурь migration (20261129120000) тавигдаагүй бол 200 + `needsMigration`
 * буцаана — хуудас алдаа биш, "юу хийх"-ийг харуулна.
 */

type Period = 'today' | 'week' | 'month' | 'year';

const PAGE = 1000;
const MAX_INQUIRIES = 10000;

function periodStartOf(period: Period): Date {
    return period === 'year'
        ? new Date(new Date().setFullYear(new Date().getFullYear() - 1))
        : getStartOfPeriod(period);
}

export async function GET(request: NextRequest) {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const supabase = supabaseAdmin();
        const shopId = authShop.id;

        const raw = new URL(request.url).searchParams.get('period');
        const period: Period = raw === 'today' || raw === 'week' || raw === 'year' ? raw : 'month';
        const periodStart = periodStartOf(period);
        const since = periodStart.toISOString();

        const { data: shop } = await supabase.from('shops').select('business_type').eq('id', shopId).single();
        if (!isListingCatalog(shop?.business_type)) {
            return NextResponse.json({ period, available: false });
        }

        // ── Асуултууд (хуудаслаж) ──
        const inquiries: InsightInquiry[] = [];
        for (let offset = 0; offset < MAX_INQUIRIES; offset += PAGE) {
            const { data, error } = await supabase
                .from('listing_inquiries')
                .select('topic, question, product_id, customer_id, answered, channel, created_at')
                .eq('shop_id', shopId)
                .gte('created_at', since)
                .order('created_at', { ascending: false })
                .range(offset, offset + PAGE - 1);
            if (error) {
                if (isMissingRelationError(error)) {
                    return NextResponse.json({ period, available: true, needsMigration: true });
                }
                throw new Error(error.message);
            }
            inquiries.push(...((data ?? []) as InsightInquiry[]));
            if ((data ?? []).length < PAGE) break;
        }

        const LEAD_COLUMNS = 'id, created_at, phone, tags, lead_profile, lead_value, lead_lost_reason';

        const [listingsRes, freshLeadsRes, profiledLeadsRes, viewingsRes, allTimeRes, historyRes] = await Promise.all([
            supabase.from('products').select('id, name, status, attributes').eq('shop_id', shopId).limit(2000),
            // Хугацаанд орж ирсэн сонирхогчид (юүлүүр).
            supabase.from('customers').select(LEAD_COLUMNS).eq('shop_id', shopId).gte('created_at', since).limit(5000),
            // Өмнө нь орж ирээд энэ хугацаанд шаардлагаа хэлсэн сонирхогчид (эрэлт).
            supabase
                .from('customers')
                .select(LEAD_COLUMNS)
                .eq('shop_id', shopId)
                .lt('created_at', since)
                .gte('lead_profile->>updated_at', since)
                .limit(5000),
            supabase
                .from('appointments')
                .select('id', { count: 'exact', head: true })
                .eq('shop_id', shopId)
                .gte('created_at', since),
            // Хэзээ нэгэн цагт бүртгэсэн асуулт байгаа эсэх — backfill санал болгоход.
            supabase.from('listing_inquiries').select('id', { count: 'exact', head: true }).eq('shop_id', shopId),
            supabase.from('chat_history').select('id', { count: 'exact', head: true }).eq('shop_id', shopId),
        ]);

        if (listingsRes.error) throw new Error(listingsRes.error.message);

        // lead_profile / lead_value баганууд ижил migration-д байгаа: хүснэгт нь
        // байгаа ч багана байхгүй гэвэл хагас тавигдсан гэсэн үг.
        const leadsError = freshLeadsRes.error ?? profiledLeadsRes.error;
        if (leadsError) {
            if (isMissingColumnError(leadsError)) {
                return NextResponse.json({ period, available: true, needsMigration: true });
            }
            throw new Error(leadsError.message);
        }

        const leads = [...(freshLeadsRes.data ?? []), ...(profiledLeadsRes.data ?? [])] as InsightLead[];

        const insights = buildLeadInsights({
            periodStart,
            inquiries,
            listings: (listingsRes.data ?? []) as InsightListing[],
            leads,
            // appointments хүснэгт зарим дэлгүүрт байхгүй байж болно — 0 гэж үзнэ.
            viewings: viewingsRes.error ? 0 : viewingsRes.count ?? 0,
        });

        return NextResponse.json({
            period,
            periodStart: since,
            available: true,
            needsMigration: false,
            // Хуучин яриаг ангилах (backfill) санал болгоход: хэзээ ч юм бүртгэгдсэн
            // асуулт алга атал яриа байвал UI том CTA гаргана; бусад үед жижиг
            // "дахин ангилах" холбоос (идемпотент тул хор хөнөөлгүй).
            allTimeInquiries: allTimeRes.count ?? 0,
            hasHistory: (historyRes.count ?? 0) > 0,
            truncated: inquiries.length >= MAX_INQUIRIES,
            ...insights,
        });
    } catch (error: unknown) {
        logger.error('Lead insights API error:', { error });
        return NextResponse.json({ error: 'Failed to fetch lead insights' }, { status: 500 });
    }
}
