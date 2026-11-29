'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, ArrowRight, Building2, MessageCircleQuestion, PhoneCall, StickyNote } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import {
    LEAD_LOST_REASONS,
    LEAD_LOST_TAG,
    LEAD_STAGE_TAGS,
    LEAD_WON_TAG,
    type LeadStageTag,
} from '@/lib/dashboard/leadStages';
import { formatBudget, formatMnt, type LeadProfile } from '@/lib/leads/leadProfile';
import type { LeadActivity } from '@/lib/leads/activities';
import { useAddLeadNote, useLead, useMarkLeadContacted, useSetLeadStage } from '@/hooks/useLead';

const sectionLabel = 'block text-[10.5px] font-semibold text-muted-foreground uppercase tracking-[0.08em] mb-2';
const inputCls =
    'w-full h-10 px-3 border border-white/[0.08] rounded-lg text-[13px] text-foreground bg-white/[0.02] focus:outline-none focus:border-[var(--brand-indigo)] focus:bg-white/[0.04] transition-colors placeholder:text-white/30';

const fill = (template: string, values: Record<string, string | number>) =>
    template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));

/**
 * "11/27 11:10" — Улаанбаатарын цагаар. `toLocaleString('mn-MN')`-д найдахгүй:
 * монгол локалийн өгөгдөлгүй browser үүнийг чимээгүй англиар ("Nov 27, 11:10
 * AM") гаргадаг.
 */
