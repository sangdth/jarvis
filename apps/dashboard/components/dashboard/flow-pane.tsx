"use client";

import {
  type Edge,
  Handle,
  type Node,
  type NodeProps,
  Position,
  type ReactFlowInstance,
} from "@xyflow/react";
import {
  CornerDownLeftIcon,
  ExpandIcon,
  FocusIcon,
  Minimize2Icon,
} from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";

import { GRAPH_FIT, Graph } from "@/components/pipecat/graph/graph";
import {
  GraphNode,
  NodeCard,
  NodeDescription,
  NodeHeader,
  type NodeStatus,
  NodeStatusBadge,
  NodeTitle,
} from "@/components/pipecat/graph/node";
import {
  NodeConnector,
  NodeConnectorPort,
  NodeConnectorsLeft,
  NodeConnectorsRight,
} from "@/components/pipecat/graph/node-connector";
import {
  NodeGroup,
  NodeGroupIsland,
  NodeGroupTag,
  NodeGroupTitle,
} from "@/components/pipecat/graph/node-group";
import {
  NodeWire,
  type NodeWireData,
} from "@/components/pipecat/graph/node-wire";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  type DashboardState,
  nodeActive,
  nodeHasError,
  nodeLiveSubtitle,
  traceSpoken,
  traceStage,
} from "@/lib/dashboard-store";
import {
  COLUMNS,
  FLOW_WIRES,
  type FlowColumnTone,
  type FlowNodeId,
  getFlowNodeSpec,
  NODES,
} from "@/lib/flow-spec";
import { cn } from "@/lib/utils";

interface GroupNodeData extends Record<string, unknown> {
  readonly title: string;
  readonly tone: FlowColumnTone;
}

interface StageNodeData extends Record<string, unknown> {
  readonly nodeId: FlowNodeId;
  readonly title: string;
  readonly subtitle: string;
  readonly tone: FlowColumnTone;
  readonly status: NodeStatus;
  readonly inActive: boolean;
  readonly outActive: boolean;
  readonly hasIn: boolean;
  readonly hasOut: boolean;
}

type FlowCanvasNode =
  | Node<GroupNodeData, "group">
  | Node<StageNodeData, "stage">;
type FlowCanvasEdge = Edge<NodeWireData, "wire">;

function PipelineGroupNode({ data }: NodeProps<Node<GroupNodeData, "group">>) {
  return (
    <NodeGroup size="sm" tone={data.tone} className="h-full w-full">
      <NodeGroupTag>
        <NodeGroupTitle>{data.title}</NodeGroupTitle>
      </NodeGroupTag>
      <NodeGroupIsland className="h-full w-full" />
    </NodeGroup>
  );
}

function PipelineStageNode({ data }: NodeProps<Node<StageNodeData, "stage">>) {
  return (
    <GraphNode
      size="sm"
      tone={data.tone}
      status={data.status}
      className="cursor-pointer"
    >
      <NodeCard>
        {data.status === "active" ? (
          <NodeStatusBadge>live</NodeStatusBadge>
        ) : data.status === "error" ? (
          <NodeStatusBadge>drop</NodeStatusBadge>
        ) : null}
        <NodeHeader>
          <NodeTitle>{data.title}</NodeTitle>
          <NodeDescription className="truncate font-mono">
            {data.subtitle}
          </NodeDescription>
        </NodeHeader>
        {data.hasIn ? (
          <NodeConnectorsLeft>
            <NodeConnector active={data.inActive}>
              <NodeConnectorPort
                render={
                  <Handle
                    type="target"
                    position={Position.Left}
                    id="in"
                    isConnectable={false}
                  />
                }
              />
            </NodeConnector>
          </NodeConnectorsLeft>
        ) : null}
        {data.hasOut ? (
          <NodeConnectorsRight>
            <NodeConnector active={data.outActive}>
              <NodeConnectorPort
                render={
                  <Handle
                    type="source"
                    position={Position.Right}
                    id="out"
                    isConnectable={false}
                  />
                }
              />
            </NodeConnector>
          </NodeConnectorsRight>
        ) : null}
      </NodeCard>
    </GraphNode>
  );
}

const NODE_TYPES = {
  group: PipelineGroupNode,
  stage: PipelineStageNode,
} as const;

const EDGE_TYPES = {
  wire: NodeWire,
} as const;

const INCOMING_SET = new Set<FlowNodeId>(FLOW_WIRES.map((w) => w.target));
const OUTGOING_SET = new Set<FlowNodeId>(FLOW_WIRES.map((w) => w.source));

export interface FlowPaneProps {
  readonly state: DashboardState;
  readonly nowMs: number;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly onFocus: () => void;
  readonly onToggleZoom: () => void;
}

