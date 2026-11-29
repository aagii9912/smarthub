/**
 * ToolExecutor - Routes AI tool calls to domain-specific handlers
 * 
 * Handler files:
 *   - OrderHandlers:    create_order, cancel_order, update_order, check_order_status, checkout
 *   - CartHandlers:     add_to_cart, view_cart, remove_from_cart
 *   - CustomerHandlers: collect_contact_info, request_human_support, remember_preference, save_lead_requirements
 *   - ProductHandlers:  show_product_image, suggest_related_products, check_payment_status, log_complaint
 */

import { logger } from '@/lib/utils/logger';
import { z } from 'zod';
import type { ChatContext, ImageAction, ChatAction } from '@/types/ai';
import type {
    CreateOrderArgs,
    CollectContactArgs,
    RequestHumanSupportArgs,
    CancelOrderArgs,
    ShowProductImageArgs,
    AddToCartArgs,
    RemoveFromCartArgs,
    CheckoutArgs,
    RememberPreferenceArgs,
    SaveLeadRequirementsArgs,
    CheckPaymentArgs,
    CheckOrderStatusArgs,
    CheckDeliveryStatusArgs,
    LogComplaintArgs,
    SuggestRelatedProductsArgs,
    UpdateOrderArgs,
    BookAppointmentArgs,
    CancelAppointmentArgs,
    ToolName,
} from '../tools/definitions';
import type { AgentCapability } from '../agents/types';

// Handler imports — re-exported for backward compatibility
export { executeCreateOrder, executeCancelOrder, executeUpdateOrder, executeCheckOrderStatus, executeCheckout, executeCheckDeliveryStatus } from '../tools/handlers/OrderHandlers';
export { executeAddToCart, executeViewCart, executeRemoveFromCart, executeSendCheckoutLink } from '../tools/handlers/CartHandlers';
export { executeCollectContact, executeRequestSupport, executeRememberPreference, executeSaveLeadRequirements } from '../tools/handlers/CustomerHandlers';
export { executeShowProductImage, executeSuggestRelatedProducts, executeCheckPaymentStatus, executeLogComplaint } from '../tools/handlers/ProductHandlers';
export { executeBookAppointment, executeListAppointments, executeCancelAppointment } from '../tools/handlers/AppointmentHandlers';

// Also import for local use in executeTool router
import { executeCreateOrder, executeCancelOrder, executeUpdateOrder, executeCheckOrderStatus, executeCheckout, executeCheckDeliveryStatus } from '../tools/handlers/OrderHandlers';
import { executeAddToCart, executeViewCart, executeRemoveFromCart, executeSendCheckoutLink } from '../tools/handlers/CartHandlers';
import { executeCollectContact, executeRequestSupport, executeRememberPreference, executeSaveLeadRequirements } from '../tools/handlers/CustomerHandlers';
import { executeShowProductImage, executeSuggestRelatedProducts, executeCheckPaymentStatus, executeLogComplaint } from '../tools/handlers/ProductHandlers';
import { executeBookAppointment, executeListAppointments, executeCancelAppointment } from '../tools/handlers/AppointmentHandlers';
import {
    CreateOrderSchema, CancelOrderSchema, CheckOrderStatusSchema, UpdateOrderSchema, CheckDeliveryStatusSchema,
    AddToCartSchema, ViewCartSchema, RemoveFromCartSchema, CheckoutSchema, SendCheckoutLinkSchema,
    CollectContactSchema, RequestHumanSupportSchema, RememberPreferenceSchema, SaveLeadRequirementsSchema,
    ShowProductImageSchema, SuggestRelatedProductsSchema, CheckPaymentStatusSchema, LogComplaintSchema,
    BookAppointmentSchema, ListAppointmentsSchema, CancelAppointmentSchema
} from '../tools/definitions';

const TOOL_SCHEMAS: Record<string, z.ZodTypeAny> = {
    create_order: CreateOrderSchema,
    cancel_order: CancelOrderSchema,
    check_order_status: CheckOrderStatusSchema,
    update_order: UpdateOrderSchema,
    check_delivery_status: CheckDeliveryStatusSchema,
    add_to_cart: AddToCartSchema,
    view_cart: ViewCartSchema,
    remove_from_cart: RemoveFromCartSchema,
    checkout: CheckoutSchema,
    send_checkout_link: SendCheckoutLinkSchema,
    collect_contact_info: CollectContactSchema,
    request_human_support: RequestHumanSupportSchema,
    remember_preference: RememberPreferenceSchema,
    save_lead_requirements: SaveLeadRequirementsSchema,
    show_product_image: ShowProductImageSchema,
    suggest_related_products: SuggestRelatedProductsSchema,
    check_payment_status: CheckPaymentStatusSchema,
    log_complaint: LogComplaintSchema,
    book_appointment: BookAppointmentSchema,
    list_appointments: ListAppointmentsSchema,
    cancel_appointment: CancelAppointmentSchema
};

