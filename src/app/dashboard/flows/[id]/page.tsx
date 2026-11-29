'use client';

import { use } from 'react';
import Link from 'next/link';
import { ReactFlowProvider } from '@xyflow/react';
import { DashboardSkeleton } from '@/components/ui/LoadingSkeleton';
import { useLanguage } from '@/contexts/LanguageContext';
import { useFlow } from '@/hooks/useFlows';
import { FlowEditor } from '@/components/flows/FlowEditor';

export default function FlowEditorPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = use(params);
    const { t } = useLanguage();
    const { data, isLoading, isError } = useFlow(id);

    if (isLoading) return <DashboardSkeleton />;

    if (isError || !data) {
        return (
            <div className="card-outlined px-6 py-14 text-center space-y-3 max-w-[520px] mx-auto">
                <div className="text-[15px] font-semibold text-foreground">{t.flows.notFound}</div>
                <Link href="/dashboard/flows" className="text-[13px] text-[var(--brand-indigo)] hover:underline">
                    {t.flows.back}
                </Link>
            </div>
        );
    }

    return (
        // key: өөр урсгал руу шилжихэд засварлагчийн дотоод төлөв шинээр эхэлнэ.
        <ReactFlowProvider key={data.flow.id}>
            <FlowEditor flow={data.flow} stats={data.stats} />
        </ReactFlowProvider>
    );
}
