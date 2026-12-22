import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { checkPaymentStatus, isPaymentCompleted, getTransactionId } from '@/lib/payment/qpay';
import { logger } from '@/lib/utils/logger';
import crypto from 'crypto';
import { confirmSubscriptionPayment, isSubscriptionPaymentActivated } from '@/lib/billing/subscriptionActivation';

/**
 * Verify QPay webhook signature.
 *
 * Policy:
 *   QPay Quick Pay v2 (`quickqr.qpay.mn`) does NOT sign webhook callbacks —
 *   the canonical security mechanism for this provider is "verify-at-source":
 *   on every callback we re-query `checkPaymentStatus(invoice_id)` against
 *   the QPay API and only act if QPay itself confirms the invoice as paid.
 *
 *   Therefore signature verification here is OPTIONAL defense-in-depth:
 *     - If `QPAY_WEBHOOK_SECRET` is configured AND the request includes a
 *       signature header, we validate it (constant-time compare).
 *     - Otherwise we accept the request and rely on verify-at-source
 *       downstream. This is correct in production too, since QPay does not
 *       send a signature.
 *
 *   If QPay later adds signed callbacks, set `QPAY_WEBHOOK_SECRET` and the
 *   matching header and this path will start enforcing it automatically.
 */
function verifyWebhookSignature(body: string, signature: string | null): boolean {
    const secret = process.env.QPAY_WEBHOOK_SECRET;
    const secretConfigured = !!secret && secret !== 'your_qpay_webhook_secret_here';

    // QPay does not sign callbacks → no secret + no signature is the normal
    // happy path. verify-at-source provides the actual security guarantee.
    if (!secretConfigured || !signature) {
        return true;
    }

    try {
        const expected = crypto
            .createHmac('sha256', secret!)
            .update(body)
            .digest('hex');

        if (Buffer.byteLength(signature) !== Buffer.byteLength(expected)) {
            return false;
        }

        return crypto.timingSafeEqual(
            Buffer.from(signature),
            Buffer.from(expected)
        );
    } catch {
        return false;
    }
}

/**
 * POST /api/payment/webhook
 * Handle QPay payment webhook callbacks
 * 
 * Supports two payment types via query params:
 * - ?type=subscription  → Subscription activation
 * - ?type=order         → Order payment confirmation
 * 
 * Security: Always verify with QPay API (verify-at-source pattern)
 */
export async function POST(request: NextRequest) {
    try {
        const rawBody = await request.text();
        const signature = request.headers.get('x-qpay-signature');

        if (!verifyWebhookSignature(rawBody, signature)) {
            logger.warn('Invalid webhook signature received');
            return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
        }

        const body = JSON.parse(rawBody);
        const { searchParams } = new URL(request.url);
        const paymentType = searchParams.get('type') || 'order';

        logger.info('QPay webhook received:', { type: paymentType, data: body });

        // Extract invoice ID
        const invoiceId = body.invoice_id || body.object_id;

        if (!invoiceId) {
            logger.warn('Webhook missing invoice_id');
            return NextResponse.json({ error: 'Invalid webhook data' }, { status: 400 });
        }

        const supabase = supabaseAdmin();

        // Find payment by invoice ID
        const { data: payment, error: paymentError } = await supabase
            .from('payments')
            .select('id, shop_id, status, amount, metadata, order_id, payment_method, payment_type, subscription_user_id, subscription_plan_slug')
            .eq('qpay_invoice_id', invoiceId)
            .single();

        if (paymentError || !payment) {
            logger.warn('Payment not found for invoice:', { invoiceId });
            return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
        }

        const effectiveType = payment.payment_type || paymentType;

        // Idempotency check. Багцын төлбөрт `paid` гэдэг дангаараа хангалтгүй — багц нь
        // үнэхээр нээгдсэн эсэхийг шалгана.
        const alreadyProcessed = effectiveType === 'subscription'
            ? await isSubscriptionPaymentActivated(supabase, payment)
            : payment.status === 'paid';
        if (alreadyProcessed) {
            logger.info('Payment already processed:', { payment_id: payment.id });
            return NextResponse.json({ message: 'Already processed' });
        }

        // ──── VERIFY WITH QPAY API (verify-at-source) ────
        const paymentCheck = await checkPaymentStatus(invoiceId);

        if (!isPaymentCompleted(paymentCheck)) {
            logger.warn('Payment not completed yet:', { invoiceId });

            // ── Audit: log the unsuccessful webhook ping so the shop owner sees retry attempts ──
            try {
                const rawStatus =
                    (paymentCheck as { payment_status?: string; status?: string })?.payment_status ||
                    (paymentCheck as { status?: string })?.status ||
                    'pending';
                await supabase.from('payment_audit_logs').insert({
                    payment_id: payment.id,
                    shop_id: payment.shop_id,
                    order_id: payment.order_id,
                    action: 'status_changed',
                    old_status: payment.status,
                    new_status: rawStatus,
                    amount: Number(payment.amount),
                    payment_method: payment.payment_method,
                    actor: 'webhook',
                    metadata: {
                        qpay_invoice_id: invoiceId,
                        qpay_status: rawStatus,
                        note: 'webhook received but payment not yet confirmed by QPay',
                    },
                    notes: 'QPay webhook received before payment was marked completed',
                });
            } catch (auditErr) {
                logger.warn('Audit log insert failed (non-critical):', { error: String(auditErr) });
            }

            return NextResponse.json({ message: 'Payment not completed' }, { status: 200 });
        }

        // ──── ROUTE BY PAYMENT TYPE ────
        if (effectiveType === 'subscription') {
            const result = await confirmSubscriptionPayment({
                paymentId: payment.id,
                paymentCheck,
                confirmedVia: 'webhook',
            });

            // 5xx → QPay дахин дуудна. Мөр `pending` хэвээр тул тэр үед дахин идэвхжүүлнэ.
            if (result.status === 'failed') {
                return NextResponse.json(
                    { error: 'Subscription activation failed', reason: result.reason },
                    { status: 500 }
                );
            }
        } else {
            // Order payment — нэгдсэн confirmation helper ашиглана
            const { confirmOrderPayment } = await import('@/lib/services/PaymentConfirmationService');
            await confirmOrderPayment({
                paymentId: payment.id,
                orderId: (payment.order_id as string | null) ?? null,
                transactionId: getTransactionId(paymentCheck),
                amount: Number(payment.amount),
                paymentMethod: (payment.payment_method as string) || 'qpay',
                confirmedVia: 'webhook',
                paymentDetails: paymentCheck.rows?.[0] ?? null,
            });
        }

        return NextResponse.json({ success: true, message: 'Payment confirmed' });

    } catch (error: unknown) {
        logger.error('Webhook processing error:', { error: error instanceof Error ? error.message : String(error) });
        return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
    }
}

/**
 * GET /api/payment/webhook
 * Verify webhook endpoint (for QPay setup verification)
 */
export async function GET() {
    return NextResponse.json({
        message: 'QPay webhook endpoint',
        status: 'active',
        version: 'v2-quickpay',
    });
}
