import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, supabaseAdmin } from '@/lib/auth/auth';
import { getAuthUserShopAccess, requirePermission, ForbiddenError } from '@/lib/auth/membership';
import { getPlanTypeFromSubscription } from '@/lib/ai/AIRouter';
import { checkShopLimit } from '@/lib/ai/config/plans';
import { logger } from '@/lib/utils/logger';
import { registerShopAsMerchant } from '@/lib/payment/qpay-merchant';
import { isBusinessType } from '@/lib/industry-packs/registry';
import { notifyChannelClaimed, withChannelContext, type ChannelPlatform } from '@/lib/shop/channelEvents';
import { verifyFacebookPageToken, verifyInstagramAccountToken } from '@/lib/facebook/verifyChannelToken';

// GET - Get user's shop
export async function GET() {
  try {
    const userId = await getAuthUser();

    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Идэвхтэй дэлгүүрийг бусад бүх маршруттай ижил дүрмээр (эзэн ЭСВЭЛ active гишүүн,
    // x-shop-id-г хүндэтгэнэ) тодорхойлно. Өмнө нь энд зөвхөн эзний дэлгүүрийг,
    // header-гүй үед ХАМГИЙН ШИНЭ дэлгүүрийг буцаадаг байсан тул гишүүнд shop=null
    // (цэс, dashboard онлайн дэлгүүрийн харагдацад унадаг), олон дэлгүүртэй эзэнд
    // тохиргоо хадгалдаг дэлгүүрээс өөр дэлгүүрийн business_type уншигддаг байв.
    const access = await getAuthUserShopAccess();
    if (!access) {
      return NextResponse.json({ shop: null });
    }

    const supabase = supabaseAdmin();
    const { data: shop, error } = await supabase
      .from('shops')
      .select('id, name, owner_name, phone, is_active, subscription_plan, setup_completed, created_at, facebook_page_id, facebook_page_name, instagram_business_account_id, instagram_username, description, bank_name, account_name, account_number, register_number, merchant_type, ai_emotion, ai_instructions, is_ai_active, custom_knowledge, policies, notify_on_order, notify_on_contact, notify_on_support, notify_on_cancel, qpay_status, business_type, business_setup_data, ai_agent_role, ai_agent_capabilities, ai_agent_config, ai_agent_name, ai_setup_completed_at, accepted_payment_methods, delivery_policy')
      .eq('id', access.shop.id)
      .maybeSingle();

    if (error) {
      throw error;
    }

    // Staff гишүүнд дансны мэдээлэл хэрэггүй.
    if (shop && access.role === 'staff') {
      const row = shop as Record<string, unknown>;
      for (const key of ['bank_name', 'account_name', 'account_number', 'register_number']) delete row[key];
    }

    return NextResponse.json({ shop });
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : (typeof error === 'object' ? JSON.stringify(error) : String(error));
    logger.error('Get shop error:', { error: errMsg });
    return NextResponse.json({ error: errMsg || 'Unknown error' }, { status: 500 });
  }
}

// POST - Create or update shop (upsert)
export async function POST(request: NextRequest) {
  try {
    const userId = await getAuthUser();

    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { name, owner_name, phone, forceCreate, business_type } = body;
    const sanitizedBusinessType = isBusinessType(business_type) ? business_type : undefined;

    if (!name) {
      return NextResponse.json({ error: 'Shop name required' }, { status: 400 });
    }

    const shopId = request.headers.get('x-shop-id');
    const supabase = supabaseAdmin();

    // Check if shop already exists
    if (!forceCreate) {
      let query = supabase.from('shops').select('id, name, owner_name, phone').eq('user_id', userId);
      if (shopId) {
        query = query.eq('id', shopId);
      } else {
        query = query.order('created_at', { ascending: false }).limit(1);
      }

      const { data: existingShop } = await query.maybeSingle();

      if (existingShop) {
        // Update existing shop instead of returning error
        const updatePayload: Record<string, unknown> = { name, owner_name, phone };
        if (sanitizedBusinessType) updatePayload.business_type = sanitizedBusinessType;

        const { data: updatedShop, error } = await supabase
          .from('shops')
          .update(updatePayload)
          .eq('id', existingShop.id)
          .select()
          .single();

        if (error) throw error;
        return NextResponse.json({ shop: updatedShop });
      }
    }

    // Check shop creation limit
    // Get count of all shops for this user
    const { count, error: countError } = await supabase
      .from('shops')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);

    if (countError) throw countError;

    // Get plan type from existing shops
    const { data: userShops } = await supabase
      .from('shops')
      .select('subscription_plan, subscription_status')
      .eq('user_id', userId);

    // Determine effective plan - find highest tier plan among existing shops
    let effectivePlan: ReturnType<typeof getPlanTypeFromSubscription> = 'starter';

    if (userShops && userShops.length > 0) {
      // Map all plans
      const plans = userShops.map(s => getPlanTypeFromSubscription({
        plan: s.subscription_plan,
        status: s.subscription_status,
      }));

      // Pick best plan
      if (plans.includes('enterprise')) effectivePlan = 'enterprise';
      else if (plans.includes('pro')) effectivePlan = 'pro';
      else effectivePlan = 'starter';
    }

    const limitCheck = checkShopLimit(effectivePlan, count || 0);

    // Allow creation if limit not reached
    if (!limitCheck.allowed) {
      return NextResponse.json({
        error: `Shop limit reached. Your ${effectivePlan} plan allows ${limitCheck.limit} shops. Please upgrade your existing shop to create more.`
      }, { status: 403 });
    }

    // Per-user plan model: a new shop adopts the user's existing plan + status.
    // First-time users land on 'unpaid' until they explicitly start a trial
    // or pay for a plan from the setup wizard's plan-selection step.
    const { data: profile } = await supabase
      .from('user_profiles')
      .select('plan_id, subscription_plan, subscription_status, trial_ends_at')
      .eq('id', userId)
      .maybeSingle();

    const userHasPlan =
      !!profile?.subscription_status &&
      !['unpaid', 'expired_trial'].includes(profile.subscription_status);

    const newShopRow: Record<string, unknown> = {
      name,
      owner_name,
      phone,
      user_id: userId,
      is_active: true,
      setup_completed: false,
      ...(sanitizedBusinessType ? { business_type: sanitizedBusinessType } : {}),
    };

    if (userHasPlan) {
      newShopRow.plan_id = profile?.plan_id ?? null;
      newShopRow.subscription_plan = profile?.subscription_plan ?? 'starter';
      // user_profiles uses 'trialing'; shops uses the legacy 'trial' enum
      // so the daily trial-expiry cron can find the row.
      newShopRow.subscription_status =
        profile?.subscription_status === 'trialing' ? 'trial' : (profile?.subscription_status ?? 'unpaid');
      newShopRow.trial_ends_at = profile?.trial_ends_at ?? null;
    } else {
      newShopRow.subscription_plan = null;
      newShopRow.subscription_status = 'unpaid';
      newShopRow.trial_ends_at = null;
    }

    const { data: shop, error } = await supabase
      .from('shops')
      .insert(newShopRow)
      .select()
      .single();

    if (error) throw error;

    return NextResponse.json({ shop });
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : (typeof error === 'object' ? JSON.stringify(error) : String(error));
    logger.error('Create shop error:', { error: errMsg });
    return NextResponse.json({ error: errMsg || 'Unknown error' }, { status: 500 });
  }
}

