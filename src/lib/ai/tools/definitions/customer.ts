import { z } from 'zod';
import { ToolDefinition } from './core';

export const CollectContactSchema = z.object({
    phone: z.string().optional(),
    address: z.string().optional(),
    name: z.string().optional()
});
export type CollectContactArgs = z.infer<typeof CollectContactSchema>;

export const RequestHumanSupportSchema = z.object({
    reason: z.string()
});
export type RequestHumanSupportArgs = z.infer<typeof RequestHumanSupportSchema>;

export const RememberPreferenceSchema = z.object({
    key: z.string(),
    value: z.string()
});
export type RememberPreferenceArgs = z.infer<typeof RememberPreferenceSchema>;

/**
 * Lenient on purpose: the model sometimes sends numbers as strings ("200") or
 * a single district as a bare string. `normalizeLeadRequirements` cleans all of
 * it, so the schema only has to reject shapes that cannot be cleaned.
 */
const looseNumber = z.union([z.number(), z.string()]).optional().nullable();
export const SaveLeadRequirementsSchema = z.object({
    purpose: z.string().optional().nullable(),
    property_type: z.string().optional().nullable(),
    districts: z.union([z.array(z.string()), z.string()]).optional().nullable(),
    rooms: looseNumber,
    area_min: looseNumber,
    budget_min: looseNumber,
    budget_max: looseNumber,
    payment_method: z.string().optional().nullable(),
    timeline: z.string().optional().nullable(),
    note: z.string().optional().nullable(),
});
export type SaveLeadRequirementsArgs = z.infer<typeof SaveLeadRequirementsSchema>;

export const CUSTOMER_TOOLS: ToolDefinition[] = [
    {
        name: 'collect_contact_info',
        description: 'Save customer contact information when they provide phone number or delivery address for an order. Use this when customer shares their phone or address.',
        parameters: { type: 'object', properties: { phone: { type: 'string', description: 'Customer phone number (8 digits for Mongolia)' }, address: { type: 'string', description: 'Delivery address' }, name: { type: 'string', description: 'Customer name if provided' } }, required: [] },
        capabilities: ['sales', 'booking', 'lead_capture', 'support', 'information']
    },
    {
        name: 'request_human_support',
        description: 'Call this when customer explicitly asks to speak to a human, operator, administrative staff, or when you cannot help them.',
        parameters: { type: 'object', properties: { reason: { type: 'string', description: 'Reason for requesting human support' } }, required: ['reason'] },
        capabilities: ['sales', 'booking', 'lead_capture', 'support', 'information']
    },
    {
        name: 'remember_preference',
        description: 'Хэрэглэгчийн сонголтыг санах. Размер, өнгө, стиль гэх мэт хэлэхэд ашиглана.',
        parameters: { type: 'object', properties: { key: { type: 'string', description: 'Сонголтын төрөл (size, color, style, budget)' }, value: { type: 'string', description: 'Санах утга' } }, required: ['key', 'value'] },
        capabilities: ['sales', 'booking', 'lead_capture', 'support', 'information']
    },
    {
        name: 'save_lead_requirements',
        description: 'Сонирхогчийн хайж буй зүйлийн шаардлагыг хадгална. Хэрэглэгч өрөөний тоо, байршил, төсөв, төлбөрийн хэлбэр, хугацаа зэргийн АЛЬ НЭГИЙГ хэлэх бүрт дууд — зөвхөн хэлсэн талбаруудыг дамжуул, таамаглаж бүү бөглө. Менежер энэ мэдээллээр тохирох зарыг бэлдэнэ.',
        parameters: {
            type: 'object',
            properties: {
                purpose: { type: 'string', enum: ['buy', 'rent', 'invest'], description: 'buy = худалдаж авах, rent = түрээслэх, invest = хөрөнгө оруулалт' },
                property_type: { type: 'string', description: 'Хөрөнгийн төрөл: орон сууц, хаус, оффис, газар (авто бол марк / загвар)' },
                districts: { type: 'array', items: { type: 'string' }, description: 'Сонирхож буй дүүрэг / бүс. Жишээ: ["ХУД", "Зайсан"]' },
                rooms: { type: 'number', description: 'Өрөөний тоо' },
                area_min: { type: 'number', description: 'Хамгийн бага талбай, м²' },
                budget_min: { type: 'number', description: 'Төсвийн доод хязгаар ТӨГРӨГӨӨР, бүтэн тоо (150 сая → 150000000)' },
                budget_max: { type: 'number', description: 'Төсвийн дээд хязгаар ТӨГРӨГӨӨР, бүтэн тоо (200 сая → 200000000)' },
                payment_method: { type: 'string', enum: ['cash', 'mortgage', 'installment', 'barter', 'undecided'], description: 'cash = бэлнээр, mortgage = ипотек / банкны зээл, installment = хуваан төлөх, barter = бартер' },
                timeline: { type: 'string', description: 'Хэзээ авах гэж байгаа: "яаралтай", "3 сарын дотор", "зүгээр харж байгаа"' },
                note: { type: 'string', description: 'Бусад чухал шаардлага (давхар, зогсоол, сургуульд ойр ...)' },
            },
            required: [],
        },
        capabilities: ['lead_capture'],
        listingOnly: true,
    }
];
