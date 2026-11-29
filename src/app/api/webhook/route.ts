import { NextRequest, NextResponse } from 'next/server';
import { verifyWebhook, sendTextMessage, sendSenderAction, sendActionsAsButtons } from '@/lib/facebook/messenger';
import { detectIntent } from '@/lib/ai/intent-detector';
import { recordInquiry } from '@/lib/leads/inquiryLog';
import { beginFlowTurn, handleFlowClick, type FlowTurnContext } from '@/lib/flows/runtime';
import { decodeFlowPayload } from '@/lib/flows/types';
import { syncLeadToHub } from '@/lib/integrations/vertmonHub';
import { shouldReplyToComment } from '@/lib/ai/comment-detector';
import { logger } from '@/lib/utils/logger';
import { routeToAI, analyzeProductImageWithPlan, getPlanTypeFromSubscription } from '@/lib/ai/AIRouter';
import type { PlanType } from '@/lib/ai/AIRouter';
import { getUserBilling } from '@/lib/billing/getUserBilling';
import { isAiAuthorized } from '@/lib/billing/isAiAuthorized';
import * as Sentry from '@sentry/nextjs';
import type { AIEmotion, ChatContext } from '@/types/ai';
import {
    getShopByPageId,
    getShopByInstagramId,
    getAIFeatures,
    getOrCreateCustomer,
    getOrCreateInstagramCustomer,
    updateCustomerInfo,
    getChatHistory,
    saveChatHistory,
    incrementMessageCount,
    buildNotifySettings,
    buildPaymentConfig,
    buildCrossCuttingConfig,
    buildVariantLabels,
    generateFallbackResponse,
    processAIResponse,
    replyToComment,
    ShopWithProducts,
} from '@/lib/webhook/WebhookService';
import { getMatchingAutomation, executeAutomation, recordCommentLead, isShopWhitelisted } from '@/lib/services/CommentAutomationService';
import { extractMongolianPhone } from '@/lib/utils/phone';
import { getCustomerMemory } from '@/lib/ai/tools/memory';
import { getActiveCartForAI } from '@/lib/ai/helpers/stockHelpers';
import { resolveArchetype } from '@/lib/dashboard/archetypes';
import { getStoryLinkByMediaId, getActiveFbPin, upsertVisionAutoLink } from '@/lib/services/StoryProductLinkService';
import { alertIfOrphanedChannel } from '@/lib/shop/channelEvents';
import crypto from 'crypto';

const VERIFY_TOKEN = process.env.FACEBOOK_VERIFY_TOKEN;

if (!VERIFY_TOKEN) {
    logger.warn('FACEBOOK_VERIFY_TOKEN environment variable is not set');
}

/**
 * SEC-8: Verify webhook signature using Facebook or Instagram App Secret
 * Instagram webhooks use a separate Instagram App Secret for signing.
 */
function verifyWebhookSignature(rawBodyBuffer: Buffer, signature: string | null): boolean {
    if (!signature || !signature.startsWith('sha256=')) return false;

    const receivedHash = signature.replace('sha256=', '');

    // Try both Facebook and Instagram app secrets
    const secrets = [
        { name: 'FACEBOOK_APP_SECRET', value: process.env.FACEBOOK_APP_SECRET?.trim() },
        { name: 'INSTAGRAM_APP_SECRET', value: process.env.INSTAGRAM_APP_SECRET?.trim() },
    ].filter(s => s.value);

    if (secrets.length === 0) {
        logger.warn('No app secrets configured (FACEBOOK_APP_SECRET / INSTAGRAM_APP_SECRET)');
        return false;
    }

    for (const secret of secrets) {
        const expectedHash = crypto
            .createHmac('sha256', secret.value!)
            .update(rawBodyBuffer)
            .digest('hex');

        try {
            if (crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(receivedHash))) {
                logger.info(`Webhook signature verified with ${secret.name}`);
                return true;
            }
        } catch {
            continue;
        }
    }

    logger.warn('Webhook signature mismatch - no secret matched', {
        receivedPrefix: receivedHash.substring(0, 10),
        secretsChecked: secrets.map(s => s.name),
    });
    return false;
}

/**
 * Facebook webhook entry type
 */
interface WebhookEntry {
    id: string;
    changes?: Array<{
        field: string;
        value?: {
            item?: string;
            message?: string;
            text?: string;
            // Facebook Page feed-comment shape.
            comment_id?: string;
            media_id?: string;
            post_id?: string;
            // Instagram `comments` / `live_comments` shape. Meta names the same
            // three things differently here: the comment id is `id`, the post is
            // `media.id`, and the commenter carries `username` rather than `name`.
            // Reading only the FB names dropped every IG comment on the floor.
            id?: string;
            media?: { id?: string };
            from?: { id: string; name?: string; username?: string };
            // Best-effort live-broadcast hints Meta sometimes attaches to a
            // feed-comment payload (used to tag a lead as live vs post).
            is_live?: boolean;
            live_video_id?: string;
            video?: { live_status?: string };
            post?: { status_type?: string };
        };
    }>;
    messaging?: Array<{
        sender: { id: string };
        message?: {
            mid?: string;
            text?: string;
            // Page-ийн өөрийн илгээсэн мессежийн цуурай (message_echoes
            // subscribe хийсэн үед ирнэ). true бол боловсруулахгүй — эс бол
            // бот өөртэйгөө ярина.
            is_echo?: boolean;
            attachments?: Array<{
                type: string;
                payload?: { url?: string };
            }>;
            // reply_to нь хоёр өөр зүйл агуулж болно:
            //  • story — ЗӨВХӨН Instagram. Дэлгүүрийн story-д хариулахад аль
            //    story болохыг заана. `url` нь story-ийн зураг (богино
            //    хугацаатай CDN линк) — vision matcher-аар бараа сэргээнэ.
            //    Facebook Messenger ЭНЭ талбарыг ИЛГЭЭДЭГГҮЙ (Meta баримт +
            //    community thread 137663329229763). resolveStoryProductContext.
            //  • mid/is_self_reply — Facebook Messenger дээр thread доторх
            //    тодорхой мессеж эш татахад ирдэг (story биш).
            reply_to?: {
                story?: { id?: string; url?: string };
                mid?: string;
                is_self_reply?: boolean;
            };
        };
        postback?: { payload?: string };
    }>;
}

/**
 * Vision тааруулалтыг бараа болгон "баталгаажуулахаас" өмнө шаардах хамгийн бага
 * confidence. Захиалга үүсгэх урсгал нь дахин баталгаажуулдаг тул дунд зэргийн
 * босго. Image-to-image тааруулалт сайжирвал энэ босгыг өсгөж болно (телеметри
 * дээр үндэслэн). Story болон customer-upload хоёр зам нэг босго хуваалцана.
 */
const STORY_MATCH_MIN_CONFIDENCE = 0.45;

/** AI message-д залгах "бараа таарлаа" контекст мөр. */
function storyMatchedNote(name: string): string {
    return `\n\n[Систем: Хэрэглэгч "${name}" бүтээгдэхүүний story зурагт хариулж байна. Энэ бараагаар үргэлжлүүлэн тусал.]`;
}

