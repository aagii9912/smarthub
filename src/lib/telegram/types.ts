import type { SupabaseClient } from '@supabase/supabase-js';
import type { TelegramApi } from './api';

/** `telegram_bots` мөр. `bot_token`, `webhook_secret`-ийг хэзээ ч client руу буцаахгүй. */
export interface TelegramBotRow {
    id: string;
    shop_id: string;
    bot_id: number;
    bot_username: string;
    bot_token: string;
    webhook_secret: string;
    owner_telegram_id: number | null;
    owner_name: string | null;
    owner_link_code: string | null;
    private_channel_id: number | null;
    private_channel_title: string | null;
    private_invite_link: string | null;
    public_channel_id: number | null;
    public_channel_title: string | null;
    public_channel_username: string | null;
    course_name: string | null;
    price: number | null;
    period_days: number;
    support_username: string | null;
    is_selling: boolean;
    last_error: string | null;
    last_error_at: string | null;
}

export interface TelegramSubscriptionRow {
    id: string;
    shop_id: string;
    telegram_user_id: number;
    username: string | null;
    first_name: string | null;
    expires_at: string;
    status: 'active' | 'expired';
    reminded_days: number | null;
}

export interface TelegramLessonRow {
    id: string;
    shop_id: string;
    title: string | null;
    description: string | null;
    custom_caption: boolean;
    source_chat_id: number;
    source_message_id: number;
    status: 'draft' | 'scheduled' | 'publishing' | 'published' | 'cancelled';
    publish_at: string | null;
    published_at: string | null;
}

/** Нэг ботын ажлын орчин. */
export interface TelegramContext {
    db: SupabaseClient;
    tg: TelegramApi;
    bot: TelegramBotRow;
    /** Энэ ажиллагааны явцад эзэнд мэдэгдэх асуудал гарсан эсэх. */
    hadProblem: boolean;
}

// ── Telegram Bot API-ийн бидний хэрэглэдэг хэсэг ──

export interface TgUser {
    id: number;
    username?: string;
    first_name?: string;
}

export interface TgChat {
    id: number;
    type: 'private' | 'group' | 'supergroup' | 'channel';
    title?: string;
    username?: string;
}

export interface TgMessage {
    message_id: number;
    from?: TgUser;
    chat: TgChat;
    text?: string;
    caption?: string;
    [key: string]: unknown;
}

export interface TgUpdate {
    update_id: number;
    message?: TgMessage;
    callback_query?: { id: string; from: TgUser; data?: string };
    chat_join_request?: { chat: TgChat; from: TgUser; user_chat_id: number };
    my_chat_member?: {
        chat: TgChat;
        from: TgUser;
        new_chat_member: {
            status: string;
            can_post_messages?: boolean;
            can_invite_users?: boolean;
            can_restrict_members?: boolean;
        };
    };
}

export type InlineKeyboard = { text: string; url?: string; callback_data?: string }[][];
