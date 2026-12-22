'use client';

import { AlertTriangle, Copy, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Members } from '@/components/telegram/Members';
import { SetupSteps } from '@/components/telegram/SetupSteps';
import { TelegramLink } from '@/components/telegram/parts';
import { Button } from '@/components/ui/Button';
import { KPI } from '@/components/ui/KPI';
import { DashboardSkeleton } from '@/components/ui/LoadingSkeleton';
import { PageHero } from '@/components/ui/PageHero';
import { Toggle } from '@/components/ui/Toggle';
import { useLanguage } from '@/contexts/LanguageContext';
import { useTelegramChannel, useUpdateTelegramSettings, type TelegramState } from '@/hooks/useTelegramChannel';
import { dateTime, money } from '@/lib/telegram/format';

type Bot = NonNullable<TelegramState['bot']>;

function Selling({ bot, ready, canManage }: { bot: Bot; ready: boolean; canManage: boolean }) {
    const { t } = useLanguage();
    const update = useUpdateTelegramSettings();
    const link = `https://t.me/${bot.username}`;
    const copy = () =>
        navigator.clipboard.writeText(link).then(
            () => toast.success(t.telegram.copied),
            () => toast.error(t.telegram.error),
        );

    return (
        <section className="card-outlined hover:!bg-white/[0.02] p-4 md:p-5 flex flex-col gap-4 md:flex-row md:items-center">
            <div className="flex-1 flex items-center gap-4">
                <Toggle
                    aria-label={t.telegram.selling}
                    enabled={bot.is_selling}
                    disabled={!canManage || update.isPending || (!ready && !bot.is_selling)}
                    onChange={(is_selling) => update.mutate({ is_selling })}
                />
                <div>
                    <h2 className="text-[14px] font-semibold text-foreground">{t.telegram.selling}</h2>
                    <p className="text-[12px] text-muted-foreground mt-0.5">
                        {bot.is_selling ? t.telegram.sellingOn : ready ? t.telegram.sellingOff : t.telegram.sellingBlocked}
                    </p>
                </div>
            </div>
            {bot.is_selling && (
                <div className="flex flex-wrap items-center gap-3">
                    <div className="text-[12px]">
                        <div className="text-muted-foreground">{t.telegram.shareLink}</div>
                        <a href={link} target="_blank" rel="noopener noreferrer" className="text-foreground hover:underline">
                            t.me/{bot.username}
                        </a>
                    </div>
                    <Button variant="outline" size="sm" leftIcon={<Copy className="h-3.5 w-3.5" />} onClick={copy}>
                        {t.telegram.copy}
                    </Button>
                </div>
            )}
        </section>
    );
}

function Lessons({ state, bot }: { state: TelegramState; bot: Bot }) {
    const { t } = useLanguage();
    return (
        <section aria-labelledby="telegram-lessons" className="card-outlined hover:!bg-white/[0.02] p-4 md:p-5 flex flex-col gap-4">
            <div>
                <h2 id="telegram-lessons" className="text-[15px] font-semibold text-foreground">
                    {t.telegram.lessonsTitle}
                </h2>
                <p className="text-[13px] text-muted-foreground mt-1">{t.telegram.lessonsEmpty}</p>
            </div>
            {state.lessons.length > 0 && (
                <ul className="divide-y divide-white/[0.05]">
                    {state.lessons.map((lesson) => (
                        <li key={lesson.id} className="py-3">
                            <div className="text-[13px] font-medium text-foreground break-words">{lesson.title}</div>
                            <div className="text-[12px] text-muted-foreground tabular-nums">
                                {lesson.status === 'published' ? t.telegram.lessonPublished : t.telegram.lessonScheduled}:{' '}
                                {dateTime((lesson.published_at ?? lesson.publish_at)!)}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            <div>
                <TelegramLink href={`https://t.me/${bot.username}`}>
                    <Send className="h-4 w-4" /> {t.telegram.openBot}
                </TelegramLink>
            </div>
        </section>
    );
}

export default function TelegramPage() {
    const { t } = useLanguage();
    const { data: state, isLoading, refetch } = useTelegramChannel();

    if (isLoading) return <DashboardSkeleton />;
    if (!state)
        return (
            <div className="card-outlined p-6 flex flex-col items-start gap-3">
                <p className="text-sm text-foreground">{t.telegram.loadError}</p>
                <Button variant="outline" size="sm" onClick={() => refetch()}>
                    {t.common.retry}
                </Button>
            </div>
        );

    const { bot, stats } = state;
    const ready = !!bot?.private_channel && bot.owner_name !== null && !!bot.price && !!bot.course_name && state.payout.active;

    return (
        <div className="space-y-4 md:space-y-6 max-w-6xl pb-16">
            <PageHero title={t.telegram.title} subtitle={t.telegram.subtitle} />

            {bot?.problem && (
                <div role="alert" className="flex items-start gap-3 p-4 rounded-xl border border-amber-500/25 bg-amber-500/[0.06]">
                    <AlertTriangle className="h-4 w-4 text-amber-400 mt-0.5 shrink-0" />
                    <div className="text-[13px] text-amber-100/90">
                        <p className="font-semibold text-amber-100">{t.telegram.problem}</p>
                        <p className="mt-0.5 break-words">{bot.problem}</p>
                    </div>
                </div>
            )}

            {bot && <Selling bot={bot} ready={ready} canManage={state.can_manage} />}

            {ready && stats && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4 max-sm:[&_.syn-metric]:!text-lg">
                    <KPI label={t.telegram.statActive} value={Number(stats.active_count)} />
                    <KPI label={t.telegram.statExpiring} value={Number(stats.expiring_count)} />
                    <KPI label={t.telegram.statSales} value={Number(stats.month_sales)} />
                    <KPI label={t.telegram.statRevenue} value={money(Number(stats.month_revenue))} />
                </div>
            )}

            {bot && (ready || state.members.length > 0) && (
                <div className="grid gap-4 lg:grid-cols-[3fr_2fr] items-start">
                    <Members state={state} />
                    <Lessons state={state} bot={bot} />
                </div>
            )}

            {state.can_manage ? (
                <SetupSteps state={state} />
            ) : (
                <p className="text-[13px] text-muted-foreground">{t.telegram.readOnly}</p>
            )}
        </div>
    );
}
