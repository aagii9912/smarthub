import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LeadInsights } from '@/lib/leads/insights';

type Period = 'today' | 'week' | 'month' | 'year';

export type LeadInsightsResponse =
    | { period: Period; available: false }
    | { period: Period; available: true; needsMigration: true }
    | ({
          period: Period;
          periodStart: string;
          available: true;
          needsMigration: false;
          allTimeInquiries: number;
          hasHistory: boolean;
          truncated: boolean;
      } & LeadInsights);

function activeShopId(): string {
    return (typeof window !== 'undefined' && localStorage.getItem('smarthub_active_shop_id')) || '';
}

/**
 * Зарын бизнесийн гүнзгий тайлан. `enabled`-ийг дуудагч нь дэлгүүр зарын бизнес
 * мөн гэдгийг мэдсэний дараа асаана — бусад дэлгүүрт хүсэлт огт явахгүй.
 */
export function useLeadInsights(period: Period, enabled: boolean) {
    const shopId = activeShopId();
    return useQuery({
        queryKey: ['lead-insights', shopId, period],
        enabled,
        queryFn: async (): Promise<LeadInsightsResponse> => {
            const res = await fetch(`/api/dashboard/reports/lead-insights?period=${period}`, {
                headers: { 'x-shop-id': shopId },
            });
            if (!res.ok) throw new Error('Failed to fetch lead insights');
            return res.json();
        },
    });
}

/** Хуучин ярианы түүхийг сэдвээр ангилж нөхнө (идемпотент). */
export function useBackfillInquiries() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (): Promise<{ scanned: number; inserted: number }> => {
            const res = await fetch('/api/dashboard/leads/inquiries/backfill', {
                method: 'POST',
                headers: { 'x-shop-id': activeShopId() },
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body?.error || 'Backfill failed');
            return body;
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['lead-insights'] });
        },
    });
}
