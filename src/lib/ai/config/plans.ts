/**
 * Syncly AI Plan Configuration - OpenAI (GPT-6 Luna)
 *
 * Billing: Credit-based (user-facing) / Token-based (backend accounting)
 *   1 credit = 1000 tokens (see TOKENS_PER_CREDIT)
 *
 * Strategy: All plans run on Anthropic Claude Haiku 5.5 (ANTHROPIC_MODEL env)
 * - Lite: GPT-6 Luna - ҮНЭГҮЙ - 1,000 credits (Freemium — хэрэглэгч татах)
 * - Starter: GPT-6 Luna - ₮149,000/сар - 8,500 credits
 * - Pro: GPT-6 Luna - ₮379,000/сар - 21,000 credits (better tool calling)
 * - Enterprise: GPT-6 Luna - Тохиролцоно - 100,000 credits
 *
 * Per-customer `customers.message_count` is analytics-only and NOT part of billing.
 */

/**
 * Conversion rate between user-facing credits and backend tokens.
 * Change with care — existing plan sizing assumes 1000.
 */
export const TOKENS_PER_CREDIT = 1000;

export function tokensToCredits(tokens: number): number {
    return Math.ceil(tokens / TOKENS_PER_CREDIT);
}

export function creditsToTokens(credits: number): number {
    return credits * TOKENS_PER_CREDIT;
}

export type PlanType = 'lite' | 'starter' | 'pro' | 'enterprise';
export type AIProvider = 'anthropic';
export type AIModel = 'claude-haiku-5-5';

// Tool names available for each plan
import type { ToolName } from '../tools/definitions';

/**
 * Plan AI Configuration
 */
export interface PlanAIConfig {
    provider: AIProvider;
    model: AIModel;
    maxTokens: number;
    tokensPerMonth: number;     // Backend accounting — user-facing value is credits (tokensPerMonth / TOKENS_PER_CREDIT)
    maxShops: number;
    maxProducts: number;
    price: {
        monthly: { mnt: number; usd: number };
        yearly: { mnt: number; usd: number };
    };
    features: {
        // AI Core
        toolCalling: boolean;
        vision: boolean;
        memory: boolean;
        salesIntelligence: boolean;

        // Modules
        cartSystem: 'none' | 'basic' | 'full';
        paymentIntegration: boolean;
        crmAnalytics: 'none' | 'basic' | 'advanced' | 'full';

        // Tools
        autoTagging: boolean;
        appointmentBooking: boolean;
        bulkMarketing: boolean;
        excelExport: boolean;
        customBranding: boolean;
        commentReply: boolean;
        prioritySupport: boolean;
        personalManager: boolean;
    };
    enabledTools: ToolName[];
}

/**
 * Plan configurations (matching landing page exactly)
 */