const CHANNEL_TOKEN_ERRORS = {
  facebook: {
    missing_token: 'Facebook page холбохын тулд page access token шаардлагатай.',
    graph_error: 'Facebook page-ийн token хүчингүй байна. Page-ээ дахин холбоно уу.',
    id_mismatch: 'Token нь сонгосон Facebook page-д хамаарахгүй байна.',
  },
  instagram: {
    missing_token: 'Instagram холбохын тулд page access token шаардлагатай.',
    graph_error: 'Instagram-ийн token хүчингүй байна. Instagram-аа дахин холбоно уу.',
    id_mismatch: 'Token нь сонгосон Instagram бүртгэлд хамаарахгүй байна.',
  },
} as const;

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * `update` дахь facebook_page_id / instagram_business_account_id-г token-оор нь
 * Graph API дээр шалгана. Зөвшөөрөгдвөл `update`-ийг шууд засна ('' → null,
 * Graph-ын IG username), татгалзвал 400 хариу буцаана.
 */
async function verifyClientChannelFields(
  update: Record<string, unknown>,
  shopId: string
): Promise<NextResponse | null> {
  const reject = (platform: ChannelPlatform, reason: 'missing_token' | 'graph_error' | 'id_mismatch') =>
    NextResponse.json({ error: CHANNEL_TOKEN_ERRORS[platform][reason] }, { status: 400 });

  if (update.facebook_page_id !== undefined) {
    const pageId = nonEmptyString(update.facebook_page_id);
    if (update.facebook_page_id === null || (typeof update.facebook_page_id === 'string' && !pageId)) {
      update.facebook_page_id = null;
    } else if (!pageId) {
      return NextResponse.json({ error: 'facebook_page_id буруу байна.' }, { status: 400 });
    } else {
      const token = nonEmptyString(update.facebook_page_access_token);
      if (!token) return reject('facebook', 'missing_token');

      const check = await verifyFacebookPageToken(pageId, token);
      if (!check.ok) {
        logger.warn('Rejected Facebook page claim: token verification failed', {
          shopId, pageId, reason: check.reason, detail: check.detail,
        });
        return reject('facebook', check.reason);
      }
      update.facebook_page_id = pageId;
      update.facebook_page_access_token = token;
    }
  }

  if (update.instagram_business_account_id !== undefined) {
    const igId = nonEmptyString(update.instagram_business_account_id);
    if (update.instagram_business_account_id === null || (typeof update.instagram_business_account_id === 'string' && !igId)) {
      update.instagram_business_account_id = null;
    } else if (!igId) {
      return NextResponse.json({ error: 'instagram_business_account_id буруу байна.' }, { status: 400 });
    } else {
      const token = nonEmptyString(update.instagram_access_token);
      if (!token) return reject('instagram', 'missing_token');

      const check = await verifyInstagramAccountToken(igId, token);
      if (!check.ok) {
        logger.warn('Rejected Instagram claim: token verification failed', {
          shopId, igAccountId: igId, reason: check.reason, detail: check.detail,
        });
        return reject('instagram', check.reason);
      }
      update.instagram_business_account_id = igId;
      update.instagram_access_token = token;
      if (check.username) update.instagram_username = check.username;
    }
  }

  return null;
}

