'use client';

import { Plus, Trash2, X } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { cn } from '@/lib/utils';
import {
    FLOW_SAVE_FIELDS,
    MAX_BUTTONS,
    MAX_BUTTON_LABEL,
    MAX_LISTINGS,
    MAX_TEXT,
    type FlowButton,
    type FlowNodeData,
    type FlowSaveField,
} from '@/lib/flows/types';
import { LEAD_PAYMENT_METHODS, LEAD_PURPOSES } from '@/lib/leads/leadProfile';
import { summariseListingAttributes } from '@/lib/constants/listing-attributes';
import { NODE_META, type CanvasNode } from './FlowNodes';

const labelCls = 'block text-[11px] font-medium text-white/45 uppercase tracking-[0.08em] mb-1.5';
const inputCls =
    'w-full px-3 py-2 border border-white/[0.08] rounded-lg text-[13px] text-foreground bg-white/[0.02] focus:outline-none focus:border-[var(--border-accent)] focus:bg-white/[0.04] transition-colors placeholder:text-white/30';

export interface InspectorListing {
    id: string;
    name: string;
    attributes?: unknown;
    hasImage: boolean;
}

interface FlowInspectorProps {
    node: CanvasNode | null;
    listings: InspectorListing[];
    statsDays: number;
    entered: number | undefined;
    onChange: (data: FlowNodeData) => void;
    onDelete: () => void;
}

const newButtonId = () => `b_${Math.random().toString(36).slice(2, 8)}`;

/** Товч дарахад шаардлагад бичих утгын оролт — талбараас хамаарч сонголт эсвэл текст. */
function SaveValueInput({
    field,
    value,
    onChange,
}: {
    field: FlowSaveField;
    value: string;
    onChange: (value: string) => void;
}) {
    const { t } = useLanguage();
    const options: Array<{ value: string; label: string }> | null =
        field === 'payment_method'
            ? LEAD_PAYMENT_METHODS.map((m) => ({ value: m, label: t.leadInsights.payments[m] }))
            : field === 'purpose'
                ? LEAD_PURPOSES.map((p) => ({ value: p, label: t.flows.purposes[p] }))
                : null;

    if (options) {
        return (
            <select value={value} onChange={(e) => onChange(e.target.value)} className={cn(inputCls, 'py-1.5 text-[12px]')}>
                <option value="">—</option>
                {options.map((o) => (
                    <option key={o.value} value={o.value}>
                        {o.label}
                    </option>
                ))}
            </select>
        );
    }
    return (
        <input
            type={field === 'rooms' || field === 'budget_max' ? 'number' : 'text'}
            min={0}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={t.flows.saveValuePlaceholder}
            maxLength={80}
            className={cn(inputCls, 'py-1.5 text-[12px]')}
        />
    );
}

function ButtonEditor({
    button,
    onChange,
    onRemove,
}: {
    button: FlowButton;
    onChange: (button: FlowButton) => void;
    onRemove: () => void;
}) {
    const { t } = useLanguage();
    const s = t.flows;
    return (
        <div className="rounded-lg border border-white/[0.08] bg-white/[0.02] p-2.5 space-y-2">
            <div className="flex items-center gap-2">
                <input
                    value={button.label}
                    onChange={(e) => onChange({ ...button, label: e.target.value.slice(0, MAX_BUTTON_LABEL) })}
                    placeholder={s.buttonPlaceholder}
                    maxLength={MAX_BUTTON_LABEL}
                    className={cn(inputCls, 'py-1.5')}
                />
                <span className="shrink-0 text-[10.5px] tabular-nums text-white/35 w-9 text-right">
                    {button.label.length}/{MAX_BUTTON_LABEL}
                </span>
                <button
                    type="button"
                    onClick={onRemove}
                    aria-label={s.delete}
                    className="shrink-0 p-1.5 rounded-md text-white/40 hover:text-[var(--status-danger)] hover:bg-white/[0.05]"
                >
                    <X className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
                <select
                    value={button.save?.field ?? ''}
                    onChange={(e) => {
                        const field = e.target.value as FlowSaveField | '';
                        onChange({ ...button, save: field ? { field, value: '' } : null });
                    }}
                    aria-label={s.saveToProfile}
                    className={cn(inputCls, 'py-1.5 text-[12px]')}
                >
                    <option value="">{s.saveNone}</option>
                    {FLOW_SAVE_FIELDS.map((f) => (
                        <option key={f} value={f}>
                            {s.saveFields[f]}
                        </option>
                    ))}
                </select>
                {button.save ? (
                    <SaveValueInput
                        field={button.save.field}
                        value={button.save.value}
                        onChange={(value) => onChange({ ...button, save: { field: button.save!.field, value } })}
                    />
                ) : (
                    <div />
                )}
            </div>
        </div>
    );
}

/**
 * Сонгосон алхмын засвар. Бүх өөрчлөлт `onChange`-ээр дээш очиж canvas-ийн
 * төлөвт бичигдэнэ — энэ компонент өөрөө төлөв хадгалдаггүй.
 */