export const PLAN_CONFIGS: Record<PlanType, PlanAIConfig> = {
    lite: {
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        maxTokens: 300,
        tokensPerMonth: 1_000_000,    // ~1M tokens/month ≈ 1,000 credits (free tier)
        maxShops: 1,
        maxProducts: 20,
        price: {
            monthly: { mnt: 0, usd: 0 }, // Free (freemium tier)
            yearly: { mnt: 0, usd: 0 },
        },
        features: {
            // AI Core
            toolCalling: true,
            vision: false,
            memory: false,
            salesIntelligence: false,

            // Modules
            cartSystem: 'none',
            paymentIntegration: false,
            crmAnalytics: 'none',

            // Tools
            autoTagging: false,
            appointmentBooking: false,
            bulkMarketing: false,
            excelExport: false,
            customBranding: false,
            commentReply: false,
            prioritySupport: false,
            personalManager: false,
        },
        enabledTools: [
            'show_product_image',
            'collect_contact_info',
            // Non-transactional and cheap. Without these a lead agent (үл
            // хөдлөх / авто) cannot hand a prospect to a human or remember the
            // budget/location it just asked for — the paid differentiation for
            // this tier is the cart/checkout/order set, not these.
            'request_human_support',
            'remember_preference',
            'save_lead_requirements',
            'log_complaint',
        ],
    },

    starter: {
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        maxTokens: 500,
        tokensPerMonth: 8_500_000,    // ~8.5M tokens/month ≈ 8,500 credits
        maxShops: 1,
        maxProducts: 50,
        price: {
            monthly: { mnt: 179000, usd: 52 },
            yearly: { mnt: 1790000, usd: 526 },
        },
        features: {
            // AI Core
            toolCalling: true,
            vision: true,
            memory: false,
            salesIntelligence: false,

            // Modules
            cartSystem: 'basic',
            paymentIntegration: true,
            crmAnalytics: 'none',

            // Tools
            autoTagging: false,
            appointmentBooking: false,
            bulkMarketing: false,
            excelExport: false,
            customBranding: false,
            commentReply: false,
            prioritySupport: false,
            personalManager: false,
        },
        enabledTools: [
            'add_to_cart',
            'view_cart',
            'remove_from_cart',
            'checkout',
            'send_checkout_link',
            'create_order',
            'show_product_image',
            'collect_contact_info',
            'check_order_status',
            'request_human_support',
            'remember_preference',
            'save_lead_requirements',
            'log_complaint',
        ],
    },

    pro: {
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        maxTokens: 800,
        tokensPerMonth: 21_000_000,   // ~21M tokens/month ≈ 21,000 credits
        maxShops: 3,
        maxProducts: 300,
        price: {
            monthly: { mnt: 379000, usd: 112 },
            yearly: { mnt: 3379000, usd: 995 },
        },
        features: {
            // AI Core
            toolCalling: true,
            vision: true,
            memory: true,
            salesIntelligence: true,

            // Modules
            cartSystem: 'full',
            paymentIntegration: true,
            crmAnalytics: 'advanced',

            // Tools
            autoTagging: true,
            appointmentBooking: false,
            bulkMarketing: false,
            excelExport: true,
            customBranding: false,
            commentReply: true,
            prioritySupport: false,
            personalManager: false,
        },
        enabledTools: [
            'add_to_cart',
            'view_cart',
            'remove_from_cart',
            'checkout',
            'send_checkout_link',
            'create_order',
            'cancel_order',
            'show_product_image',
            'collect_contact_info',
            'request_human_support',
            'remember_preference',
            'save_lead_requirements',
            'check_order_status',
            'log_complaint',
            'suggest_related_products',
        ],
    },

    enterprise: {
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        maxTokens: 1500,
        tokensPerMonth: 100_000_000,  // ~100M tokens (effectively unlimited) ≈ 100,000 credits
        maxShops: 1000,           // Effectively unlimited
        maxProducts: 100000,      // Effectively unlimited
        price: {
            monthly: { mnt: 0, usd: 0 }, // Custom pricing
            yearly: { mnt: 0, usd: 0 },
        },
        features: {
            // AI Core
            toolCalling: true,
            vision: true,
            memory: true,
            salesIntelligence: true,

            // Modules
            cartSystem: 'full',
            paymentIntegration: true,
            crmAnalytics: 'full',

            // Tools
            autoTagging: true,
            appointmentBooking: true,
            bulkMarketing: true,
            excelExport: true,
            customBranding: true,
            commentReply: true,
            prioritySupport: true,
            personalManager: true,
        },
        enabledTools: [
            'add_to_cart',
            'view_cart',
            'remove_from_cart',
            'checkout',
            'send_checkout_link',
            'create_order',
            'cancel_order',
            'show_product_image',
            'collect_contact_info',
            'request_human_support',
            'remember_preference',
            'save_lead_requirements',
            'check_payment_status',
            'check_order_status',
            'check_delivery_status',
            'log_complaint',
            'suggest_related_products',
            'update_order',
            'book_appointment',
            'list_appointments',
            'cancel_appointment',
        ],
    },
};

/**
 * Get plan config by plan type
 */
export function getPlanConfig(plan: PlanType): PlanAIConfig {
    return PLAN_CONFIGS[plan] || PLAN_CONFIGS.starter;
}

/**
 * Get plan type from subscription status
 */
export function getPlanTypeFromSubscription(subscription?: {
    plan?: string;
    status?: string;
}): PlanType {
    if (!subscription) {
        return 'lite'; // Default to lite (cheapest plan)
    }

    // Statuses that entitle a shop to its ACTUAL plan tier. Authorization
    // (whether the AI runs at all) is enforced separately in AIRouter — here we
    // only resolve WHICH tier's limits/features/tools apply. A paying Pro shop
    // that is still inside its trial window ('trial'/'trialing') or temporarily
    // 'past_due'/'pending' must keep its Pro tier, NOT collapse to lite.
    // Unknown / unpaid / expired / inactive statuses fall through to lite.
    const status = subscription.status?.toLowerCase();
    const entitledStatuses = ['active', 'trial', 'trialing', 'past_due', 'pending'];
    if (!status || !entitledStatuses.includes(status)) {
        return 'lite';
    }

    const planName = subscription.plan?.toLowerCase();

    if (planName === 'enterprise') {
        return 'enterprise';
    }
    if (planName === 'pro' || planName === 'professional') {
        return 'pro';
    }
    if (planName === 'starter') {
        return 'starter';
    }
    if (planName === 'lite' || planName === 'basic' || planName === 'chatbot') {
        return 'lite';
    }

    return 'lite'; // Default to lite
}

