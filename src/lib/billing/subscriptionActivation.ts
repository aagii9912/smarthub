/**
 * Багцын (Syncly plan) төлбөрийг баталгаажуулах ГАНЦ урсгал.
 *
 * QPay "төлөгдсөн" гэдгийг хэд хэдэн зам зэрэг мэдэж болно: webhook, 5 минутын cron,
 * нээлттэй QR цонхны poll, /pay хуудас. Аль нь ч түрүүлсэн багц ЯГ НЭГ удаа идэвхжих
 * ёстой тул бүгд `confirmSubscriptionPayment()`-ийг дуудна.
 *
 * Дүрэм: `payments.status = 'paid'` нь багц идэвхжсэний ДАРАА л бичигдэнэ. Идэвхжүүлэлт
 * унавал мөр `pending` хэвээр үлдэх тул дараагийн cron / QPay-ийн дахин дуудлага
 * өөрөө засна. Өмнө нь эсрэгээр (эхлээд `paid`) байсан тул төлсөн мөртөө багц нь
 * нээгдээгүй дэлгүүр үлддэг байсан.
 */

import { supabaseAdmin } from '@/lib/supabase';
import { getTransactionId, type QPayPaymentCheck } from '@/lib/payment/qpay';
import { normalizePlanSlug } from '@/lib/ai/config/plans';
import { upsertUserSubscription } from '@/lib/billing/subscriptionUpsert';
import { sendPushNotification } from '@/lib/notifications';
import { isNotificationEnabled } from '@/lib/notifications-prefs';
import { logger } from '@/lib/utils/logger';

type Db = ReturnType<typeof supabaseAdmin>;

const PAYMENT_COLUMNS =
    'id, shop_id, status, paid_at, metadata, payment_type, qpay_invoice_id, subscription_user_id, subscription_plan_slug';

export interface SubscriptionPaymentRow {
    id: string;
    shop_id: string | null;
    status: string;
    paid_at: string | null;
    metadata: Record<string, unknown> | null;
    payment_type: string | null;
    qpay_invoice_id: string | null;
    subscription_user_id: string | null;
    subscription_plan_slug: string | null;
}

/**
 * Нэг зам идэвхжүүлж байх хооронд бусдыг хүлээлгэх хугацаа. Процесс дундаа унавал
 * энэ хугацааны дараа дараагийн зам үргэлжлүүлнэ.
 */
const CLAIM_TTL_MS = 2 * 60 * 1000;

export type ConfirmSubscriptionResult =
    | { status: 'activated' }
    | { status: 'already_activated' }
    /** Өөр зам яг одоо идэвхжүүлж байна */
    | { status: 'in_progress' }
    | { status: 'failed'; reason: string };

export type SubscriptionConfirmedVia =
    | 'webhook'
    | 'subscription_webhook'
    | 'cron_check_payments'
    | 'check_payment'
    | 'pay_page_poll'
    | 'manual_check';

/** Энэ төлбөрөөр багц аль хэдийн нээгдсэн үү? */
export async function isSubscriptionPaymentActivated(
    supabase: Db,
    payment: Pick<SubscriptionPaymentRow, 'status' | 'metadata'>,
): Promise<boolean> {
    const metadata = payment.metadata ?? {};
    if (metadata.subscription_activated_at || payment.status === 'refunded') return true;
    if (payment.status !== 'paid') return false;

    // Тэмдэггүй `paid` = энэ засвараас өмнөх мөр. Хуучин cron / pay хуудас нэхэмжлэхийг
    // `pending` орхидог байсан нь багц нээгдээгүйн цорын ганц найдвартай шинж.
    if (!metadata.invoice_id) return true;
    const { data: invoice } = await supabase
        .from('invoices')
        .select('status')
        .eq('id', metadata.invoice_id)
        .maybeSingle();
    return invoice?.status !== 'pending';
}

