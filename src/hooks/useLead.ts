import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LeadStageTag } from '@/lib/dashboard/leadStages';
import type { LeadActivity } from '@/lib/leads/activities';
import type { LeadProfile } from '@/lib/leads/leadProfile';

export interface LeadDetail {
    needsMigration: boolean;
    /** Vertmon Hub руу илгээсэн төлөв; холбоогүй дэлгүүрт null. */
    hub: { state: 'sent' | 'failed' | 'pending' | 'no_phone'; at: string | null } | null;
    stage: LeadStageTag | null;
    lastContactAt: string | null;
    value: number | null;
    lostReason: string | null;
    profile: LeadProfile;
    listings: Array<{ id: string; name: string; count: number; lastAt: string }>;
    questions: Array<{
        id: string;
        topic: string;
        question: string;
        answered: boolean;
        listing: string | null;
        createdAt: string;
    }>;
    activities: LeadActivity[];
}

function shopHeaders(json = false): Record<string, string> {
    const shopId = (typeof window !== 'undefined' && localStorage.getItem('smarthub_active_shop_id')) || '';
    return { 'x-shop-id': shopId, ...(json ? { 'Content-Type': 'application/json' } : {}) };
}

async function readJson<T>(res: Response): Promise<T> {
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || 'Алдаа гарлаа');
    return body as T;
}

export function useLead(customerId: string) {
    return useQuery({
        queryKey: ['lead', customerId],
        queryFn: async () =>
            readJson<LeadDetail>(await fetch(`/api/dashboard/customers/${customerId}/lead`, { headers: shopHeaders() })),
    });
}

export function useSetLeadStage(customerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (input: { stage: LeadStageTag | null; reason?: string | null; value?: number | null }) =>
            readJson<{ tags: string[]; stage: LeadStageTag | null; detailsSaved: boolean }>(
                await fetch(`/api/dashboard/customers/${customerId}/stage`, {
                    method: 'PUT',
                    headers: shopHeaders(true),
                    body: JSON.stringify(input),
                }),
            ),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['lead', customerId] });
            // Тайлангийн юүлүүр, гэрээний дүн шатнаас хамаарна.
            queryClient.invalidateQueries({ queryKey: ['lead-insights'] });
            queryClient.invalidateQueries({ queryKey: ['reports'] });
        },
    });
}

export function useAddLeadNote(customerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (body: string) =>
            readJson<{ activity: LeadActivity }>(
                await fetch(`/api/dashboard/customers/${customerId}/activities`, {
                    method: 'POST',
                    headers: shopHeaders(true),
                    body: JSON.stringify({ body }),
                }),
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['lead', customerId] }),
    });
}

/** Утсаар (платформоос гадуур) холбогдсоныг тэмдэглэнэ — дагалтын дараалал цэвэрлэгдэнэ. */
export function useMarkLeadContacted(customerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async () =>
            readJson<{ message: string }>(
                await fetch('/api/dashboard/customers', {
                    method: 'PATCH',
                    headers: shopHeaders(true),
                    body: JSON.stringify({ id: customerId, contacted: true }),
                }),
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['lead', customerId] }),
    });
}
