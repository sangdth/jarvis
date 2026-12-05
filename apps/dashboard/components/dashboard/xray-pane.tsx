"use client";

import { ExpandIcon, Minimize2Icon } from "lucide-react";
import { useMemo } from "react";

import { MicMeter } from "@/components/dashboard/mic-meter";
import { DuplexTimelineView } from "@/components/pipecat/duplex-timeline";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import {
  type DashboardState,
  isNodePulsing,
  type MicLevelStore,
  matchesLogFilter,
  matchesStageFilter,
  telemetryPrimaryText,
  telemetryShortKind,
  traceHeadline,
  traceSpoken,
} from "@/lib/dashboard-store";
import type { LogFilter, StageTone } from "@/lib/types";
import { cn } from "@/lib/utils";

const FILTER_OPTIONS: ReadonlyArray<{
  readonly value: LogFilter;
  readonly label: string;
  readonly keyHint: string;
}> = [
  { value: "all", label: "all", keyHint: "A" },
  { value: "voice", label: "voice", keyHint: "v" },
  { value: "brain", label: "brain", keyHint: "b" },
  { value: "errors", label: "errors", keyHint: "e" },
];

function stageToneClass(tone: StageTone): string {
  switch (tone) {
    case "ok":
      return "text-emerald-300";
    case "think":
      return "text-violet-300";
    case "return":
      return "text-amber-300";
    case "bad":
      return "text-destructive";
    case "info":
      return "text-sky-300";
  }
}

export interface XrayPaneProps {
  readonly state: DashboardState;
  readonly micStore: MicLevelStore;
  readonly logFilter: LogFilter;
  readonly daemonLog: string;
  readonly nowMs: number;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly onFocus: () => void;
  readonly onChangeFilter: (filter: LogFilter) => void;
  readonly onToggleZoom: () => void;
}

