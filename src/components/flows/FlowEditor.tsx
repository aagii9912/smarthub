'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
    addEdge,
    Background,
    BackgroundVariant,
    Controls,
    Panel,
    ReactFlow,
    useEdgesState,
    useNodesState,
    useReactFlow,
    useUpdateNodeInternals,
    type Connection,
    type Edge,
    type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { AlertTriangle, ArrowLeft, Check, Plus, Save } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { useLanguage } from '@/contexts/LanguageContext';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/Toggle';
import { useProducts } from '@/hooks/useProducts';
import { useUpdateFlow, type FlowStats } from '@/hooks/useFlows';
import { lintFlow } from '@/lib/flows/engine';
import {
    FLOW_TRIGGER_TYPES,
    MAX_NODES,
    type ChatFlow,
    type FlowGraph,
    type FlowNodeData,
    type FlowNodeType,
    type FlowTriggerType,
} from '@/lib/flows/types';
import { FLOW_NODE_COMPONENTS, FlowCanvasContext, NODE_META, type CanvasNode } from './FlowNodes';
import { FlowInspector, type InspectorListing } from './FlowInspector';

const ADDABLE: FlowNodeType[] = ['message', 'listings', 'ask_phone', 'handoff', 'ai'];

const inputCls =
    'px-3 py-2 border border-white/[0.08] rounded-lg text-[13px] text-foreground bg-white/[0.02] focus:outline-none focus:border-[var(--border-accent)] focus:bg-white/[0.04] transition-colors placeholder:text-white/30';

const EDGE_STYLE = { stroke: 'rgba(255,255,255,0.35)', strokeWidth: 1.5 };

function toCanvasNodes(graph: FlowGraph): CanvasNode[] {
    return graph.nodes.map((n) => ({
        id: n.id,
        type: n.type,
        position: n.position,
        data: n.data,
        // «Эхлэл»-гүй урсгал эхэлж чадахгүй тул устгахыг хориглоно.
        deletable: n.type !== 'start',
    }));
}

function toCanvasEdges(graph: FlowGraph): Edge[] {
    return graph.edges.map((e) => ({
        id: e.id,
        source: e.source,
        sourceHandle: e.sourceHandle ?? null,
        target: e.target,
        style: EDGE_STYLE,
    }));
}

function toGraph(nodes: CanvasNode[], edges: Edge[]): FlowGraph {
    return {
        nodes: nodes.map((n) => ({
            id: n.id,
            type: n.type as FlowNodeType,
            position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
            data: n.data,
        })),
        edges: edges.map((e) => ({
            id: e.id,
            source: e.source,
            sourceHandle: e.sourceHandle ?? null,
            target: e.target,
        })),
    };
}

const parseKeywords = (text: string) =>
    Array.from(new Set(text.split(',').map((k) => k.trim()).filter((k) => k.length >= 2))).slice(0, 20);

/** Зангилааны одоо байгаа гаралтууд (товчны id-ууд, эсвэл `null` = "дараагийн"). */
function outputsOf(type: FlowNodeType | undefined, data: FlowNodeData): Array<string | null> {
    if (type === 'handoff' || type === 'ai') return [];
    if (type === 'message' && (data.buttons?.length ?? 0) > 0) return (data.buttons ?? []).map((b) => b.id);
    return [null];
}

interface FlowEditorProps {
    flow: ChatFlow;
    stats: FlowStats;
}

/**
 * Урсгалын canvas засварлагч. `ReactFlowProvider` дотор байх ёстой (хуудас боодог).
 *
 * Төлөв бүхэлдээ энд: зангилаа, холбоос, нэр, эхлэх нөхцөл. "Хадгалах" дарах
 * хүртэл серверт юу ч явахгүй — идэвхтэй урсгалыг хагас зассан байдлаар
 * харилцагчид хэзээ ч хүргэхгүй.
 */
