import { supabaseAdmin } from '@/lib/supabase';
import { checkPaymentStatus, createQPayInvoice, getTransactionId, isPaymentCompleted } from '@/lib/payment/qpay';
import { logger } from '@/lib/utils/logger';
import { errorText, isBlocked } from './api';
import { APP_URL, loadContext, reportProblem } from './context';
import { iso } from './format';
import { sendAccess } from './subscriptions';
import type { TelegramContext, TgUser } from './types';

const MINUTE = 60_000;
const INVOICE_TTL = 15 * MINUTE;
/** Дуусах дөхсөн нэхэмжлэлийг дахин өгөхгүй, төлж амжихгүй. */
const REUSE_MARGIN = 3 * MINUTE;
const CHECK_GAP = 15_000;
const DELIVERY_LEASE = 2 * MINUTE;

export interface TelegramOrder {
    paymentId: string;
    amount: number;
    days: number;
}

export const payUrl = (order: TelegramOrder) => `${APP_URL}/pay/${order.paymentId}`;

async function findOpenOrder(ctx: TelegramContext, userId: number): Promise<TelegramOrder | null> {
    const { data: order } = await ctx.db
        .from('telegram_orders')
        .select('payment_id, days')
        .eq('shop_id', ctx.bot.shop_id)
        .eq('telegram_user_id', userId)
        .is('activated_at', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
    if (!order || order.days !== ctx.bot.period_days) return null;

    const { data: payment } = await ctx.db
        .from('payments')
        .select('id, amount')
        .eq('id', order.payment_id)
        .eq('status', 'pending')
        .not('qpay_invoice_id', 'is', null)
        .gt('expires_at', iso(Date.now() + REUSE_MARGIN))
        .maybeSingle();
    if (!payment || Number(payment.amount) !== ctx.bot.price) return null;
    return { paymentId: payment.id, amount: Number(payment.amount), days: order.days };
}

/** Дэлгүүрийн өөрийн холбосон данс руу орох QPay нэхэмжлэл үүсгэнэ. */
export async function createOrder(ctx: TelegramContext, user: TgUser): Promise<TelegramOrder> {
    const { price, period_days: days, shop_id: shopId } = ctx.bot;
    if (!price) throw new Error('Үнэ тохируулаагүй байна');

    const open = await findOpenOrder(ctx, user.id);
    if (open) return open;

    const { data: shop } = await ctx.db
        .from('shops')
        .select('name, qpay_status, qpay_merchant_id, qpay_bank_code, qpay_account_number, qpay_account_name')
        .eq('id', shopId)
        .single();
    if (!shop?.qpay_merchant_id || shop.qpay_status !== 'active') throw new Error('QPay данс холбогдоогүй байна');

    // QPay-д хүсэлт явуулахаас өмнө хоёр мөрийг хоёуланг нь хадгална: төлбөр
    // орох үед хэнд эрх нээхээ trigger заавал олдог байх ёстой.
    const { data: payment, error: paymentError } = await ctx.db
        .from('payments')
        .insert({
            shop_id: shopId,
            payment_type: 'telegram',
            payment_method: 'qpay',
            amount: price,
            status: 'pending',
            expires_at: iso(Date.now() + INVOICE_TTL),
            metadata: { source: 'telegram', shop_merchant_id: shop.qpay_merchant_id },
        })
        .select('id')
        .single();
    if (paymentError || !payment) throw new Error(`payments: ${paymentError?.message}`);
    const paymentId = payment.id as string;

    const fail = async (reason: string) => {
        await ctx.db.from('payments').update({ status: 'failed', failure_reason: reason }).eq('id', paymentId);
        throw new Error(reason);
    };

    const { error: orderError } = await ctx.db.from('telegram_orders').insert({
        payment_id: paymentId,
        shop_id: shopId,
        telegram_user_id: user.id,
        username: user.username ?? null,
        first_name: user.first_name ?? null,
        days,
    });
    if (orderError) await fail(`telegram_orders: ${orderError.message}`);

    const invoice = await createQPayInvoice({
        merchantId: shop.qpay_merchant_id,
        amount: price,
        description: `${shop.name} - Telegram ${paymentId.slice(0, 8)}`,
        callbackUrl: `${APP_URL}/api/payment/webhook?type=telegram`,
        customerName: shop.name,
        bankAccounts: [
            {
                account_bank_code: shop.qpay_bank_code,
                account_number: shop.qpay_account_number,
                account_name: shop.qpay_account_name,
                is_default: true,
            },
        ],
    });
    if (!invoice) return fail('QPay нэхэмжлэл үүсгэж чадсангүй');

    const { error: invoiceError } = await ctx.db
        .from('payments')
        .update({
            qpay_invoice_id: invoice.invoice_id,
            qpay_qr_text: invoice.qr_text,
            qpay_qr_image: invoice.qr_image,
            metadata: { source: 'telegram', shop_merchant_id: shop.qpay_merchant_id, urls: invoice.urls },
        })
        .eq('id', paymentId);
    // Нэхэмжлэлийн дугааргүй бол төлснийг нь шалгаж чадахгүй тул линкийг өгөхгүй.
    if (invoiceError) return fail(`payments: ${invoiceError.message}`);

    return { paymentId, amount: price, days };
}

/**
 * Хэрэглэгч ботод "Төлсөн, шалгах" дарахад.
 * 'confirmed' = яг одоо баталгаажсан (линк нь явсан), 'already' = өмнө нь баталгаажсан.
 */
export async function checkOrder(
    ctx: TelegramContext,
    paymentId: string,
    userId: number,
): Promise<'confirmed' | 'already' | 'pending' | 'wait' | 'unknown'> {
    const { data: order } = await ctx.db
        .from('telegram_orders')
        .select('payment_id, activated_at')
        .eq('payment_id', paymentId)
        .eq('shop_id', ctx.bot.shop_id)
        .eq('telegram_user_id', userId)
        .maybeSingle();
    if (!order) return 'unknown';
    if (order.activated_at) return 'already';

    const { data: claimed } = await ctx.db
        .from('telegram_orders')
        .update({ last_check_at: iso(Date.now()) })
        .eq('payment_id', paymentId)
        .lt('last_check_at', iso(Date.now() - CHECK_GAP))
        .select('payment_id')
        .maybeSingle();
    if (!claimed) return 'wait';

    const { data: payment } = await ctx.db
        .from('payments')
        .select('id, amount, qpay_invoice_id')
        .eq('id', paymentId)
        .single();
    if (!payment?.qpay_invoice_id) return 'pending';

    const check = await checkPaymentStatus(payment.qpay_invoice_id);
    if (!isPaymentCompleted(check)) return 'pending';

    const { confirmOrderPayment } = await import('@/lib/services/PaymentConfirmationService');
    await confirmOrderPayment({
        paymentId,
        orderId: null,
        transactionId: getTransactionId(check),
        amount: Number(payment.amount),
        paymentMethod: 'qpay',
        confirmedVia: 'manual_check',
        paymentDetails: check.rows?.[0] ?? null,
    });
    return 'confirmed';
}

/**
 * Төлсөн хүнд сувагт орох линкийг илгээнэ. Эрхийг database trigger аль хэдийн
 * нээсэн байна. Хэд хэдэн газраас зэрэг дуудахад нэг л удаа илгээнэ;
 * амжилтгүй бол cron дахин оролдоно.
 */
export async function deliverOrder(paymentId: string): Promise<void> {
    const { data: order, error } = await supabaseAdmin()
        .from('telegram_orders')
        .update({ delivery_claimed_at: iso(Date.now()) })
        .eq('payment_id', paymentId)
        .not('activated_at', 'is', null)
        .is('delivered_at', null)
        .lt('delivery_claimed_at', iso(Date.now() - DELIVERY_LEASE))
        .select('shop_id, telegram_user_id')
        .maybeSingle();
    if (error) throw new Error(`telegram_orders: ${error.message}`);
    if (!order) return;

    const ctx = await loadContext('shop_id', order.shop_id);
    if (!ctx) {
        logger.warn('Telegram delivery skipped: bot disconnected', { paymentId, shopId: order.shop_id });
        return;
    }
    try {
        await sendAccess(ctx, order.telegram_user_id, 'Төлбөр орлоо, баярлалаа!');
    } catch (err: unknown) {
        // Ботыг блоклосон хүнд дахин илгээхгүй. Эрх нь хэвээр, /status-аар линкээ авна.
        if (!isBlocked(err)) {
            await reportProblem(
                ctx,
                `Төлбөр орсон ч сувгийн линк илгээж чадсангүй: ${errorText(err)}. Бот өөрөө дахин оролдоно.`,
            );
            return;
        }
    }
    await ctx.db.from('telegram_orders').update({ delivered_at: iso(Date.now()) }).eq('payment_id', paymentId);
}

export async function retryDeliveries(ctx: TelegramContext): Promise<void> {
    const { data, error } = await ctx.db
        .from('telegram_orders')
        .select('payment_id')
        .eq('shop_id', ctx.bot.shop_id)
        .not('activated_at', 'is', null)
        .is('delivered_at', null)
        .limit(20);
    if (error) throw new Error(`telegram_orders: ${error.message}`);
    for (const { payment_id } of data ?? []) await deliverOrder(payment_id);
}
