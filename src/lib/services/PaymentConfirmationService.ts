/**
 * PaymentConfirmationService
 *
 * Төлбөр баталгаажуулалтын нэгдсэн (canonical) урсгал.
 *
 * Энэ helper-ийг QPay webhook (`/api/payment/webhook`) болон хэрэглэгч гараар
 * шалгах (`/api/payment/status/[paymentId]`) хоёул дуудна. Ингэснээр:
 *   - orders.status = 'confirmed'
 *   - orders.payment_status = 'paid'
 *   - Stock deduction-ийг idempotent RPC-ээр дуудна
 *   - Email + Messenger notification-г нэг удаа л илгээнэ
 *   - Audit log-т confirmedVia ('webhook' эсвэл 'manual_check') тэмдэглэнэ
 *
 * `atomic_claim_stock_deduction` RPC нь өөрөө idempotent тул хоёр зам зэрэг
 * орлоо ч бараа давхар хасагдахгүй.
 */

import { supabaseAdmin } from '@/lib/supabase';
import { logger } from '@/lib/utils/logger';
import { deductStockForOrder } from '@/lib/services/StockService';
import { sendPushNotification } from '@/lib/notifications';
import { isNotificationEnabled } from '@/lib/notifications-prefs';
import { deliver, type DeliverResult } from '@/lib/operator/deliver';

export interface ConfirmOrderPaymentParams {
    paymentId: string;
    orderId: string | null;
    transactionId: string | null;
    amount: number;
    paymentMethod: string;
    confirmedVia: 'webhook' | 'manual_check' | 'cron_check_payments' | 'pay_page_poll';
    paymentDetails?: unknown;
}

/**
 * Төлбөр бүрэн баталгаажсаны дараах нэгдсэн урсгал.
 * Бүх алхмыг харилцан хамааралтайгаар дуудна; ямар нэг алхам алдаа гаргасан
 * ч дараагийн алхмыг үргэлжлүүлэхийг оролдоно (critical биш алхмуудыг
 * зөвхөн log-лоно).
 */
