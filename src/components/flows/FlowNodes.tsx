'use client';

import { createContext, useContext } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { AlertTriangle, Bot, Building2, MessageSquare, Phone, Play, UserRound } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { FlowNodeData, FlowNodeType } from '@/lib/flows/types';
import type { FlowStats } from '@/hooks/useFlows';

/**
 * Canvas дээрх зангилаануудын дүрслэл.
 *
 * Холбоосын дүрэм (engine.ts-тэй нэг):
 *   • товчтой мессеж → товч бүр өөрийн гаралттай (handle id = товчны id)
 *   • бусад үргэлжилдэг зангилаа → нэг "дараагийн" гаралт (handle id-гүй)
 *   • менежер / AI → төгсгөл, гаралтгүй
 */

export type CanvasNode = Node<FlowNodeData, FlowNodeType>;

export interface FlowCanvasContextValue {
    stats: FlowStats | null;
    /** nodeId → анхааруулгын текстүүд */
    warnings: Record<string, string[]>;
    /** `nodeId:buttonId` — гаралт нь холбогдсон товчнууд */
    connected: Set<string>;
    labels: {
        nodeTypes: Record<FlowNodeType, string>;
        textPlaceholder: string;
    };
}

export const FlowCanvasContext = createContext<FlowCanvasContextValue>({
    stats: null,
    warnings: {},
    connected: new Set(),
    labels: {
        nodeTypes: { start: '', message: '', listings: '', ask_phone: '', handoff: '', ai: '' },
        textPlaceholder: '',
    },
});

export const NODE_META: Record<FlowNodeType, { icon: LucideIcon; tone: string }> = {
    start: { icon: Play, tone: 'var(--status-success)' },
    message: { icon: MessageSquare, tone: 'var(--brand-indigo)' },
    listings: { icon: Building2, tone: 'var(--brand-violet-500)' },
    ask_phone: { icon: Phone, tone: 'var(--brand-cyan)' },
    handoff: { icon: UserRound, tone: 'var(--gold)' },
    ai: { icon: Bot, tone: 'var(--brand-violet-500)' },
};

const handleCls = '!h-3 !w-3 !border-2 !border-[#0b0b12]';

function Shell({
    id,
    type,
    selected,
    children,
    hasTarget = true,
    hasNext = false,
}: {
    id: string;
    type: FlowNodeType;
    selected: boolean;
    children?: React.ReactNode;
    hasTarget?: boolean;
    hasNext?: boolean;
}) {
    const { stats, warnings, labels } = useContext(FlowCanvasContext);
    const meta = NODE_META[type];
    const Icon = meta.icon;
    const entered = stats?.entered[id];
    const nodeWarnings = warnings[id];

    return (
        <div
            className={cn(
                'rounded-xl border bg-[#12121c] shadow-lg transition-colors',
                // «Эхлэл» нь зөвхөн гарчиг — нарийн байвал урсгал нэг мөрөнд багтана.
                type === 'start' ? 'w-[140px]' : 'w-[240px]',
                selected ? 'border-[var(--brand-indigo)]' : 'border-white/[0.1]',
            )}
        >
            {hasTarget && (
                <Handle type="target" position={Position.Left} className={handleCls} style={{ background: '#6b7280' }} />
            )}
            <div className="flex items-center gap-2 px-3 py-2 border-b border-white/[0.06]">
                <span
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md"
                    style={{ backgroundColor: `color-mix(in oklab, ${meta.tone} 18%, transparent)`, color: meta.tone }}
                >
                    <Icon className="h-3.5 w-3.5" strokeWidth={2} />
                </span>
                <span className="text-[12px] font-semibold text-white/90 flex-1 truncate">{labels.nodeTypes[type]}</span>
                {nodeWarnings && (
                    <span title={nodeWarnings.join('\n')}>
                        <AlertTriangle className="h-3.5 w-3.5 text-[var(--gold)]" strokeWidth={2} />
                    </span>
                )}
                {entered !== undefined && (
                    <span className="text-[10.5px] tabular-nums text-white/45" title={String(entered)}>
                        {entered}
                    </span>
                )}
            </div>
            {children}
            {hasNext && (
                <Handle type="source" position={Position.Right} className={handleCls} style={{ background: meta.tone }} />
            )}
        </div>
    );
}

