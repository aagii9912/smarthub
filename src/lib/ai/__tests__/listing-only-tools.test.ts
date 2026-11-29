/**
 * `listingOnly` tool-ууд зөвхөн зарын бизнест (үл хөдлөх, авто) AI-д очно.
 * Сургалтын төв lead_capture role-ыг хуваалцдаг ч "өрөө / дүүрэг / ипотек"
 * асуудаг tool-ыг авах ёсгүй.
 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({ supabaseAdmin: vi.fn() }));
vi.mock('@/lib/utils/logger', () => ({
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

import { getToolsForAgent } from '../AIRouter';

const names = (businessType: string | null, role: 'lead_capture' | 'hybrid' | 'sales' = 'lead_capture') =>
    getToolsForAgent({
        plan: 'starter',
        role,
        capabilities: role === 'hybrid' ? ['lead_capture', 'information'] : [role],
        businessType,
    }).map((t) => t.name);

describe('listingOnly tool gating', () => {
    it('үл хөдлөхийн дэлгүүрт save_lead_requirements очно', () => {
        expect(names('realestate')).toContain('save_lead_requirements');
        expect(names('realestate_auto')).toContain('save_lead_requirements');
    });

    it('hybrid (lead_capture + information) role-д мөн очно', () => {
        expect(names('realestate', 'hybrid')).toContain('save_lead_requirements');
    });

    it('зарын бизнес биш лид дэлгүүрт очихгүй', () => {
        expect(names('education')).not.toContain('save_lead_requirements');
        expect(names(null)).not.toContain('save_lead_requirements');
    });

    it('sales role-д хэзээ ч очихгүй', () => {
        expect(names('realestate', 'sales')).not.toContain('save_lead_requirements');
    });

    it('бусад lead tool-д нөлөөлөхгүй', () => {
        expect(names('education')).toContain('collect_contact_info');
        expect(names('education')).toContain('remember_preference');
    });
});
