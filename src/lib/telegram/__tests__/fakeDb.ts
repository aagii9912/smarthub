/**
 * Telegram тестүүдэд зориулсан санах ойн Supabase. Зөвхөн энэ модулийн ашигладаг
 * query-г дэмжинэ. `payments` → 'paid' үеийн DB trigger-ийг мөн дуурайна
 * (жинхэнэ нь: supabase/migrations/20261222120000_telegram_paid_channel.sql).
 */
import { randomUUID } from 'crypto';

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

const DEFAULTS: Record<string, () => Row> = {
    telegram_bots: () => ({
        owner_telegram_id: null, owner_name: null, owner_link_code: null,
        private_channel_id: null, private_channel_title: null, private_invite_link: null,
        public_channel_id: null, public_channel_title: null, public_channel_username: null,
        course_name: null, price: null, period_days: 30, support_username: null,
        is_selling: false, last_error: null, last_error_at: null,
    }),
    telegram_subscriptions: () => ({ status: 'active', reminded_days: null, username: null, first_name: null }),
    telegram_orders: () => ({
        activated_at: null, delivered_at: null,
        delivery_claimed_at: new Date(0).toISOString(), last_check_at: new Date(0).toISOString(),
    }),
    telegram_lessons: () => ({
        title: null, description: null, custom_caption: false, status: 'draft',
        publish_at: null, claimed_at: null, published_at: null,
    }),
    payments: () => ({ status: 'pending', payment_type: 'order', order_id: null, qpay_invoice_id: null, metadata: {} }),
};

const ISO = /^\d{4}-\d\d-\d\dT/;
const comparable = (v: unknown) => (typeof v === 'string' && ISO.test(v) ? new Date(v).getTime() : v);
const compare = (a: unknown, b: unknown) => {
    const [x, y] = [comparable(a), comparable(b)] as [number, number];
    return x < y ? -1 : x > y ? 1 : 0;
};

