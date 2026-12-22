/**
 * Check Subscription Payment Status
 * Manually verify QPay payment and activate subscription if paid
 *
 * Supports both invoice-based and payment-based lookups
 * to handle both subscribe and pay flows.
 *
 * Request body:
 *   - invoice_id?: string  — restrict lookup to a specific invoice
 *   - force?: boolean      — look past the usual "pending / last 15 minutes"
 *                            window when no invoice_id matches. Used by the
 *                            wizard's fail-safe path. It never re-activates a
 *                            payment that has already activated a plan once.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthUserShop, getAuthUser } from '@/lib/auth/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { checkPaymentStatus, isPaymentCompleted } from '@/lib/payment/qpay';
import { logger } from '@/lib/utils/logger';
import {
    confirmSubscriptionPayment,
    findSubscriptionPayment,
    isSubscriptionPaymentActivated,
} from '@/lib/billing/subscriptionActivation';

const paidResponse = () =>
    NextResponse.json({
        status: 'paid',
        message: 'Төлбөр амжилттай! Subscription идэвхжлээ 🎉'
    });

export async function POST(request: NextRequest) {
    try {
        const shop = await getAuthUserShop();
        const userId = await getAuthUser();
        if (!shop || !userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json();
        const { invoice_id, force } = body as { invoice_id?: string; force?: boolean };

        const supabase = supabaseAdmin();

        // ── Strategy 1: Look up by invoices table ──
        // When force=true we also accept already-paid invoices, so the caller gets
        // the real state of the latest one instead of 'no_pending'.
        const invoiceQuery = supabase
            .from('invoices')
            .select('id, qpay_invoice_id, status, amount, description, shop_id')
            .eq('shop_id', shop.id)
            .order('created_at', { ascending: false });

        // When the caller supplies an explicit invoice_id, the ID itself is a
        // precise selector — no need to additionally filter by status. This lets
        // us recover the invoice even after the webhook flipped it to 'paid'
        // (the already-activated check below handles that case).
        if (!force && !invoice_id) {
            invoiceQuery.eq('status', 'pending');
        }

        if (invoice_id) {
            invoiceQuery.eq('id', invoice_id);
        }

        const { data: invoice } = await invoiceQuery.limit(1).maybeSingle();

        // ── Strategy 2: Fallback to payments table (for pay/ flow) ──
        let qpayInvoiceId: string | null = invoice?.qpay_invoice_id || null;

        if (!qpayInvoiceId) {
            const paymentQuery = supabase
                .from('payments')
                .select('id, qpay_invoice_id')
                .eq('shop_id', shop.id)
                .eq('payment_type', 'subscription')
                .order('created_at', { ascending: false });

            if (!force) {
                // Match either pending (user beat the webhook) or recently-paid
                // (webhook beat the user). The 15-min window matches QPay's
                // typical invoice expiry, preventing stale paid records from
                // being mistaken for the user's current payment.
                const fifteenMinAgo = new Date(Date.now() - 15 * 60 * 1000).toISOString();
                paymentQuery
                    .gte('created_at', fifteenMinAgo)
                    .in('status', ['pending', 'paid']);
            }

            const { data: paymentRecord } = await paymentQuery.limit(1).maybeSingle();
            qpayInvoiceId = paymentRecord?.qpay_invoice_id ?? null;
        }

        if (!qpayInvoiceId) {
            return NextResponse.json({
                status: 'no_pending',
                message: 'Хүлээгдэж буй нэхэмжлэх олдсонгүй'
            });
        }

        const payment = await findSubscriptionPayment(supabase, qpayInvoiceId);

        if (!payment) {
            // Төлбөрийн мөргүй хуучин нэхэмжлэх: аль хэдийн хаагдсан бол тэр чигт нь.
            if (invoice?.status === 'paid') return paidResponse();

            logger.error('Subscription invoice has no usable payment row', {
                shop_id: shop.id,
                qpay_invoice_id: qpayInvoiceId,
                invoice_id: invoice?.id,
            });
            return NextResponse.json(
                {
                    status: 'activation_failed',
                    message: 'Төлбөрийн бүртгэл олдсонгүй. Дэмжлэгийн багт хандана уу.',
                },
                { status: 500 }
            );
        }

        // Webhook эсвэл cron түрүүлсэн. `force` ч үүнийг тойрохгүй: нэг төлбөр багцыг
        // нэг л удаа нээнэ, эс бөгөөс хуучин төлбөрөөр хугацааг дахин сунгаж болно.
        if (await isSubscriptionPaymentActivated(supabase, payment)) {
            return paidResponse();
        }

        // Check QPay payment status (verify-at-source)
        const paymentCheck = await checkPaymentStatus(qpayInvoiceId);

        if (isPaymentCompleted(paymentCheck)) {
            const result = await confirmSubscriptionPayment({
                paymentId: payment.id,
                paymentCheck,
                confirmedVia: 'check_payment',
            });

            if (result.status === 'failed') {
                return NextResponse.json(
                    {
                        status: 'activation_failed',
                        message: 'Төлбөр орсон ч багц идэвхжүүлэхэд алдаа гарлаа. Бид автоматаар дахин оролдоно.',
                    },
                    { status: 500 }
                );
            }
            if (result.status !== 'in_progress') return paidResponse();
            // in_progress: webhook яг одоо идэвхжүүлж байна — дараагийн poll 'paid' авна.
        }

        return NextResponse.json({
            status: 'pending',
            message: 'Төлбөр хүлээгдэж байна. QR код уншуулсны дараа дахин шалгана уу.'
        });

    } catch (error: unknown) {
        logger.error('Check payment error:', { error: error instanceof Error ? error.message : String(error) });
        return NextResponse.json(
            { error: 'Төлбөр шалгахад алдаа гарлаа', status: 'error' },
            { status: 500 }
        );
    }
}