export function FlowEditor({ flow, stats }: FlowEditorProps) {
    const { t } = useLanguage();
    const s = t.flows;
    const queryClient = useQueryClient();
    const update = useUpdateFlow();
    const { data: products } = useProducts();
    const { screenToFlowPosition } = useReactFlow();
    const updateNodeInternals = useUpdateNodeInternals();

    const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>(toCanvasNodes(flow.graph));
    const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(toCanvasEdges(flow.graph));
    const [name, setName] = useState(flow.name);
    const [triggerType, setTriggerType] = useState<FlowTriggerType>(flow.trigger_type);
    const [keywords, setKeywords] = useState(flow.trigger_keywords.join(', '));
    const [isActive, setIsActive] = useState(flow.is_active);

    const snapshotOf = useCallback(
        (g: FlowGraph, n: string, tt: FlowTriggerType, kw: string, active: boolean) =>
            JSON.stringify({ g, n: n.trim(), tt, kw: parseKeywords(kw), active }),
        [],
    );
    const [savedSnapshot, setSavedSnapshot] = useState(() =>
        snapshotOf(toGraph(toCanvasNodes(flow.graph), toCanvasEdges(flow.graph)), flow.name, flow.trigger_type, flow.trigger_keywords.join(', '), flow.is_active),
    );

    const graph = useMemo(() => toGraph(nodes, edges), [nodes, edges]);
    const dirty = snapshotOf(graph, name, triggerType, keywords, isActive) !== savedSnapshot;

    // Хадгалаагүй өөрчлөлттэй хуудсыг хаахаас сэргийлнэ.
    useEffect(() => {
        if (!dirty) return;
        const handler = (e: BeforeUnloadEvent) => e.preventDefault();
        window.addEventListener('beforeunload', handler);
        return () => window.removeEventListener('beforeunload', handler);
    }, [dirty]);

    const warningList = useMemo(() => lintFlow(graph), [graph]);
    const canvasContext = useMemo(() => {
        const warnings: Record<string, string[]> = {};
        for (const w of warningList) {
            if (!w.nodeId) continue;
            (warnings[w.nodeId] ??= []).push(w.message);
        }
        const connected = new Set<string>();
        for (const e of edges) if (e.sourceHandle) connected.add(`${e.source}:${e.sourceHandle}`);
        return {
            stats,
            warnings,
            connected,
            labels: { nodeTypes: s.nodeTypes, textPlaceholder: s.textPlaceholder },
        };
    }, [warningList, edges, stats, s.nodeTypes, s.textPlaceholder]);

    const selectedNode = nodes.find((n) => n.selected) ?? null;

    const onConnect = useCallback(
        (connection: Connection) => {
            setEdges((current) => {
                const handle = connection.sourceHandle ?? null;
                // Нэг гаралт нэг л газар руу явна — шинэ холбоос хуучныг орлоно.
                const kept = current.filter((e) => !(e.source === connection.source && (e.sourceHandle ?? null) === handle));
                return addEdge(
                    {
                        ...connection,
                        sourceHandle: handle,
                        id: `e_${connection.source}_${handle ?? 'next'}_${connection.target}`,
                        style: EDGE_STYLE,
                    },
                    kept,
                );
            });
        },
        [setEdges],
    );

    const updateNodeData = useCallback(
        (nodeId: string, data: FlowNodeData) => {
            const node = nodes.find((n) => n.id === nodeId);
            if (!node) return;
            setNodes((current) => current.map((n) => (n.id === nodeId ? { ...n, data } : n)));

            // Гаралт алга болсон бол (товч устсан, товч нэмэгдэж "дараагийн" гаралт
            // алга болсон) түүнээс гарсан холбоос агаарт үлдэх ёсгүй.
            const before = outputsOf(node.type, node.data);
            const after = outputsOf(node.type, data);
            if (before.join('|') !== after.join('|')) {
                setEdges((current) =>
                    current.filter((e) => e.source !== nodeId || after.includes(e.sourceHandle ?? null)),
                );
                // Handle-ийн байрлалыг React Flow дахин хэмжих ёстой.
                requestAnimationFrame(() => updateNodeInternals(nodeId));
            }
        },
        [nodes, setNodes, setEdges, updateNodeInternals],
    );

    const deleteNode = useCallback(
        (nodeId: string) => {
            setNodes((current) => current.filter((n) => n.id !== nodeId));
            setEdges((current) => current.filter((e) => e.source !== nodeId && e.target !== nodeId));
        },
        [setNodes, setEdges],
    );

    const addNode = (type: FlowNodeType) => {
        if (nodes.length >= MAX_NODES) return;
        const pane = document.querySelector('.react-flow');
        const rect = pane?.getBoundingClientRect();
        const center = rect
            ? screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
            : { x: 0, y: 0 };
        // Дараалан нэмсэн алхмууд яг давхцахгүйн тулд бага зэрэг шилжүүлнэ.
        const jitter = (nodes.length % 5) * 24;
        const id = `n_${Math.random().toString(36).slice(2, 8)}`;
        setNodes((current) => [
            ...current.map((n) => ({ ...n, selected: false })),
            {
                id,
                type,
                position: { x: center.x - 120 + jitter, y: center.y - 60 + jitter },
                data: type === 'message' ? { text: '', buttons: [] } : type === 'listings' ? { productIds: [] } : { text: '' },
                selected: true,
            },
        ]);
    };

    const save = () => {
        const cleanName = name.trim();
        if (!cleanName) return;
        update.mutate(
            {
                id: flow.id,
                patch: {
                    name: cleanName,
                    trigger_type: triggerType,
                    trigger_keywords: parseKeywords(keywords),
                    is_active: isActive,
                    graph,
                },
            },
            {
                onSuccess: (result) => {
                    setSavedSnapshot(snapshotOf(graph, cleanName, triggerType, keywords, isActive));
                    queryClient.setQueryData(['flow', flow.id], (old: { stats: FlowStats } | undefined) => ({
                        flow: result.flow,
                        stats: old?.stats ?? stats,
                    }));
                    toast.success(s.saved);
                    if (result.deactivated > 0) {
                        toast.message(s.deactivatedOthers.replace('{count}', String(result.deactivated)));
                    }
                },
                onError: (e) => toast.error(e instanceof Error && e.message ? e.message : s.saveFailed),
            },
        );
    };

    const listings: InspectorListing[] = useMemo(
        () =>
            (products ?? [])
                .filter((p) => !!p.id)
                .map((p) => {
                    const row = p as unknown as { images?: string[] | null; image_url?: string | null; attributes?: unknown };
                    return {
                        id: p.id,
                        name: p.name,
                        attributes: row.attributes,
                        hasImage: !!(row.images?.[0] || row.image_url),
                    };
                }),
        [products],
    );

    const triggerLabels: Record<FlowTriggerType, string> = {
        first_message: s.triggerFirst,
        keyword: s.triggerKeyword,
        manual: s.triggerManual,
    };

    return (
        <div className="space-y-4">
            {/* ─── Толгой: нэр, эхлэх нөхцөл, идэвх, хадгалах ─── */}
            <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end min-w-0">
                    <Link
                        href="/dashboard/flows"
                        className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground hover:text-foreground shrink-0 sm:pb-2.5"
                    >
                        <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2} />
                        {s.back}
                    </Link>
                    <input
                        value={name}
                        onChange={(e) => setName(e.target.value.slice(0, 80))}
                        placeholder={s.namePlaceholder}
                        aria-label={s.namePlaceholder}
                        className={cn(inputCls, 'w-full sm:w-[240px] font-semibold')}
                    />
                    <div className="min-w-0">
                        <select
                            value={triggerType}
                            onChange={(e) => setTriggerType(e.target.value as FlowTriggerType)}
                            aria-label={s.triggerLabel}
                            className={cn(inputCls, 'w-full sm:w-[220px]')}
                        >
                            {FLOW_TRIGGER_TYPES.map((tt) => (
                                <option key={tt} value={tt}>
                                    {triggerLabels[tt]}
                                </option>
                            ))}
                        </select>
                    </div>
                    {triggerType === 'keyword' && (
                        <input
                            value={keywords}
                            onChange={(e) => setKeywords(e.target.value)}
                            placeholder={s.keywordsPlaceholder}
                            aria-label={s.keywordsLabel}
                            title={s.keywordsHelp}
                            className={cn(inputCls, 'w-full sm:w-[220px]')}
                        />
                    )}
                </div>

                <div className="flex items-center gap-4 flex-wrap">
                    <span
                        className={cn(
                            'inline-flex items-center gap-1.5 text-[12px]',
                            warningList.length > 0 ? 'text-[var(--gold)]' : 'text-white/40',
                        )}
                        title={warningList.map((w) => w.message).join('\n')}
                    >
                        {warningList.length > 0 ? (
                            <AlertTriangle className="h-3.5 w-3.5" strokeWidth={2} />
                        ) : (
                            <Check className="h-3.5 w-3.5" strokeWidth={2} />
                        )}
                        {warningList.length > 0 ? s.warnings.replace('{count}', String(warningList.length)) : s.noWarnings}
                    </span>
                    <Toggle enabled={isActive} onChange={setIsActive} label={isActive ? s.active : s.inactive} size="sm" />
                    <Button
                        onClick={save}
                        loading={update.isPending}
                        disabled={!dirty || !name.trim()}
                        size="sm"
                        leftIcon={<Save className="h-3.5 w-3.5" strokeWidth={2} />}
                    >
                        {s.save}
                    </Button>
                </div>
            </div>

            {(triggerType === 'first_message' || triggerType === 'keyword' || dirty) && (
                <div className="flex items-center justify-between gap-3 flex-wrap text-[11.5px]">
                    <span className="text-white/40">
                        {triggerType === 'first_message' ? s.firstHelp : triggerType === 'keyword' ? s.keywordsHelp : ''}
                    </span>
                    {dirty && <span className="text-[var(--gold)]">{s.unsaved}</span>}
                </div>
            )}

            {/* ─── Canvas + засварын самбар ─── */}
            <div className="flex flex-col lg:flex-row gap-4">
                <div className="card-outlined overflow-hidden min-w-0 h-[60vh] min-h-[420px] lg:flex-1 lg:h-[calc(100vh-250px)]">
                    <FlowCanvasContext.Provider value={canvasContext}>
                        <ReactFlow<CanvasNode, Edge>
                            nodes={nodes}
                            edges={edges}
                            onNodesChange={onNodesChange}
                            onEdgesChange={onEdgesChange}
                            onConnect={onConnect}
                            isValidConnection={(c) => c.source !== c.target}
                            nodeTypes={FLOW_NODE_COMPONENTS as unknown as NodeTypes}
                            colorMode="dark"
                            fitView
                            fitViewOptions={{ padding: 0.06, maxZoom: 1 }}
                            minZoom={0.25}
                            maxZoom={1.5}
                            deleteKeyCode={['Backspace', 'Delete']}
                        >
                            <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="rgba(255,255,255,0.08)" />
                            <Controls showInteractive={false} />
                            <Panel position="top-left">
                                <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#12121c]/95 p-1.5 max-w-[calc(100vw-80px)]">
                                    <span className="px-1.5 text-[11px] text-white/45 inline-flex items-center gap-1">
                                        <Plus className="h-3 w-3" strokeWidth={2} />
                                        <span className="hidden sm:inline">{s.addStep}</span>
                                    </span>
                                    {ADDABLE.map((type) => {
                                        const Icon = NODE_META[type].icon;
                                        return (
                                            <button
                                                key={type}
                                                type="button"
                                                onClick={() => addNode(type)}
                                                disabled={nodes.length >= MAX_NODES}
                                                title={`${s.nodeTypes[type]} — ${s.nodeHints[type]}`}
                                                aria-label={s.nodeTypes[type]}
                                                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-white/80 hover:bg-white/[0.07] disabled:opacity-40"
                                            >
                                                <Icon className="h-3.5 w-3.5" strokeWidth={2} style={{ color: NODE_META[type].tone }} />
                                                {/* Утсан дээр самбар canvas-ийг дарахгүйн тулд зөвхөн дүрс. */}
                                                <span className="hidden sm:inline">{s.nodeTypes[type]}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </Panel>
                        </ReactFlow>
                    </FlowCanvasContext.Provider>
                </div>

                <aside className="card-outlined lg:w-[330px] shrink-0 lg:max-h-[calc(100vh-250px)] overflow-y-auto">
                    <FlowInspector
                        node={selectedNode}
                        listings={listings}
                        statsDays={stats.days}
                        entered={selectedNode ? stats.entered[selectedNode.id] : undefined}
                        onChange={(data) => selectedNode && updateNodeData(selectedNode.id, data)}
                        onDelete={() => selectedNode && deleteNode(selectedNode.id)}
                    />
                </aside>
            </div>
        </div>
    );
}
