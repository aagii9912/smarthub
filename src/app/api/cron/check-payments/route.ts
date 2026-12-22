import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { checkPaymentStatus, isPaymentCompleted, getTransactionId } from '@/lib/payment/qpay';
import { logger } from '@/lib/utils/logger';
import { sendPushNotification } from '@/lib/notifications';
import { isNotificationEnabled } from '@/lib/notifications-prefs';

/**
 * GET /api/cron/check-payments
 * 
 * Cron job that checks all pending QPay payments and confirms any that have been paid.
 * This is the PRIMARY mechanism for detecting payments when QPay webhook fails.
 * 
 * - Fetches all pending QPay payments created in the last 24 hours
 *   (was 30 minutes — too narrow; with daily cron a single missed webhook
 *   would never get reconciled). 24h is wide enough to catch backlogs and
 *   still narrow enough to skip long-abandoned/expired invoices.
 * - Checks each one against QPay API
 * - If paid: updates status, confirms order, sends Messenger notification
 * - Prevents duplicate notifications via messenger_notified flag
 */
const CRON_SECRET = process.env.CRON_SECRET;

export async function GET(request: NextRequest) {
    if (process.env.NODE_ENV === 'production' && CRON_SECRET) {
        const authHeader = request.headers.get('authorization');
        if (authHeader !== `Bearer ${CRON_SECRET}`) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
    }

    const startTime = Date.now();
    const supabase = supabaseAdmin();

    try {
        // Find all pending QPay payments from last 24 hours
        const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

        const { data: pendingPayments, error } = await supabase
            .from('payments')
            .select('id, amount, order_id, shop_id, qpay_invoice_id, metadata, payment_method, payment_type')
            .eq('status', 'pending')
            .eq('payment_method', 'qpay')
            .not('qpay_invoice_id', 'is', null)
            .gte('created_at', twentyFourHoursAgo)
            .order('created_at', { ascending: false })
            .limit(100);

        if (error) {
            logger.error('Failed to fetch pending payments:', { error: error.message });
            return NextResponse.json({ error: 'DB query failed' }, { status: 500 });
        }

        if (!pendingPayments || pendingPayments.length === 0) {
            return NextResponse.json({
                message: 'No pending payments to check',
                checked: 0,
                confirmed: 0,
                duration: Date.now() - startTime,
            });
        }

        logger.info(`Checking ${pendingPayments.length} pending QPay payments...`);

        let confirmed = 0;
        let messaged = 0;

        for (const payment of pendingPayments) {
            try {
                const paymentCheck = await checkPaymentStatus(payment.qpay_invoice_id);

                if (!isPaymentCompleted(paymentCheck)) {
                    continue; // Still pending, skip
                }

                const transactionId = getTransactionId(paymentCheck);

                // Telegram сарын эрх захиалгагүй тул нэгдсэн урсгалаар явна (эрх нээх, линк илгээх)
                if (payment.payment_type === 'telegram') {
                    const { confirmOrderPayment } = await import('@/lib/services/PaymentConfirmationService');
                    await confirmOrderPayment({
                        paymentId: payment.id,
                        orderId: null,
                        transactionId,
                        amount: Number(payment.amount),
                        paymentMethod: 'qpay',
                        confirmedVia: 'cron_check_payments',
                        paymentDetails: paymentCheck.rows?.[0] ?? null,
                    });
                    confirmed++;
                    continue;
                }

                // ── Update payment to paid ──
                const updatedMetadata = {
                    ...(payment.metadata as Record<string, unknown> || {}),
                    payment_details: paymentCheck.rows?.[0] ?? null,
                    confirmed_via: 'cron_check_payments',
                    messenger_notified: true,
                };

                await supabase
                    .from('payments')
                    .update({
                        status: 'paid',
                        paid_at: new Date().toISOString(),
                        qpay_transaction_id: transactionId,
                        metadata: updatedMetadata,
                    })
                    .eq('id', payment.id);

                // ── Update order status ──
                if (payment.order_id) {
                    await supabase
                        .from('orders')
                        .update({
                            status: 'confirmed',
                            payment_status: 'paid',
                            payment_method: 'qpay',
                            paid_at: new Date().toISOString(),
                        })
                        .eq('id', payment.order_id);

                    // Deduct stock
                    try {
                        const { deductStockForOrder } = await import('@/lib/services/StockService');
                        await deductStockForOrder(payment.order_id);
                    } catch (stockErr) {
                        logger.error('Stock deduction failed (cron):', { error: String(stockErr) });
                    }

                    // ── Customer confirmation (24h text / Utility template / owner push) ──
                    try {
                        const { notifyCustomerPaymentConfirmed } = await import('@/lib/services/PaymentConfirmationService');
                        const result = await notifyCustomerPaymentConfirmed({
                            orderId: payment.order_id,
                            amount: Number(payment.amount),
                        });
                        if (result?.status === 'sent') {
                            messaged++;
                            logger.success('Customer payment confirmation sent via cron:', { order_id: payment.order_id });
                        }
                    } catch (msgErr) {
                        logger.warn('Cron Messenger notification failed:', { error: String(msgErr) });
                    }

                    // ── Audit log ──
                    try {
                        const { error: auditError } = await supabase
                            .from('payment_audit_logs')
                            .insert({
                                payment_id: payment.id,
                                shop_id: payment.shop_id,
                                order_id: payment.order_id,
                                action: 'paid',
                                old_status: 'pending',
                                new_status: 'paid',
                                amount: Number(payment.amount),
                                payment_method: 'qpay',
                                actor: 'cron_check_payments',
                                metadata: {
                                    qpay_transaction_id: transactionId,
                                    confirmed_via: 'cron_check_payments',
                                },
                            });
                        if (auditError) {
                            // non-critical, but surface the failure
                            logger.warn('Payment audit log insert failed (cron):', {
                                payment_id: payment.id,
                                error: auditError.message,
                            });
                        }
                    } catch (auditErr) {
                        // non-critical, but surface the failure
                        logger.warn('Payment audit log insert failed (cron):', {
                            payment_id: payment.id,
                            error: String(auditErr),
                        });
                    }
                }

                confirmed++;
                logger.success('Payment confirmed via cron:', {
                    payment_id: payment.id,
                    order_id: payment.order_id,
                    transaction_id: transactionId,
                });

                // ── Push notification to shop owner ──
                if (payment.shop_id) {
                    try {
                        const enabled = await isNotificationEnabled(
                            payment.shop_id,
                            'payment_received'
                        );
                        if (enabled) {
                            await sendPushNotification(payment.shop_id, {
                                title: '💳 Төлбөр төлөгдлөө',
                                body: `Захиалга #${(payment.order_id ?? '').slice(0, 8)} — ${Number(payment.amount).toLocaleString()}₮ амжилттай төлөгдлөө`,
                                url: '/dashboard/orders',
                                tag: `payment-paid-${payment.id}`,
                            });
                        }
                    } catch (pushErr) {
                        logger.warn('Cron push notification failed:', { error: String(pushErr) });
                    }
                }

            } catch (checkErr) {
                logger.warn('QPay check failed for payment:', {
                    payment_id: payment.id,
                    error: String(checkErr),
                });
            }
        }

        const duration = Date.now() - startTime;
        logger.info(`Cron check-payments completed:`, { checked: pendingPayments.length, confirmed, messaged, duration });

        return NextResponse.json({
            message: 'Payment check completed',
            checked: pendingPayments.length,
            confirmed,
            messaged,
            duration,
        });

    } catch (error) {
        logger.error('Cron check-payments error:', { error: String(error) });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
