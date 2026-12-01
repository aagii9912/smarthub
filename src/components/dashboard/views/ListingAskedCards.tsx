'use client';

import Link from 'next/link';
import { ArrowUpRight, Building2, MessageCircleQuestion } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useLeadInsights } from '@/hooks/useLeadInsights';
import { Bar } from '@/components/dashboard/OperationsReport';
import type { TimeFilter } from './shared';

const MAX_TOPICS = 5;
const MAX_LISTINGS = 4;

/**
 * Зарын бизнесийн (үл хөдлөх / авто) хянах самбарын «юу асууж байна» хэсэг:
 * асуултын сэдвүүд ба хамгийн их асуусан зарууд. Гүнзгий тайлантай
 * (`/dashboard/reports`) нэг эх сурвалжаас — `/api/dashboard/reports/lead-insights`.
 */
export function ListingAskedCards({ period }: { period: TimeFilter }) {
    const { t } = useLanguage();
    const s = t.listingHome;
    const { data, isLoading } = useLeadInsights(period, true);

    if (isLoading || !data || !data.available) return null;

    const reportLink = (
        <Link
            href="/dashboard/reports"
            className="inline-flex items-center gap-1 text-[12px] text-[var(--brand-indigo-400)] hover:underline shrink-0"
        >
            {s.openReport}
            <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.8} />
        </Link>
    );

    if (data.needsMigration) {
        return (
            <div className="card-outlined p-5 text-[13px] text-muted-foreground">{s.needsMigration}</div>
        );
    }

    const topics = data.topics.filter((topic) => topic.count > 0).slice(0, MAX_TOPICS);
    const listings = data.listings.slice(0, MAX_LISTINGS);
    const topicLabels = t.leadInsights.topics as Record<string, string>;

    return (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-5">
            <div className="card-outlined p-5">
                <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 text-[15px] font-semibold text-foreground">
                            <MessageCircleQuestion className="h-4 w-4 text-[var(--brand-indigo-400)]" strokeWidth={1.6} />
                            {s.askedTitle}
                        </div>
                        <div className="text-[12px] text-muted-foreground mt-0.5">
                            {topics.length > 0
                                ? s.askedTotal
                                      .replace('{count}', String(data.summary.inquiries))
                                      .replace('{people}', String(data.summary.askers))
                                : s.askedSubtitle}
                        </div>
                    </div>
                    {reportLink}
                </div>
                {topics.length === 0 ? (
                    <div className="py-6 text-center text-[13px] text-muted-foreground">{s.askedEmpty}</div>
                ) : (
                    <div className="space-y-3.5">
                        {topics.map((topic) => (
                            <Bar
                                key={topic.topic}
                                label={topicLabels[topic.topic] ?? topic.topic}
                                value={topic.count}
                                pct={topic.pct}
                                tone="var(--brand-indigo)"
                            />
                        ))}
                        {data.summary.unanswered > 0 && (
                            <div className="flex items-center justify-between pt-3 border-t border-border/60 text-[12.5px]">
                                <span className="text-muted-foreground">{s.unanswered}</span>
                                <span className="font-semibold tabular-nums text-[var(--status-danger)]">
                                    {data.summary.unanswered}
                                </span>
                            </div>
                        )}
                    </div>
                )}
            </div>

            <div className="card-outlined p-5">
                <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="flex items-center gap-2 text-[15px] font-semibold text-foreground">
                        <Building2 className="h-4 w-4 text-[var(--brand-indigo-400)]" strokeWidth={1.6} />
                        {s.listingsTitle}
                    </div>
                    {reportLink}
                </div>
                {listings.length === 0 ? (
                    <div className="py-6 text-center text-[13px] text-muted-foreground">{s.listingsEmpty}</div>
                ) : (
                    <ul className="divide-y divide-border/60">
                        {listings.map((listing) => (
                            <li key={listing.id} className="flex items-center justify-between gap-3 py-2.5">
                                <div className="min-w-0">
                                    <div className="text-[13px] font-medium text-foreground truncate">{listing.name}</div>
                                    <div className="text-[12px] text-muted-foreground truncate">
                                        {listing.summary || (topicLabels[listing.topTopic] ?? '')}
                                    </div>
                                </div>
                                <div className="text-[12px] text-muted-foreground tabular-nums shrink-0">
                                    {s.listingMeta
                                        .replace('{count}', String(listing.inquiries))
                                        .replace('{people}', String(listing.people))}
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}
