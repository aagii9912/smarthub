/**
 * Subscription Webhook (DEPRECATED — use /api/payment/webhook?type=subscription)
 *
 * Kept only for QPay invoices created with the old callback URL. Uses the same
 * verify-at-source pattern and the same activation flow as the main webhook.
 */

import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { checkPaymentStatus, isPaymentCompleted } from '@/lib/payment/qpay';
import { logger } from '@/lib/utils/logger';
import {
    confirmSubscriptionPayment,
    findSubscriptionPayment,
    isSubscriptionPaymentActivated,
} from '@/lib/billing/subscriptionActivation';

export async function POST(request: NextRequest) {
    try {
        const rawBody = await request.text();
        const body = JSON.parse(rawBody);
        const invoice_id = body.invoice_id || body.object_id;

        logger.info('Subscription webhook received (deprecated endpoint)', { invoice_id });

        if (!invoice_id) {
            return NextResponse.json({ error: 'Invoice ID required' }, { status: 400 });
        }

        const supabase = supabaseAdmin();

        // Зөвхөн багцын төлбөр: захиалгын нэхэмжлэхээр багц идэвхжүүлж болохгүй.
        const payment = await findSubscriptionPayment(supabase, invoice_id);
        if (!payment) {
            logger.warn('No subscription payment found for:', { invoice_id });
            return NextResponse.json({ error: 'Not found' }, { status: 404 });
        }

        if (await isSubscriptionPaymentActivated(supabase, payment)) {
            return NextResponse.json({ message: 'Already processed' });
        }

        // ── Verify with QPay API (verify-at-source, same as main webhook) ──
        const paymentCheck = await checkPaymentStatus(invoice_id);

        if (!isPaymentCompleted(paymentCheck)) {
            logger.warn('Subscription payment not completed yet:', { invoice_id });
            return NextResponse.json({ message: 'Payment not completed' });
        }

        const result = await confirmSubscriptionPayment({
            paymentId: payment.id,
            paymentCheck,
            confirmedVia: 'subscription_webhook',
        });
        if (result.status === 'failed') {
            return NextResponse.json(
                { error: 'Subscription activation failed', reason: result.reason },
                { status: 500 }
            );
        }

        return NextResponse.json({ message: 'Subscription activated', shop_id: payment.shop_id });
    } catch (error: unknown) {
        logger.error('Subscription webhook error:', { error: error instanceof Error ? error.message : String(error) });
        return NextResponse.json(
            { error: error instanceof Error ? error.message : 'Webhook processing failed' },
            { status: 500 }
        );
    }
}
