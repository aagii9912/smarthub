'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, LayoutTemplate, Pencil, Plus, Trash2, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import { PageHero } from '@/components/ui/PageHero';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/Toggle';
import { DashboardSkeleton } from '@/components/ui/LoadingSkeleton';
import { useLanguage } from '@/contexts/LanguageContext';
import { useCreateFlow, useDeleteFlow, useFlows, useUpdateFlow, type FlowListItem } from '@/hooks/useFlows';

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export default function FlowsPage() {
    const { t } = useLanguage();
    const s = t.flows;
    const router = useRouter();
    const { data, isLoading } = useFlows();
    const create = useCreateFlow();
    const update = useUpdateFlow();
    const remove = useDeleteFlow();

    const createFlow = (template: 'starter' | 'empty') => {
        create.mutate(
            { name: s.defaultName, template },
            {
                onSuccess: ({ id }) => router.push(`/dashboard/flows/${id}`),
                onError: (e) => toast.error(errorText(e, s.saveFailed)),
            },
        );
    };

    const toggle = (flow: FlowListItem, active: boolean) => {
        update.mutate(
            { id: flow.id, patch: { is_active: active } },
            {
                onSuccess: (result) => {
                    if (result.deactivated > 0) {
                        toast.message(s.deactivatedOthers.replace('{count}', String(result.deactivated)));
                    }
                },
                onError: (e) => toast.error(errorText(e, s.saveFailed)),
            },
        );
    };

    const deleteFlow = (flow: FlowListItem) => {
        if (!window.confirm(s.deleteConfirm.replace('{name}', flow.name))) return;
        remove.mutate(flow.id, {
            onSuccess: () => toast.success(s.deleted),
            onError: (e) => toast.error(errorText(e, s.saveFailed)),
        });
    };

    const triggerLabel = (flow: FlowListItem) => {
        if (flow.trigger_type === 'keyword') {
            return `${s.triggerKeyword}${flow.trigger_keywords.length > 0 ? `: ${flow.trigger_keywords.join(', ')}` : ''}`;
        }
        return flow.trigger_type === 'first_message' ? s.triggerFirst : s.triggerManual;
    };

    if (isLoading) return <DashboardSkeleton />;

    const flows = data?.flows ?? [];
    const needsMigration = data?.needsMigration === true;

    return (
        <div className="space-y-6 max-w-[1100px] mx-auto">
            <PageHero
                eyebrow={s.eyebrow}
                title={s.title}
                subtitle={s.subtitle}
                actions={
                    !needsMigration && (
                        <div className="flex flex-wrap gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => createFlow('empty')}
                                disabled={create.isPending}
                                leftIcon={<Plus className="h-3.5 w-3.5" strokeWidth={2} />}
                            >
                                {s.createEmpty}
                            </Button>
                            <Button
                                size="sm"
                                onClick={() => createFlow('starter')}
                                loading={create.isPending}
                                leftIcon={<LayoutTemplate className="h-3.5 w-3.5" strokeWidth={2} />}
                            >
                                {s.createStarter}
                            </Button>
                        </div>
                    )
                }
            />

            {needsMigration && (
                <div className="card-outlined p-5 flex items-start gap-3">
                    <AlertTriangle className="h-5 w-5 shrink-0 text-[var(--gold)]" strokeWidth={1.75} />
                    <div>
                        <div className="text-[14px] font-semibold text-foreground">{s.migrationTitle}</div>
                        <div className="text-[12px] text-muted-foreground mt-1">{s.migrationDesc}</div>
                    </div>
                </div>
            )}

            {!needsMigration && flows.length === 0 && (
                <div className="card-outlined px-6 py-14 text-center flex flex-col items-center gap-3">
                    <div className="h-12 w-12 rounded-2xl bg-secondary flex items-center justify-center">
                        <Workflow className="h-5 w-5 text-white/50" strokeWidth={1.5} />
                    </div>
                    <div className="text-[15px] font-semibold text-foreground">{s.emptyTitle}</div>
                    <div className="text-[12.5px] text-muted-foreground max-w-[460px]">{s.emptyDesc}</div>
                </div>
            )}

            {flows.length > 0 && (
                <div className="space-y-3">
                    {flows.map((flow) => (
                        <div key={flow.id} className="card-outlined p-4 flex flex-col gap-3 sm:flex-row sm:items-center">
                            <Link href={`/dashboard/flows/${flow.id}`} className="flex-1 min-w-0 group">
                                <div className="text-[14px] font-semibold text-foreground truncate group-hover:underline">
                                    {flow.name}
                                </div>
                                <div className="text-[12px] text-muted-foreground mt-0.5 truncate">
                                    {triggerLabel(flow)} · {s.steps.replace('{count}', String(flow.steps))}
                                </div>
                            </Link>
                            <div className="flex items-center gap-3 shrink-0">
                                <Toggle
                                    enabled={flow.is_active}
                                    onChange={(value) => toggle(flow, value)}
                                    label={flow.is_active ? s.active : s.inactive}
                                    disabled={update.isPending}
                                    size="sm"
                                />
                                <Button
                                    variant="outline"
                                    size="sm"
                                    href={`/dashboard/flows/${flow.id}`}
                                    leftIcon={<Pencil className="h-3.5 w-3.5" strokeWidth={2} />}
                                >
                                    {s.edit}
                                </Button>
                                <button
                                    type="button"
                                    onClick={() => deleteFlow(flow)}
                                    disabled={remove.isPending}
                                    aria-label={s.delete}
                                    title={s.delete}
                                    className="p-2 rounded-md text-white/40 hover:text-[var(--status-danger)] hover:bg-white/[0.05] disabled:opacity-40"
                                >
                                    <Trash2 className="h-4 w-4" strokeWidth={1.75} />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
