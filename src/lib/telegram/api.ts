/** Telegram Bot API-ийн жижиг client. */

const API_BASE = 'https://api.telegram.org';
/** Serverless хүсэлтийн дотор үүнээс удаан хүлээхгүй, cron дараа дахина. */
const MAX_RETRY_AFTER_S = 5;

export class TelegramError extends Error {
    constructor(
        readonly method: string,
        /** 0 = сүлжээний алдаа */
        readonly code: number,
        readonly description: string,
    ) {
        super(`Telegram ${method}: ${code} ${description}`);
        this.name = 'TelegramError';
    }
}

export interface TelegramApi {
    call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
}

interface TelegramResponse<T> {
    ok: boolean;
    result: T;
    error_code?: number;
    description?: string;
    parameters?: { retry_after?: number };
}

export function createTelegram(token: string): TelegramApi {
    return {
        async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
            for (let attempt = 0; ; attempt++) {
                let body: TelegramResponse<T>;
                try {
                    const res = await fetch(`${API_BASE}/bot${token}/${method}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(params),
                        signal: AbortSignal.timeout(15_000),
                    });
                    body = await res.json();
                } catch (err: unknown) {
                    // URL дотор token байдаг тул анхны алдааг лог руу гаргахгүй.
                    throw new TelegramError(method, 0, `сүлжээний алдаа (${err instanceof Error ? err.name : 'unknown'})`);
                }
                if (body.ok) return body.result;

                const retryAfter = body.parameters?.retry_after ?? Infinity;
                if (body.error_code === 429 && retryAfter <= MAX_RETRY_AFTER_S && attempt < 2) {
                    await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
                    continue;
                }
                throw new TelegramError(method, body.error_code ?? 0, body.description ?? '');
            }
        },
    };
}

/** Хэрэглэгч ботыг блоклосон, эсвэл хэзээ ч эхлүүлээгүй: дахин илгээгээд нэмэргүй. */
export const isBlocked = (err: unknown) => err instanceof TelegramError && err.code === 403;

export const errorText = (err: unknown) =>
    err instanceof TelegramError ? err.description : err instanceof Error ? err.message : String(err);
