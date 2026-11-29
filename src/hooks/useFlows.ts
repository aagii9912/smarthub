import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatFlow, FlowGraph, FlowTriggerType } from '@/lib/flows/types';

export interface FlowListItem {
    id: string;
    name: string;
    is_active: boolean;
    trigger_type: FlowTriggerType;
    trigger_keywords: string[];
    steps: number;
    updated_at: string;
}

export interface FlowStats {
    days: number;
    /** nodeId → хэдэн удаа орсон */
    entered: Record<string, number>;
    /** `nodeId:buttonId` → хэдэн удаа дарсан */
    clicked: Record<string, number>;
}

export interface FlowPatch {
    name?: string;
    is_active?: boolean;
    trigger_type?: FlowTriggerType;
    trigger_keywords?: string[];
    graph?: FlowGraph;
}

function shopHeaders(json = false): Record<string, string> {
    const shopId = (typeof window !== 'undefined' && localStorage.getItem('smarthub_active_shop_id')) || '';
    return { 'x-shop-id': shopId, ...(json ? { 'Content-Type': 'application/json' } : {}) };
}

async function readJson<T>(res: Response): Promise<T> {
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
        const details = Array.isArray(body?.details) ? `: ${body.details.join(', ')}` : '';
        throw new Error(`${body?.error || 'Алдаа гарлаа'}${details}`);
    }
    return body as T;
}

export function useFlows() {
    return useQuery({
        queryKey: ['flows', shopHeaders()['x-shop-id']],
        queryFn: async () =>
            readJson<{ flows: FlowListItem[]; needsMigration: boolean }>(
                await fetch('/api/dashboard/flows', { headers: shopHeaders() }),
            ),
    });
}

export function useFlow(id: string) {
    return useQuery({
        queryKey: ['flow', id],
        // Засварлаж байх үед арын refetch нь хадгалаагүй өөрчлөлтийг дарна.
        refetchOnWindowFocus: false,
        staleTime: Infinity,
        queryFn: async () =>
            readJson<{ flow: ChatFlow; stats: FlowStats }>(
                await fetch(`/api/dashboard/flows/${id}`, { headers: shopHeaders() }),
            ),
    });
}

export function useCreateFlow() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (input: { name: string; template: 'starter' | 'empty' }) =>
            readJson<{ id: string }>(
                await fetch('/api/dashboard/flows', {
                    method: 'POST',
                    headers: shopHeaders(true),
                    body: JSON.stringify(input),
                }),
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['flows'] }),
    });
}

export function useUpdateFlow() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, patch }: { id: string; patch: FlowPatch }) =>
            readJson<{ flow: ChatFlow; deactivated: number }>(
                await fetch(`/api/dashboard/flows/${id}`, {
                    method: 'PATCH',
                    headers: shopHeaders(true),
                    body: JSON.stringify(patch),
                }),
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['flows'] }),
    });
}

export function useDeleteFlow() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (id: string) =>
            readJson<{ success: boolean }>(
                await fetch(`/api/dashboard/flows/${id}`, { method: 'DELETE', headers: shopHeaders() }),
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['flows'] }),
    });
}
