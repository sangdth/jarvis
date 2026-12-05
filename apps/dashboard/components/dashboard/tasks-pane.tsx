"use client";

import { ExpandIcon, ExternalLinkIcon, Minimize2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import { Area, AreaChart, XAxis, YAxis } from "recharts";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  type DashboardState,
  flattenTaskTree,
  taskGlyph,
} from "@/lib/dashboard-store";
import type { Attempt, Task } from "@/lib/types";
import { cn } from "@/lib/utils";

const METRIC_CHART_CONFIG = {
  metric: {
    label: "Metric",
    color: "var(--active-background)",
  },
} satisfies ChartConfig;

function taskStatusClass(status: string): string {
  switch (status) {
    case "done":
      return "text-emerald-400";
    case "in_progress":
      return "text-sky-300";
    case "ready":
      return "text-sky-400";
    case "blocked":
      return "text-destructive";
    case "draft":
      return "text-amber-300";
    default:
      return "text-muted-foreground";
  }
}

interface MetricSparklineProps {
  readonly attempts: readonly Attempt[];
  readonly heightClass?: string;
}

function MetricSparkline({
  attempts,
  heightClass = "h-16",
}: MetricSparklineProps) {
  const data = useMemo(() => {
    const withMetric = attempts
      .filter(
        (a): a is Attempt & { readonly metric_value: number } =>
          typeof a.metric_value === "number" && Number.isFinite(a.metric_value),
      )
      .slice()
      .sort((a, b) => a.id - b.id);
    return withMetric.map((a) => ({
      attempt: `#${a.id}`,
      metric: a.metric_value,
    }));
  }, [attempts]);

  if (data.length < 2) return null;

  const first = data[0]?.metric ?? 0;
  const last = data[data.length - 1]?.metric ?? 0;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between font-mono text-[10px] text-muted-foreground">
        <span>
          Metric convergence ({data.length} attempts): {first} → {last}
        </span>
      </div>
      <ChartContainer
        config={METRIC_CHART_CONFIG}
        initialDimension={{ width: 280, height: 64 }}
        className={cn("aspect-auto w-full", heightClass)}
      >
        <AreaChart
          data={data}
          margin={{ top: 4, right: 6, bottom: 0, left: 6 }}
        >
          <XAxis dataKey="attempt" hide />
          <YAxis domain={["auto", "auto"]} hide />
          <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
          <Area
            type="monotone"
            dataKey="metric"
            stroke="var(--color-metric)"
            fill="var(--color-metric)"
            fillOpacity={0.18}
            strokeWidth={1.75}
            isAnimationActive={false}
          />
        </AreaChart>
      </ChartContainer>
    </div>
  );
}

export interface TasksPaneProps {
  readonly state: DashboardState;
  readonly selectedTaskId: string | null;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly onFocus: () => void;
  readonly onSelectTask: (taskId: string) => void;
  readonly onToggleZoom: () => void;
}

