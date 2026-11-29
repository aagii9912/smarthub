'use client';

import Link from 'next/link';
import { toast } from 'sonner';
import {
    MessageCircleQuestion,
    Users,
    Bot,
    CalendarCheck,
    Handshake,
    Banknote,
    AlertTriangle,
    History,
    ArrowRight,
} from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { cn } from '@/lib/utils';
import { useBackfillInquiries, useLeadInsights } from '@/hooks/useLeadInsights';
import { formatMnt } from '@/lib/leads/leadProfile';
import { LEAD_LOST_TAG, LEAD_WON_TAG } from '@/lib/dashboard/leadStages';
import type { CountRow, QuestionStat } from '@/lib/leads/insights';
import { Bar, StatCard } from './OperationsReport';

type Period = 'today' | 'week' | 'month' | 'year';

const fill = (template: string, values: Record<string, string | number>) =>
    template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));

function Section({
    title,
    subtitle,
    action,
    className,
    children,
}: {
    title: string;
    subtitle?: string;
    action?: React.ReactNode;
    className?: string;
    children: React.ReactNode;
}) {
    return (
        <div className={cn('card-outlined p-5', className)}>
            <div className="flex items-start justify-between gap-x-3 gap-y-2 mb-4 flex-wrap">
                <div className="min-w-0 basis-[240px] grow">
                    <div className="text-[15px] font-semibold text-foreground">{title}</div>
                    {subtitle && <div className="text-[12px] text-muted-foreground mt-0.5">{subtitle}</div>}
                </div>
                {action}
            </div>
            {children}
        </div>
    );
}

function Empty({ children }: { children: React.ReactNode }) {
    return <div className="py-6 text-center text-[12px] text-muted-foreground">{children}</div>;
}

function QuestionList({ rows, timesLabel, topicLabel }: { rows: QuestionStat[]; timesLabel: string; topicLabel: (t: string) => string }) {
    return (
        <ul className="divide-y divide-border/60">
            {rows.map((q) => (
                <li key={`${q.topic}:${q.question}`} className="py-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <div className="text-[13px] text-foreground break-words">«{q.question}»</div>
                        <div className="text-[11px] text-white/40 mt-0.5">{topicLabel(q.topic)}</div>
                    </div>
                    <span className="shrink-0 text-[12px] font-semibold text-foreground tabular-nums">
                        {fill(timesLabel, { count: q.count })}
                    </span>
                </li>
            ))}
        </ul>
    );
}

