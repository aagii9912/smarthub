/**
 * Process Pending Messages API (Cron Job)
 *
 * Runs daily at midnight UTC (see vercel.json crons) to batch and process
 * collected messages. Groups messages by sender, combines them, and sends
 * one AI response.
 */

import { recordInquiry } from '@/lib/leads/inquiryLog';
import { syncLeadToHub } from '@/lib/integrations/vertmonHub';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { routeToAI, analyzeProductImageWithPlan, getPlanTypeFromSubscription } from '@/lib/ai/AIRouter';
import { getUserBilling } from '@/lib/billing/getUserBilling';
import { isAiAuthorized } from '@/lib/billing/isAiAuthorized';
import { sendTextMessage, sendSenderAction } from '@/lib/facebook/messenger';
import { detectIntent } from '@/lib/ai/intent-detector';
import { getActiveCartForAI } from '@/lib/ai/helpers/stockHelpers';
import { logger } from '@/lib/utils/logger';
import {
    getAIFeatures,
    getChatHistory,
    saveChatHistory,
    incrementMessageCount,
    buildNotifySettings,
    generateFallbackResponse,
    processAIResponse,
} from '@/lib/webhook/WebhookService';
import type { AIEmotion, AIProduct } from '@/types/ai';

// Verify cron secret (Vercel sets this)
const CRON_SECRET = process.env.CRON_SECRET;

interface PendingMessage {
    id: string;
    shop_id: string;
    customer_id: string;
    sender_id: string;
    platform: string;
    message_type: string;
    content: string | null;
    image_url: string | null;
    access_token: string;
    created_at: string;
}

interface ShopData {
    id: string;
    name: string;
    description: string | null;
    ai_instructions: string | null;
    ai_emotion: string | null;
    custom_knowledge: string | null;
    is_ai_active: boolean;
    subscription_plan: string | null;
    subscription_status: string | null;
    trial_ends_at: string | null;
    token_usage_total?: number;
    facebook_page_id?: string;
    notify_on_order?: boolean | null;
    notify_on_contact?: boolean | null;
    notify_on_support?: boolean | null;
    notify_on_cancel?: boolean | null;
    products: Array<{
        id: string;
        name: string;
        description: string | null;
        price: number | null;
        stock: number | null;
        variants: string | null;
        discount_percent: number | null;
        delivery_type: string | null;
        delivery_fee: number | null;
    }>;
}

export async function GET(request: NextRequest) {
    try {
        // Verify cron secret in production
        if (process.env.NODE_ENV === 'production' && CRON_SECRET) {
            const authHeader = request.headers.get('authorization');
            if (authHeader !== `Bearer ${CRON_SECRET}`) {
                return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
            }
        }

        const supabase = supabaseAdmin();
        const now = new Date().toISOString();

        // Get pending messages that are ready to process (process_after has passed)
        const { data: pendingMessages, error: fetchError } = await supabase
            .from('pending_messages')
            .select('id, shop_id, customer_id, sender_id, platform, message_type, content, image_url, access_token, process_after, created_at')
            .eq('processed', false)
            .lte('process_after', now)
            .order('created_at', { ascending: true });

        if (fetchError) {
            logger.error('Failed to fetch pending messages:', { error: fetchError });
            return NextResponse.json({ error: fetchError.message }, { status: 500 });
        }

        if (!pendingMessages || pendingMessages.length === 0) {
            return NextResponse.json({ processed: 0, message: 'No pending messages' });
        }

        // Group messages by shop_id + sender_id
        const groupedMessages = new Map<string, PendingMessage[]>();
        for (const msg of pendingMessages as PendingMessage[]) {
            const key = `${msg.shop_id}:${msg.sender_id}`;
            if (!groupedMessages.has(key)) {
                groupedMessages.set(key, []);
            }
            groupedMessages.get(key)!.push(msg);
        }

        let processedCount = 0;

        // Process each group
        for (const [key, messages] of groupedMessages) {
            try {
                await processMessageBatch(supabase, messages);
                processedCount += messages.length;
            } catch (err) {
                logger.error(`Failed to process batch ${key}:`, { error: err });
            }
        }

        // Cleanup old processed messages
        await supabase
            .from('pending_messages')
            .delete()
            .eq('processed', true)
            .lt('created_at', new Date(Date.now() - 3600000).toISOString());

        logger.info(`Processed ${processedCount} batched messages`);
        return NextResponse.json({
            processed: processedCount,
            batches: groupedMessages.size
        });

    } catch (error: unknown) {
        logger.error('Cron job error:', { error });
        return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }
}