export async function confirmOrderPayment(params: ConfirmOrderPaymentParams): Promise<void> {
    const supabase = supabaseAdmin();
    const { paymentId, orderId, transactionId, amount, paymentMethod, confirmedVia, paymentDetails } = params;

    const now = new Date().toISOString();

    // ── 1. payments → paid ──
    const { data: existingPayment, error: paymentFetchError } = await supabase
        .from('payments')
        .select('id, shop_id, status, metadata, payment_type')
        .eq('id', paymentId)
        .single();

    if (paymentFetchError || !existingPayment) {
        logger.error('confirmOrderPayment: payment not found', { paymentId, error: paymentFetchError?.message });
        throw new Error('Payment not found');
    }

    const existingMeta = (existingPayment.metadata as Record<string, unknown>) || {};

    // Idempotent-ээр дахин ажиллуулж болно: хэрэв аль хэдийн paid бол payment
    // update-г алгасна (stock deduction-ийг идэвхтэй хэвээр дуудна —
    // atomic_claim_stock_deduction өөрөө idempotent)
    if (existingPayment.status !== 'paid') {
        const { error: updateError } = await supabase
            .from('payments')
            .update({
                status: 'paid',
                paid_at: now,
                qpay_transaction_id: transactionId,
                metadata: {
                    ...existingMeta,
                    confirmed_via: confirmedVia,
                    payment_details: paymentDetails ?? existingMeta.payment_details ?? null,
                },
            })
            .eq('id', paymentId);

        if (updateError) {
            logger.error('confirmOrderPayment: failed to update payment', { paymentId, error: updateError.message });
            throw new Error('Failed to update payment');
        }
    }

    // ── 2. orders → status='confirmed', payment_status='paid' ──
    if (orderId) {
        const { error: orderError } = await supabase
            .from('orders')
            .update({
                status: 'confirmed',
                payment_status: 'paid',
                payment_method: paymentMethod,
                paid_at: now,
            })
            .eq('id', orderId);

        if (orderError) {
            logger.error('confirmOrderPayment: failed to update order', { orderId, error: orderError.message });
        } else {
            logger.success('Order confirmed:', { orderId, confirmedVia });
        }
    }

    // ── 3. Stock deduction (idempotent) ──
    if (orderId) {
        try {
            await deductStockForOrder(orderId);
        } catch (stockErr: unknown) {
            logger.error('confirmOrderPayment: stock deduction failed (non-critical)', {
                orderId,
                error: stockErr instanceof Error ? stockErr.message : String(stockErr),
            });
        }
    }

    // ── 4. Audit log ──
    try {
        await supabase
            .from('payment_audit_logs')
            .insert({
                payment_id: paymentId,
                shop_id: existingPayment.shop_id,
                order_id: orderId,
                action: 'paid',
                old_status: existingPayment.status,
                new_status: 'paid',
                amount,
                payment_method: paymentMethod,
                actor: confirmedVia,
                metadata: {
                    qpay_transaction_id: transactionId,
                    confirmed_via: confirmedVia,
                },
            });
    } catch (auditErr) {
        logger.warn('confirmOrderPayment: audit log insert failed (non-critical)', { error: String(auditErr) });
    }

    // ── 5. Notifications (email + messenger) ──
    if (orderId) {
        await sendConfirmationNotifications({
            orderId,
            paymentId,
            amount,
            paymentMethod,
            existingMeta,
        });
    }

    // ── 5b. Telegram сарын эрх: эрхийг DB trigger нээсэн, энд линкийг нь илгээнэ ──
    const isTelegram = existingPayment.payment_type === 'telegram';
    if (isTelegram) {
        try {
            const { deliverOrder } = await import('@/lib/telegram/payments');
            await deliverOrder(paymentId);
        } catch (deliverErr: unknown) {
            // telegram-channels cron дахин оролдоно
            logger.error('confirmOrderPayment: telegram delivery failed (will retry)', {
                paymentId,
                error: deliverErr instanceof Error ? deliverErr.message : String(deliverErr),
            });
        }
    }

    // ── 6. Push notification to shop owner ──
    if (existingPayment.shop_id) {
        try {
            const enabled = await isNotificationEnabled(
                existingPayment.shop_id,
                'payment_received'
            );
            if (enabled) {
                await sendPushNotification(existingPayment.shop_id, {
                    title: '💳 Төлбөр төлөгдлөө',
                    body: isTelegram
                        ? `Telegram сарын эрх — ${Number(amount).toLocaleString()}₮ амжилттай төлөгдлөө`
                        : `Захиалга #${(orderId ?? '').slice(0, 8)} — ${Number(amount).toLocaleString()}₮ амжилттай төлөгдлөө`,
                    url: isTelegram ? '/dashboard/telegram' : '/dashboard/orders',
                    tag: `payment-paid-${paymentId}`,
                });
            }
        } catch (pushErr) {
            logger.warn('confirmOrderPayment: push notification failed (non-critical)', {
                paymentId,
                error: pushErr instanceof Error ? pushErr.message : String(pushErr),
            });
        }
    }

    logger.success('Payment confirmation completed:', {
        paymentId,
        orderId,
        confirmedVia,
        transactionId,
    });
}

/**
 * Email + Messenger мэдэгдлийг илгээнэ.
 * `messenger_notified` flag-аар давхар илгээлтээс сэргийлнэ.
 */
async function sendConfirmationNotifications(params: {
    orderId: string;
    paymentId: string;
    amount: number;
    paymentMethod: string;
    existingMeta: Record<string, unknown>;
}): Promise<void> {
    const { orderId, paymentId, amount, paymentMethod, existingMeta } = params;
    const supabase = supabaseAdmin();

    try {
        const { data: orderData } = await supabase
            .from('orders')
            .select('*, customers(name, email), shops(name)')
            .eq('id', orderId)
            .single();

        if (!orderData) return;

        // ── Email ──
        if (orderData.customers?.email) {
            try {
                const { sendPaymentConfirmationEmail } = await import('@/lib/email/email');
                await sendPaymentConfirmationEmail({
                    customerEmail: orderData.customers.email,
                    customerName: orderData.customers.name,
                    orderId: orderData.id,
                    amount,
                    paymentMethod,
                    shopName: orderData.shops?.name || 'Shop',
                    invoiceUrl: `${process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3001'}/api/invoice/${orderData.id}`,
                });
                logger.success('Payment confirmation email sent');
            } catch (emailErr) {
                logger.warn('Email send failed (non-critical):', { error: String(emailErr) });
            }
        }

        // ── Messenger/IG (respect messenger_notified flag) ──
        const alreadyNotified = Boolean(existingMeta.messenger_notified);
        if (!alreadyNotified) {
            try {
                const result = await notifyCustomerPaymentConfirmed({ orderId, amount });
                if (result && result.status !== 'skipped') {
                    await supabase
                        .from('payments')
                        .update({
                            metadata: {
                                ...existingMeta,
                                messenger_notified: true,
                                messenger_delivery: result.status,
                            },
                        })
                        .eq('id', paymentId);
                }
            } catch (msgErr) {
                logger.warn('Messenger confirmation failed (non-critical):', { error: String(msgErr) });
            }
        }
    } catch (notifyErr) {
        logger.error('Notification pipeline failed (non-critical):', {
            orderId,
            error: notifyErr instanceof Error ? notifyErr.message : String(notifyErr),
        });
    }
}