export function XrayPane({
  state,
  micStore,
  logFilter,
  daemonLog,
  nowMs,
  focused,
  zoomed,
  onFocus,
  onChangeFilter,
  onToggleZoom,
}: XrayPaneProps) {
  const selectedTrace =
    state.traces[
      Math.min(state.selectedTraceIndex, Math.max(0, state.traces.length - 1))
    ] ?? null;

  const visibleStages = useMemo(() => {
    if (!selectedTrace) return [];
    const seen = new Map<string, number>();
    return selectedTrace.stages
      .filter((stage) => matchesStageFilter(logFilter, stage))
      .map((stage) => {
        const base = `${selectedTrace.id}-${stage.kind}-${stage.ts}`;
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        return { stage, id: `${base}-${count}` };
      });
  }, [selectedTrace, logFilter]);

  const activeTurnId = selectedTrace?.id ?? "";
  const filteredEvents = useMemo(() => {
    return state.events.filter((ev) => {
      if (!matchesLogFilter(logFilter, ev)) return false;
      const evTurn = typeof ev.turn_id === "string" ? ev.turn_id : "";
      return !activeTurnId || evTurn !== activeTurnId;
    });
  }, [state.events, logFilter, activeTurnId]);

  const recentEvents = useMemo(() => {
    const seen = new Map<string, number>();
    return filteredEvents.slice(-30).map((ev) => {
      const base = `ev-${ev.seq}-${ev.ts}-${ev.event}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return { ev, id: `${base}-${count}` };
    });
  }, [filteredEvents]);

  const daemonLines = useMemo(() => {
    const trimmed = daemonLog.trim();
    if (!trimmed) return [];
    const seen = new Map<string, number>();
    return trimmed
      .split("\n")
      .slice(-50)
      .map((line) => {
        const base = line.slice(0, 36);
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        return { line, id: `errlog-${base}-${count}` };
      });
  }, [daemonLog]);

  const userSpeaking = isNodePulsing(state.pulses, "stt", nowMs);
  const agentSpeaking = isNodePulsing(state.pulses, "tts", nowMs);

  return (
    <aside
      aria-label="5 X-Ray, Duplex and Logs"
      onMouseDown={onFocus}
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden bg-card/35",
        focused && "ring-1 ring-inset ring-sky-400/50",
      )}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card/70 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 font-mono text-[11px]">
          <span
            className={cn(
              "font-semibold tracking-wider uppercase",
              focused ? "text-sky-300" : "text-muted-foreground",
            )}
          >
            5 X-RAY
          </span>
          {selectedTrace ? (
            <span className="truncate text-muted-foreground">
              · #{selectedTrace.id} · {selectedTrace.done ? "done" : "live"}
            </span>
          ) : null}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onToggleZoom}
          aria-label={zoomed ? "Exit zoom" : "Zoom X-Ray sidebar"}
          title="Zoom pane (z)"
        >
          {zoomed ? <Minimize2Icon /> : <ExpandIcon />}
        </Button>
      </div>

      {/* Live Audio Header: Mic Meter + DuplexTimelineView */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/60 bg-background/55 px-3 py-2">
        <MicMeter store={micStore} />
        <div className="h-[88px] overflow-hidden rounded-md border border-border/50 bg-card/40 px-2 pt-0.5">
          <div className="origin-top scale-y-[0.62]">
            <DuplexTimelineView
              noLegend
              noBackchannels
              noSegmentLabels
              noTimeLabels
              running={state.daemonConnected}
              markers={state.duplex.markers}
              agentSpeaking={agentSpeaking}
              userSpeaking={userSpeaking}
              agentLabel="jarvis"
              userLabel="mic"
            />
          </div>
        </div>
      </div>

      {/* Turn X-Ray Trace */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto border-b border-border/60 px-3 py-2.5 scrollbar-thin">
        {selectedTrace ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-background/45 p-2 font-mono text-[11px]">
              <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                <span>
                  turn #{selectedTrace.id} ({state.selectedTraceIndex + 1}/
                  {state.traces.length})
                </span>
                <span>
                  {selectedTrace.stages.length} stages ·{" "}
                  {selectedTrace.done ? "done" : "live"}
                </span>
              </div>
              <div className="truncate text-foreground">
                <span className="text-muted-foreground">heard </span>
                {traceHeadline(selectedTrace)}
              </div>
              <div className="truncate text-emerald-300">
                <span className="text-muted-foreground">spoke </span>
                {traceSpoken(selectedTrace)?.text ?? "—"}
              </div>
            </div>

            <Trace className="gap-1.5">
              {visibleStages.map(({ stage, id }, idx) => {
                const offsetSec = Math.max(
                  0,
                  stage.ts - selectedTrace.started,
                ).toFixed(2);
                const isLast = idx === visibleStages.length - 1;
                const lineStatus: "error" | "running" | undefined =
                  stage.tone === "bad"
                    ? "error"
                    : !selectedTrace.done && isLast
                      ? "running"
                      : undefined;
                const hasBody = stage.text.trim().length > 0;

                return (
                  <TraceCollapsible
                    key={id}
                    defaultOpen={idx >= visibleStages.length - 3}
                  >
                    <TraceCollapsibleTrigger className="w-full justify-between font-mono text-xs">
                      <TraceLine status={lineStatus} className="min-w-0 flex-1">
                        <span
                          className={cn(
                            "w-16 shrink-0 font-semibold",
                            stageToneClass(stage.tone),
                          )}
                        >
                          {stage.kind}
                        </span>
                        <TraceTitle className="text-foreground/85">
                          {stage.detail || stage.text || "—"}
                        </TraceTitle>
                        <TraceDescription className="ml-auto text-[10px]">
                          +{offsetSec}s
                        </TraceDescription>
                      </TraceLine>
                    </TraceCollapsibleTrigger>
                    {hasBody ? (
                      <TraceCollapsibleContent className="font-mono text-[11px] whitespace-pre-wrap text-foreground/80">
                        {stage.text}
                      </TraceCollapsibleContent>
                    ) : null}
                  </TraceCollapsible>
                );
              })}
            </Trace>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center text-center font-mono text-xs text-muted-foreground">
            Say something to Jarvis — each pipeline stage lands here live.
          </div>
        )}
      </div>

      {/* Filtered Event Stream */}
      <div className="flex h-44 shrink-0 flex-col border-b border-border/60">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/40 bg-card/50 px-3 py-1">
          <span className="font-mono text-[10px] font-semibold tracking-wider text-sky-300 uppercase">
            Events ({filteredEvents.length}/{state.events.length})
          </span>
          <div className="flex items-center gap-1">
            {FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onChangeFilter(opt.value)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                  logFilter === opt.value
                    ? "bg-sky-500/20 font-semibold text-sky-300"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
                <Kbd className="h-3.5 min-w-3.5 px-0.5 text-[9px]">
                  {opt.keyHint}
                </Kbd>
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-1.5 font-mono text-[11px] scrollbar-thin">
          {recentEvents.length === 0 ? (
            <div className="py-3 text-center text-muted-foreground/70">
              {state.events.length === 0
                ? "No telemetry events yet."
                : "Other turns & brain events appear here."}
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {recentEvents.map(({ ev, id }) => {
                const kind = telemetryShortKind(ev.event);
                const main = telemetryPrimaryText(ev);
                return (
                  <div key={id} className="flex items-baseline gap-2 truncate">
                    <span className="w-9 shrink-0 text-right text-[10px] text-muted-foreground/60 tabular-nums">
                      {ev.seq}
                    </span>
                    <span
                      className={cn(
                        "w-14 shrink-0 font-semibold",
                        stageToneClass(kind.tone),
                      )}
                    >
                      {kind.label}
                    </span>
                    <span className="truncate text-foreground/85">
                      {main || ev.event}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Daemon Stderr Log Tail */}
      <div className="flex h-40 shrink-0 flex-col bg-background/60">
        <div className="shrink-0 border-b border-border/40 bg-card/50 px-3 py-1 font-mono text-[10px] font-semibold tracking-wider text-violet-300 uppercase">
          Daemon Log · jarvis.err.log
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-1.5 font-mono text-[10px] leading-snug scrollbar-thin">
          {daemonLines.length === 0 ? (
            <div className="py-2 text-muted-foreground/70">
              (empty or missing)
            </div>
          ) : (
            daemonLines.map(({ line, id }) => {
              const isErr =
                line.includes("ERROR") || line.includes("Traceback");
              const isWarn = !isErr && line.includes("WARNING");
              return (
                <div
                  key={id}
                  className={cn(
                    "truncate",
                    isErr
                      ? "text-destructive"
                      : isWarn
                        ? "text-amber-300"
                        : "text-muted-foreground",
                  )}
                  title={line}
                >
                  {line}
                </div>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
}