function DemandBars({
    title,
    rows,
    label,
    supplyLabel,
    noSupplyLabel,
    tone,
}: {
    title?: string;
    rows: CountRow[];
    label?: (key: string) => string;
    supplyLabel?: string;
    noSupplyLabel?: string;
    tone: string;
}) {
    if (rows.length === 0) return null;
    const max = Math.max(1, ...rows.map((r) => r.count));
    return (
        <div>
            {title && (
                <div className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground font-semibold mb-3">{title}</div>
            )}
            <div className="space-y-3">
                {rows.map((r) => (
                    <div key={r.key}>
                        <Bar label={label ? label(r.key) : r.key} value={r.count} pct={Math.round((r.count / max) * 100)} tone={tone} />
                        {/* Эрэлт байгаа атал зар байхгүй бол улаанаар — нөөцийн цоорхой. */}
                        {r.supply !== undefined && supplyLabel && noSupplyLabel && (
                            <div className={cn('text-[10.5px] mt-1', r.supply === 0 ? 'text-[var(--status-danger)]' : 'text-white/40')}>
                                {r.supply === 0 ? noSupplyLabel : fill(supplyLabel, { count: r.supply })}
                            </div>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}

function HoursChart({ hours, peakLabel }: { hours: number[]; peakLabel: string }) {
    const max = Math.max(1, ...hours);
    const peak = hours.indexOf(Math.max(...hours));
    return (
        <div>
            <div className="flex items-end gap-[3px] h-[96px]">
                {hours.map((count, h) => (
                    <div key={h} className="flex-1 h-full flex items-end" title={`${String(h).padStart(2, '0')}:00 — ${count}`}>
                        <div
                            className="w-full rounded-t-sm transition-all duration-500"
                            style={{
                                height: `${Math.max((count / max) * 100, count > 0 ? 6 : 2)}%`,
                                backgroundColor: h === peak && count > 0 ? 'var(--gold)' : 'var(--brand-indigo)',
                                opacity: count > 0 ? 1 : 0.25,
                            }}
                        />
                    </div>
                ))}
            </div>
            <div className="flex justify-between text-[9px] text-white/35 mt-1.5 tabular-nums">
                <span>00</span>
                <span>06</span>
                <span>12</span>
                <span>18</span>
                <span>23</span>
            </div>
            {hours[peak] > 0 && (
                <div className="text-[12px] text-muted-foreground mt-3">
                    {peakLabel}:{' '}
                    <span className="text-foreground font-semibold tabular-nums">
                        {String(peak).padStart(2, '0')}:00–{String((peak + 1) % 24).padStart(2, '0')}:00
                    </span>
                </div>
            )}
        </div>
    );
}

/**
 * Зарын бизнесийн (үл хөдлөх, авто) гүнзгий тайлан — ерөнхий `LeadReport`-ын
 * доор гарна. Өгөгдөл: `listing_inquiries` + `customers.lead_profile`.
 */
export function LeadInsightsReport({ period }: { period: Period }) {
    const { t } = useLanguage();
    const s = t.leadInsights;
    const { data, isLoading } = useLeadInsights(period, true);
    const backfill = useBackfillInquiries();

    const runBackfill = () => {
        backfill.mutate(undefined, {
            onSuccess: (r) => toast.success(fill(s.backfillDone, { scanned: r.scanned, inserted: r.inserted })),
            onError: (e) => toast.error(e instanceof Error && e.message ? e.message : s.backfillFailed),
        });
    };

    if (isLoading || !data || !data.available) return null;

    const header = (
        <div>
            <div className="text-[17px] font-semibold text-foreground">{s.title}</div>
            <div className="text-[12px] text-muted-foreground mt-0.5">{s.subtitle}</div>
        </div>
    );

    if (data.needsMigration) {
        return (
            <div className="space-y-4">
                {header}
                <div className="card-outlined p-5 flex items-start gap-3">
                    <AlertTriangle className="h-5 w-5 shrink-0 text-[var(--gold)]" strokeWidth={1.75} />
                    <div>
                        <div className="text-[14px] font-semibold text-foreground">{s.migrationTitle}</div>
                        <div className="text-[12px] text-muted-foreground mt-1">{s.migrationDesc}</div>
                    </div>
                </div>
            </div>
        );
    }

    const topicLabel = (topic: string) => (s.topics as Record<string, string>)[topic] ?? topic;
    const paymentLabel = (key: string) => (s.payments as Record<string, string>)[key] ?? key;
    const sum = data.summary;
    const maxTopic = Math.max(1, ...data.topics.map((x) => x.count));
    const funnelMax = Math.max(1, ...data.funnel.stages.map((x) => x.count));
    const hasDemand =
        data.demand.byDistrict.length + data.demand.byRooms.length + data.demand.byBudget.length + data.demand.byPayment.length > 0;

    // Хэзээ ч асуулт бүртгэгдээгүй атал хуучин яриа байвал — эхлээд түүнийг оруулъя.
    const offerBackfill = data.allTimeInquiries === 0 && data.hasHistory;

    return (
        <div className="space-y-6">
            <div className="flex items-end justify-between gap-3 flex-wrap">
                {header}
                {!offerBackfill && data.hasHistory && (
                    <button
                        type="button"
                        onClick={runBackfill}
                        disabled={backfill.isPending}
                        className="inline-flex items-center gap-1.5 text-[11.5px] text-white/45 hover:text-white/80 transition-colors disabled:opacity-50"
                    >
                        <History className="h-3.5 w-3.5" strokeWidth={1.75} />
                        {backfill.isPending ? s.backfillRunning : s.backfillAgain}
                    </button>
                )}
            </div>

            {offerBackfill && (
                <div className="card-outlined card-featured p-5 flex items-start justify-between gap-4 flex-wrap">
                    <div className="min-w-0 max-w-[620px]">
                        <div className="text-[14px] font-semibold text-foreground">{s.backfillTitle}</div>
                        <div className="text-[12px] text-muted-foreground mt-1">{s.backfillDesc}</div>
                    </div>
                    <button
                        type="button"
                        onClick={runBackfill}
                        disabled={backfill.isPending}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--brand-indigo)] text-white text-[12.5px] font-semibold disabled:opacity-60"
                    >
                        <History className="h-4 w-4" strokeWidth={1.75} />
                        {backfill.isPending ? s.backfillRunning : s.backfillButton}
                    </button>
                </div>
            )}

            {/* ─── Гол тоонууд ─── */}
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                <StatCard icon={MessageCircleQuestion} label={s.kpiInquiries} value={sum.inquiries} tone="var(--brand-indigo)" featured />
                <StatCard icon={Users} label={s.kpiAskers} value={sum.askers} tone="var(--brand-violet-500)" />
                <StatCard icon={Bot} label={s.kpiAnswered} value={sum.inquiries > 0 ? `${sum.answeredPct}%` : '—'} tone="var(--status-success)" />
                <StatCard icon={CalendarCheck} label={s.kpiViewings} value={sum.viewings} tone="var(--brand-cyan)" />
                <StatCard icon={Handshake} label={s.kpiWon} value={sum.won} tone="var(--gold)" />
                <StatCard icon={Banknote} label={s.kpiWonValue} value={sum.wonValue > 0 ? formatMnt(sum.wonValue) : '—'} tone="var(--gold)" />
            </div>

            {data.truncated && <div className="text-[11.5px] text-[var(--gold)]">{s.truncated}</div>}

            {/* ─── Юу асуусан бэ ─── */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Section title={s.topicsTitle} subtitle={s.topicsSubtitle}>
                    {data.topics.length === 0 ? (
                        <Empty>{s.empty}</Empty>
                    ) : (
                        <div className="space-y-4">
                            {data.topics.map((topic) => (
                                <div key={topic.topic}>
                                    <Bar
                                        label={`${topicLabel(topic.topic)} · ${topic.pct}%`}
                                        value={topic.count}
                                        pct={Math.round((topic.count / maxTopic) * 100)}
                                        tone="var(--brand-indigo)"
                                    />
                                    {topic.examples.length > 0 && (
                                        <div className="text-[11px] text-white/40 mt-1.5 leading-relaxed break-words">
                                            {topic.examples.map((e) => `«${e}»`).join('  ·  ')}
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </Section>

                <div className="space-y-4">
                    <Section title={s.topQuestionsTitle}>
                        {data.topQuestions.length === 0 ? (
                            <Empty>{s.empty}</Empty>
                        ) : (
                            <QuestionList rows={data.topQuestions} timesLabel={s.times} topicLabel={topicLabel} />
                        )}
                    </Section>
                </div>
            </div>

            {/* ─── AI хариулж чадаагүй ─── */}
            <Section
                title={`${s.unansweredTitle}${sum.unanswered > 0 ? ` · ${sum.unanswered}` : ''}`}
                subtitle={s.unansweredSubtitle}
                action={
                    data.unanswered.length > 0 ? (
                        <Link
                            href="/dashboard/ai-settings"
                            className="shrink-0 inline-flex items-center gap-1 text-[12px] font-medium text-[var(--brand-indigo)] hover:underline"
                        >
                            {s.unansweredCta}
                            <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} />
                        </Link>
                    ) : undefined
                }
            >
                {data.unanswered.length === 0 ? (
                    <Empty>{sum.inquiries > 0 ? s.unansweredEmpty : s.empty}</Empty>
                ) : (
                    <QuestionList rows={data.unanswered} timesLabel={s.times} topicLabel={topicLabel} />
                )}
            </Section>

            {/* ─── Зар бүрээр ─── */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <Section title={s.listingsTitle} subtitle={s.listingsSubtitle} className="lg:col-span-2">
                    {data.listings.length === 0 ? (
                        <Empty>{s.listingsEmpty}</Empty>
                    ) : (
                        <div className="overflow-x-auto -mx-5">
                            <table className="w-full text-[13px]">
                                <thead>
                                    <tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                                        <th className="px-5 py-2 font-medium">{s.colListing}</th>
                                        <th className="px-3 py-2 font-medium text-right">{s.colInquiries}</th>
                                        <th className="px-3 py-2 font-medium text-right">{s.colPeople}</th>
                                        <th className="hidden sm:table-cell px-5 py-2 font-medium">{s.colTopTopic}</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border/60">
                                    {data.listings.map((l) => (
                                        <tr key={l.id}>
                                            <td className="px-5 py-2.5 align-top">
                                                <div className="text-foreground font-medium">{l.name}</div>
                                                {l.summary && <div className="text-[11px] text-white/40 mt-0.5">{l.summary}</div>}
                                                <div className="sm:hidden text-[11px] text-muted-foreground mt-0.5">{topicLabel(l.topTopic)}</div>
                                            </td>
                                            <td className="px-3 py-2.5 align-top text-right tabular-nums font-semibold text-foreground">{l.inquiries}</td>
                                            <td className="px-3 py-2.5 align-top text-right tabular-nums text-muted-foreground">{l.people}</td>
                                            <td className="hidden sm:table-cell px-5 py-2.5 align-top text-muted-foreground">{topicLabel(l.topTopic)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {data.unattributed > 0 && (
                        <div className="text-[11px] text-white/40 mt-3">{fill(s.unattributed, { count: data.unattributed })}</div>
                    )}
                </Section>

                <div className="space-y-4">
                    {data.projects.length > 0 && (
                        <Section title={s.projectsTitle}>
                            <DemandBars rows={data.projects} tone="var(--brand-violet-500)" />
                        </Section>
                    )}
                    {data.quietListings.total > 0 && (
                        <Section title={s.quietTitle} subtitle={fill(s.quietSubtitle, { count: data.quietListings.total })}>
                            <ul className="space-y-2">
                                {data.quietListings.items.map((l) => (
                                    <li key={l.id} className="text-[12.5px]">
                                        <span className="text-foreground">{l.name}</span>
                                        {l.summary && <span className="text-white/40"> · {l.summary}</span>}
                                    </li>
                                ))}
                            </ul>
                        </Section>
                    )}
                </div>
            </div>

            {/* ─── Эрэлт ─── */}
            <Section
                title={s.demandTitle}
                subtitle={data.demand.profiled > 0 ? fill(s.demandSubtitle, { count: data.demand.profiled }) : undefined}
            >
                {!hasDemand ? (
                    <Empty>{s.demandEmpty}</Empty>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                        <DemandBars
                            title={s.byDistrict}
                            rows={data.demand.byDistrict}
                            supplyLabel={s.supply}
                            noSupplyLabel={s.noSupply}
                            tone="var(--brand-indigo)"
                        />
                        <DemandBars
                            title={s.byRooms}
                            rows={data.demand.byRooms}
                            label={(key) => fill(s.roomsUnit, { n: key })}
                            supplyLabel={s.supply}
                            noSupplyLabel={s.noSupply}
                            tone="var(--brand-violet-500)"
                        />
                        <DemandBars title={s.byBudget} rows={data.demand.byBudget} tone="var(--gold)" />
                        <DemandBars title={s.byPayment} rows={data.demand.byPayment} label={paymentLabel} tone="var(--brand-cyan)" />
                    </div>
                )}
            </Section>

            {/* ─── Юүлүүр + цаг ─── */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Section title={s.funnelTitle} subtitle={s.funnelSubtitle}>
                    <div className="space-y-4">
                        {data.funnel.stages.map((stage) => (
                            <Bar
                                key={stage.stage}
                                label={stage.stage === 'new' ? s.stageNew : stage.stage}
                                value={stage.count}
                                pct={Math.round((stage.count / funnelMax) * 100)}
                                tone={
                                    stage.stage === LEAD_WON_TAG
                                        ? 'var(--status-success)'
                                        : stage.stage === LEAD_LOST_TAG
                                            ? 'var(--status-danger)'
                                            : 'var(--brand-indigo)'
                                }
                            />
                        ))}
                    </div>
                    {data.funnel.lostReasons.length > 0 && (
                        <div className="mt-5 pt-4 border-t border-border/60">
                            <div className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground font-semibold mb-2">
                                {s.lostReasonsTitle}
                            </div>
                            <ul className="space-y-1.5">
                                {data.funnel.lostReasons.map((r) => (
                                    <li key={r.key} className="flex items-center justify-between gap-3 text-[12.5px]">
                                        <span className="text-foreground break-words min-w-0">{r.key}</span>
                                        <span className="shrink-0 tabular-nums text-muted-foreground">{r.count}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </Section>

                <Section title={s.hoursTitle} subtitle={s.hoursSubtitle}>
                    {sum.inquiries === 0 ? <Empty>{s.empty}</Empty> : <HoursChart hours={data.hours} peakLabel={s.peakHour} />}
                </Section>
            </div>
        </div>
    );
}