/**
 * Canonicalize a raw plan slug to the lowercase value stored in `plans.slug`
 * after the 20260620140000 normalization (lite | starter | pro | enterprise).
 *
 * Two historical drifts are folded out here so any `.eq('slug', …)` lookup hits
 * the row regardless of where the value came from (invoice text, a cached
 * frontend slug, a legacy denormalized snapshot):
 *   - casing drift   — 'Starter' → 'starter'
 *   - naming drift    — 'professional' → 'pro' (the code's canonical PlanType)
 *
 * Pass-through for null/empty so callers can keep their own truthiness guards.
 */
export function normalizePlanSlug(slug: string | null | undefined): string | null {
    if (!slug) return null;
    const s = slug.trim().toLowerCase();
    return s === 'professional' ? 'pro' : s;
}

/**
 * Check if a tool is enabled for a plan.
 *
 * If the caller has loaded a per-plan override (from the `plans.enabled_tools`
 * DB column, edited in /admin/plans), pass it as `override`. When non-null
 * the override fully replaces the hardcoded list. When null/undefined we fall
 * back to PLAN_CONFIGS.
 */
export function isToolEnabledForPlan(
    toolName: ToolName,
    plan: PlanType,
    override?: ToolName[] | null
): boolean {
    return resolveEnabledTools(plan, override).includes(toolName);
}

/**
 * Get the effective enabled-tools list for a plan, applying an optional DB
 * override (see `plans.enabled_tools`).
 */
export function getEnabledToolsForPlan(
    plan: PlanType,
    override?: ToolName[] | null
): ToolName[] {
    return resolveEnabledTools(plan, override);
}

function resolveEnabledTools(plan: PlanType, override?: ToolName[] | null): ToolName[] {
    if (override && override.length > 0) {
        return override;
    }
    return getPlanConfig(plan).enabledTools;
}

/**
 * Credits available per month for a plan (user-facing billing unit).
 */
export function getCreditsPerMonth(plan: PlanType): number {
    return Math.floor(getPlanConfig(plan).tokensPerMonth / TOKENS_PER_CREDIT);
}

/**
 * Check token limit (backend accounting — exact cost).
 */
export function checkTokenLimit(
    plan: PlanType,
    currentTokens: number,
    limitOverride?: number | null
): { allowed: boolean; remaining: number; limit: number; usagePercent: number } {
    const config = getPlanConfig(plan);
    // Prefer the DB-authoritative per-plan limit (from `plans.limits.
    // tokens_per_month`, threaded via the billing snapshot) when provided, so
    // enforcement always matches what the dashboard shows. Fall back to the
    // hardcoded plan config when no valid override is supplied.
    const limit =
        typeof limitOverride === 'number' && limitOverride > 0
            ? limitOverride
            : config.tokensPerMonth;
    const remaining = Math.max(0, limit - currentTokens);
    const usagePercent = limit > 0 ? Math.min(100, Math.round((currentTokens / limit) * 100)) : 0;

    return {
        allowed: currentTokens < limit,
        remaining,
        limit,
        usagePercent,
    };
}

/**
 * Check credit limit (user-facing billing unit).
 * Wraps checkTokenLimit — tokens are the authoritative backend value.
 */
export function checkCreditLimit(
    plan: PlanType,
    currentTokens: number
): { allowed: boolean; remaining: number; limit: number; used: number; usagePercent: number } {
    const tokenCheck = checkTokenLimit(plan, currentTokens);
    return {
        allowed: tokenCheck.allowed,
        used: tokensToCredits(currentTokens),
        remaining: Math.floor(tokenCheck.remaining / TOKENS_PER_CREDIT),
        limit: getCreditsPerMonth(plan),
        usagePercent: tokenCheck.usagePercent,
    };
}

/**
 * Check shop limit
 */
export function checkShopLimit(
    plan: PlanType,
    currentCount: number
): { allowed: boolean; remaining: number; limit: number } {
    const config = getPlanConfig(plan);
    const limit = config.maxShops;
    const remaining = Math.max(0, limit - currentCount);

    return {
        allowed: currentCount < limit,
        remaining,
        limit,
    };
}

/**
 * Model display names for UI
 */
export const MODEL_DISPLAY_NAMES: Record<AIModel, string> = {
    'claude-haiku-5-5': 'Claude Haiku 5.5',
};

/**
 * Plan display names for UI
 */
export const PLAN_DISPLAY_NAMES: Record<PlanType, string> = {
    lite: 'Lite',
    starter: 'Starter',
    pro: 'Pro',
    enterprise: 'Enterprise',
};