/**
 * QPay дээр төлөгдсөн нь БАТЛАГДСАН багцын төлбөрийг идэвхжүүлнэ. Дуудагч тал эхлээд
 * `checkPaymentStatus()` + `isPaymentCompleted()`-ээр шалгасан байх ёстой.
 * Хэдэн ч удаа, зэрэг дуудсан ч багц нэг л удаа идэвхжинэ.
 */
export async function confirmSubscriptionPayment(params: {
    paymentId: string;
    paymentCheck: QPayPaymentCheck;
    confirmedVia: SubscriptionConfirmedVia;
}): Promise<ConfirmSubscriptionResult> {
    const { paymentId, paymentCheck, confirmedVia } = params;
    const supabase = supabaseAdmin();

    const { data, error } = await supabase
        .from('payments')
        .select(PAYMENT_COLUMNS)
        .eq('id', paymentId)
        .maybeSingle();
    if (error || !data) {
        logger.error('Subscription payment not found', { payment_id: paymentId, error: error?.message });
        return { status: 'failed', reason: 'payment_not_found' };
    }
    const payment = data as SubscriptionPaymentRow;

    if (await isSubscriptionPaymentActivated(supabase, payment)) {
        return { status: 'already_activated' };
    }

    const {
        activation_claimed_at: previousClaim,
        activation_error: _previousError,
        activation_failed_at: _previousFailure,
        ...metadata
    } = payment.metadata ?? {};
    if (typeof previousClaim === 'string' && Date.now() - Date.parse(previousClaim) < CLAIM_TTL_MS) {
        return { status: 'in_progress' };
    }

    // ── Барьж авах: уншсанаас хойш мөр өөрчлөгдөөгүй бол л амжилттай ──
    const claimedAt = new Date().toISOString();
    const claim = supabase
        .from('payments')
        .update({ metadata: { ...metadata, activation_claimed_at: claimedAt } })
        .eq('id', payment.id)
        .eq('status', payment.status)
        .is('metadata->>subscription_activated_at', null);
    const { data: claimed, error: claimError } = await (typeof previousClaim === 'string'
        ? claim.eq('metadata->>activation_claimed_at', previousClaim)
        : claim.is('metadata->>activation_claimed_at', null)
    ).select('id');

    if (claimError) {
        logger.error('Failed to claim subscription payment', { payment_id: payment.id, error: claimError.message });
        return { status: 'failed', reason: 'claim_failed' };
    }
    if (!claimed || claimed.length === 0) return { status: 'in_progress' };

    // ── Идэвхжүүлэх ──
    let activation: ActivationResult;
    try {
        activation = await activateSubscription(supabase, payment);
    } catch (err) {
        logger.error('Subscription activation threw', { payment_id: payment.id, error: String(err) });
        activation = { ok: false, reason: 'exception' };
    }

    const transactionId = getTransactionId(paymentCheck);

    if (!activation.ok) {
        // Мөрийг суллана: `status` өөрчлөгдөөгүй тул дараагийн зам дахин оролдоно.
        await supabase
            .from('payments')
            .update({
                qpay_transaction_id: transactionId,
                metadata: {
                    ...metadata,
                    activation_error: activation.reason,
                    activation_failed_at: new Date().toISOString(),
                },
            })
            .eq('id', payment.id)
            .eq('metadata->>activation_claimed_at', claimedAt);
        logger.error('Paid subscription could not be activated', {
            payment_id: payment.id,
            shop_id: payment.shop_id,
            confirmed_via: confirmedVia,
            reason: activation.reason,
        });
        return { status: 'failed', reason: activation.reason };
    }

    // ── Төлбөрийг хаах ──
    const now = new Date().toISOString();
    const settled = {
        status: 'paid',
        paid_at: payment.paid_at ?? now,
        qpay_transaction_id: transactionId,
        metadata: {
            ...metadata,
            payment_details: paymentCheck.rows?.[0] ?? null,
            confirmed_via: confirmedVia,
            subscription_activated_at: now,
        },
    };
    for (let attempt = 1; attempt <= 2; attempt++) {
        const { error: settleError } = await supabase.from('payments').update(settled).eq('id', payment.id);
        if (!settleError) break;
        logger.error('Subscription activated but payment row not settled', {
            payment_id: payment.id,
            attempt,
            error: settleError.message,
        });
    }

    await notifySubscriptionActivated(supabase, activation);
    return { status: 'activated' };
}

