import { z } from 'zod';

export const connectTelegramBotSchema = z.object({
    token: z
        .string()
        .trim()
        .regex(/^\d{5,20}:[A-Za-z0-9_-]{30,100}$/, 'Token буруу байна. @BotFather-ийн өгсөн мөрийг бүтнээр нь хуулна уу.'),
});

export const updateTelegramSettingsSchema = z
    .object({
        course_name: z.string().trim().min(1, 'Нэрээ оруулна уу').max(80),
        price: z
            .number()
            .int('Үнэ бүхэл тоо байна')
            .min(100, 'Үнэ 100₮-өөс багагүй байна')
            .max(10_000_000, 'Үнэ хэт их байна'),
        period_days: z.number().int().min(1).max(366),
        support_username: z
            .string()
            .trim()
            .transform((value) => value.replace(/^@/, '') || null)
            .refine((value) => value === null || /^[A-Za-z0-9_]{5,32}$/.test(value), 'Telegram нэр буруу байна')
            .nullable(),
        is_selling: z.boolean(),
        reset_owner: z.literal(true),
        reset_channel: z.enum(['private', 'public']),
    })
    .partial()
    .strict();

export const telegramMemberActionSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('grant'),
        telegram_user_id: z.number().int().positive(),
        days: z.number().int().min(1).max(366),
    }),
    z.object({ action: z.literal('revoke'), telegram_user_id: z.number().int().positive() }),
]);

export type UpdateTelegramSettingsInput = z.infer<typeof updateTelegramSettingsSchema>;
export type TelegramMemberActionInput = z.infer<typeof telegramMemberActionSchema>;
