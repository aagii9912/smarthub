export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const UB_OFFSET = 8 * HOUR; // Улаанбаатар UTC+8, зуны цаггүй

const HTML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/** Telegram-ийн HTML parse_mode-д аюулгүй болгоно. */
export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"]/g, (c) => HTML_ENTITIES[c]);

export const money = (amount: number) => `${String(Math.round(amount)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}₮`;

const pad = (n: number) => String(n).padStart(2, '0');

/** Улаанбаатарын цагаар "2026.12.22 20:00". */
export function dateTime(value: string | number): string {
    const d = new Date(new Date(value).getTime() + UB_OFFSET);
    return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Улаанбаатарын цагаар `dayOffset` өдрийн дараах `hour` цаг. */
export function ubTime(now: number, dayOffset: number, hour: number): number {
    const midnight = Math.floor((now + UB_OFFSET) / DAY) * DAY - UB_OFFSET;
    return midnight + dayOffset * DAY + hour * HOUR;
}

/** Улаанбаатарын цагаар тухайн сарын эхлэл. */
export function monthStart(now: number): number {
    const d = new Date(now + UB_OFFSET);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - UB_OFFSET;
}

export const iso = (ms: number) => new Date(ms).toISOString();