export async function createFakeDb() {
    const tables: Record<string, Row[]> = {};
    const table = (name: string) => (tables[name] ??= []);
    let clock = Date.now() - 1000;

    const extend = (shopId: unknown, userId: unknown, days: number, username: unknown, firstName: unknown) => {
        const subs = table('telegram_subscriptions');
        let sub = subs.find((s) => s.shop_id === shopId && s.telegram_user_id === userId);
        if (!sub) {
            sub = { id: randomUUID(), ...DEFAULTS.telegram_subscriptions(), shop_id: shopId, telegram_user_id: userId, expires_at: new Date(0).toISOString() };
            subs.push(sub);
        }
        const from = Math.max(Date.now(), new Date(sub.expires_at as string).getTime());
        Object.assign(sub, {
            expires_at: new Date(from + days * 86_400_000).toISOString(),
            status: 'active',
            reminded_days: null,
            username: username ?? sub.username,
            first_name: firstName ?? sub.first_name,
        });
        return sub.expires_at;
    };

    const onPaid = (payment: Row) => {
        const order = table('telegram_orders').find((o) => o.payment_id === payment.id && o.activated_at === null);
        if (!order) return;
        order.activated_at = new Date().toISOString();
        extend(order.shop_id, order.telegram_user_id, order.days as number, order.username, order.first_name);
    };

    function query(name: string) {
        const filters: Filter[] = [];
        let op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
        let payload: Row = {};
        let conflict = '';
        let sort: { column: string; ascending: boolean } | null = null;
        let max = Infinity;
        let mode: 'many' | 'single' | 'maybe' = 'many';

        const insert = (): { rows: Row[]; error?: { code: string; message: string } } => {
            const row: Row = {
                id: randomUUID(),
                created_at: new Date((clock += 1)).toISOString(),
                ...DEFAULTS[name]?.(),
                ...payload,
            };
            const duplicate =
                name === 'telegram_lessons' &&
                table(name).some((r) => r.shop_id === row.shop_id && r.source_chat_id === row.source_chat_id && r.source_message_id === row.source_message_id);
            if (duplicate) return { rows: [], error: { code: '23505', message: 'duplicate key' } };
            table(name).push(row);
            return { rows: [row] };
        };

        const run = () => {
            let result: { rows: Row[]; error?: { code: string; message: string } };
            const matching = table(name).filter((row) => filters.every((f) => f(row)));
            if (op === 'insert') result = insert();
            else if (op === 'upsert') {
                const existing = table(name).find((r) => r[conflict] === payload[conflict]);
                result = existing ? { rows: [Object.assign(existing, payload)] } : insert();
            } else if (op === 'update') {
                for (const row of matching) {
                    const becomesPaid = name === 'payments' && row.payment_type === 'telegram' && payload.status === 'paid' && row.status !== 'paid';
                    Object.assign(row, payload);
                    if (becomesPaid) onPaid(row);
                }
                result = { rows: matching };
            } else if (op === 'delete') {
                tables[name] = table(name).filter((row) => !matching.includes(row));
                result = { rows: matching };
            } else {
                if (sort) matching.sort((a, b) => compare(a[sort!.column], b[sort!.column]) * (sort!.ascending ? 1 : -1));
                result = { rows: matching.slice(0, max) };
            }
            const rows = structuredClone(result.rows);
            if (result.error) return { data: null, error: result.error };
            if (mode === 'many') return { data: rows, error: null };
            if (rows.length > 1 || (mode === 'single' && !rows.length))
                return { data: null, error: { code: 'PGRST116', message: `${rows.length} rows` } };
            return { data: rows[0] ?? null, error: null };
        };

        const q = {
            select: () => q,
            insert: (row: Row) => ((op = 'insert'), (payload = row), q),
            update: (row: Row) => ((op = 'update'), (payload = row), q),
            upsert: (row: Row, opts: { onConflict: string }) => ((op = 'upsert'), (payload = row), (conflict = opts.onConflict), q),
            delete: () => ((op = 'delete'), q),
            eq: (c: string, v: unknown) => (filters.push((r) => compare(r[c], v) === 0 && r[c] !== null), q),
            is: (c: string, v: null) => (filters.push((r) => (r[c] ?? null) === v), q),
            not: (c: string, _is: 'is', v: null) => (filters.push((r) => (r[c] ?? null) !== v), q),
            in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
            gt: (c: string, v: unknown) => (filters.push((r) => compare(r[c], v) > 0), q),
            gte: (c: string, v: unknown) => (filters.push((r) => compare(r[c], v) >= 0), q),
            lt: (c: string, v: unknown) => (filters.push((r) => compare(r[c], v) < 0), q),
            lte: (c: string, v: unknown) => (filters.push((r) => compare(r[c], v) <= 0), q),
            order: (column: string, opts?: { ascending?: boolean }) => ((sort = { column, ascending: opts?.ascending ?? true }), q),
            limit: (n: number) => ((max = n), q),
            single: () => ((mode = 'single'), q),
            maybeSingle: () => ((mode = 'maybe'), q),
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
                Promise.resolve().then(run).then(resolve, reject),
        };
        return q;
    }

    const rpc = (name: string, args: Row) => {
        const run = () => {
            if (name === 'telegram_extend_subscription')
                return extend(args.p_shop_id, args.p_user_id, args.p_days as number, args.p_username, args.p_first_name);
            const now = Date.now();
            const live = table('telegram_subscriptions').map((s) => new Date(s.expires_at as string).getTime()).filter((t) => t > now);
            const paid = table('payments').filter((p) => p.payment_type === 'telegram' && p.status === 'paid');
            return {
                active_count: live.length,
                expiring_count: live.filter((t) => t <= now + 7 * 86_400_000).length,
                month_sales: paid.length,
                month_revenue: paid.reduce((sum, p) => sum + Number(p.amount), 0),
            };
        };
        const promise = Promise.resolve().then(() => ({ data: run(), error: null }));
        return Object.assign(promise, { single: () => promise });
    };

    return { from: query, rpc };
}