export function FlowPane({
  state,
  nowMs,
  focused,
  zoomed,
  onFocus,
  onToggleZoom,
}: FlowPaneProps) {
  const flowRef = useRef<ReactFlowInstance<
    FlowCanvasNode,
    FlowCanvasEdge
  > | null>(null);
  const [inspectedNodeId, setInspectedNodeId] = useState<FlowNodeId | null>(
    null,
  );

  const activeById = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const spec of NODES) {
      map[spec.id] = nodeActive(state, spec.id, nowMs);
    }
    return map as Readonly<Record<FlowNodeId, boolean>>;
  }, [state, nowMs]);

  const errorById = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const spec of NODES) {
      map[spec.id] = nodeHasError(state, spec.id, nowMs);
    }
    return map as Readonly<Record<FlowNodeId, boolean>>;
  }, [state, nowMs]);

  const nodes = useMemo<FlowCanvasNode[]>(() => {
    const groupNodes: FlowCanvasNode[] = COLUMNS.map((col) => ({
      id: col.id,
      type: "group",
      position: { x: col.index * 256, y: 16 },
      width: 224,
      height: 272,
      draggable: false,
      selectable: false,
      data: {
        title: col.title,
        tone: col.tone,
      },
    }));

    const stageNodes: FlowCanvasNode[] = NODES.map((spec) => {
      const col = COLUMNS[spec.columnIndex];
      const active = activeById[spec.id];
      const hasErr = errorById[spec.id];
      const status: NodeStatus = hasErr ? "error" : active ? "active" : "idle";

      return {
        id: spec.id,
        type: "stage",
        parentId: col.id,
        extent: "parent",
        position: { x: 16, y: 32 + spec.rowIndex * 80 },
        initialWidth: 192,
        initialHeight: 60,
        draggable: false,
        data: {
          nodeId: spec.id,
          title: spec.title,
          subtitle: nodeLiveSubtitle(state, spec.id),
          tone: spec.tone,
          status,
          inActive: active,
          outActive: active,
          hasIn: INCOMING_SET.has(spec.id),
          hasOut: OUTGOING_SET.has(spec.id),
        },
      };
    });

    return [...groupNodes, ...stageNodes];
  }, [activeById, errorById, state]);

  const returnActive =
    Boolean(activeById.tts) ||
    Boolean(state.pulses.runners && nowMs - state.pulses.runners < 1500);

  const edges = useMemo<FlowCanvasEdge[]>(() => {
    return FLOW_WIRES.map((wire) => {
      const isReturn = Boolean(wire.isReturn);
      const wireActive = isReturn
        ? returnActive
        : Boolean(activeById[wire.source] && activeById[wire.target]);

      return {
        id: wire.id,
        type: "wire",
        source: wire.source,
        target: wire.target,
        sourceHandle: "out",
        targetHandle: "in",
        selectable: false,
        label: wire.label ? (
          <span className="rounded-full border border-amber-500/40 bg-card/95 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300 shadow-xs">
            {wire.label}
          </span>
        ) : undefined,
        data: {
          tone: wire.tone,
          dashed: isReturn,
          active: wireActive,
          signal: isReturn ? false : wireActive,
        },
      };
    });
  }, [activeById, returnActive]);

  const handleFit = useCallback(() => {
    void flowRef.current?.fitView(GRAPH_FIT);
  }, []);

  const newestTrace = state.traces[state.traces.length - 1];
  const selectedTrace =
    state.traces[state.selectedTraceIndex] ?? newestTrace ?? null;
  const selectedTraceStages = useMemo(() => {
    if (!selectedTrace) return [];
    const seen = new Map<string, number>();
    return selectedTrace.stages.slice(-8).map((stage) => {
      const base = `${selectedTrace.id}-${stage.kind}-${stage.ts}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return { stage, id: `${base}-${count}` };
    });
  }, [selectedTrace]);
  const lastReturn = newestTrace
    ? traceStage(newestTrace, "RETURN")
    : undefined;
  const lastSpoken = newestTrace ? traceSpoken(newestTrace) : undefined;
  const inspectedSpec = inspectedNodeId
    ? getFlowNodeSpec(inspectedNodeId)
    : undefined;

  return (
    <section
      aria-label="1 Live Flow"
      onMouseDown={onFocus}
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden bg-card/30",
        focused && "ring-1 ring-inset ring-sky-400/50",
      )}
    >
      {/* Pane Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card/70 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "font-mono text-[11px] font-semibold tracking-wider uppercase",
              focused ? "text-sky-300" : "text-muted-foreground",
            )}
          >
            1 LIVE FLOW
          </span>
          <span className="hidden font-mono text-[11px] text-muted-foreground sm:inline">
            · click node to inspect · green active · amber return
          </span>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={handleFit}
            title="Fit topology to viewport"
            className="font-mono text-[11px]"
          >
            <FocusIcon />
            Fit
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onToggleZoom}
            aria-label={zoomed ? "Exit zoom" : "Zoom flow pane"}
            title="Zoom pane (z)"
          >
            {zoomed ? <Minimize2Icon /> : <ExpandIcon />}
          </Button>
        </div>
      </div>

      {/* Pipecat Graph Canvas */}
      <div className="relative min-h-0 flex-1">
        <Graph<FlowCanvasNode, FlowCanvasEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          grid={16}
          pattern="dots"
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable
          proOptions={{ hideAttribution: true }}
          onInit={(instance) => {
            flowRef.current = instance;
          }}
          onNodeClick={(_, node) => {
            const spec = getFlowNodeSpec(node.id);
            if (spec) {
              setInspectedNodeId(spec.id);
            }
          }}
        />
      </div>

      {/* Return Path Strip */}
      <div className="flex shrink-0 items-center gap-3 overflow-x-auto border-t border-border/60 bg-background/70 px-3 py-1 font-mono text-[11px] whitespace-nowrap">
        <span className="inline-flex items-center gap-1 font-medium text-amber-300">
          <CornerDownLeftIcon className="size-3" />
          RETURN ↩ agent output → SSE → retell → TTS
        </span>
        {lastReturn ? (
          <span className="text-muted-foreground">
            last: {lastReturn.detail}
          </span>
        ) : null}
        {lastSpoken ? (
          <span className="truncate text-foreground">
            spoke: {lastSpoken.text}
          </span>
        ) : null}
      </div>

      {/* Node Architecture Detail Sheet */}
      <Sheet
        open={inspectedSpec !== undefined}
        onOpenChange={(open) => {
          if (!open) setInspectedNodeId(null);
        }}
      >
        <SheetContent side="right" className="overflow-y-auto sm:max-w-md">
          {inspectedSpec ? (
            <>
              <SheetHeader className="border-b border-border/60 pb-3">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {COLUMNS[inspectedSpec.columnIndex].title}
                  </Badge>
                  <Badge
                    variant={
                      activeById[inspectedSpec.id] ? "default" : "secondary"
                    }
                    className="font-mono text-[10px]"
                  >
                    {activeById[inspectedSpec.id] ? "ACTIVE" : "IDLE"}
                  </Badge>
                </div>
                <SheetTitle className="pt-1 font-mono text-base">
                  {inspectedSpec.title}
                </SheetTitle>
                <SheetDescription className="font-mono text-xs">
                  {inspectedSpec.summary}
                </SheetDescription>
              </SheetHeader>

              <div className="flex flex-col gap-4 px-4 pb-6 text-xs">
                <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
                  <div className="mb-1 font-mono text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                    Source Path
                  </div>
                  <code className="font-mono text-xs break-all text-sky-300">
                    {inspectedSpec.file}
                  </code>
                </div>

                <div>
                  <div className="mb-1.5 font-mono text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                    Architecture Role
                  </div>
                  <p className="leading-relaxed text-foreground/90">
                    {inspectedSpec.detail}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2 rounded-lg border border-border/70 bg-background/50 p-3 font-mono">
                  <div>
                    <div className="text-[10px] text-muted-foreground uppercase">
                      Live Readout
                    </div>
                    <div className="mt-0.5 truncate text-xs font-medium text-foreground">
                      {nodeLiveSubtitle(state, inspectedSpec.id)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground uppercase">
                      Stage ID
                    </div>
                    <div className="mt-0.5 text-xs font-medium text-muted-foreground">
                      {inspectedSpec.id}
                    </div>
                  </div>
                </div>

                {selectedTrace ? (
                  <div className="flex flex-col gap-2">
                    <div className="font-mono text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                      Selected Turn #{selectedTrace.id} Stages
                    </div>
                    <div className="divide-y divide-border/50 rounded-lg border border-border/70 bg-background/40 font-mono text-[11px]">
                      {selectedTraceStages.map(({ stage, id }) => (
                        <div
                          key={id}
                          className="flex flex-col gap-0.5 px-2.5 py-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-sky-300">
                              {stage.kind}
                            </span>
                            <span className="text-[10px] text-muted-foreground tabular-nums">
                              {stage.detail ||
                                `+${Math.max(0, stage.ts - selectedTrace.started).toFixed(2)}s`}
                            </span>
                          </div>
                          {stage.text ? (
                            <p className="line-clamp-2 text-foreground/85">
                              {stage.text}
                            </p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </section>
  );
}