// PATCH - Update shop
export async function PATCH(request: NextRequest) {
  try {
    // RBAC: дэлгүүрийн тохиргоо засах эрх (owner / admin). Staff хориглоно.
    const { shop: accessShop, userId: actorUserId } = await requirePermission('settings:write');

    const body = await request.json();
    const supabase = supabaseAdmin();

    // Get the resolved shop (include QPay status + register_number for auto-registration)
    const { data: shop } = await supabase
      .from('shops')
      .select('id, name, phone, register_number, qpay_merchant_id, qpay_status, user_id')
      .eq('id', accessShop.id)
      .maybeSingle();

    if (!shop) {
      return NextResponse.json({ error: 'Shop not found' }, { status: 404 });
    }

    // Whitelist allowed fields to prevent mass assignment (SEC-5)
    const ALLOWED_FIELDS = [
      'name', 'owner_name', 'phone', 'description', 'address', 'business_hours',
      'ai_instructions', 'ai_emotion', 'is_ai_active',
      'custom_knowledge', 'policies',
      // AI info-sharing toggles (#5b/#5c)
      'ai_share_phone', 'ai_share_address', 'ai_share_hours',
      'ai_share_policies', 'ai_share_description',
      'bank_name', 'account_name', 'account_number', 'register_number', 'merchant_type',
      'notify_on_order', 'notify_on_contact', 'notify_on_support', 'notify_on_cancel', 'notify_on_complaints',
      'notify_on_payment_received', 'notify_on_payment_failed', 'notify_on_refund',
      'notify_on_new_customer', 'notify_on_subscription', 'notify_on_automation',
      'notify_on_plan_limit', 'notify_on_low_stock', 'notify_on_import',
      'facebook_page_id', 'facebook_page_name', 'facebook_page_username',
      'facebook_page_access_token',
      'instagram_business_account_id', 'instagram_access_token', 'instagram_username',
      // Business taxonomy (setup wizard)
      'business_type', 'business_setup_data',
      // AI agent role / capabilities (multi-agent support)
      'ai_agent_role', 'ai_agent_capabilities', 'ai_agent_config',
      'ai_agent_name', 'ai_setup_completed_at',
      // Accepted payment methods toggle (shop-level)
      'accepted_payment_methods',
      // Delivery policy (shop-level): free threshold, UB / province fees
      'delivery_policy',
    ] as const;

    const ALLOWED_AGENT_ROLES = [
      'sales', 'booking', 'information', 'support', 'lead_capture', 'hybrid',
    ];
    const ALLOWED_AGENT_CAPABILITIES = [
      'sales', 'booking', 'information', 'support', 'lead_capture',
    ];

    const sanitizedUpdate: Record<string, unknown> = {};
    for (const key of ALLOWED_FIELDS) {
      if (body[key] !== undefined) {
        sanitizedUpdate[key] = body[key];
      }
    }

    // business_type must be a registered Industry Pack id (the DB only checks the format)
    if (sanitizedUpdate.business_type !== undefined && sanitizedUpdate.business_type !== null) {
      if (!isBusinessType(sanitizedUpdate.business_type)) {
        return NextResponse.json({ error: 'Invalid business_type' }, { status: 400 });
      }
    }
    // business_setup_data must be a plain object (JSONB)
    if (sanitizedUpdate.business_setup_data !== undefined) {
      const v = sanitizedUpdate.business_setup_data;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return NextResponse.json({ error: 'business_setup_data must be an object' }, { status: 400 });
      }
    }
    // ai_agent_role
    if (sanitizedUpdate.ai_agent_role !== undefined && sanitizedUpdate.ai_agent_role !== null) {
      if (!ALLOWED_AGENT_ROLES.includes(String(sanitizedUpdate.ai_agent_role))) {
        return NextResponse.json({ error: 'Invalid ai_agent_role' }, { status: 400 });
      }
    }
    // ai_agent_capabilities — array of capability strings
    if (sanitizedUpdate.ai_agent_capabilities !== undefined) {
      const caps = sanitizedUpdate.ai_agent_capabilities;
      if (!Array.isArray(caps) || caps.some((c) => !ALLOWED_AGENT_CAPABILITIES.includes(String(c)))) {
        return NextResponse.json({ error: 'Invalid ai_agent_capabilities' }, { status: 400 });
      }
    }
    // ai_agent_config — must be a plain object
    if (sanitizedUpdate.ai_agent_config !== undefined) {
      const v = sanitizedUpdate.ai_agent_config;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return NextResponse.json({ error: 'ai_agent_config must be an object' }, { status: 400 });
      }
    }
    // ai_agent_name — string or null
    if (sanitizedUpdate.ai_agent_name !== undefined && sanitizedUpdate.ai_agent_name !== null) {
      if (typeof sanitizedUpdate.ai_agent_name !== 'string' || sanitizedUpdate.ai_agent_name.length > 100) {
        return NextResponse.json({ error: 'ai_agent_name must be a string up to 100 chars' }, { status: 400 });
      }
    }
    // accepted_payment_methods — must be a plain object with boolean values
    // for known method keys. At least one method must remain enabled.
    if (sanitizedUpdate.accepted_payment_methods !== undefined) {
      const v = sanitizedUpdate.accepted_payment_methods;
      const ALLOWED_METHODS = ['cod', 'qpay', 'bank_transfer'];
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return NextResponse.json({ error: 'accepted_payment_methods must be an object' }, { status: 400 });
      }
      const obj = v as Record<string, unknown>;
      for (const key of Object.keys(obj)) {
        if (!ALLOWED_METHODS.includes(key)) {
          return NextResponse.json({ error: `Unknown payment method: ${key}` }, { status: 400 });
        }
        if (typeof obj[key] !== 'boolean') {
          return NextResponse.json({ error: `Payment method ${key} must be boolean` }, { status: 400 });
        }
      }
      const anyEnabled = ALLOWED_METHODS.some((m) => obj[m] === true);
      if (!anyEnabled) {
        return NextResponse.json({ error: 'Хамгийн багадаа нэг төлбөрийн хэлбэр идэвхтэй байх ёстой' }, { status: 400 });
      }
    }
    // delivery_policy — must be a plain object with the expected numeric /
    // string fields. Negative fees / thresholds are nonsensical.
    if (sanitizedUpdate.delivery_policy !== undefined) {
      const v = sanitizedUpdate.delivery_policy;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return NextResponse.json({ error: 'delivery_policy must be an object' }, { status: 400 });
      }
      const obj = v as Record<string, unknown>;
      const numericKeys = ['free_delivery_threshold', 'ub_delivery_fee', 'province_delivery_fee'];
      for (const key of numericKeys) {
        if (obj[key] !== undefined && obj[key] !== null) {
          const n = Number(obj[key]);
          if (!Number.isFinite(n) || n < 0) {
            return NextResponse.json({ error: `delivery_policy.${key} must be a non-negative number or null` }, { status: 400 });
          }
          obj[key] = n;
        }
      }
      for (const noteKey of ['province_delivery_note', 'delivery_schedule_note']) {
        if (obj[noteKey] !== undefined && obj[noteKey] !== null) {
          if (typeof obj[noteKey] !== 'string' || (obj[noteKey] as string).length > 500) {
            return NextResponse.json({ error: `delivery_policy.${noteKey} must be a string up to 500 chars` }, { status: 400 });
          }
        }
      }
    }

    if (Object.keys(sanitizedUpdate).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 });
    }

    // ── Page / IG холболтыг Graph API-аар баталгаажуулах ──
    // Клиентээс ирсэн page/IG ID-д итгэж болохгүй: доорх global release нь тэр
    // page-ийг бусад дэлгүүрээс салгадаг тул өөр дэлгүүрийн page ID + хог token
    // илгээгээд page-ийг нь булааж, webhook-ийг өөр рүүгээ чиглүүлж болно.
    // Тиймээс ID-г зөвхөн тухайн page-ийн жинхэнэ token-той хамт хадгална,
    // нэр/username-ийг Graph-аас авна. Салгах (null / '') нь token шаардахгүй.
    const channelError = await verifyClientChannelFields(sanitizedUpdate, shop.id);
    if (channelError) return channelError;

    // Clear unique fields from ANY shop that already holds this FB page / IG account.
    // A Facebook page or Instagram account can only be connected to one shop at a time
    // across all users, so we must release it globally before claiming it here.
    // Released shops are logged by the DB trigger (shop_channel_events) and, when
    // they belong to another user, their owner + Syncly admins are alerted.
    const releases: Array<{
      platform: ChannelPlatform;
      accountId: string;
      idColumn: 'facebook_page_id' | 'instagram_business_account_id';
      nameColumn: 'facebook_page_name' | 'instagram_username';
      clear: Record<string, null>;
    }> = [];
    if (sanitizedUpdate.facebook_page_id) {
      releases.push({
        platform: 'facebook',
        accountId: sanitizedUpdate.facebook_page_id as string,
        idColumn: 'facebook_page_id',
        nameColumn: 'facebook_page_name',
        clear: { facebook_page_id: null, facebook_page_name: null, facebook_page_access_token: null },
      });
    }
    if (sanitizedUpdate.instagram_business_account_id) {
      releases.push({
        platform: 'instagram',
        accountId: sanitizedUpdate.instagram_business_account_id as string,
        idColumn: 'instagram_business_account_id',
        nameColumn: 'instagram_username',
        clear: { instagram_business_account_id: null, instagram_access_token: null, instagram_username: null },
      });
    }

    for (const release of releases) {
      const { data: holders } = await supabase
        .from('shops')
        .select(`id, name, user_id, ${release.nameColumn}`)
        .eq(release.idColumn, release.accountId)
        .neq('id', shop.id);
      const victims = (holders ?? []) as unknown as Array<Record<string, string | null> & { id: string }>;
      if (victims.length === 0) continue;

      const { error: releaseError } = await withChannelContext(
        { source: 'claimed_by_other_shop', actor_user_id: actorUserId, related_shop_id: shop.id },
        (extra) => supabase.from('shops').update({ ...release.clear, ...extra }).in('id', victims.map((v) => v.id))
      );
      if (releaseError) {
        logger.error('Failed to release channel from other shops', { error: releaseError.message, platform: release.platform });
        continue;
      }

      for (const victim of victims) {
        await notifyChannelClaimed({
          victim: { id: victim.id, name: victim.name, user_id: victim.user_id, accountName: victim[release.nameColumn] ?? null },
          claimingShop: { id: shop.id, user_id: shop.user_id },
          platform: release.platform,
          accountId: release.accountId,
        });
      }
    }

    const touchesChannel =
      sanitizedUpdate.facebook_page_id !== undefined || sanitizedUpdate.instagram_business_account_id !== undefined;

    // Update shop with sanitized data
    const { data: updatedShop, error } = await withChannelContext(
      touchesChannel ? { source: 'settings_update', actor_user_id: actorUserId } : null,
      (extra) => supabase
        .from('shops')
        .update({ ...sanitizedUpdate, ...extra })
        .eq('id', shop.id)
        .select()
        .single()
    );

    if (error) {
      const dbErrMsg = typeof error === 'object' && error !== null && 'message' in error ? (error as { message: string }).message : JSON.stringify(error);
      logger.error('Update shop DB error:', { error: dbErrMsg, code: (error as { code?: string }).code, details: (error as { details?: string }).details });
      return NextResponse.json({ error: dbErrMsg || 'DB update failed' }, { status: 500 });
    }

    // ── Auto QPay Merchant Registration ──
    // When bank info is saved and shop has no QPay merchant yet, auto-register
    const bankInfoSaved = sanitizedUpdate.account_number && sanitizedUpdate.account_name && sanitizedUpdate.bank_name;
    const needsQPaySetup = !shop.qpay_merchant_id || shop.qpay_status !== 'active';

    if (bankInfoSaved && needsQPaySetup) {
      // Map bank_name to QPay bank code
      const bankCodeMap: Record<string, string> = {
        'хаан банк': '050000', 'khan bank': '050000',
        'голомт банк': '150000', 'golomt': '150000', 'golomt bank': '150000',
        'худалдаа хөгжлийн банк': '040000', 'tdb': '040000', 'хxб': '040000',
        'хас банк': '320000', 'xac bank': '320000',
        'капитрон банк': '300000', 'capitron': '300000',
        'төрийн банк': '340000', 'state bank': '340000',
        'богд банк': '380000', 'bogd bank': '380000',
        'м банк': '390000', 'm bank': '390000',
        'капитал банк': '020000', 'capital bank': '020000',
      };

      const bankName = (sanitizedUpdate.bank_name as string).toLowerCase().trim();
      const bankCode = bankCodeMap[bankName] || Object.entries(bankCodeMap).find(([key]) => bankName.includes(key))?.[1];

      if (bankCode) {
        try {
          logger.info('Auto-registering QPay merchant for shop:', { shopId: shop.id });

          // register_number is required by QPay (uniqueness key). Accept it from
          // this update, the raw body, or fall back to what's already saved on
          // the shop. Skip auto-register if none of those produce a value.
          const registerNumber =
            (sanitizedUpdate.register_number as string) ||
            (body.register_number as string) ||
            (shop as { register_number?: string | null }).register_number ||
            undefined;

          if (!registerNumber) {
            logger.warn('Auto QPay registration skipped: register_number missing', { shopId: shop.id });
            return NextResponse.json({
              shop: updatedShop,
              qpay_setup: {
                success: false,
                message: 'Регистрийн дугаар заавал шаардлагатай. Settings-ээс оруулна уу.',
              },
            });
          }

          // Local reuse: QPay scopes merchants by register_number, not by shop.
          // If this user already has another shop with a merchant_id for the
          // same register_number, copy it locally and skip the QPay round-trip.
          const { data: existingShopWithMerchant } = await supabase
            .from('shops')
            .select('qpay_merchant_id')
            .eq('user_id', shop.user_id)
            .eq('register_number', registerNumber)
            .not('qpay_merchant_id', 'is', null)
            .neq('id', shop.id)
            .limit(1)
            .maybeSingle();

          if (existingShopWithMerchant?.qpay_merchant_id) {
            await supabase
              .from('shops')
              .update({
                qpay_merchant_id: existingShopWithMerchant.qpay_merchant_id,
                qpay_bank_code: bankCode,
                qpay_account_number: sanitizedUpdate.account_number as string,
                qpay_account_name: sanitizedUpdate.account_name as string,
                qpay_status: 'active',
              })
              .eq('id', shop.id);

            logger.success('QPay merchant reused from sibling shop:', {
              shopId: shop.id,
              merchantId: existingShopWithMerchant.qpay_merchant_id,
            });

            return NextResponse.json({
              shop: updatedShop,
              qpay_setup: { success: true, merchant_id: existingShopWithMerchant.qpay_merchant_id, message: 'QPay merchant аль хэдийнэ бүртгэгдсэн байсан тул дахин ашиглалаа. ✅' },
            });
          }

          // Get user email from Supabase auth
          let userEmail = '';
          try {
            const { data: { user } } = await supabase.auth.admin.getUserById(shop.user_id);
            userEmail = user?.email || '';
          } catch { /* non-critical */ }

          const merchant = await registerShopAsMerchant({
            shopName: (updatedShop as { name?: string } | null)?.name || shop.name || 'Shop',
            merchantType: (sanitizedUpdate.merchant_type as 'company' | 'person') || (body.merchant_type as 'company' | 'person') || 'person',
            registerNumber,
            bankCode,
            accountNumber: sanitizedUpdate.account_number as string,
            accountName: sanitizedUpdate.account_name as string,
            phone: (updatedShop as { phone?: string } | null)?.phone || shop.phone || '',
            email: userEmail || `${shop.id.substring(0, 8)}@syncly.mn`,
          });

          // Save QPay merchant info
          await supabase
            .from('shops')
            .update({
              qpay_merchant_id: merchant.id,
              qpay_bank_code: bankCode,
              qpay_account_number: sanitizedUpdate.account_number as string,
              qpay_account_name: sanitizedUpdate.account_name as string,
              qpay_status: 'active',
            })
            .eq('id', shop.id);

          logger.success('QPay merchant auto-registered:', { shopId: shop.id, merchantId: merchant.id });

          return NextResponse.json({
            shop: updatedShop,
            qpay_setup: { success: true, merchant_id: merchant.id, message: 'QPay автоматаар идэвхжлээ! ✅' },
          });
        } catch (qpayErr) {
          // QPay failed but bank info saved — non-blocking
          logger.warn('Auto QPay registration failed (non-blocking):', { error: String(qpayErr) });

          // Surface known field-level errors so the user can fix their input
          // instead of seeing a generic "try again later". The most common
          // failure is a missing/malformed phone, so default to that.
          const errMsg = String(qpayErr);
          let userMessage = 'Утасны дугаараа хадгална уу.';
          if (errMsg.includes('email')) {
            userMessage = 'Email хаягаа шалгаж дахин хадгална уу.';
          } else if (errMsg.includes('register_number')) {
            userMessage = 'Регистрийн дугаараа шалгаж дахин хадгална уу.';
          } else if (errMsg.includes('account_number') || errMsg.includes('account_name')) {
            userMessage = 'Дансны дугаар эсвэл нэрээ шалгаж дахин хадгална уу.';
          }

          return NextResponse.json({
            shop: updatedShop,
            qpay_setup: { success: false, message: userMessage },
          });
        }
      } else {
        logger.warn('Unknown bank name for QPay auto-setup:', { bankName: sanitizedUpdate.bank_name });
      }
    }

    return NextResponse.json({ shop: updatedShop });
  } catch (error: unknown) {
    if (error instanceof ForbiddenError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const errMsg = error instanceof Error ? error.message : (typeof error === 'object' ? JSON.stringify(error) : String(error));
    logger.error('Update shop error:', { error: errMsg });
    return NextResponse.json({ error: errMsg || 'Unknown error' }, { status: 500 });
  }
}

