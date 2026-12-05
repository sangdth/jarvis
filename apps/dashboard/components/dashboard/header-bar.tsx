"use client";

import {
  AlertTriangleIcon,
  HelpCircleIcon,
  LogOutIcon,
  Minimize2Icon,
  SquareIcon,
} from "lucide-react";

import { ClientStatusValue } from "@/components/pipecat/client-status";
import { Metric } from "@/components/pipecat/metric";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Progress } from "@/components/ui/progress";
import {
  budgetRatio,
  type DashboardState,
  formatUptime,
  isReconcilerRunning,
  shortPhase,
} from "@/lib/dashboard-store";
import type { BrainMode, PaneId } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface HeaderBarProps {
  readonly state: DashboardState;
  readonly zoomedPane: PaneId | null;
  readonly actionBusy: boolean;
  readonly onToggleMode: (nextMode: BrainMode) => void;
  readonly onStopRun: (runId: string) => void;
  readonly onResetZoom: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onLogout: () => void;
}

const formatUsd = (val: number): string => `$${val.toFixed(2)}`;
const formatInt = (val: number): string => String(Math.round(val));

export function HeaderBar({
  state,
  zoomedPane,
  actionBusy,
  onToggleMode,
  onStopRun,
  onResetZoom,
  onOpenShortcuts,
  onLogout,
}: HeaderBarProps) {
  const mode = state.snapshot.state.mode;
  const nextMode: BrainMode = mode === "AUTONOMOUS" ? "ASSIST" : "AUTONOMOUS";
  const ratio = budgetRatio(state.snapshot.state);
  const pct = Math.round(ratio * 100);
  const running = isReconcilerRunning(state.phase);
  const approvals = state.snapshot.counts.approvals_queued;
  const version = state.snapshot.status?.version ?? null;
  const pid = state.daemonPid ?? state.snapshot.status?.pid ?? null;
  const uptime = state.daemonUptime || state.snapshot.status?.uptime_s || 0;

  return (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border/80 bg-card/60 px-3 py-2 backdrop-blur-xs">
      {/* Left: Brand + Daemon Link + Mode + Voice/Speaker/Reconciler pills */}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 pr-1">
          <span className="font-mono text-xs font-bold tracking-widest text-foreground uppercase">
            JARVIS
          </span>
          {version || pid ? (
            <span className="hidden font-mono text-[11px] text-muted-foreground xl:inline">
              {version ? `${version}` : ""}
              {pid ? ` · pid ${pid}` : ""}
              {uptime > 0 ? ` · up ${formatUptime(uptime)}` : ""}
            </span>
          ) : null}
        </div>

        <button
          type="button"
          disabled={actionBusy}
          onClick={() => onToggleMode(nextMode)}
          title={`Switch to ${nextMode} mode (shortcut: m)`}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md border px-2 font-mono text-[11px] font-semibold tracking-wide transition-colors disabled:opacity-50",
            mode === "AUTONOMOUS"
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
              : "border-sky-500/40 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25",
          )}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              mode === "AUTONOMOUS" ? "bg-emerald-400" : "bg-sky-400",
            )}
          />
          {mode}
          <Kbd className="h-4 min-w-4 bg-background/60 px-1 text-[10px]">m</Kbd>
        </button>

        <div className="flex items-center gap-1.5 rounded-md border border-border/70 bg-background/60 px-2 py-1">
          <span className="font-mono text-[10px] text-muted-foreground uppercase">
            sse
          </span>
          <ClientStatusValue state={state.sseState} />
        </div>

        {/* Voice mode */}
        <Badge
          variant="outline"
          className={cn(
            "h-6 rounded-md font-mono text-[11px]",
            state.voiceMode === "BEEP_ONLY"
              ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
              : state.voiceMode === "VOICE"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "text-muted-foreground",
          )}
        >
          <span className="text-muted-foreground">voice</span>
          <span>{state.voiceMode}</span>
        </Badge>

        {/* Check mode */}
        <Badge
          variant="outline"
          className={cn(
            "hidden h-6 rounded-md font-mono text-[11px] sm:inline-flex",
            state.checkMode === "learning owner"
              ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
              : "text-muted-foreground",
          )}
        >
          <span className="text-muted-foreground/70">check</span>
          <span className="text-foreground">{state.checkMode}</span>
        </Badge>

        {/* Ear */}
        <Badge
          variant="outline"
          className="hidden h-6 rounded-md font-mono text-[11px] md:inline-flex"
        >
          <span className="text-muted-foreground/70">ear</span>
          <span className="text-sky-300">{state.ear}</span>
        </Badge>

        {/* Active speaker */}
        <Badge
          variant="outline"
          className={cn(
            "h-6 rounded-md font-mono text-[11px]",
            state.speakerKnown
              ? "border-emerald-500/30 text-emerald-300"
              : state.speakerLabel !== "—"
                ? "border-amber-500/30 text-amber-300"
                : "text-muted-foreground",
          )}
        >
          <span className="text-muted-foreground/70">spk</span>
          <span>{state.speakerLabel}</span>
          {!state.speakerKnown && state.speakerConfidence > 0 ? (
            <span className="text-muted-foreground tabular-nums">
              {Math.round(state.speakerConfidence * 100)}%
            </span>
          ) : null}
        </Badge>

        {/* Reconciler phase + live cost */}
        <Badge
          variant="outline"
          className={cn(
            "h-6 rounded-md font-mono text-[11px]",
            running
              ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
              : "text-muted-foreground",
          )}
        >
          <span className="text-muted-foreground/70">phase</span>
          <span className={cn(running && "font-semibold text-amber-200")}>
            {shortPhase(state.phase)}
          </span>
          {state.phaseTask ? (
            <span className="text-sky-300">· {state.phaseTask}</span>
          ) : null}
          {state.phaseRole ? (
            <span className="text-violet-300">· {state.phaseRole}</span>
          ) : null}
          {state.liveCost > 0 ? (
            <span className="text-amber-300 tabular-nums">
              · ${state.liveCost.toFixed(4)} / {Math.round(state.liveElapsed)}s
            </span>
          ) : null}
        </Badge>

        {approvals > 0 ? (
          <Badge
            variant="destructive"
            className="h-6 animate-pulse rounded-md font-mono text-[11px]"
          >
            <AlertTriangleIcon />
            {approvals} approval{approvals === 1 ? "" : "s"}
          </Badge>
        ) : null}

        {state.activeRun ? (
          <Button
            type="button"
            variant="destructive"
            size="xs"
            disabled={actionBusy}
            onClick={() => {
              if (state.activeRun) onStopRun(state.activeRun);
            }}
            title="Stop active run (shortcut: x)"
            className="font-mono"
          >
            <SquareIcon className="size-3" />
            Stop {state.activeRun.slice(0, 8)}
            <Kbd className="h-4 min-w-4 bg-background/40 px-1 text-[10px]">
              x
            </Kbd>
          </Button>
        ) : null}
      </div>

      {/* Right: Pipecat Metrics + Daily Budget Progress + Controls */}
      <div className="flex items-center gap-3">
        <div className="hidden items-center gap-4 border-r border-border/60 pr-3 lg:flex">
          <Metric
            label="Tasks"
            value={state.snapshot.counts.tasks}
            format={formatInt}
            className="gap-0.5 [&_[data-slot=metric-label]]:text-[10px] [&_[data-slot=metric-value]]:text-sm"
          />
          <Metric
            label="Skills"
            value={state.snapshot.counts.skills_active}
            unit={`/ ${state.snapshot.counts.skills_total}`}
            format={formatInt}
            className="gap-0.5 [&_[data-slot=metric-label]]:text-[10px] [&_[data-slot=metric-value]]:text-sm [&_[data-slot=metric-value]_span]:text-[11px]"
          />
          <div className="flex w-36 flex-col gap-1">
            <div className="flex items-baseline justify-between font-mono text-[10px]">
              <span className="text-muted-foreground">Budget</span>
              <span
                className={cn(
                  "tabular-nums",
                  ratio >= 0.95
                    ? "font-semibold text-destructive"
                    : ratio >= 0.75
                      ? "text-amber-300"
                      : "text-foreground",
                )}
              >
                {formatUsd(state.snapshot.state.spent_today_usd)} /{" "}
                {formatUsd(state.snapshot.state.daily_budget_usd)}
              </span>
            </div>
            <Progress
              value={pct}
              aria-label="Daily budget usage"
              className={cn(
                "gap-0",
                ratio >= 0.95
                  ? "[&_[data-slot=progress-indicator]]:bg-destructive"
                  : ratio >= 0.75
                    ? "[&_[data-slot=progress-indicator]]:bg-amber-400"
                    : "[&_[data-slot=progress-indicator]]:bg-active",
              )}
            />
          </div>
        </div>

        <div className="flex items-center gap-1">
          {zoomedPane !== null ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onResetZoom}
              title="Exit zoomed pane (shortcut: z or Esc)"
              className="font-mono"
            >
              <Minimize2Icon />
              Unzoom
            </Button>
          ) : null}

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onOpenShortcuts}
            aria-label="Keyboard shortcuts (?)"
            title="Keyboard shortcuts (?)"
          >
            <HelpCircleIcon />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onLogout}
            title="Sign out of dashboard"
            className="text-muted-foreground hover:text-foreground"
          >
            <LogOutIcon />
            <span className="hidden sm:inline">Logout</span>
          </Button>
        </div>
      </div>
    </header>
  );
}
