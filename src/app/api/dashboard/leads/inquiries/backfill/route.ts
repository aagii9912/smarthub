import { NextResponse } from 'next/server';
import { getAuthUserShop } from '@/lib/auth/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { isListingCatalog } from '@/lib/industry-packs/registry';
import { backfillInquiries } from '@/lib/leads/inquiryLog';

// Хэдэн мянган мөр уншиж ангилна — анхдагч 10 сек хүрэлцэхгүй байж магадгүй.
export const maxDuration = 60;

/**
 * Хуучин ярианы түүхийг сэдвээр ангилж `listing_inquiries` руу нөхнө.
 *
 * Тайлангийн хуудас өгөгдөлгүй үед нэг удаа дуудна. Идемпотент —
 * `chat_history_id` дээрх UNIQUE индекс давхардлыг алгасдаг.
 */
export async function POST() {
    try {
        const authShop = await getAuthUserShop();
        if (!authShop) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const supabase = supabaseAdmin();
        const { data: shop } = await supabase
            .from('shops')
            .select('business_type')
            .eq('id', authShop.id)
            .single();

        if (!isListingCatalog(shop?.business_type)) {
            return NextResponse.json({ error: 'Зарын бизнест л хамаарна' }, { status: 400 });
        }

        const { data: listings, error: listingsError } = await supabase
            .from('products')
            .select('id, name')
            .eq('shop_id', authShop.id)
            .limit(2000);
        if (listingsError) throw new Error(listingsError.message);

        const result = await backfillInquiries(authShop.id, listings ?? []);
        if (result.tableMissing) {
            return NextResponse.json(
                { error: 'Migration тавигдаагүй байна', details: ['listing_inquiries хүснэгт алга'] },
                { status: 503 },
            );
        }

        logger.info('Inquiry backfill done', { shopId: authShop.id, ...result });
        return NextResponse.json(result);
    } catch (error: unknown) {
        logger.error('Inquiry backfill error:', { error });
        return NextResponse.json({ error: 'Failed to backfill inquiries' }, { status: 500 });
    }
}
