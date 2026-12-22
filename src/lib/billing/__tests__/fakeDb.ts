/**
 * Санах ойд ажилладаг жижиг Supabase орлуулагч.
 *
 * Төлбөр баталгаажуулах замууд хоорондоо ӨГӨГДЛӨӨР дамжин нөлөөлдөг (cron `paid`
 * болгосны дараа webhook юу хийх вэ), тиймээс дуудлага бүрт бэлдсэн хариу буцаадаг
 * mock хангалтгүй — төлөв хадгалдаг DB хэрэгтэй. Зөвхөн эдгээр тестэд хэрэглэгддэг
 * PostgREST-ийн дэд олонлогийг дэмжинэ. JSON зам (`metadata->>key`) ажиллана.
 */

export type Row = Record<string, unknown>;

interface Result {
    data: unknown;
    error: { message: string; code?: string } | null;
}

interface WriteLog {
    table: string;
    op: 'insert' | 'update' | 'upsert';
    payload: Row;
    ids: unknown[];
}

function read(row: Row, column: string): unknown {
    const [base, key] = column.split('->>');
    if (key === undefined) return row[base] ?? null;
    const value = (row[base] as Row | null | undefined)?.[key];
    return value === undefined || value === null ? null : String(value);
}

export class FakeDb {
    tables: Record<string, Row[]> = {};
    writes: WriteLog[] = [];
    private seq = 0;
    private failures: Array<{ table: string; op: string; skip: number }> = [];
    /** Production-ийн UNIQUE хязгаарлалтууд */
    private unique: Record<string, string> = { payments: 'qpay_invoice_id' };

    reset(tables: Record<string, Row[]>) {
        this.tables = structuredClone(tables);
        this.writes = [];
        this.failures = [];
        this.seq = 0;
    }

    /** `table`-ийн `op`-ыг `skip` удаа алгасаад, дараагийн `times` удаад нь алдаа буцаана */
    fail(table: string, op: 'select' | 'insert' | 'update', { times = 1, skip = 0 } = {}) {
        for (let i = 0; i < times; i++) this.failures.push({ table, op, skip });
    }

    private takeFailure(table: string, op: string): boolean {
        const next = this.failures.find((f) => f.table === table && f.op === op);
        if (!next) return false;
        if (next.skip > 0) {
            next.skip--;
            return false;
        }
        this.failures.splice(this.failures.indexOf(next), 1);
        return true;
    }

    row(table: string, id: string): Row {
        const found = this.tables[table]?.find((r) => r.id === id);
        if (!found) throw new Error(`${table}/${id} not found`);
        return found;
    }

    client = {
        from: (table: string) => this.query(table),
        rpc: async () => ({ data: null, error: null }),
        auth: { admin: { getUserById: async () => ({ data: { user: null }, error: null }) } },
    };

    private query(table: string) {
        const rows = (this.tables[table] ??= []);
        const filters: Array<(r: Row) => boolean> = [];
        const orders: Array<{ column: string; ascending: boolean }> = [];
        let op: 'select' | 'insert' | 'update' | 'upsert' = 'select';
        let payload: Row = {};
        let max = Infinity;

        const run = (): { rows: Row[]; error: Result['error'] } => {
            if (this.takeFailure(table, op)) return { rows: [], error: { message: 'injected failure' } };

            if (op === 'insert' || op === 'upsert') {
                const uniqueColumn = this.unique[table];
                if (uniqueColumn && rows.some((r) => r[uniqueColumn] === payload[uniqueColumn])) {
                    return { rows: [], error: { message: 'duplicate key value', code: '23505' } };
                }
                const inserted: Row = {
                    id: `${table}-new-${++this.seq}`,
                    created_at: new Date().toISOString(),
                    ...structuredClone(payload),
                };
                rows.push(inserted);
                this.writes.push({ table, op, payload, ids: [inserted.id] });
                return { rows: [structuredClone(inserted)], error: null };
            }

            let matched = rows.filter((r) => filters.every((f) => f(r)));
            if (op === 'update') {
                matched.forEach((r) => Object.assign(r, structuredClone(payload)));
                this.writes.push({ table, op, payload, ids: matched.map((r) => r.id) });
            }
            for (const { column, ascending } of [...orders].reverse()) {
                matched = [...matched].sort((a, b) => {
                    const diff = String(read(a, column) ?? '').localeCompare(String(read(b, column) ?? ''));
                    return ascending ? diff : -diff;
                });
            }
            return { rows: structuredClone(matched.slice(0, max)), error: null };
        };

        const one = async (required: boolean): Promise<Result> => {
            const { rows: found, error } = run();
            if (error) return { data: null, error };
            if (found.length > 1 || (required && found.length === 0)) {
                return { data: null, error: { message: `expected one row, got ${found.length}`, code: 'PGRST116' } };
            }
            return { data: found[0] ?? null, error: null };
        };

        const compare = (column: string, test: (value: string) => boolean) => {
            filters.push((r) => {
                const value = read(r, column);
                return value !== null && test(String(value));
            });
            return builder;
        };

        const builder = {
            select: () => builder,
            insert: (p: Row) => ((op = 'insert'), (payload = p), builder),
            update: (p: Row) => ((op = 'update'), (payload = p), builder),
            upsert: (p: Row) => ((op = 'upsert'), (payload = p), builder),
            eq: (column: string, value: unknown) => compare(column, (v) => v === String(value)),
            neq: (column: string, value: unknown) => compare(column, (v) => v !== String(value)),
            gt: (column: string, value: string) => compare(column, (v) => v > value),
            gte: (column: string, value: string) => compare(column, (v) => v >= value),
            lt: (column: string, value: string) => compare(column, (v) => v < value),
            in: (column: string, values: unknown[]) => compare(column, (v) => values.map(String).includes(v)),
            is: (column: string, value: null) => (filters.push((r) => read(r, column) === value), builder),
            not: (column: string, _operator: 'is', value: null) =>
                (filters.push((r) => read(r, column) !== value), builder),
            order: (column: string, options?: { ascending?: boolean }) =>
                (orders.push({ column, ascending: options?.ascending ?? true }), builder),
            limit: (n: number) => ((max = n), builder),
            single: () => one(true),
            maybeSingle: () => one(false),
            then: <T>(resolve: (r: Result) => T, reject?: (e: unknown) => T) =>
                Promise.resolve()
                    .then(() => {
                        const { rows: found, error } = run();
                        return { data: error ? null : found, error };
                    })
                    .then(resolve, reject),
        };
        return builder;
    }
}