/**
 * QPay нэхэмжлэхийн дугаараар багцын төлбөрийг олно.
 *
 * /subscribe нь `invoices` ба `payments`-д тус тусад нь бичдэг тул хоёр дахь бичилт
 * унасан бол зөвхөн нэхэмжлэх үлдэнэ. Тэр үед төлбөрийн мөрийг нэхэмжлэхээс нөхөж
 * үүсгэнэ — ингэснээр "нэг удаа" гэсэн тэмдэглэгээ үргэлж нэг газар байна.
 */
export async function findSubscriptionPayment(
    supabase: Db,
    qpayInvoiceId: string,
): Promise<SubscriptionPaymentRow | null> {
    const findPayment = async () => {
        const { data } = await supabase
            .from('payments')
            .select(PAYMENT_COLUMNS)
            .eq('qpay_invoice_id', qpayInvoiceId)
            .maybeSingle();
        return data as SubscriptionPaymentRow | null;
    };

    const existing = await findPayment();
    if (existing) return existing.payment_type === 'subscription' ? existing : null;

    const { data: invoice } = await supabase
        .from('invoices')
        .select('id, shop_id, amount, status, description')
        .eq('qpay_invoice_id', qpayInvoiceId)
        .maybeSingle();
    if (!invoice || invoice.status !== 'pending') return null;

    const { data: shop } = await supabase.from('shops').select('user_id').eq('id', invoice.shop_id).maybeSingle();
    const { data: subscription } = await supabase
        .from('subscriptions')
        .select('billing_cycle, plans(slug)')
        .eq('user_id', shop?.user_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    // Тайлбар нь ("Pro - Жилийн захиалга") ЯГ юу худалдаж авсныг хэлнэ; subscriptions
    // мөр нь багц ахиулах үед хуучин багцаа хадгалж байдаг тул зөвхөн нөөц эх сурвалж.
    const description = (invoice.description ?? '').toLowerCase();
    const describedSlug = ['professional', 'enterprise', 'starter', 'pro', 'lite'].find((s) => description.includes(s));
    const subscribedSlug = (subscription as { plans?: { slug?: string } } | null)?.plans?.slug;
    const describedCycle = description.includes('жил') ? 'yearly' : description.includes('сар') ? 'monthly' : null;

    const { error } = await supabase.from('payments').insert({
        shop_id: invoice.shop_id,
        payment_type: 'subscription',
        payment_method: 'qpay',
        amount: invoice.amount,
        status: 'pending',
        subscription_user_id: shop?.user_id ?? null,
        subscription_plan_slug: normalizePlanSlug(describedSlug ?? subscribedSlug),
        qpay_invoice_id: qpayInvoiceId,
        metadata: {
            invoice_id: invoice.id,
            billing_cycle: describedCycle ?? subscription?.billing_cycle ?? 'monthly',
            recovered_from_invoice: true,
        },
    });
    if (error) {
        // 23505 = өөр хүсэлт түрүүлж нөхсөн; доорх уншилт түүнийг олно.
        logger.warn('Could not recreate subscription payment row', { invoice_id: invoice.id, error: error.message });
    }
    return findPayment();
}

// ──────────────────────────────────────────────
// Идэвхжүүлэлт (өмнө нь /api/payment/webhook дотор байсан)
// ──────────────────────────────────────────────

type ActivationResult =
    | { ok: true; userId: string; planSlug: string; planName: string; validUntil: Date }
    | { ok: false; reason: string };

async function activateSubscription(supabase: Db, payment: SubscriptionPaymentRow): Promise<ActivationResult> {
    const userId = payment.subscription_user_id;
    // Canonicalize so the plan lookup + the shop's denormalized subscription_plan
    // both resolve the slug that exists in `plans` ('pro'/'starter', not the
    // legacy 'professional'/'Starter' a stale payment row may still carry).
    const planSlug = normalizePlanSlug(payment.subscription_plan_slug) ?? '';

    if (!planSlug) {
        logger.error('Subscription payment missing plan_slug', { payment_id: payment.id });
        return { ok: false, reason: 'missing_plan_slug' };
    }

    // ── Step 1: Look up the plan from database ──
    const { data: plan, error: planError } = await supabase
        .from('plans')
        .select('id, slug, name')
        .eq('slug', planSlug)
        .single();

    if (planError || !plan) {
        logger.error('Plan not found for slug:', { planSlug, error: planError?.message });
        return { ok: false, reason: 'plan_not_found' };
    }

    // ── Step 2: Resolve shop_id ──
    // Priority: use shop_id from payment record. If absent, refuse rather than
    // guess — picking an arbitrary "first shop of user" silently activates the
    // wrong shop and corrupts billing.
    const resolvedShopId = payment.shop_id;

    if (!resolvedShopId) {
        logger.error('Subscription payment missing shop_id; refusing to guess', {
            payment_id: payment.id,
            userId,
        });
        return { ok: false, reason: 'shop_id_required' };
    }

    if (!userId) {
        logger.error('Subscription payment missing user_id', {
            payment_id: payment.id,
            shop_id: resolvedShopId,
        });
        return { ok: false, reason: 'user_id_required' };
    }

    // ── Step 2.5: Ensure the user_profiles row exists ──
    // subscriptions.user_id references user_profiles(id). If the handle_new_user
    // trigger ever missed this user, the subscription upsert below fails the FK
    // and a PAID customer is silently orphaned (billing stays 'unpaid'). Self-heal
    // by backfilling a minimal profile from the auth record before activating.
    const { data: existingProfile } = await supabase
        .from('user_profiles')
        .select('id')
        .eq('id', userId)
        .maybeSingle();

    if (!existingProfile) {
        const { data: authUser } = await supabase.auth.admin.getUserById(userId);
        const { error: profileError } = await supabase
            .from('user_profiles')
            .upsert(
                {
                    id: userId,
                    email: authUser?.user?.email ?? null,
                    full_name:
                        (authUser?.user?.user_metadata?.full_name as string | undefined) ??
                        authUser?.user?.email ??
                        null,
                },
                { onConflict: 'id' }
            );

        if (profileError) {
            logger.error('Failed to backfill user_profiles during activation', {
                user_id: userId,
                shop_id: resolvedShopId,
                error: profileError.message,
            });
            return { ok: false, reason: 'user_profile_missing' };
        }

        logger.warn('Backfilled missing user_profiles row during activation', {
            user_id: userId,
            shop_id: resolvedShopId,
        });
    }

    // ── Step 3: Get billing cycle from existing subscription or metadata ──
    const metadata = payment.metadata ?? {};
    let billingCycle = (metadata.billing_cycle as string) || 'monthly';

    const { data: existingSub } = await supabase
        .from('subscriptions')
        .select('billing_cycle')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    // The cycle the user just paid for (payment metadata) wins; the old
    // subscription row is only a fallback when metadata doesn't carry one.
    if (!metadata.billing_cycle && existingSub?.billing_cycle) {
        billingCycle = existingSub.billing_cycle;
    }

    // ── Step 4: Calculate subscription period (with promo bonus if eligible) ──
    const startDate = new Date();
    const endDate = new Date(startDate);
    let bonusMonths = 0;
    let activePromoId: string | null = null;

    if (billingCycle === 'yearly') {
        const { data: promo } = await supabase
            .from('promotions')
            .select('id, bonus_months, eligible_plan_slugs, eligible_billing_cycles, starts_at, ends_at')
            .eq('is_active', true)
            .eq('type', 'bonus_year')
            .maybeSingle();

        const inWindow = !!promo &&
            (!promo.starts_at || new Date(promo.starts_at) <= startDate) &&
            (!promo.ends_at || new Date(promo.ends_at) > startDate) &&
            Array.isArray(promo.eligible_plan_slugs) && promo.eligible_plan_slugs.includes(plan.slug) &&
            Array.isArray(promo.eligible_billing_cycles) && promo.eligible_billing_cycles.includes(billingCycle);

        if (inWindow && promo) {
            bonusMonths = promo.bonus_months;
            activePromoId = promo.id;
        }
    }

    const baseMonths = billingCycle === 'yearly' ? 12 : 1;
    endDate.setMonth(endDate.getMonth() + baseMonths + bonusMonths);

    // ── Step 5: Upsert subscription keyed by USER_ID (per-user plan model) ──
    // shop_id is retained for analytics linkage. period_anchor_at + tokens_used_in_period
    // start a fresh 30-day rolling window every activation.
    // subscriptions has only a PARTIAL unique index (user_id, open states), so
    // .upsert(onConflict) always errors — upsertUserSubscription does the
    // manual select-then-write instead.
    const { data: upsertedSub, error: subError } = await upsertUserSubscription(supabase, {
        user_id: userId,
        shop_id: resolvedShopId,
        plan_id: plan.id,
        status: 'active',
        billing_cycle: billingCycle,
        current_period_start: startDate.toISOString(),
        current_period_end: endDate.toISOString(),
        period_anchor_at: startDate.toISOString(),
        tokens_used_in_period: 0,
    });

    if (subError || !upsertedSub) {
        logger.error('Failed to activate subscription:', { error: subError?.message });
        return { ok: false, reason: 'subscription_upsert_failed' };
    }

    // ── Step 5.5: Log promo redemption (idempotent via UNIQUE constraint) ──
    if (activePromoId) {
        const { error: redemptionError } = await supabase
            .from('promotion_redemptions')
            .insert({
                promotion_id: activePromoId,
                shop_id: resolvedShopId,
                subscription_id: upsertedSub?.id ?? null,
                payment_id: payment.id,
                plan_slug: plan.slug,
                billing_cycle: billingCycle,
                bonus_months_granted: bonusMonths,
            });

        if (redemptionError && !redemptionError.message?.includes('duplicate')) {
            logger.warn('Failed to log promo redemption (non-fatal)', {
                error: redemptionError.message,
                promotion_id: activePromoId,
                shop_id: resolvedShopId,
            });
        } else if (!redemptionError) {
            logger.success('Promo redeemed: yearly bonus applied', {
                shop_id: resolvedShopId,
                plan: plan.slug,
                bonus_months: bonusMonths,
            });
        }
    }

    // ── Step 6: Update SHOPS table (plan_id + subscription_plan + subscription_status) ──
    // This is the critical write that flips the user out of trial. If it
    // silently fails, the user pays but their dashboard keeps showing 'trial'.
    // Retry once before giving up; on permanent failure return ok:false so the
    // outer webhook handler returns 5xx and QPay retries the callback.
    const shopUpdatePayload = {
        plan_id: plan.id,
        subscription_plan: plan.slug,
        subscription_status: 'active',
        setup_completed: true,
    };

    let shopUpdateOk = false;
    let lastShopUpdateError: string | undefined;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const { data: rows, error: shopUpdateError } = await supabase
            .from('shops')
            .update(shopUpdatePayload)
            .eq('id', resolvedShopId)
            .select('id');

        if (!shopUpdateError && rows && rows.length > 0) {
            shopUpdateOk = true;
            break;
        }

        lastShopUpdateError = shopUpdateError?.message ?? `rows_affected=${rows?.length ?? 0}`;
        logger.warn('Shop update attempt failed, will retry', {
            attempt,
            shop_id: resolvedShopId,
            error: lastShopUpdateError,
        });

        if (attempt === 1) {
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
    }

    if (!shopUpdateOk) {
        logger.error('Failed to update shop plan after retry:', {
            shop_id: resolvedShopId,
            error: lastShopUpdateError,
        });
        return { ok: false, reason: 'shop_update_failed' };
    }

    // ── Step 6.5: Mirror plan to user_profiles + every shop the user owns ──
    // Plan is per-user; the user_profiles snapshot is what /api/features reads.
    // The per-shop columns are also written so legacy code paths keep agreeing
    // with the live plan until they're deprecated.
    const userPlanPayload = {
        plan_id: plan.id,
        subscription_plan: plan.slug,
        subscription_status: 'active',
        updated_at: new Date().toISOString(),
    };

    const { error: profileUpdateError } = await supabase
        .from('user_profiles')
        .update(userPlanPayload)
        .eq('id', userId);

    if (profileUpdateError) {
        logger.warn('user_profiles plan mirror failed (non-fatal)', {
            user_id: userId,
            error: profileUpdateError.message,
        });
    }

    const { error: allShopsUpdateError } = await supabase
        .from('shops')
        .update({
            plan_id: plan.id,
            subscription_plan: plan.slug,
            subscription_status: 'active',
        })
        .eq('user_id', userId);

    if (allShopsUpdateError) {
        logger.warn('Mirroring plan to all user shops failed (non-fatal)', {
            user_id: userId,
            error: allShopsUpdateError.message,
        });
    }

    // ── Step 7: Also mark any related invoice as paid ──
    const invoiceId = metadata.invoice_id as string;
    if (invoiceId) {
        await supabase
            .from('invoices')
            .update({
                status: 'paid',
                paid_at: new Date().toISOString(),
            })
            .eq('id', invoiceId);
    }

    logger.success('Subscription activated via QPay:', {
        shop_id: resolvedShopId,
        plan: plan.slug,
        plan_name: plan.name,
        valid_until: endDate.toISOString(),
    });

    return { ok: true, userId, planSlug: plan.slug, planName: plan.name, validUntil: endDate };
}

/** Push: багц идэвхжсэнийг хэрэглэгчийн бүх дэлгүүрт мэдэгдэнэ */
async function notifySubscriptionActivated(
    supabase: Db,
    activation: Extract<ActivationResult, { ok: true }>,
): Promise<void> {
    try {
        const { data: ownerShops } = await supabase
            .from('shops')
            .select('id')
            .eq('user_id', activation.userId);
        const endLocaleDate = activation.validUntil.toLocaleDateString('mn-MN');
        await Promise.all(
            (ownerShops || []).map(async (s: { id: string }) => {
                try {
                    const enabled = await isNotificationEnabled(s.id, 'subscription');
                    if (!enabled) return;
                    await sendPushNotification(s.id, {
                        title: '🎉 Захиалга идэвхжлээ',
                        body: `${activation.planName} планд амжилттай шилжлээ. ${endLocaleDate} хүртэл идэвхтэй.`,
                        url: '/dashboard/subscription',
                        tag: `subscription-activated-${activation.planSlug}-${s.id}`,
                    });
                } catch (innerErr) {
                    logger.warn('Subscription activated push failed for shop', {
                        shop_id: s.id,
                        error: innerErr instanceof Error ? innerErr.message : String(innerErr),
                    });
                }
            })
        );
    } catch (pushErr) {
        logger.warn('Subscription activated push notification failed (non-fatal)', {
            user_id: activation.userId,
            error: pushErr instanceof Error ? pushErr.message : String(pushErr),
        });
    }
}