/** Төлбөр баталгаажсаны дараа үйлчлүүлэгчид илгээх бүрэн текст (24ц цонх дотор). */
export function buildPaymentConfirmedText(params: {
    orderId: string;
    amount: number;
    deliveryMethod?: string | null;
    deliveryFee?: number | null;
    deliveryAddress?: string | null;
    shopAddress?: string | null;
}): string {
    const amountStr = Number(params.amount).toLocaleString();
    const orderRef = params.orderId.substring(0, 8);

    if (params.deliveryMethod === 'pickup') {
        const shopAddress = params.shopAddress || 'Дэлгүүрийн хаяг';
        return `✅ Таны ${amountStr}₮ төлбөр амжилттай баталгаажлаа!\n\n📍 Очиж авах газар: ${shopAddress}\n\nЗахиалга #${orderRef} — бэлтгэж эхэлнэ. Баярлалаа! 🙏`;
    }

    const deliveryFee = Number(params.deliveryFee || 0);
    const deliveryFeeMsg = deliveryFee > 0 ? `\n🚚 Хүргэлт: ${deliveryFee.toLocaleString()}₮` : '';
    const addressMsg = params.deliveryAddress ? `\n📦 Хүргэх хаяг: ${params.deliveryAddress}` : '';
    return `✅ Таны ${amountStr}₮ төлбөр амжилттай баталгаажлаа!${deliveryFeeMsg}${addressMsg}\n\nЗахиалга #${orderRef} — бэлтгэж эхэлнэ. Баярлалаа! 🙏`;
}

/**
 * Үйлчлүүлэгчид "төлбөр баталгаажлаа" мэдэгдлийг deliver()-ээр илгээнэ:
 * 24ц цонх дотор энгийн текст, гадна нь Utility template, аль нь ч
 * боломжгүй бол эзэнд push. Захиалгад үйлчлүүлэгч холбоогүй бол null.
 *
 * QPay webhook / manual check (confirmOrderPayment), check-payments cron,
 * pay page poll гурвуулаа үүнийг дуудна.
 */
export async function notifyCustomerPaymentConfirmed(params: {
    orderId: string;
    amount: number;
}): Promise<DeliverResult | null> {
    const { orderId, amount } = params;
    const { data: order } = await supabaseAdmin()
        .from('orders')
        .select('id, shop_id, customer_id, delivery_method, delivery_fee, delivery_address, shops(address)')
        .eq('id', orderId)
        .single();

    if (!order?.shop_id || !order.customer_id) return null;

    const shop = (Array.isArray(order.shops) ? order.shops[0] : order.shops) as { address?: string | null } | null;
    const orderRef = orderId.substring(0, 8);
    const amountStr = Number(amount).toLocaleString();

    return deliver({
        shopId: order.shop_id,
        customerId: order.customer_id,
        operation: 'payment_confirmed',
        text: buildPaymentConfirmedText({
            orderId,
            amount,
            deliveryMethod: order.delivery_method,
            deliveryFee: order.delivery_fee,
            deliveryAddress: order.delivery_address,
            shopAddress: shop?.address,
        }),
        utility: {
            purpose: 'payment_confirmed',
            params: { amount: amountStr, order_ref: orderRef },
        },
        ownerFallback: {
            topic: 'payment_received',
            title: '⚠️ Үйлчлүүлэгчид мэдэгдэл хүрсэнгүй',
            body: `Захиалга #${orderRef} — ${amountStr}₮ төлбөр орсон ч үйлчлүүлэгчид Messenger-ээр мэдэгдэж чадсангүй (24 цагийн цонх хаагдсан). Үйлчлүүлэгчтэй холбогдоно уу.`,
            url: '/dashboard/orders',
            tag: `payment-undelivered-${orderId}`,
        },
    });
}