export function FlowInspector({ node, listings, statsDays, entered, onChange, onDelete }: FlowInspectorProps) {
    const { t } = useLanguage();
    const s = t.flows;

    if (!node || !node.type) {
        return (
            <div className="p-5 space-y-3">
                <div className="text-[13px] text-muted-foreground">{s.inspectorEmpty}</div>
                <div className="text-[12px] text-white/40 leading-relaxed">{s.inspectorHint}</div>
                <div className="text-[12px] text-white/40 leading-relaxed">{s.aiNote}</div>
            </div>
        );
    }

    const type = node.type;
    const data = node.data;
    const meta = NODE_META[type];
    const Icon = meta.icon;
    const buttons = data.buttons ?? [];
    const selected = new Set(data.productIds ?? []);
    const text = data.text ?? '';

    const setButtons = (next: FlowButton[]) => onChange({ ...data, buttons: next });

    return (
        <div className="p-5 space-y-5">
            <div className="flex items-start gap-2.5">
                <span
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                    style={{ backgroundColor: `color-mix(in oklab, ${meta.tone} 18%, transparent)`, color: meta.tone }}
                >
                    <Icon className="h-4 w-4" strokeWidth={2} />
                </span>
                <div className="min-w-0">
                    <div className="text-[14px] font-semibold text-foreground">{s.nodeTypes[type]}</div>
                    <div className="text-[11.5px] text-muted-foreground mt-0.5">{s.nodeHints[type]}</div>
                </div>
            </div>

            {entered !== undefined && (
                <div className="text-[11.5px] text-white/45">
                    {s.statsEntered.replace('{count}', String(entered)).replace('{days}', String(statsDays))}
                </div>
            )}

            {type !== 'start' && (
                <div>
                    <label className={labelCls} htmlFor="flow-node-text">
                        {s.textLabel}
                    </label>
                    <textarea
                        id="flow-node-text"
                        value={text}
                        onChange={(e) => onChange({ ...data, text: e.target.value.slice(0, MAX_TEXT) })}
                        placeholder={s.textPlaceholder}
                        rows={4}
                        maxLength={MAX_TEXT}
                        className={cn(inputCls, 'resize-y min-h-[88px]')}
                    />
                    <div className="text-[10.5px] tabular-nums text-white/35 text-right mt-1">
                        {text.length}/{MAX_TEXT}
                    </div>
                </div>
            )}

            {type === 'message' && (
                <div>
                    <div className={labelCls}>{s.buttonsLabel}</div>
                    <div className="space-y-2">
                        {buttons.map((b, i) => (
                            <ButtonEditor
                                key={b.id}
                                button={b}
                                onChange={(next) => setButtons(buttons.map((x, j) => (j === i ? next : x)))}
                                onRemove={() => setButtons(buttons.filter((_, j) => j !== i))}
                            />
                        ))}
                    </div>
                    {buttons.length < MAX_BUTTONS && (
                        <button
                            type="button"
                            onClick={() => setButtons([...buttons, { id: newButtonId(), label: '' }])}
                            className="mt-2 inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--brand-indigo)] hover:underline"
                        >
                            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                            {s.addButton}
                        </button>
                    )}
                    <div className="text-[11px] text-white/40 mt-2 leading-relaxed">{s.buttonLimit}</div>
                    <div className="text-[11px] text-white/40 mt-1 leading-relaxed">{s.unconnectedHint}</div>
                </div>
            )}

            {type === 'listings' && (
                <div>
                    <div className={labelCls}>
                        {s.listingsLabel} · {selected.size}/{MAX_LISTINGS}
                    </div>
                    {listings.length === 0 ? (
                        <div className="text-[12px] text-muted-foreground">{s.noListings}</div>
                    ) : (
                        <div className="max-h-[280px] overflow-y-auto rounded-lg border border-white/[0.08] divide-y divide-white/[0.06]">
                            {listings.map((l) => {
                                const checked = selected.has(l.id);
                                const disabled = !checked && selected.size >= MAX_LISTINGS;
                                const summary = summariseListingAttributes(l.attributes);
                                return (
                                    <label
                                        key={l.id}
                                        className={cn(
                                            'flex items-start gap-2.5 px-3 py-2 cursor-pointer hover:bg-white/[0.03]',
                                            disabled && 'opacity-40 cursor-not-allowed',
                                        )}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={checked}
                                            disabled={disabled}
                                            onChange={(e) => {
                                                const next = new Set(selected);
                                                if (e.target.checked) next.add(l.id);
                                                else next.delete(l.id);
                                                onChange({ ...data, productIds: Array.from(next) });
                                            }}
                                            className="mt-0.5 h-4 w-4 accent-violet-500"
                                        />
                                        <span className="min-w-0">
                                            <span className="block text-[12.5px] text-foreground truncate">{l.name}</span>
                                            <span className="block text-[11px] text-white/40 truncate">
                                                {[summary, !l.hasImage ? s.noImage : ''].filter(Boolean).join(' · ')}
                                            </span>
                                        </span>
                                    </label>
                                );
                            })}
                        </div>
                    )}
                    <div className="text-[11px] text-white/40 mt-2 leading-relaxed">{s.listingsHelp}</div>
                </div>
            )}

            {type !== 'start' && (
                <button
                    type="button"
                    onClick={onDelete}
                    className="inline-flex items-center gap-1.5 text-[12px] text-white/45 hover:text-[var(--status-danger)]"
                >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                    {s.deleteStep}
                </button>
            )}
        </div>
    );
}