async function processMessageBatch(supabase: ReturnType<typeof supabaseAdmin>, messages: PendingMessage[]) {
    if (messages.length === 0) return;

    const firstMsg = messages[0];
    const shopId = firstMsg.shop_id;
    const senderId = firstMsg.sender_id;
    const customerId = firstMsg.customer_id;
    const accessToken = firstMsg.access_token;
    const messageIds = messages.map(m => m.id);

    // Mark as processed immediately to prevent duplicate processing
    await supabase
        .from('pending_messages')
        .update({ processed: true })
        .in('id', messageIds);

    // Get shop data with products. `select *` so the new optional columns
    // from migrations 20260428210000 (ai_share_*) and 20260428220000 (product
    // status) come through when the migrations are applied, and silently
    // disappear when they're not — staged rollout-safe.
    const { data: shop } = await supabase
        .from('shops')
        .select(`*, products (*)`)
        .eq('id', shopId)
        .single();

    if (!shop || shop.is_ai_active === false) {
        logger.info(`Shop ${shopId} AI disabled, skipping batch`);
        return;
    }

    const shopData = shop as ShopData;

    // Get customer data
    const { data: customer } = await supabase
        .from('customers')
        .select('id, shop_id, facebook_id, name, phone, address, total_orders, total_spent, is_vip, ai_paused_until, message_count, created_at')
        .eq('id', customerId)
        .single();

    if (!customer) return;

    // Check AI pause
    if (customer.ai_paused_until && new Date(customer.ai_paused_until) > new Date()) {
        logger.info(`AI paused for customer ${customerId}`);
        return;
    }

    // CHECK: Paid subscription required for AI (same gate as /api/webhook).
    // Per-user pool: source plan + token quota from the user, fall back to
    // per-shop columns when the snapshot isn't populated.
    // Messages were already marked processed above, so skipping here just
    // drops the batch without retry loops.
    const userIdForShop = (shopData as { user_id?: string }).user_id;
    const billing = userIdForShop ? await getUserBilling(userIdForShop) : null;

    if (!isAiAuthorized(billing, shopData)) {
        logger.info(`[${shopData.name}] No active subscription — AI алгасаж байна.`, {
            shopId: shopData.id,
            billingStatus: billing?.status,
            billingPlan: billing?.plan,
            shopStatus: shopData.subscription_status,
            shopPlan: shopData.subscription_plan,
        });
        return;
    }

    // Combine messages
    const textMessages: string[] = [];
    const imageUrls: string[] = [];

    for (const msg of messages) {
        if (msg.message_type === 'image' && msg.image_url) {
            imageUrls.push(msg.image_url);
        }
        if (msg.content) {
            textMessages.push(msg.content);
        }
    }

    // Combine text messages into one
    const combinedText = textMessages.join(' ');

    // Send typing indicator
    await sendSenderAction(senderId, 'typing_on', accessToken);

    // Get AI features
    const aiFeatures = await getAIFeatures(shopId);

    const mappedProducts: AIProduct[] = shopData.products.map(p => {
        const pp = p as unknown as {
            status?: AIProduct['status'];
            available_from?: string;
            pre_order_eta?: string;
            ai_instructions?: string;
        };
        return {
            id: p.id,
            name: p.name,
            description: p.description || undefined,
            price: p.price || 0,
            stock: p.stock ?? 0,
            variants: undefined,
            discount_percent: p.discount_percent ?? undefined,
            delivery_type: (p.delivery_type as AIProduct['delivery_type']) ?? undefined,
            delivery_fee: p.delivery_fee ? Number(p.delivery_fee) : undefined,
            // Lifecycle (#8/#9/#10) — fields may be undefined on legacy DBs
            status: pp.status,
            available_from: pp.available_from ?? null,
            pre_order_eta: pp.pre_order_eta ?? null,
            // Per-product AI training (#2)
            ai_instructions: pp.ai_instructions ?? null,
        };
    });

    try {
        let aiResponse: string = '';
        let imageAnalysisResult: string | null = null;

        // Process images first if any
        if (imageUrls.length > 0) {
            const planType = getPlanTypeFromSubscription({
                plan: billing?.plan || shopData.subscription_plan || 'starter',
                status: billing?.status || shopData.subscription_status || 'unpaid',
            });

            const productsForAnalysis = shopData.products.map(p => ({
                id: p.id,
                name: p.name,
                description: p.description || undefined,
            }));

            // Analyze the first image
            const imageAnalysis = await analyzeProductImageWithPlan(
                imageUrls[0],
                productsForAnalysis,
                planType,
                shopData.id
            );

            if (imageAnalysis.matchedProduct) {
                const matchedProduct = shopData.products.find(p =>
                    p.name.toLowerCase().includes(imageAnalysis.matchedProduct!.toLowerCase()) ||
                    imageAnalysis.matchedProduct!.toLowerCase().includes(p.name.toLowerCase())
                );

                if (matchedProduct) {
                    const sizeInfo = matchedProduct.variants ? `\n📏 ${matchedProduct.variants}` : '';
                    imageAnalysisResult = `🏷️ ${matchedProduct.name}\n💰 ${matchedProduct.price?.toLocaleString()}₮\n📦 ${matchedProduct.stock} ширхэг${sizeInfo}`;
                }
            }

            // If no match, describe what's in the image
            if (!imageAnalysisResult && imageAnalysis.description) {
                imageAnalysisResult = `Зурагт: ${imageAnalysis.description}`;
            }
        }

        // If there's text message, process with AI
        if (combinedText.trim()) {
            const intent = detectIntent(combinedText);
            const [previousHistory, activeCart] = await Promise.all([
                getChatHistory(shopId, customerId),
                getActiveCartForAI(shopId, customerId),
            ]);

            const response = await routeToAI(
                combinedText,
                {
                    shopId: shopData.id,
                    userId: userIdForShop,
                    customerId: customerId,
                    shopName: shopData.name,
                    shopDescription: shopData.description || undefined,
                    aiInstructions: shopData.ai_instructions || undefined,
                    aiEmotion: (shopData.ai_emotion || 'friendly') as AIEmotion,
                    aiAgentRole: (shopData as unknown as { ai_agent_role?: import('@/lib/ai/agents/types').AgentRole }).ai_agent_role,
                    aiAgentCapabilities: (shopData as unknown as { ai_agent_capabilities?: import('@/lib/ai/agents/types').AgentCapability[] }).ai_agent_capabilities,
                    aiAgentName: (shopData as unknown as { ai_agent_name?: string | null }).ai_agent_name ?? undefined,
                    customKnowledge: undefined,
                    // AI info-sharing controls (#5b/#5c). Columns may not exist
                    // in older DBs; cast through unknown so TypeScript stays
                    // happy and runtime safely returns undefined.
                    shopPhone: (shopData as unknown as { phone?: string }).phone || undefined,
                    shopAddress: (shopData as unknown as { address?: string }).address || undefined,
                    shopBusinessHours: (shopData as unknown as { business_hours?: string }).business_hours || undefined,
                    aiShareFlags: {
                        phone: (shopData as unknown as { ai_share_phone?: boolean }).ai_share_phone,
                        address: (shopData as unknown as { ai_share_address?: boolean }).ai_share_address,
                        hours: (shopData as unknown as { ai_share_hours?: boolean }).ai_share_hours,
                        policies: (shopData as unknown as { ai_share_policies?: boolean }).ai_share_policies,
                        description: (shopData as unknown as { ai_share_description?: boolean }).ai_share_description,
                    },
                    products: mappedProducts,
                    customerName: customer.name || undefined,
                    activeCart,
                    orderHistory: customer.total_orders || 0,
                    faqs: aiFeatures.faqs,
                    quickReplies: aiFeatures.quickReplies,
                    slogans: aiFeatures.slogans,
                    notifySettings: buildNotifySettings({
                        id: shopData.id,
                        name: shopData.name,
                        description: shopData.description ?? null,
                        ai_instructions: shopData.ai_instructions ?? null,
                        ai_emotion: (shopData.ai_emotion ?? null) as 'friendly' | 'professional' | 'enthusiastic' | 'calm' | 'playful' | null,
                        facebook_page_id: shopData.facebook_page_id ?? '',
                        products: mappedProducts,
                        notify_on_order: shopData.notify_on_order,
                        notify_on_contact: shopData.notify_on_contact,
                        notify_on_support: shopData.notify_on_support,
                        notify_on_cancel: shopData.notify_on_cancel,
                        subscription_plan: shopData.subscription_plan ?? null,
                        subscription_status: shopData.subscription_status ?? null,
                        token_usage_total: shopData.token_usage_total,
                    }),
                    subscription: {
                        plan: billing?.plan || shopData.subscription_plan || 'starter',
                        // Never default to 'active' — unpaid shops were already
                        // filtered by isAiAuthorized above.
                        status: billing?.status || shopData.subscription_status || 'unpaid',
                        trialEndsAt: billing?.trialEndsAt || shopData.trial_ends_at || undefined,
                        // DB-authoritative limit so AI enforcement matches the dashboard.
                        tokensLimit: billing?.tokensLimit ?? null,
                    },
                    messageCount: customer.message_count || 0,
                    tokenUsageTotal: billing?.tokensUsed ?? (shopData.token_usage_total || 0),
                },
                previousHistory
            );

            // CREDIT/SUBSCRIPTION LIMIT: AI credit дууссан (эсвэл багц
            // идэвхгүй) бол харилцагч руу дотоод billing мессеж ИЛГЭЭХГҮЙ.
            // Чимээгүй алгасна; эзэнд AIRouter-ээс push notification очно.
            if (response.limitReached) {
                logger.warn('AI credit/subscription limit reached — staying silent to customer', {
                    shopId: shopData.id,
                    usage: response.usage,
                });
                return;
            }

            aiResponse = response.text;

            // Process product images if AI requested
            await processAIResponse(response, senderId, accessToken);
        }

        // Combine responses
        let finalResponse = '';
        if (imageAnalysisResult && aiResponse) {
            finalResponse = `${imageAnalysisResult}\n\n${aiResponse}`;
        } else if (imageAnalysisResult) {
            finalResponse = imageAnalysisResult;
        } else if (aiResponse) {
            finalResponse = aiResponse;
        } else {
            finalResponse = generateFallbackResponse({ intent: 'GREETING', confidence: 0, entities: {} }, shopData.name, mappedProducts);
        }

        // Send response
        await sendTextMessage({
            recipientId: senderId,
            message: finalResponse,
            pageAccessToken: accessToken,
        });

        // Save to chat history (combined)
        const userMessageSummary = imageUrls.length > 0
            ? `[${imageUrls.length} зураг] ${combinedText}`.trim()
            : combinedText;

        const chatHistoryId = await saveChatHistory(shopId, customerId, userMessageSummary, finalResponse, 'BATCHED');
        // Зарын бизнест асуултыг сэдэв, зараар нь бүртгэнэ (бусдад no-op).
        if (combinedText) {
            await recordInquiry({
                shopId,
                customerId,
                businessType: (shopData as { business_type?: string | null }).business_type,
                message: combinedText,
                response: finalResponse,
                listings: mappedProducts,
                channel: 'dm',
                chatHistoryId,
            });
        }
        await syncLeadToHub(shopId, customerId);
        // Analytics only — billing is via AIRouter token/credit accounting
        await incrementMessageCount(customerId);

        logger.success(`Processed batch of ${messages.length} messages for sender ${senderId}`);

    } catch (error: unknown) {
        logger.error('Batch processing error:', { error });

        // Send fallback message
        await sendTextMessage({
            recipientId: senderId,
            message: generateFallbackResponse({ intent: 'GREETING', confidence: 0, entities: {} }, shopData.name, mappedProducts),
            pageAccessToken: accessToken,
        });
    }
}