export function TasksPane({
  state,
  selectedTaskId,
  focused,
  zoomed,
  onFocus,
  onSelectTask,
  onToggleZoom,
}: TasksPaneProps) {
  const [sheetOpen, setSheetOpen] = useState(false);

  const flatRows = useMemo(
    () => flattenTaskTree(state.snapshot.tasks),
    [state.snapshot.tasks],
  );

  const readyCount = useMemo(
    () => state.snapshot.tasks.filter((t) => t.status === "ready").length,
    [state.snapshot.tasks],
  );
  const blockedCount = useMemo(
    () => state.snapshot.tasks.filter((t) => t.status === "blocked").length,
    [state.snapshot.tasks],
  );

  const activeTask: Task | null = useMemo(() => {
    if (flatRows.length === 0) return null;
    if (selectedTaskId) {
      const found = state.snapshot.tasks.find((t) => t.id === selectedTaskId);
      if (found) return found;
    }
    return flatRows[0]?.task ?? null;
  }, [flatRows, selectedTaskId, state.snapshot.tasks]);

  const activeTaskAttempts = useMemo(() => {
    if (!activeTask) return [];
    return state.snapshot.attempts.filter((a) => a.task_id === activeTask.id);
  }, [activeTask, state.snapshot.attempts]);

  return (
    <section
      aria-label="3 Tasks"
      onMouseDown={onFocus}
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden bg-card/30",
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
            3 TASKS
          </span>
          <span className="text-muted-foreground">
            · {state.snapshot.tasks.length} total · {readyCount} ready
            {blockedCount > 0 ? (
              <span className="text-destructive">
                {" "}
                · {blockedCount} blocked
              </span>
            ) : null}
          </span>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onToggleZoom}
          aria-label={zoomed ? "Exit zoom" : "Zoom tasks pane"}
          title="Zoom pane (z)"
        >
          {zoomed ? <Minimize2Icon /> : <ExpandIcon />}
        </Button>
      </div>

      {/* DAG Task List */}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        {flatRows.length === 0 ? (
          <div className="flex h-full items-center justify-center p-4 text-center font-mono text-xs text-muted-foreground">
            No board tasks yet — run `jarvis add` or ask Jarvis to plan one.
          </div>
        ) : (
          <div className="divide-y divide-border/40">
            {flatRows.map(({ task, depth }) => {
              const selected = activeTask?.id === task.id;
              const modeLabel =
                !task.mode || task.mode === "AUTONOMOUS" ? "AUTO" : task.mode;

              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => onSelectTask(task.id)}
                  onDoubleClick={() => {
                    onSelectTask(task.id);
                    setSheetOpen(true);
                  }}
                  style={{ paddingLeft: `${12 + depth * 16}px` }}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 pr-3 text-left text-xs transition-colors hover:bg-muted/40",
                    selected && "bg-muted/65",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn(
                        "shrink-0 font-mono text-xs",
                        taskStatusClass(task.status),
                      )}
                    >
                      {taskGlyph(task.status)}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] font-semibold text-sky-300">
                      {task.id}
                    </span>
                    <span
                      className={cn(
                        "truncate",
                        selected
                          ? "font-medium text-foreground"
                          : "text-foreground/85",
                      )}
                    >
                      {task.title}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
                    <span className="text-muted-foreground">
                      {task.repo} · {modeLabel}
                    </span>
                    {task.strike_count > 0 ? (
                      <Badge
                        variant="destructive"
                        className="h-4 px-1.5 text-[9px]"
                      >
                        strike {task.strike_count}/3
                      </Badge>
                    ) : null}
                    {task.child_strategy === "any" ? (
                      <Badge
                        variant="outline"
                        className="h-4 border-violet-500/40 px-1.5 text-[9px] text-violet-300"
                      >
                        ANY
                      </Badge>
                    ) : null}
                    {task.best_metric !== null ? (
                      <span className="text-emerald-300 tabular-nums">
                        best {task.best_metric}
                      </span>
                    ) : null}
                    {task.metric_target ? (
                      <span className="text-violet-300">
                        [{task.metric_target}]
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Task Inline Summary + Convergence Sparkline */}
      {activeTask ? (
        <div className="flex shrink-0 flex-col gap-1.5 border-t border-border/60 bg-background/55 px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 font-mono text-[11px]">
              <span className="font-semibold text-sky-300">
                {activeTask.id}
              </span>
              <span className={taskStatusClass(activeTask.status)}>
                [{activeTask.kind}/{activeTask.mode || "AUTONOMOUS"}]{" "}
                {activeTask.status}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setSheetOpen(true)}
              className="h-5 px-1.5 font-mono text-[10px]"
            >
              <ExternalLinkIcon />
              Details
            </Button>
          </div>

          {activeTask.spec ? (
            <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
              {activeTask.spec}
            </p>
          ) : null}

          {activeTask.verify_cmd ? (
            <div className="truncate font-mono text-[10px] text-sky-300/90">
              <span className="text-muted-foreground">verify: </span>
              {activeTask.verify_cmd}
            </div>
          ) : null}

          <MetricSparkline attempts={activeTaskAttempts} heightClass="h-12" />
        </div>
      ) : null}

      {/* Full Task Detail Sheet */}
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent side="right" className="overflow-y-auto sm:max-w-lg">
          {activeTask ? (
            <>
              <SheetHeader className="border-b border-border/60 pb-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {activeTask.id}
                  </Badge>
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    {activeTask.status}
                  </Badge>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {activeTask.repo}
                  </Badge>
                </div>
                <SheetTitle className="pt-1 text-base">
                  {activeTask.title}
                </SheetTitle>
                <SheetDescription className="font-mono text-xs">
                  {activeTask.kind} · {activeTask.mode || "AUTONOMOUS"} ·
                  priority {activeTask.priority} · runner {activeTask.runner}
                </SheetDescription>
              </SheetHeader>

              <div className="flex flex-col gap-4 px-4 pb-6 text-xs">
                <div>
                  <div className="mb-1 font-mono text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                    Specification
                  </div>
                  <div className="rounded-lg border border-border/60 bg-background/50 p-3 leading-relaxed whitespace-pre-wrap text-foreground/90">
                    {activeTask.spec || "(no spec)"}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 rounded-lg border border-border/60 bg-muted/25 p-3 font-mono text-[11px]">
                  <div>
                    <div className="text-[10px] text-muted-foreground">
                      Parent
                    </div>
                    <div>{activeTask.parent_id ?? "—"}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">
                      Strikes
                    </div>
                    <div>{activeTask.strike_count} / 3</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">
                      Metric Target
                    </div>
                    <div className="text-violet-300">
                      {activeTask.metric_target ?? "—"}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">
                      Best Metric
                    </div>
                    <div className="text-emerald-300">
                      {activeTask.best_metric ?? "—"}
                    </div>
                  </div>
                  <div className="col-span-2">
                    <div className="text-[10px] text-muted-foreground">
                      Verify Command
                    </div>
                    <div className="break-all text-sky-300">
                      {activeTask.verify_cmd ?? "—"}
                    </div>
                  </div>
                  {activeTask.best_branch ? (
                    <div className="col-span-2">
                      <div className="text-[10px] text-muted-foreground">
                        Best Branch / SHA
                      </div>
                      <div className="break-all">
                        {activeTask.best_branch}{" "}
                        {activeTask.best_sha
                          ? `(${activeTask.best_sha.slice(0, 10)})`
                          : ""}
                      </div>
                    </div>
                  ) : null}
                </div>

                <MetricSparkline
                  attempts={activeTaskAttempts}
                  heightClass="h-24"
                />

                <div className="flex flex-col gap-1.5">
                  <div className="font-mono text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                    Attempts ({activeTaskAttempts.length})
                  </div>
                  {activeTaskAttempts.length === 0 ? (
                    <div className="font-mono text-xs text-muted-foreground">
                      No attempts recorded yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background/40 font-mono text-[11px]">
                      {activeTaskAttempts.slice(0, 12).map((attempt) => (
                        <div
                          key={attempt.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="text-muted-foreground">
                              #{attempt.id}
                            </span>
                            <span className="text-violet-300">
                              {attempt.role}
                            </span>
                            <span className="truncate text-foreground">
                              {attempt.outcome}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 tabular-nums">
                            {attempt.metric_value !== null ? (
                              <span className="text-emerald-300">
                                m={attempt.metric_value}
                              </span>
                            ) : null}
                            <span className="text-amber-300">
                              ${attempt.cost_usd.toFixed(4)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </section>
  );
}