/**
 * Story-reply → бүтээгдэхүүн тодорхойлогч (Instagram).
 *
 * Дараалал:
 *  1) Registry (story_product_links)-д story_media_id-аар ШУУД хайна — бүх багцад
 *     (lite ч), vision-гүй, story зураг хугацаа дууссаны дараа ч ажиллана.
 *  2) Олдохгүй бол vision image-to-image тааруулна (`analyzeProductImageWithPlan`).
 *  3) Vision итгэлтэй тааруулбал тухайн story-г бараатай нь registry-д бичнэ
 *     (read-through cache) — дараагийн хариулт үнэгүй, deterministic болно.
 *
 * Буцаалт: AI message-д залгах монгол контекст мөр. Олдохгүй бол "аль бараа вэ?"
 * гэж асуухыг AI-д хэлнэ. Vision боломжгүй (lite) эсвэл алдаа гарвал хоосон
 * тэмдэгт буцаана — энэ үед хэвийн (контекстгүй) урсгалаар явна.
 */
async function resolveStoryProductContext(
    storyImageUrl: string,
    shop: ShopWithProducts,
    planType: PlanType,
    storyMediaId?: string | null,
): Promise<string> {
    if (!shop.products || shop.products.length === 0) return '';

    // 1) Registry deterministic lookup (бүх багцад, vision-гүй).
    if (storyMediaId) {
        try {
            const link = await getStoryLinkByMediaId(shop.id, storyMediaId);
            const product = link && shop.products.find(p => p.id === link.product_id);
            if (product) {
                logger.info(`[${shop.name}] Story reply registry hit`, {
                    storyMediaId, product: product.name, source: link.source,
                });
                return storyMatchedNote(product.name);
            }
        } catch (e) {
            logger.warn('Story registry lookup failed', { error: String(e), shopId: shop.id });
        }
    }

    // 2) Vision fallback (image-to-image — барааны жинхэнэ зурагтай харьцуулна).
    try {
        const productsForAnalysis = shop.products.map(p => ({
            id: p.id,
            name: p.name,
            description: p.description || undefined,
            image_url: p.image_url || undefined,
            images: p.images || undefined,
        }));

        const analysis = await analyzeProductImageWithPlan(
            storyImageUrl,
            productsForAnalysis,
            planType,
            shop.id,
        );

        // Итгэлтэй тааруулалт — баталгаажуулах урсгал дахин шалгадаг тул дунд
        // зэргийн босго хангалттай.
        if ((analysis.matchedProductId || analysis.matchedProduct) && analysis.confidence >= STORY_MATCH_MIN_CONFIDENCE) {
            const matched = analysis.matchedProductId
                ? shop.products.find(p => p.id === analysis.matchedProductId)
                : shop.products.find(p =>
                    p.name.toLowerCase().includes(analysis.matchedProduct!.toLowerCase()) ||
                    analysis.matchedProduct!.toLowerCase().includes(p.name.toLowerCase())
                );
            // ID-г каталогаас олж чадаагүй (hallucination / хуучин ID) ба нэр ч
            // байхгүй бол `name` null — "null"-ийг AI руу шахахгүй, доош унана.
            const name = matched?.name || analysis.matchedProduct;
            if (name) {
                logger.info(`[${shop.name}] Story reply vision match`, {
                    matched: name,
                    matchedId: analysis.matchedProductId,
                    confidence: analysis.confidence,
                });
                // 3) Read-through cache — story id ба бодит бараа байвал бичнэ.
                if (storyMediaId && matched) {
                    upsertVisionAutoLink({
                        shopId: shop.id,
                        productId: matched.id,
                        storyMediaId,
                        mediaUrl: storyImageUrl,
                        confidence: analysis.confidence,
                    }).catch(() => {});
                }
                return storyMatchedNote(name);
            }
        }

        logger.info(`[${shop.name}] Story reply but no product matched`, {
            confidence: analysis.confidence,
        });
        return `\n\n[Систем: Хэрэглэгч story зурагт хариулж байна (бараа автоматаар танигдсангүй). Аль бараа болохыг эелдэгээр тодруул.]`;
    } catch (err) {
        logger.warn('Story product resolution failed', { error: String(err), shopId: shop.id });
        return '';
    }
}

