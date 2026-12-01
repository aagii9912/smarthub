'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import type { AgentRole, AgentCapability } from '@/lib/ai/agents/types';
import type { BusinessType } from '@/lib/constants/business-types';

interface ActiveShopAgent {
    role: AgentRole;
    capabilities: AgentCapability[];
    businessType: BusinessType | null;
    /**
     * `business_setup_data.category` for a realestate_auto shop (a dedicated
     * `realestate` shop is always 'realestate'):
     * 'realestate' | 'auto' | 'both'. Decides which attribute field set a NEW
     * listing defaults to. Null for every other business type.
     */
    listingCategory: 'realestate' | 'auto' | 'both' | null;
    name: string | null;
    isActive: boolean;
    loading: boolean;
}

const DEFAULT: ActiveShopAgent = {
    role: 'sales',
    capabilities: ['sales'],
    businessType: null,
    listingCategory: null,
    name: null,
    isActive: true,
    loading: true,
};

function readListingCategory(setup: unknown, businessType: unknown): ActiveShopAgent['listingCategory'] {
    // Тусдаа `realestate` багцад чиглэл асуудаггүй — үргэлж үл хөдлөх.
    if (businessType === 'realestate') return 'realestate';
    if (!setup || typeof setup !== 'object' || Array.isArray(setup)) return null;
    const c = (setup as Record<string, unknown>).category;
    return c === 'realestate' || c === 'auto' || c === 'both' ? c : null;
}

/**
 * Hook to read the current shop's AI agent role + capabilities.
 * Used by Sidebar / dashboard surfaces to conditionally render
 * capability-specific menu items.
 */
export function useActiveShopAgent(): ActiveShopAgent {
    const [state, setState] = useState<ActiveShopAgent>(DEFAULT);
    // Идэвхтэй дэлгүүрийн ганц эх сурвалж нь AuthContext. Өмнө нь mount болох мөчид
    // localStorage-ийг шууд уншдаг байсан тул AuthContext идэвхтэй дэлгүүрээ тогтоохоос
    // ӨМНӨ (эхний ачаалал, шинэ төхөөрөмж) x-shop-id-гүй хүсэлт явж, өөр дэлгүүрийн
    // business_type-аар цэс / dashboard зурагддаг байв.
    const { shop: activeShop, loading: authLoading } = useAuth();
    const activeShopId = activeShop?.id ?? '';

    useEffect(() => {
        if (authLoading) return;
        let cancelled = false;
        const shopId = activeShopId;

        const fetchShop = async () => {
            try {
                const headers: Record<string, string> = {};
                if (shopId) headers['x-shop-id'] = shopId;
                const res = await fetch('/api/shop', { headers });
                const data = await res.json();
                if (cancelled) return;
                const s = data?.shop ?? {};
                setState({
                    role: (s.ai_agent_role as AgentRole) || 'sales',
                    capabilities:
                        (s.ai_agent_capabilities as AgentCapability[]) ||
                        ['sales'],
                    businessType: (s.business_type as BusinessType) || null,
                    listingCategory: readListingCategory(s.business_setup_data, s.business_type),
                    name: (s.ai_agent_name as string) || null,
                    isActive: s.is_ai_active !== false,
                    loading: false,
                });
            } catch {
                if (!cancelled) setState({ ...DEFAULT, loading: false });
            }
        };

        fetchShop();

        return () => {
            cancelled = true;
        };
    }, [authLoading, activeShopId]);

    return state;
}