// DELETE - Delete shop and all related data
export async function DELETE(request: NextRequest) {
  try {
    const userId = await getAuthUser();

    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const shopId = request.headers.get('x-shop-id');
    const supabase = supabaseAdmin();

    if (!shopId) {
      return NextResponse.json({ error: 'Shop ID required' }, { status: 400 });
    }

    // Verify ownership
    const { data: shop } = await supabase
      .from('shops')
      .select('id')
      .eq('id', shopId)
      .eq('user_id', userId)
      .maybeSingle();

    if (!shop) {
      return NextResponse.json({ error: 'Shop not found or unauthorized' }, { status: 404 });
    }

    // Delete related data that may not have CASCADE
    const tablesToClean = [
      'comment_automations',
      'ai_conversations',
      'ai_question_stats',
      'ai_analytics',
      'shop_faqs',
      'shop_quick_replies',
      'shop_slogans',
      'pending_messages',
      'customer_complaints',
      'feedback',
      'email_logs',
      'push_subscriptions',
      'carts',
      'payments',
      'usage_logs',
      'usage_summary',
      'invoices',
      'subscriptions',
    ];

    for (const table of tablesToClean) {
      await supabase.from(table).delete().eq('shop_id', shopId);
    }

    // NOTE: QPay merchant intentionally NOT removed.
    // Merchants are scoped by register_number on QPay's side (not by shop), so:
    //   - If the user creates a new shop with the same register_number, the
    //     PATCH/auto-register flow looks up and reuses the existing merchant.
    //   - Historical invoices/transactions on QPay are indexed by merchant_id;
    //     deleting it would orphan that history.
    // For full GDPR-style erasure, call removeMerchant() from an admin tool.

    // Delete the shop (CASCADE handles: products, product_variants, customers, orders, order_items, chat_history)
    const { error } = await supabase
      .from('shops')
      .delete()
      .eq('id', shopId);

    if (error) {
      logger.error('Delete shop DB error:', { error: error.message });
      throw error;
    }

    logger.info('Shop deleted successfully', { shopId, userId });
    return NextResponse.json({ success: true, message: 'Shop deleted successfully' });
  } catch (error: unknown) {
    logger.error('Delete shop error:', { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