function Text({ text }: { text?: string }) {
    const { labels } = useContext(FlowCanvasContext);
    const value = (text ?? '').trim();
    return (
        <div
            className={cn(
                'px-3 py-2.5 text-[12px] leading-relaxed whitespace-pre-wrap break-words line-clamp-5',
                value ? 'text-white/80' : 'text-white/30 italic',
            )}
        >
            {value || labels.textPlaceholder}
        </div>
    );
}

export function StartNode({ id, selected }: NodeProps<CanvasNode>) {
    return <Shell id={id} type="start" selected={!!selected} hasTarget={false} hasNext />;
}

export function MessageNode({ id, data, selected }: NodeProps<CanvasNode>) {
    const { stats, connected } = useContext(FlowCanvasContext);
    const buttons = data.buttons ?? [];
    return (
        // Товчтой мессеж "дараагийн" гаралтгүй — харилцагч товч дарж л урагшилна.
        <Shell id={id} type="message" selected={!!selected} hasNext={buttons.length === 0}>
            <Text text={data.text} />
            {buttons.length > 0 && (
                <div className="px-2 pb-2 space-y-1.5">
                    {buttons.map((b) => {
                        const clicks = stats?.clicked[`${id}:${b.id}`];
                        const isConnected = connected.has(`${id}:${b.id}`);
                        return (
                            <div
                                key={b.id}
                                className="relative flex items-center gap-2 rounded-lg border border-white/[0.1] bg-white/[0.03] px-2.5 py-1.5"
                            >
                                <span className="flex-1 truncate text-[12px] font-medium text-[var(--brand-indigo)]">
                                    {b.label || '—'}
                                </span>
                                {b.save && <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-success)]" title={b.save.value} />}
                                {clicks !== undefined && <span className="text-[10.5px] tabular-nums text-white/45">{clicks}</span>}
                                <Handle
                                    id={b.id}
                                    type="source"
                                    position={Position.Right}
                                    className={handleCls}
                                    // Холбоогүй товч = AI хариулна. Өнгөөр ялгана.
                                    style={{ background: isConnected ? 'var(--brand-indigo)' : 'var(--brand-violet-500)', right: -15 }}
                                />
                            </div>
                        );
                    })}
                </div>
            )}
        </Shell>
    );
}

export function ListingsNode({ id, data, selected }: NodeProps<CanvasNode>) {
    const count = data.productIds?.length ?? 0;
    return (
        <Shell id={id} type="listings" selected={!!selected} hasNext>
            {(data.text ?? '').trim() && <Text text={data.text} />}
            <div className="px-3 py-2.5 flex items-center gap-1.5">
                {Array.from({ length: Math.min(count, 4) }).map((_, i) => (
                    <span key={i} className="h-9 w-9 rounded-md border border-white/[0.1] bg-white/[0.05]" />
                ))}
                <span className={cn('text-[11.5px] ml-1 tabular-nums', count > 0 ? 'text-white/60' : 'text-white/30 italic')}>
                    {count > 0 ? `× ${count}` : '0'}
                </span>
            </div>
        </Shell>
    );
}

export function AskPhoneNode({ id, data, selected }: NodeProps<CanvasNode>) {
    return (
        <Shell id={id} type="ask_phone" selected={!!selected} hasNext>
            <Text text={data.text} />
        </Shell>
    );
}

export function HandoffNode({ id, data, selected }: NodeProps<CanvasNode>) {
    return (
        <Shell id={id} type="handoff" selected={!!selected}>
            <Text text={data.text} />
        </Shell>
    );
}

export function AiNode({ id, data, selected }: NodeProps<CanvasNode>) {
    return (
        <Shell id={id} type="ai" selected={!!selected}>
            <Text text={data.text} />
        </Shell>
    );
}

export const FLOW_NODE_COMPONENTS = {
    start: StartNode,
    message: MessageNode,
    listings: ListingsNode,
    ask_phone: AskPhoneNode,
    handoff: HandoffNode,
    ai: AiNode,
};