/**
 * Result of tool execution
 */
export interface ToolExecutionResult {
    success: boolean;
    message?: string;
    error?: string;
    data?: Record<string, unknown>;
    imageAction?: ImageAction;
    quickReplies?: Array<{ title: string; payload: string }>;
    actions?: ChatAction[];
}

/**
 * Tool execution context
 */
export interface ToolExecutionContext {
    shopId: string;
    customerId?: string;
    customerName?: string;
    products: ChatContext['products'];
    notifySettings?: ChatContext['notifySettings'];
    /**
     * The shop's active agent capabilities, as resolved by AIRouter. Handlers
     * shared between archetypes need this to avoid steering the model toward a
     * tool it was never given — e.g. `collect_contact_info` must not tell a
     * үл хөдлөх lead agent to register an order. Absent → assume sales, which
     * preserves the historical commerce-only behaviour.
     */
    capabilities?: AgentCapability[];
    /**
     * Set of `${productId}|${sortedVariantSpecsJSON}` keys that already had
     * an `add_to_cart` succeed during this AIRouter reply. Lets the cart
     * handler ignore an immediate duplicate call (the model occasionally re-fires
     * the same tool inside its multi-iteration loop, which would otherwise
     * double the cart quantity).
     */
    addToCartKeys?: Set<string>;
}

/**
 * Main tool executor - routes to appropriate handler
 */
export async function executeTool(
    toolName: ToolName,
    args: unknown,
    context: ToolExecutionContext
): Promise<ToolExecutionResult> {
    try {
        const schema = TOOL_SCHEMAS[toolName];
        let validatedArgs = args;

        if (schema) {
            try {
                validatedArgs = schema.parse(args || {});
            } catch (validationError) {
                const errMsg = validationError instanceof Error ? validationError.message : String(validationError);
                logger.warn(`Validation failed for tool ${toolName}:`, { error: errMsg, args });
                return { success: false, error: `Invalid arguments provided: ${errMsg}` };
            }
        }

        switch (toolName) {
            // Order handlers
            case 'create_order':
                return await executeCreateOrder(validatedArgs as CreateOrderArgs, context);
            case 'cancel_order':
                return await executeCancelOrder(validatedArgs as CancelOrderArgs, context);
            case 'check_order_status':
                return await executeCheckOrderStatus(validatedArgs as CheckOrderStatusArgs, context);
            case 'checkout':
                return await executeCheckout(validatedArgs as CheckoutArgs, context);
            case 'update_order':
                return await executeUpdateOrder(validatedArgs as UpdateOrderArgs, context);
            case 'check_delivery_status':
                return await executeCheckDeliveryStatus(validatedArgs as CheckDeliveryStatusArgs, context);

            // Cart handlers
            case 'add_to_cart':
                return await executeAddToCart(validatedArgs as AddToCartArgs, context);
            case 'view_cart':
                return await executeViewCart(context);
            case 'remove_from_cart':
                return await executeRemoveFromCart(validatedArgs as RemoveFromCartArgs, context);
            case 'send_checkout_link':
                return await executeSendCheckoutLink(context);

            // Customer handlers
            case 'collect_contact_info':
                return await executeCollectContact(validatedArgs as CollectContactArgs, context);
            case 'request_human_support':
                return await executeRequestSupport(validatedArgs as RequestHumanSupportArgs, context);
            case 'remember_preference':
                return await executeRememberPreference(validatedArgs as RememberPreferenceArgs, context);
            case 'save_lead_requirements':
                return await executeSaveLeadRequirements(validatedArgs as SaveLeadRequirementsArgs, context);

            // Product & analytics handlers
            case 'show_product_image':
                return executeShowProductImage(validatedArgs as ShowProductImageArgs, context);
            case 'suggest_related_products':
                return await executeSuggestRelatedProducts(validatedArgs as SuggestRelatedProductsArgs, context);
            case 'check_payment_status':
                return await executeCheckPaymentStatus(validatedArgs as CheckPaymentArgs, context);
            case 'log_complaint':
                return await executeLogComplaint(validatedArgs as LogComplaintArgs, context);

            // Appointment handlers
            case 'book_appointment':
                return await executeBookAppointment(validatedArgs as BookAppointmentArgs, context);
            case 'list_appointments':
                return await executeListAppointments(context);
            case 'cancel_appointment':
                return await executeCancelAppointment(validatedArgs as CancelAppointmentArgs, context);

            default:
                return { success: false, error: `Unknown tool: ${toolName}` };
        }
    } catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        logger.error(`Tool execution error (${toolName}):`, { error: errorMessage });
        return { success: false, error: errorMessage };
    }
}