function formatWhen(iso: string): string {
    const ub = new Date(new Date(iso).getTime() + 8 * 60 * 60 * 1000);
    if (Number.isNaN(ub.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    const sameYear = ub.getUTCFullYear() === new Date(Date.now() + 8 * 60 * 60 * 1000).getUTCFullYear();
    const date = `${sameYear ? '' : `${ub.getUTCFullYear()}/`}${pad(ub.getUTCMonth() + 1)}/${pad(ub.getUTCDate())}`;
    return `${date} ${pad(ub.getUTCHours())}:${pad(ub.getUTCMinutes())}`;
}

function stageTone(stage: LeadStageTag | null): string {
    if (stage === LEAD_WON_TAG) return 'var(--status-success)';
    if (stage === LEAD_LOST_TAG) return 'var(--status-danger)';
    return 'var(--brand-indigo)';
}

interface LeadPanelProps {
    customerId: string;
    /** Шат / холбогдсон огноо өөрчлөгдөхөд жагсаалтыг шинэчлэхийн тулд. */
    onChanged?: () => void;
}

/**
 * Лидийн борлуулалтын самбар — харилцагчийн дэлгэрэнгүй цонхонд лид бизнест
 * (үл хөдлөх, авто, сургалт) захиалгын хэсгийн оронд гарна.
 *
 * Шат солих нь `PUT /customers/[id]/stage` руу явж: tag-ийг сольж, гэрээний
 * дүн / алдсан шалтгааныг хадгалж, шилжилтийг түүхэнд бичнэ. Тайлангийн
 * юүлүүр, гэрээний дүн, алдсан шалтгаан бүгд эндээс тэжээгдэнэ.
 */
export function LeadPanel({ customerId, onChanged }: LeadPanelProps) {
    const { t } = useLanguage();
    const s = t.leadPanel;
    const { data, isLoading } = useLead(customerId);
    const setStage = useSetLeadStage(customerId);
    const addNote = useAddLeadNote(customerId);
    const markContacted = useMarkLeadContacted(customerId);

    // Хөрвүүлсэн / Татгалзсан дарахад нэмэлт асуулт гарна.
    const [closing, setClosing] = useState<typeof LEAD_WON_TAG | typeof LEAD_LOST_TAG | null>(null);
    const [valueInput, setValueInput] = useState('');
    const [reasonInput, setReasonInput] = useState('');
    const [note, setNote] = useState('');

    if (isLoading || !data) {
        return <div className="h-24 rounded-lg bg-white/[0.02] border border-white/[0.06] animate-pulse" />;
    }

    const applyStage = (stage: LeadStageTag | null, extra: { reason?: string | null; value?: number | null } = {}) => {
        setStage.mutate(
            { stage, ...extra },
            {
                onSuccess: (result) => {
                    setClosing(null);
                    if (!result.detailsSaved && (extra.reason || extra.value)) toast.warning(s.detailsNotSaved);
                    onChanged?.();
                },
                onError: (e) => toast.error(e instanceof Error && e.message ? e.message : s.stageFailed),
            },
        );
    };

    const pickStage = (stage: LeadStageTag | null) => {
        if (stage === LEAD_WON_TAG) {
            setValueInput(data.value ? String(data.value / 1_000_000) : '');
            setClosing(LEAD_WON_TAG);
        } else if (stage === LEAD_LOST_TAG) {
            setReasonInput(data.lostReason ?? '');
            setClosing(LEAD_LOST_TAG);
        } else {
            setClosing(null);
            if (stage !== data.stage) applyStage(stage);
        }
    };

    const submitNote = () => {
        const body = note.trim();
        if (!body) return;
        addNote.mutate(body, {
            onSuccess: () => setNote(''),
            onError: (e) => toast.error(e instanceof Error && e.message ? e.message : s.noteFailed),
        });
    };

    const stages: Array<LeadStageTag | null> = [null, ...LEAD_STAGE_TAGS];
    const requirements = requirementRows(data.profile, t);

    return (
        <div className="space-y-5">
            {/* ─── Үе шат ─── */}
            <div>
                <label className={sectionLabel}>{s.stageLabel}</label>
                <div className="flex flex-wrap gap-1.5">
                    {stages.map((stage) => {
                        const active = closing ? closing === stage : data.stage === stage;
                        const tone = stageTone(stage);
                        return (
                            <button
                                key={stage ?? 'new'}
                                type="button"
                                onClick={() => pickStage(stage)}
                                disabled={setStage.isPending}
                                aria-pressed={active}
                                className={cn(
                                    'px-3 py-1.5 rounded-full text-[12px] font-medium border transition-colors disabled:opacity-60',
                                    active ? 'text-foreground' : 'border-white/[0.1] text-white/55 hover:text-white/85',
                                )}
                                style={
                                    active
                                        ? { borderColor: tone, backgroundColor: `color-mix(in oklab, ${tone} 18%, transparent)` }
                                        : undefined
                                }
                            >
                                {stage ?? s.stageNew}
                            </button>
                        );
                    })}
                </div>

                {closing === LEAD_WON_TAG && (
                    <div className="mt-3 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3 space-y-2.5">
                        <div className="text-[12.5px] font-medium text-foreground">{s.wonTitle}</div>
                        <div className="flex items-center gap-2">
                            <input
                                type="number"
                                min={0}
                                step="any"
                                inputMode="decimal"
                                value={valueInput}
                                onChange={(e) => setValueInput(e.target.value)}
                                placeholder={s.wonPlaceholder}
                                aria-label={s.dealValue}
                                className={cn(inputCls, 'max-w-[160px]')}
                            />
                            <span className="text-[12.5px] text-muted-foreground">{s.wonUnit}</span>
                        </div>
                        <div className="text-[11px] text-white/40">{s.wonHelp}</div>
                        <div className="flex gap-2">
                            <Button
                                size="sm"
                                loading={setStage.isPending}
                                onClick={() => {
                                    const millions = Number(valueInput);
                                    applyStage(LEAD_WON_TAG, {
                                        value: Number.isFinite(millions) && millions > 0 ? Math.round(millions * 1_000_000) : null,
                                    });
                                }}
                            >
                                {s.wonSave}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setClosing(null)}>
                                {s.cancel}
                            </Button>
                        </div>
                    </div>
                )}

                {closing === LEAD_LOST_TAG && (
                    <div className="mt-3 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3 space-y-2.5">
                        <div className="text-[12.5px] font-medium text-foreground">{s.lostTitle}</div>
                        <div className="flex flex-wrap gap-1.5">
                            {LEAD_LOST_REASONS.map((reason) => (
                                <button
                                    key={reason}
                                    type="button"
                                    onClick={() => setReasonInput(reason)}
                                    aria-pressed={reasonInput === reason}
                                    className={cn(
                                        'px-2.5 py-1 rounded-md text-[12px] border transition-colors',
                                        reasonInput === reason
                                            ? 'border-[var(--status-danger)] text-foreground bg-[color-mix(in_oklab,var(--status-danger)_14%,transparent)]'
                                            : 'border-white/[0.1] text-white/55 hover:text-white/85',
                                    )}
                                >
                                    {reason}
                                </button>
                            ))}
                        </div>
                        <input
                            type="text"
                            value={reasonInput}
                            onChange={(e) => setReasonInput(e.target.value.slice(0, 300))}
                            placeholder={s.lostOther}
                            aria-label={s.lostReason}
                            className={inputCls}
                        />
                        <div className="flex gap-2">
                            <Button
                                size="sm"
                                variant="destructive"
                                loading={setStage.isPending}
                                onClick={() => applyStage(LEAD_LOST_TAG, { reason: reasonInput.trim() || null })}
                            >
                                {s.lostSave}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setClosing(null)}>
                                {s.cancel}
                            </Button>
                        </div>
                    </div>
                )}

                {!closing && data.stage === LEAD_WON_TAG && data.value !== null && (
                    <div className="mt-2.5 text-[12.5px] text-muted-foreground">
                        {s.dealValue}: <span className="text-foreground font-semibold">{formatMnt(data.value)}</span>
                    </div>
                )}
                {!closing && data.stage === LEAD_LOST_TAG && data.lostReason && (
                    <div className="mt-2.5 text-[12.5px] text-muted-foreground">
                        {s.lostReason}: <span className="text-foreground">{data.lostReason}</span>
                    </div>
                )}
            </div>

            {/* ─── Сүүлд холбогдсон ─── */}
            <div className="flex items-center justify-between gap-3 flex-wrap rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2.5">
                <div className="text-[12.5px] text-muted-foreground">
                    {s.lastContact}:{' '}
                    <span className="text-foreground">{data.lastContactAt ? formatWhen(data.lastContactAt) : s.never}</span>
                </div>
                <Button
                    size="sm"
                    variant="outline"
                    loading={markContacted.isPending}
                    leftIcon={<PhoneCall className="h-3.5 w-3.5" strokeWidth={1.8} />}
                    onClick={() => markContacted.mutate(undefined, { onSuccess: () => onChanged?.() })}
                >
                    {s.markContacted}
                </Button>
            </div>

            {data.hub && (
                <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
                    <span
                        className="h-2 w-2 rounded-full"
                        style={{
                            backgroundColor:
                                data.hub.state === 'sent'
                                    ? 'var(--status-success)'
                                    : data.hub.state === 'failed'
                                        ? 'var(--status-danger)'
                                        : 'var(--gold)',
                        }}
                    />
                    <span>
                        Vertmon Hub:{' '}
                        <span className="text-foreground">
                            {s.hubStates[data.hub.state]}
                            {data.hub.at ? ` · ${formatWhen(data.hub.at)}` : ''}
                        </span>
                    </span>
                </div>
            )}

            {data.needsMigration && (
                <div className="flex items-start gap-2 text-[12px] text-[var(--gold)]">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-px" strokeWidth={1.75} />
                    {s.migrationHint}
                </div>
            )}

            {/* ─── Хайж буй зүйл ─── */}
            <div>
                <label className={sectionLabel}>{s.requirementsTitle}</label>
                {requirements.length === 0 ? (
                    <p className="text-[12.5px] text-white/40 bg-white/[0.02] p-3 rounded-lg border border-white/[0.06]">
                        {s.requirementsEmpty}
                    </p>
                ) : (
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 bg-white/[0.02] p-3 rounded-lg border border-white/[0.06]">
                        {requirements.map((row) => (
                            <div key={row.label} className="flex gap-2 text-[12.5px] min-w-0">
                                <dt className="shrink-0 text-white/45 w-[72px]">{row.label}</dt>
                                <dd className="text-foreground break-words min-w-0">{row.value}</dd>
                            </div>
                        ))}
                    </dl>
                )}
            </div>

            {/* ─── Сонирхсон зарууд ─── */}
            {data.listings.length > 0 && (
                <div>
                    <label className={cn(sectionLabel, 'flex items-center gap-1.5')}>
                        <Building2 className="w-3 h-3" strokeWidth={1.8} />
                        {s.listingsTitle}
                    </label>
                    <ul className="bg-white/[0.02] rounded-lg border border-white/[0.06] divide-y divide-white/[0.04]">
                        {data.listings.map((l) => (
                            <li key={l.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px]">
                                <span className="text-foreground truncate">{l.name}</span>
                                <span className="shrink-0 text-white/45 tabular-nums">{fill(s.times, { count: l.count })}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {/* ─── Асуусан асуултууд ─── */}
            {data.questions.length > 0 && (
                <div>
                    <label className={cn(sectionLabel, 'flex items-center gap-1.5')}>
                        <MessageCircleQuestion className="w-3 h-3" strokeWidth={1.8} />
                        {s.questionsTitle}
                    </label>
                    <ul className="bg-white/[0.02] rounded-lg border border-white/[0.06] divide-y divide-white/[0.04] max-h-56 overflow-y-auto">
                        {data.questions.map((q) => (
                            <li key={q.id} className="px-3 py-2">
                                <div className="text-[12.5px] text-foreground break-words">«{q.question}»</div>
                                <div className="text-[11px] text-white/40 mt-0.5">
                                    {[
                                        (t.leadInsights.topics as Record<string, string>)[q.topic] ?? q.topic,
                                        q.listing,
                                        formatWhen(q.createdAt),
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    {!q.answered && <span className="text-[var(--gold)]"> · {s.unanswered}</span>}
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {/* ─── Түүх + тэмдэглэл ─── */}
            <div>
                <label className={cn(sectionLabel, 'flex items-center gap-1.5')}>
                    <StickyNote className="w-3 h-3" strokeWidth={1.8} />
                    {s.historyTitle}
                </label>
                <div className="flex gap-2 mb-3">
                    <input
                        type="text"
                        value={note}
                        onChange={(e) => setNote(e.target.value.slice(0, 2000))}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') submitNote();
                        }}
                        placeholder={s.notePlaceholder}
                        aria-label={s.actNote}
                        className={inputCls}
                    />
                    <Button size="md" variant="outline" loading={addNote.isPending} disabled={!note.trim()} onClick={submitNote}>
                        {s.noteAdd}
                    </Button>
                </div>
                {data.activities.length === 0 ? (
                    <p className="text-[12.5px] text-white/40 bg-white/[0.02] p-3 rounded-lg border border-white/[0.06]">
                        {s.historyEmpty}
                    </p>
                ) : (
                    <ol className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                        {data.activities.map((a) => (
                            <ActivityRow key={a.id} activity={a} />
                        ))}
                    </ol>
                )}
            </div>
        </div>
    );
}

function ActivityRow({ activity }: { activity: LeadActivity }) {
    const { t } = useLanguage();
    const s = t.leadPanel;
    const meta = activity.meta ?? {};
    const reason = typeof meta.reason === 'string' ? meta.reason : null;
    const value = typeof meta.value === 'number' ? meta.value : null;

    let title: React.ReactNode;
    let tone = 'var(--brand-indigo)';
    if (activity.type === 'stage_change') {
        const from = typeof meta.from === 'string' ? meta.from : s.stageNew;
        const to = typeof meta.to === 'string' ? meta.to : s.stageNew;
        tone = stageTone((meta.to as LeadStageTag | null) ?? null);
        title = (
            <span className="inline-flex items-center gap-1.5 flex-wrap">
                <span className="text-white/55">{from}</span>
                <ArrowRight className="h-3 w-3 text-white/35" strokeWidth={2} />
                <span className="font-medium text-foreground">{to}</span>
            </span>
        );
    } else if (activity.type === 'call') {
        tone = 'var(--brand-cyan)';
        title = <span className="font-medium text-foreground">{s.actCall}</span>;
    } else if (activity.type === 'note') {
        tone = 'var(--gold)';
        title = <span className="text-white/55">{s.actNote}</span>;
    } else {
        title = <span className="text-white/55">{activity.type === 'viewing' ? s.actViewing : s.actSystem}</span>;
    }

    return (
        <li className="flex gap-2.5">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: tone }} />
            <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
                    <span className="min-w-0">{title}</span>
                    <span className="shrink-0 text-[11px] text-white/35 tabular-nums">{formatWhen(activity.created_at)}</span>
                </div>
                {activity.body && <div className="text-[12.5px] text-foreground mt-0.5 break-words whitespace-pre-wrap">{activity.body}</div>}
                {(reason || value !== null) && (
                    <div className="text-[11.5px] text-white/45 mt-0.5">
                        {[reason, value !== null ? formatMnt(value) : null].filter(Boolean).join(' · ')}
                    </div>
                )}
            </div>
        </li>
    );
}

function requirementRows(
    profile: LeadProfile,
    t: ReturnType<typeof useLanguage>['t'],
): Array<{ label: string; value: string }> {
    const s = t.leadPanel;
    const rows: Array<{ label: string; value: string }> = [];
    if (profile.purpose) rows.push({ label: s.reqPurpose, value: t.flows.purposes[profile.purpose] });
    if (profile.property_type) rows.push({ label: s.reqType, value: profile.property_type });
    if (profile.rooms) rows.push({ label: s.reqRooms, value: fill(s.roomsValue, { n: profile.rooms }) });
    if (profile.area_min) rows.push({ label: s.reqArea, value: fill(s.areaValue, { n: profile.area_min }) });
    if (profile.districts?.length) rows.push({ label: s.reqDistricts, value: profile.districts.join(', ') });
    const budget = formatBudget(profile);
    if (budget) rows.push({ label: s.reqBudget, value: budget });
    if (profile.payment_method) {
        rows.push({ label: s.reqPayment, value: t.leadInsights.payments[profile.payment_method] });
    }
    if (profile.timeline) rows.push({ label: s.reqTimeline, value: profile.timeline });
    if (profile.note) rows.push({ label: s.reqNote, value: profile.note });
    return rows;
}