// Verify webhook (GET request from Facebook)
export async function GET(request: NextRequest) {
    if (!VERIFY_TOKEN) {
        return NextResponse.json({ error: 'Webhook not configured' }, { status: 500 });
    }

    const searchParams = request.nextUrl.searchParams;
    const mode = searchParams.get('hub.mode');
    const token = searchParams.get('hub.verify_token');
    const challenge = searchParams.get('hub.challenge');

    const result = verifyWebhook(mode, token, challenge, VERIFY_TOKEN);

    if (result) {
        logger.info('Webhook verified successfully');
        return new NextResponse(result, { status: 200 });
    }

    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

// Handle incoming messages (POST request from Facebook/Instagram)
export async function POST(request: NextRequest) {
    try {
        // SEC-8: Verify Facebook X-Hub-Signature-256
        const arrayBuffer = await request.arrayBuffer();
        const rawBodyBuffer = Buffer.from(arrayBuffer);
        const signature = request.headers.get('x-hub-signature-256');

        if (!verifyWebhookSignature(rawBodyBuffer, signature)) {
            logger.warn('Webhook signature verification failed', {
                hasSignature: !!signature,
                signaturePrefix: signature?.substring(0, 15),
            });
            // SEC-8: Strict mode - reject invalid signatures
            return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
        }

        const rawBodyText = rawBodyBuffer.toString('utf8');
        const body = JSON.parse(rawBodyText);

        // Determine platform type: 'page' for Messenger, 'instagram' for Instagram
        const platform: 'messenger' | 'instagram' = body.object === 'instagram' ? 'instagram' : 'messenger';

        // Validate object type (page or instagram)
        if (body.object !== 'page' && body.object !== 'instagram') {
            return NextResponse.json({ error: 'Invalid object type' }, { status: 400 });
        }

        logger.info(`Webhook received for platform: ${platform}`, {
            object: body.object,
            entryCount: body.entry?.length,
            // Debug: log entry structure for Instagram
            entryIds: body.entry?.map((e: WebhookEntry) => e.id),
            hasChanges: body.entry?.map((e: WebhookEntry) => ({
                id: e.id,
                changesCount: e.changes?.length || 0,
                changeFields: e.changes?.map(c => c.field),
                messagingCount: e.messaging?.length || 0,
            })),
        });

        // Process each entry
        for (const entry of body.entry as WebhookEntry[]) {
            const accountId = entry.id; // Page ID for Messenger, or Instagram Business Account ID

            // Get shop based on platform
            let shop: ShopWithProducts | null = null;
            if (platform === 'instagram') {
                shop = await getShopByInstagramId(accountId);
                // Fallback: Instagram webhook sometimes sends Page ID instead of IG Business Account ID
                if (!shop) {
                    logger.info(`Instagram: shop not found by IG ID ${accountId}, trying Page ID fallback...`);
                    shop = await getShopByPageId(accountId);
                }
            } else {
                shop = await getShopByPageId(accountId);
            }

            if (!shop) {
                logger.warn(`No active shop found for ${platform} account ${accountId}`);
                // Хэрэв энэ page/IG өмнө нь дэлгүүрт холбогдож байгаад салгагдсан бол
                // эзэмшигч + admin-д мэдэгдэнэ (24 цагт 1, нийт 3 хүртэл). Throw хийхгүй.
                await alertIfOrphanedChannel(accountId);
                continue;
            }

            // Get AI features for this shop
            const aiFeatures = await getAIFeatures(shop.id);

            // Resolve the auth flow used for IG (defaults to facebook_login for
            // legacy rows and Messenger-only shops). Drives both the access
            // token selection below and the Graph base URL inside the send fns.
            const igAuthType: 'facebook_login' | 'instagram_login' =
                shop.instagram_auth_type === 'instagram_login' ? 'instagram_login' : 'facebook_login';

            // Get access token from the shop record.
            // FB-Login flow: Instagram Messaging API requires the PAGE Access Token (sent via graph.facebook.com).
            //   instagram_access_token is the Page token alias used for IG messaging.
            // IG-Login flow: instagram_access_token is the long-lived IG token (sent via graph.instagram.com);
            //   facebook_page_access_token is null since there is no FB Page.
            // The global FACEBOOK_PAGE_ACCESS_TOKEN env-var fallback was removed:
            // it silently masked misconfigured shops (a NULL token meant the shop
            // had never connected, but the env fallback let the webhook proceed
            // anyway, often delivering messages with the wrong identity).
            const accessToken = igAuthType === 'instagram_login'
                ? shop.instagram_access_token
                : (shop.facebook_page_access_token || shop.instagram_access_token);

            if (!accessToken) {
                logger.warn(`No access token for shop ${shop.name} on ${platform} — skipping`, {
                    shopId: shop.id,
                    platform,
                });
                continue;
            }

            // Process comment events (Facebook feed + Instagram comments).
            // Instagram delivers live-broadcast comments on a separate
            // `live_comments` field; treat it as a comment too so live shopping
            // gets the same automation + lead capture as normal posts.
            for (const change of entry.changes || []) {
                const isFbComment = platform === 'messenger' && change.field === 'feed' && change.value?.item === 'comment';
                const isIgComment = platform === 'instagram' && change.field === 'comments';
                const isIgLiveComment = platform === 'instagram' && change.field === 'live_comments';

                if (isFbComment || isIgComment || isIgLiveComment) {
                    const commentData = change.value;
                    const commentMessage = commentData?.message || commentData?.text || '';
                    // Facebook and Instagram name these fields differently — read
                    // both shapes, FB first so existing Page behaviour is unchanged.
                    const commentId = commentData?.comment_id ?? commentData?.id;
                    const postId = commentData?.post_id ?? commentData?.media_id ?? commentData?.media?.id ?? null;
                    const senderId = commentData?.from?.id;
                    const commenterName = commentData?.from?.name ?? commentData?.from?.username ?? null;

                    // Don't reply to own comments (from page)
                    if (senderId === accountId || !commentId) continue;

                    const currentPlatform = platform === 'instagram' ? 'instagram' as const : 'facebook' as const;

                    // Best-effort live detection: IG live_comments is authoritative;
                    // for FB we look for live hints Meta sometimes includes on the
                    // feed-comment payload. Defaults to 'post' when unknown.
                    const isFbLiveHint = Boolean(
                        commentData?.is_live ||
                        commentData?.live_video_id ||
                        commentData?.video?.live_status ||
                        commentData?.post?.status_type === 'live_video'
                    );
                    const sourceType: 'post' | 'live' = (isIgLiveComment || isFbLiveHint) ? 'live' : 'post';

                    // For a lead shop (үл хөдлөх, авто, сургалт) the comment IS
                    // the lead, so promote a phone-bearing comment into a real
                    // customers row. A commerce shop keeps its customer record
                    // owned by the messaging path.
                    const linkCustomer = resolveArchetype(shop.business_type, shop.ai_agent_capabilities) === 'lead';

                    logger.info(`[${shop.name}] New ${currentPlatform} ${sourceType} comment received`, {
                        commentMessage,
                        senderName: commenterName,
                        postId,
                    });

                    // 1. Check Comment Automations first (higher priority)
                    const automation = await getMatchingAutomation(
                        shop.id,
                        postId,
                        commentMessage,
                        currentPlatform
                    );

                    if (automation) {
                        logger.info(`[${shop.name}] Comment automation matched: "${automation.name}"`);
                        const autoResult = await executeAutomation(
                            automation,
                            senderId!,
                            commentId,
                            accessToken,
                            currentPlatform
                        );

                        // Log the captured lead for the comment-automation report.
                        // Best-effort: never throws, idempotent on comment_id.
                        await recordCommentLead({
                            shopId: shop.id,
                            automation,
                            captureType: 'automation',
                            platform: currentPlatform,
                            sourceType,
                            postId,
                            commentId,
                            commenterId: senderId ?? null,
                            commenterName,
                            commentText: commentMessage,
                            dmSent: autoResult.dmSent,
                            replySent: autoResult.replySent,
                            linkCustomer,
                        });
                        continue; // Automation handled, skip default comment reply
                    }

                    // No automation matched. Capture a "missed lead" when the
                    // commenter left a phone number anyway — the shop never DM'd
                    // them, but the number is a real opportunity to chase. Gated
                    // to whitelisted shops (same gate as automation matching).
                    if (isShopWhitelisted(shop.id) && extractMongolianPhone(commentMessage)) {
                        await recordCommentLead({
                            shopId: shop.id,
                            automation: null,
                            captureType: 'missed',
                            platform: currentPlatform,
                            sourceType,
                            postId,
                            commentId,
                            commenterId: senderId ?? null,
                            commenterName,
                            commentText: commentMessage,
                            dmSent: false,
                            replySent: false,
                            linkCustomer,
                        });
                    }

                    // 2. Fallback: existing product-related comment reply (Facebook only)
                    if (platform === 'messenger' && shouldReplyToComment(commentMessage)) {
                        logger.info(`[${shop.name}] Comment is product-related, replying...`);
                        await replyToComment(
                            shop.id,
                            shop.name,
                            shop.facebook_page_username,
                            commentId,
                            commentMessage,
                            accessToken
                        );
                    } else {
                        logger.debug(`[${shop.name}] Comment not matched, skipping`);
                    }
                }
            }

            // Process messaging events (works for both Messenger and Instagram)
            for (const event of entry.messaging || []) {
                const senderId = event.sender.id;

                // Page-ийн өөрийн илгээсэн мессежийн цуурайг алгасна (эс бол бот
                // өөрийн гаргасан хариултанд дахин хариулна).
                if (event.message?.is_echo) {
                    continue;
                }

                // Handle text messages
                if (event.message?.text) {
                    const userMessage = event.message.text;
                    logger.info(`[${shop.name}] Received ${platform} message`, {
                        senderId,
                        tokenSource: shop.instagram_access_token ? 'ig_token' : shop.facebook_page_access_token ? 'page_token' : 'env',
                    });

                    // Mark Seen & Typing indicators (skip for Instagram - unsupported)
                    if (platform !== 'instagram') {
                        await sendSenderAction(senderId, 'mark_seen', accessToken, igAuthType);
                        await sendSenderAction(senderId, 'typing_on', accessToken, igAuthType);
                    }

                    // Detect intent
                    const intent = detectIntent(userMessage);
                    logger.debug('Intent detected', { intent: intent.intent, confidence: intent.confidence });

                    // Get or create customer based on platform
                    let customer = platform === 'instagram'
                        ? await getOrCreateInstagramCustomer(shop.id, senderId, accessToken, igAuthType)
                        : await getOrCreateCustomer(shop.id, senderId, accessToken);

                    // Update customer info if needed
                    customer = await updateCustomerInfo(customer, senderId, accessToken, userMessage);

                    // CHECK: Global AI Switch
                    if (shop.is_ai_active === false) {
                        logger.info(`[${shop.name}] AI is globally disabled. Skipping response.`);
                        continue;
                    }

                    // CHECK: Admin Takeover (AI Paused)
                    if (customer.ai_paused_until && new Date(customer.ai_paused_until) > new Date()) {
                        logger.info(`[${shop.name}] AI paused for customer ${customer.id} until ${customer.ai_paused_until}. Skipping.`);
                        continue;
                    }

                    // CHECK: Paid subscription required for AI
                    // Хэрэглэгч төлбөрөө төлөөгүй (status='unpaid' эсвэл огт байхгүй)
                    // үед AI ажиллахгүй. Trial хүчинтэй бол зөвшөөрнө.
                    const billing = shop.user_id ? await getUserBilling(shop.user_id) : null;
                    if (!isAiAuthorized(billing, shop)) {
                        logger.info(`[${shop.name}] No active subscription — AI алгасаж байна.`, {
                            shopId: shop.id,
                            billingStatus: billing?.status,
                            billingPlan: billing?.plan,
                            shopStatus: shop.subscription_status,
                            shopPlan: shop.subscription_plan,
                        });
                        continue;
                    }

                    // ТОВЧТОЙ УРСГАЛ (ManyChat маягийн). Урсгал өөрөө хариулбал AI
                    // дуудагдахгүй; үгүй бол AI хариулсны дараа `afterAi` урсгалыг
                    // үргэлжлүүлнэ (товчнуудыг дахин санал болгоно). Идэвхтэй
                    // урсгалгүй дэлгүүрт нэг хөнгөн query-ээс өөр нөлөөгүй.
                    const flowCtx: FlowTurnContext = {
                        shopId: shop.id,
                        customerId: customer.id,
                        customerName: customer.name,
                        recipientId: senderId,
                        accessToken,
                        authType: igAuthType,
                        listings: shop.products,
                        leadMode: resolveArchetype(shop.business_type, shop.ai_agent_capabilities) === 'lead',
                    };
                    const flowTurn = await beginFlowTurn(flowCtx, {
                        message: userMessage,
                        isFirstMessage: (customer.message_count || 0) === 0,
                    });
                    if (flowTurn.handled) {
                        const flowHistoryId = await saveChatHistory(shop.id, customer.id, userMessage, flowTurn.reply || '', 'FLOW');
                        await incrementMessageCount(customer.id);
                        await recordInquiry({
                            shopId: shop.id,
                            customerId: customer.id,
                            businessType: shop.business_type,
                            message: userMessage,
                            response: flowTurn.reply,
                            listings: shop.products,
                            channel: 'dm',
                            platform,
                            chatHistoryId: flowHistoryId,
                        });
                        await syncLeadToHub(shop.id, customer.id);
                        logger.success(`[${shop.name}] Flow handled message for ${senderId}`);
                        continue;
                    }

                    // STORY REPLY (ЗӨВХӨН Instagram): хэрэглэгч дэлгүүрийн story-д
                    // хариулсан бол (ж: "авъя") текст дангаараа ямар бараа болохыг
                    // заадаггүй. Story зургийг vision matcher-аар таниж барааг
                    // сэргээгээд AI message-д контекст болгон залгана.
                    //
                    // ⚠️ `reply_to.story` бол Instagram-ийн талбар. Facebook
                    // Messenger үүнийг ИЛГЭЭДЭГГҮЙ (Meta баримт + community thread
                    // 137663329229763) — FB дээр story-д хариулахад ямар ч story
                    // мэдээлэлгүй энгийн message ирдэг. Тиймээс platform guard
                    // тавьж, FB дээр дэмий vision дуудлага хийхээс сэргийлнэ.
                    //
                    // ХАМРАХ ХҮРЭЭ: энэ блок тексттэй (`event.message.text`)
                    // story хариултыг л боловсруулна — "авъя" гэх мэт түгээмэл
                    // тохиолдол. Зөвхөн emoji/стикер reaction-ээр story-д хариулах
                    // нь одоохондоо энд орохгүй (дараагийн алхамд).
                    let storyContextNote = '';
                    const storyReply = event.message?.reply_to?.story;
                    if (platform === 'instagram' && storyReply?.url) {
                        const storyPlanType = getPlanTypeFromSubscription({
                            plan: billing?.plan || shop.subscription_plan || undefined,
                            status: billing?.status || shop.subscription_status || undefined,
                        });
                        logger.info(`[${shop.name}] Story reply detected — resolving product`, {
                            storyId: storyReply.id,
                        });
                        storyContextNote = await resolveStoryProductContext(storyReply.url, shop, storyPlanType, storyReply.id);
                    }

                    // FB ACTIVE STORY PIN: Facebook webhook story id өгдөггүй тул
                    // эзэн "одоогийн story = бараа X" гэж тэмдэглэсэн бол
                    // (active_until хүчинтэй) FB DM-д ЗӨӨЛӨН контекст өгнө — AI
                    // шаардвал тухайн бараагаар тусална, үгүй бол ердийнхөөрөө.
                    // Soft hint тул буруу бараа албадан санал болгох эрсдэлгүй.
                    if (platform === 'messenger' && !storyContextNote) {
                        try {
                            const pin = await getActiveFbPin(shop.id);
                            const pinned = pin && shop.products.find(p => p.id === pin.product_id);
                            if (pinned) {
                                logger.info(`[${shop.name}] FB active story pin context`, { product: pinned.name });
                                storyContextNote = `\n\n[Систем: Дэлгүүрийн одоогийн идэвхтэй story нь "${pinned.name}". Хэрэв хэрэглэгчийн мессеж энэ бараатай холбоотой бол түүгээр тусал; үгүй бол ердийнхөөрөө хариул.]`;
                            }
                        } catch (e) {
                            logger.warn('FB active pin lookup failed', { error: String(e), shopId: shop.id });
                        }
                    }

                    // === REALTIME AI PROCESSING ===
                    try {
                        // Lead shops have no order tool, so the product carousel
                        // must not offer "Захиалах" (see sendImageGallery).
                        const isLeadShop = resolveArchetype(shop.business_type, shop.ai_agent_capabilities) === 'lead';
                        const [previousHistory, customerMemory, activeCart] = await Promise.all([
                            getChatHistory(shop.id, customer.id),
                            getCustomerMemory(customer.id),
                            getActiveCartForAI(shop.id, customer.id),
                        ]);

                        const response = await routeToAI(
                            userMessage + storyContextNote,
                            {
                                shopId: shop.id,
                                userId: shop.user_id || undefined,
                                customerId: customer.id,
                                shopName: shop.name,
                                shopDescription: shop.description || undefined,
                                aiInstructions: shop.ai_instructions || undefined,
                                aiEmotion: (shop.ai_emotion || 'friendly') as AIEmotion,
                                aiAgentRole: shop.ai_agent_role ?? undefined,
                                aiAgentCapabilities: shop.ai_agent_capabilities ?? undefined,
                                aiAgentName: shop.ai_agent_name ?? undefined,
                                customKnowledge: shop.custom_knowledge || undefined,
                                products: shop.products,
                                customerName: customer.name || undefined,
                                // remember_preference-ээр хадгалсан төсөв /
                                // байршил / өрөөний тоо. Үүнийг дамжуулаагүй
                                // тул AI санаж авсан бүхнээ дараагийн мессежид
                                // мартаад дахин асуудаг байсан.
                                customerMemory: customerMemory ?? undefined,
                                // Үүнийг дамжуулаагүй үед AI сагсыг үргэлж
                                // "Хоосон" гэж харж, байгаа барааг дахин нэмдэг байсан.
                                activeCart,
                                orderHistory: customer.total_orders || 0,
                                faqs: aiFeatures.faqs,
                                quickReplies: aiFeatures.quickReplies,
                                slogans: aiFeatures.slogans,
                                notifySettings: buildNotifySettings(shop),
                                subscription: {
                                    plan: billing?.plan || shop.subscription_plan || undefined,
                                    status: billing?.status || shop.subscription_status || undefined,
                                    trialEndsAt: billing?.trialEndsAt || shop.trial_ends_at || undefined,
                                    // DB-authoritative limit so AI enforcement matches the dashboard.
                                    tokensLimit: billing?.tokensLimit ?? null,
                                },
                                messageCount: customer.message_count || 0,
                                tokenUsageTotal: billing?.tokensUsed ?? (shop.token_usage_total || 0),
                                // AI info-sharing controls (#5b/#5c).
                                shopPhone: (shop as unknown as { phone?: string }).phone || undefined,
                                shopAddress: (shop as unknown as { address?: string }).address || undefined,
                                shopBusinessHours: (shop as unknown as { business_hours?: string }).business_hours || undefined,
                                aiShareFlags: {
                                    phone: (shop as unknown as { ai_share_phone?: boolean }).ai_share_phone,
                                    address: (shop as unknown as { ai_share_address?: boolean }).ai_share_address,
                                    hours: (shop as unknown as { ai_share_hours?: boolean }).ai_share_hours,
                                    policies: (shop as unknown as { ai_share_policies?: boolean }).ai_share_policies,
                                    description: (shop as unknown as { ai_share_description?: boolean }).ai_share_description,
                                },
                                paymentConfig: buildPaymentConfig(shop),
                                deliveryPolicy: ((shop as unknown as { delivery_policy?: Record<string, unknown> | null }).delivery_policy ?? undefined) as ChatContext['deliveryPolicy'],
                                businessType: shop.business_type ?? undefined,
                                businessSetupData: shop.business_setup_data ?? undefined,
                                crossCutting: buildCrossCuttingConfig(shop),
                                workingHoursStructured: shop.working_hours_structured ?? undefined,
                            },
                            previousHistory
                        );

                        // CREDIT/SUBSCRIPTION LIMIT: AI credit дууссан (эсвэл
                        // багц идэвхгүй) бол харилцагч руу дотоод billing мессеж
                        // ИЛГЭЭХГҮЙ. `is_ai_active=false` / admin takeover-тэй
                        // адил чимээгүй алгасна. Эзэнд push notification-оор
                        // (AIRouter дотор) мэдэгдэнэ.
                        if (response.limitReached) {
                            logger.warn(`[${shop.name}] AI credit/subscription limit reached — staying silent to customer`, {
                                shopId: shop.id,
                                usage: response.usage,
                            });
                            continue;
                        }

                        // Guard: if AI returned empty, use fallback instead
                        let aiText = response.text;
                        if (!aiText?.trim()) {
                            logger.warn(`[${shop.name}] AI returned empty text, using fallback`, {
                                hasText: !!response.text,
                                textLength: response.text?.length,
                                usage: response.usage,
                                limitReached: response.limitReached,
                            });
                            aiText = generateFallbackResponse(intent, shop.name, shop.products);
                        }

                        // Send AI response
                        await sendTextMessage({
                            recipientId: senderId,
                            message: aiText,
                            pageAccessToken: accessToken,
                            authType: igAuthType,
                        });

                        // Process product images if AI requested
                        await processAIResponse(response, senderId, accessToken, igAuthType, isLeadShop);

                        // Send action buttons if AI returned them
                        if (response.actions && response.actions.length > 0) {
                            await sendActionsAsButtons({
                                recipientId: senderId,
                                actions: response.actions,
                                pageAccessToken: accessToken,
                                authType: igAuthType,
                            });
                        }

                        // Save to chat history. Story reply бол inbox дээр
                        // дэлгүүрт ойлгомжтой байхаар тэмдэглэнэ (AI-д очсон
                        // контекст тэмдэглэгээг хадгалахгүй, зөвхөн жижиг маркер).
                        const savedUserMessage = storyContextNote
                            ? `[Story-д хариулсан] ${userMessage}`
                            : userMessage;
                        const chatHistoryId = await saveChatHistory(shop.id, customer.id, savedUserMessage, aiText, intent.intent);
                        await incrementMessageCount(customer.id);

                        // Зарын бизнест асуултыг сэдэв, зараар нь бүртгэнэ
                        // (тайлангийн "Юу асуусан бэ"). Бусад бизнест no-op.
                        await recordInquiry({
                            shopId: shop.id,
                            customerId: customer.id,
                            businessType: shop.business_type,
                            message: userMessage,
                            response: aiText,
                            listings: shop.products,
                            channel: 'dm',
                            platform,
                            chatHistoryId,
                            shownListingNames: response.imageAction?.products.map((p) => p.name),
                        });

                        // AI хариулсан — урсгал зогссон газраасаа үргэлжилнэ.
                        await flowTurn.afterAi?.();

                        // Vertmon Hub-тай холбосон дэлгүүрт: утсаа үлдээсэн сонирхогчийг
                        // Hub-ийн лид болгоно (бусад дэлгүүрт no-op).
                        await syncLeadToHub(shop.id, customer.id);

                        logger.success(`[${shop.name}] AI response sent to ${senderId}`);

                    } catch (aiError) {
                        const errMsg = aiError instanceof Error ? aiError.message : String(aiError);
                        const errStack = aiError instanceof Error ? aiError.stack : undefined;
                        logger.error(`[${shop.name}] AI processing error:`, {
                            error: errMsg,
                            stack: errStack,
                            senderId,
                            userMessage: event.message?.text?.substring(0, 100),
                        });
                        Sentry.captureException(aiError, {
                            tags: { shopName: shop.name, platform },
                            extra: { senderId, userMessage: event.message?.text?.substring(0, 50) },
                        });
                        // Send fallback response
                        const fallback = generateFallbackResponse(intent, shop.name, shop.products);
                        await sendTextMessage({
                            recipientId: senderId,
                            message: fallback,
                            pageAccessToken: accessToken,
                            authType: igAuthType,
                        });
                    }
                }

                // Handle image attachments
                else if (event.message?.attachments) {
                    for (const attachment of event.message.attachments) {
                        if (attachment.type === 'image' && attachment.payload?.url) {
                            const imageUrl = attachment.payload.url;
                            logger.info(`[${shop.name}] Received image from ${platform}`, { imageUrl });

                            // Get or create customer for image processing
                            const customer = platform === 'instagram'
                                ? await getOrCreateInstagramCustomer(shop.id, senderId, accessToken, igAuthType)
                                : await getOrCreateCustomer(shop.id, senderId, accessToken);

                            // Send typing indicator
                            await sendSenderAction(senderId, 'typing_on', accessToken, igAuthType);

                            // CHECK: Global AI Switch
                            if (shop.is_ai_active === false) {
                                logger.info(`[${shop.name}] AI is globally disabled. Skipping image.`);
                                continue;
                            }

                            // CHECK: Paid subscription required for AI image analysis
                            const imgBilling = shop.user_id ? await getUserBilling(shop.user_id) : null;
                            if (!isAiAuthorized(imgBilling, shop)) {
                                logger.info(`[${shop.name}] No active subscription — image analysis алгасаж байна.`, {
                                    shopId: shop.id,
                                });
                                continue;
                            }

                            // === REALTIME IMAGE PROCESSING ===
                            try {
                                const planType = getPlanTypeFromSubscription({
                                    plan: imgBilling?.plan || shop.subscription_plan || undefined,
                                    status: imgBilling?.status || shop.subscription_status || undefined,
                                });

                                const productsForAnalysis = shop.products.map(p => ({
                                    id: p.id,
                                    name: p.name,
                                    description: p.description || undefined,
                                    image_url: p.image_url || undefined,
                                    images: p.images || undefined,
                                }));

                                // Analyze the image
                                const imageAnalysis = await analyzeProductImageWithPlan(
                                    imageUrl,
                                    productsForAnalysis,
                                    planType,
                                    shop.id
                                );

                                let responseMessage = '';

                                // Confidence босго (story замтай ижил). Өмнө нь
                                // ямар ч non-null match-ийг үнэ/үлдэгдэлтэй
                                // зэрэг харуулдаг байсан нь буруу бараа санал
                                // болгох эрсдэлтэй байв. Босгоос доош бол доорх
                                // тайлбар/тодруулга руу унана.
                                if ((imageAnalysis.matchedProductId || imageAnalysis.matchedProduct) && imageAnalysis.confidence >= STORY_MATCH_MIN_CONFIDENCE) {
                                    const matchedProduct = imageAnalysis.matchedProductId
                                        ? shop.products.find(p => p.id === imageAnalysis.matchedProductId)
                                        : shop.products.find(p =>
                                            p.name.toLowerCase().includes(imageAnalysis.matchedProduct!.toLowerCase()) ||
                                            imageAnalysis.matchedProduct!.toLowerCase().includes(p.name.toLowerCase())
                                        );

                                    if (matchedProduct) {
                                        const variantLabels = buildVariantLabels(matchedProduct);
                                        const sizeInfo = variantLabels.length > 0
                                            ? `\n📏 ${variantLabels.join(', ')}`
                                            : '';
                                        responseMessage = `🏷️ ${matchedProduct.name}\n💰 ${matchedProduct.price?.toLocaleString()}₮\n📦 ${matchedProduct.stock} ширхэг${sizeInfo}`;
                                    }
                                }

                                if (!responseMessage && imageAnalysis.description) {
                                    responseMessage = `Зурагт: ${imageAnalysis.description}\n\nЭнэ бүтээгдэхүүний талаар илүү мэдээлэл хүсвэл бичнэ үү! 😊`;
                                }

                                if (!responseMessage) {
                                    responseMessage = 'Зургийг хүлээж авлаа! Ямар бүтээгдэхүүн сонирхож байна вэ? 📸';
                                }

                                await sendTextMessage({
                                    recipientId: senderId,
                                    message: responseMessage,
                                    pageAccessToken: accessToken,
                                    authType: igAuthType,
                                });

                                // Save to history
                                await saveChatHistory(shop.id, customer.id, `[Зураг илгээсэн]`, responseMessage, 'IMAGE_ANALYSIS');

                                logger.success(`[${shop.name}] Image analyzed and response sent`);

                            } catch (imageError) {
                                logger.error('Image processing error:', { error: imageError });
                                await sendTextMessage({
                                    recipientId: senderId,
                                    message: 'Зургийг хүлээж авлаа. Ямар бүтээгдэхүүн сонирхож байгаагаа хэлнэ үү! 📸',
                                    pageAccessToken: accessToken,
                                    authType: igAuthType,
                                });
                            }
                        }
                    }
                }

                if (event.postback?.payload) {
                    const payload = event.postback.payload;
                    logger.info(`[${shop.name}] Postback received`, { payload, senderId });

                    // Get or create customer for postback handling
                    const customer = platform === 'instagram'
                        ? await getOrCreateInstagramCustomer(shop.id, senderId, accessToken, igAuthType)
                        : await getOrCreateCustomer(shop.id, senderId, accessToken);

                    // Mark Seen & Typing
                    if (platform !== 'instagram') {
                        await sendSenderAction(senderId, 'typing_on', accessToken, igAuthType);
                    }

                    // Route postback as a user message to AI for natural handling
                    let userMessage = '';
                    // Урсгалын холбоогүй товч AI-д очсон бол: AI хариулсны дараа
                    // урсгалыг үргэлжлүүлэх (товчнуудыг дахин санал болгох).
                    let flowAfterAi: (() => Promise<void>) | undefined;

                    const flowClick = decodeFlowPayload(payload);
                    if (flowClick) {
                        // Эзэн AI-г унтраасан эсвэл яриаг өөрөө авсан бол автомат
                        // мессеж явуулахгүй (текст мессежийн замтай ижил).
                        if (
                            shop.is_ai_active === false ||
                            (customer.ai_paused_until && new Date(customer.ai_paused_until) > new Date())
                        ) {
                            continue;
                        }
                        const outcome = await handleFlowClick(
                            {
                                shopId: shop.id,
                                customerId: customer.id,
                                customerName: customer.name,
                                recipientId: senderId,
                                accessToken,
                                authType: igAuthType,
                                listings: shop.products,
                                leadMode: resolveArchetype(shop.business_type, shop.ai_agent_capabilities) === 'lead',
                            },
                            flowClick,
                        );
                        // Урсгал устгагдсан — хийх зүйлгүй.
                        if (!outcome) continue;

                        if (!outcome.aiPrompt) {
                            if (outcome.label) {
                                const flowHistoryId = await saveChatHistory(shop.id, customer.id, outcome.label, outcome.reply, 'FLOW');
                                await incrementMessageCount(customer.id);
                                await recordInquiry({
                                    shopId: shop.id,
                                    customerId: customer.id,
                                    businessType: shop.business_type,
                                    message: outcome.label,
                                    response: outcome.reply,
                                    listings: shop.products,
                                    channel: 'button',
                                    platform,
                                    chatHistoryId: flowHistoryId,
                                });
                            }
                            await syncLeadToHub(shop.id, customer.id);
                            logger.success(`[${shop.name}] Flow button processed: ${payload}`);
                            continue;
                        }
                        userMessage = outcome.aiPrompt;
                        flowAfterAi = outcome.afterAi;
                    } else if (payload.startsWith('SELECT_')) {
                        const productName = payload.replace('SELECT_', '');
                        userMessage = `${productName} авмаар байна`;
                    } else if (payload.startsWith('ORDER_')) {
                        const productName = payload.replace('ORDER_', '');
                        userMessage = `${productName} захиалах`;
                    } else if (payload.startsWith('CONTACT_')) {
                        // Lead-shop carousel CTA (see sendImageGallery leadMode).
                        // Phrased so the agent goes straight for the phone number
                        // rather than trying to register an order it cannot make.
                        const productName = payload.replace('CONTACT_', '');
                        userMessage = `${productName}-ийг сонирхож байна, менежертэй холбогдмоор байна`;
                    } else if (payload.startsWith('DETAILS_')) {
                        const productName = payload.replace('DETAILS_', '');
                        userMessage = `${productName}-ийн талаар дэлгэрэнгүй хэлж өгнө үү`;
                    } else if (payload === 'CHECKOUT') {
                        // Deterministically send the editable checkout-review link
                        // (bypass the AI, same reasoning as VIEW_CART below). Tapping
                        // "💳 Төлбөр төлөх" opens /checkout/<cartId> where the customer
                        // can review, add/remove items, set delivery, and then pay —
                        // instead of jumping straight to a locked payment invoice.
                        try {
                            const { getCartFromDB } = await import('@/lib/ai/helpers/stockHelpers');
                            const cart = await getCartFromDB(shop.id, customer.id);
                            if (!cart || cart.items.length === 0) {
                                await sendTextMessage({
                                    recipientId: senderId,
                                    message: '🛒 Сагс хоосон байна. Аль бараагаа авмаар байгаагаа хэлээрэй.',
                                    pageAccessToken: accessToken,
                                    authType: igAuthType,
                                });
                            } else {
                                const siteUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.syncly.mn';
                                const checkoutLink = `${siteUrl}/checkout/${cart.id}`;
                                await sendTextMessage({
                                    recipientId: senderId,
                                    message: `🛒 Захиалгаа доорх линкээр шалгаад төлбөрөө төлнө үү — бараа нэмэх/хасах, тоо ширхэг өөрчлөх боломжтой:\n${checkoutLink}`,
                                    pageAccessToken: accessToken,
                                    authType: igAuthType,
                                });
                            }
                        } catch (checkoutLinkErr) {
                            logger.warn('Direct CHECKOUT link failed, falling back to AI', {
                                error: String(checkoutLinkErr),
                            });
                            userMessage = 'Захиалгаа шалгах төлбөрийн линк илгээнэ үү';
                        }
                        if (!userMessage) continue;
                    } else if (payload === 'CHECKOUT_COD') {
                        userMessage = 'Хүргэлтээр авч төлнө';
                    } else if (payload === 'CHECKOUT_BANK') {
                        userMessage = 'Дансаар шилжүүлж төлнө';
                    } else if (payload === 'CHECK_PAYMENT') {
                        userMessage = 'Төлбөр шалгах';
                    } else if (payload === 'CANCEL_ORDER') {
                        userMessage = 'Захиалга цуцлах';
                    } else if (payload === 'VIEW_CART') {
                        // Bypass the AI for this one — letting the model decide
                        // between view_cart and checkout has caused real-money
                        // bugs (a "View Cart" tap once auto-checked out the
                        // entire stale cart). The user just wants to see what's
                        // in their cart, deterministically.
                        try {
                            const { getCartFromDB } = await import('@/lib/ai/helpers/stockHelpers');
                            const cart = await getCartFromDB(shop.id, customer.id);
                            let cartMsg: string;
                            if (!cart || cart.items.length === 0) {
                                cartMsg = '🛒 Сагс хоосон байна. Аль бараагаа авмаар байгаагаа хэлээрэй.';
                            } else {
                                const lines = cart.items.map((it) => {
                                    const v = it.variant_specs;
                                    const variantStr = v && Object.values(v).filter(Boolean).length > 0
                                        ? ` (${Object.values(v).filter(Boolean).join(' / ')})`
                                        : '';
                                    return `• ${it.name}${variantStr} × ${it.quantity} = ${(it.unit_price * it.quantity).toLocaleString()}₮`;
                                }).join('\n');
                                cartMsg = `🛒 Таны сагс:\n${lines}\n\n💰 Нийт: ${cart.total_amount.toLocaleString()}₮\n\nЗахиалгаа баталгаажуулах уу?`;
                            }
                            await sendTextMessage({
                                recipientId: senderId,
                                message: cartMsg,
                                pageAccessToken: accessToken,
                                authType: igAuthType,
                            });
                        } catch (cartErr) {
                            logger.warn('Direct VIEW_CART failed, falling back to AI', {
                                error: String(cartErr),
                            });
                            userMessage = 'Сагс харах';
                        }
                        if (!userMessage) continue;
                    } else if (payload === 'REQUEST_HUMAN') {
                        userMessage = 'Хүн оператор руу шилжүүлнэ үү';
                    } else if (payload === 'CONTINUE_SHOPPING' || payload === 'ADD_MORE' || payload === 'BROWSE_PRODUCTS') {
                        userMessage = 'Ямар бараа байна вэ?';
                    } else if (payload === 'REORDER') {
                        userMessage = 'Өмнөх захиалгаа дахин захиалах';
                    } else if (payload.startsWith('OPEN_QPAY:')) {
                        const qpayUrl = payload.replace('OPEN_QPAY:', '');
                        await sendTextMessage({
                            recipientId: senderId,
                            message: `QPay төлбөрийн линк: ${qpayUrl}`,
                            pageAccessToken: accessToken,
                            authType: igAuthType,
                        });
                        continue;
                    } else {
                        userMessage = payload; // Fallback: send payload as message
                    }

                    if (userMessage) {
                        // CHECK: Paid subscription required for AI postback handling
                        const pbBilling = shop.user_id ? await getUserBilling(shop.user_id) : null;
                        if (!isAiAuthorized(pbBilling, shop)) {
                            logger.info(`[${shop.name}] No active subscription — postback AI алгасаж байна.`, {
                                shopId: shop.id,
                            });
                            continue;
                        }
                        try {
                            const isLeadShop = resolveArchetype(shop.business_type, shop.ai_agent_capabilities) === 'lead';
                            const [previousHistory, customerMemory, activeCart] = await Promise.all([
                                getChatHistory(shop.id, customer.id),
                                getCustomerMemory(customer.id),
                                getActiveCartForAI(shop.id, customer.id),
                            ]);

                            const billing = pbBilling;

                            const response = await routeToAI(
                                userMessage,
                                {
                                    shopId: shop.id,
                                    userId: shop.user_id || undefined,
                                    customerId: customer.id,
                                    shopName: shop.name,
                                    shopDescription: shop.description || undefined,
                                    aiInstructions: shop.ai_instructions || undefined,
                                    aiEmotion: (shop.ai_emotion || 'friendly') as AIEmotion,
                                    aiAgentRole: shop.ai_agent_role ?? undefined,
                                    aiAgentCapabilities: shop.ai_agent_capabilities ?? undefined,
                                    aiAgentName: shop.ai_agent_name ?? undefined,
                                    customKnowledge: shop.custom_knowledge || undefined,
                                    products: shop.products,
                                    customerName: customer.name || undefined,
                                // remember_preference-ээр хадгалсан төсөв /
                                // байршил / өрөөний тоо. Үүнийг дамжуулаагүй
                                // тул AI санаж авсан бүхнээ дараагийн мессежид
                                // мартаад дахин асуудаг байсан.
                                customerMemory: customerMemory ?? undefined,
                                    // Текст мессежийн замтай ижил — "Захиалах"
                                    // зэрэг товч дарахад AI одоогийн сагсыг харна.
                                    activeCart,
                                    orderHistory: customer.total_orders || 0,
                                    // Текст мессежийн замтай ижил — эдгээрийг
                                    // дамжуулаагүй тул товч дарахад FAQ/slogan-гүй
                                    // хариулж, quick reply огт ажилладаггүй байсан.
                                    faqs: aiFeatures.faqs,
                                    quickReplies: aiFeatures.quickReplies,
                                    slogans: aiFeatures.slogans,
                                    notifySettings: buildNotifySettings(shop),
                                    // AI info-sharing controls (#5b/#5c).
                                    shopPhone: (shop as unknown as { phone?: string }).phone || undefined,
                                    shopAddress: (shop as unknown as { address?: string }).address || undefined,
                                    shopBusinessHours: (shop as unknown as { business_hours?: string }).business_hours || undefined,
                                    aiShareFlags: {
                                        phone: (shop as unknown as { ai_share_phone?: boolean }).ai_share_phone,
                                        address: (shop as unknown as { ai_share_address?: boolean }).ai_share_address,
                                        hours: (shop as unknown as { ai_share_hours?: boolean }).ai_share_hours,
                                        policies: (shop as unknown as { ai_share_policies?: boolean }).ai_share_policies,
                                        description: (shop as unknown as { ai_share_description?: boolean }).ai_share_description,
                                    },
                                    paymentConfig: buildPaymentConfig(shop),
                                    deliveryPolicy: ((shop as unknown as { delivery_policy?: Record<string, unknown> | null }).delivery_policy ?? undefined) as ChatContext['deliveryPolicy'],
                                    businessType: shop.business_type ?? undefined,
                                    businessSetupData: shop.business_setup_data ?? undefined,
                                    crossCutting: buildCrossCuttingConfig(shop),
                                    workingHoursStructured: shop.working_hours_structured ?? undefined,
                                    subscription: {
                                        plan: billing?.plan || shop.subscription_plan || undefined,
                                        status: billing?.status || shop.subscription_status || undefined,
                                        trialEndsAt: billing?.trialEndsAt || shop.trial_ends_at || undefined,
                                        // DB-authoritative limit so AI enforcement matches the dashboard.
                                        tokensLimit: billing?.tokensLimit ?? null,
                                    },
                                    messageCount: customer.message_count || 0,
                                    tokenUsageTotal: billing?.tokensUsed ?? (shop.token_usage_total || 0),
                                },
                                previousHistory
                            );

                            // CREDIT/SUBSCRIPTION LIMIT: дотоод billing мессежийг
                            // харилцагч руу илгээхгүй чимээгүй алгасна (эзэнд
                            // AIRouter-ээс push notification очно).
                            if (response.limitReached) {
                                logger.warn(`[${shop.name}] AI credit/subscription limit reached on postback — staying silent to customer`, {
                                    shopId: shop.id,
                                    usage: response.usage,
                                });
                                continue;
                            }

                            let aiText = response.text;
                            if (!aiText?.trim()) {
                                aiText = `"${userMessage}" - хариултыг боловсруулж чадсангүй. Дахин оролдоно уу!`;
                            }

                            await sendTextMessage({
                                recipientId: senderId,
                                message: aiText,
                                pageAccessToken: accessToken,
                                authType: igAuthType,
                            });

                            await processAIResponse(response, senderId, accessToken, igAuthType, isLeadShop);

                            // Send action buttons if AI returned them
                            if (response.actions && response.actions.length > 0) {
                                await sendActionsAsButtons({
                                    recipientId: senderId,
                                    actions: response.actions,
                                    pageAccessToken: accessToken,
                                    authType: igAuthType,
                                });
                            }

                            const chatHistoryId = await saveChatHistory(shop.id, customer.id, userMessage, aiText, 'POSTBACK');
                            await incrementMessageCount(customer.id);

                            await recordInquiry({
                                shopId: shop.id,
                                customerId: customer.id,
                                businessType: shop.business_type,
                                message: userMessage,
                                response: aiText,
                                listings: shop.products,
                                channel: 'button',
                                platform,
                                chatHistoryId,
                                shownListingNames: response.imageAction?.products.map((p) => p.name),
                            });

                            await flowAfterAi?.();
                            await syncLeadToHub(shop.id, customer.id);

                            logger.success(`[${shop.name}] Postback processed: ${payload}`);

                        } catch (postbackError) {
                            logger.error(`[${shop.name}] Postback AI error:`, { error: postbackError });
                            await sendTextMessage({
                                recipientId: senderId,
                                message: 'Уучлаарай, түр алдаа гарлаа. Дахин оролдоно уу! 🙏',
                                pageAccessToken: accessToken,
                                authType: igAuthType,
                            });
                        }
                    }
                }
            }
        }

        return NextResponse.json({ status: 'ok' });
    } catch (error: unknown) {
        logger.error('Webhook error:', { error });

        // Sentry monitoring for critical webhook failures
        if (error instanceof Error) {
            Sentry.captureException(error);
        }

        // SEC-9: Mask internal error details in production
        const errorMessage = process.env.NODE_ENV === 'production'
            ? 'Internal server error'
            : error instanceof Error ? error.message : 'Unknown error';
        return NextResponse.json({
            error: errorMessage,
        }, { status: 500 });
    }
}
