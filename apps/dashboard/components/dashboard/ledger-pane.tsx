"use client";

import {
  CheckIcon,
  ExpandIcon,
  EyeIcon,
  Minimize2Icon,
  PinIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  bytesHuman,
  computeLineDiff,
  type DashboardState,
} from "@/lib/dashboard-store";
import type { Attempt, LedgerTab, OutboxItem, Skill } from "@/lib/types";
import { cn } from "@/lib/utils";

function outcomeClass(outcome: string): string {
  switch (outcome) {
    case "done":
    case "pushed":
    case "approved":
    case "active":
    case "decomposed":
      return "text-emerald-300";
    case "in_progress":
    case "running":
    case "queued":
    case "ready":
      return "text-sky-300";
    case "failed_verify":
    case "errored":
    case "blocked":
    case "timed_out":
    case "rejected":
      return "text-destructive";
    case "deferred_approval":
    case "reaped":
    case "spoken":
      return "text-amber-300";
    default:
      return "text-muted-foreground";
  }
}

interface NotePayload {
  readonly taskId: string;
  readonly content: string;
  readonly bytes: number;
}

function isNotePayload(val: unknown): val is NotePayload {
  return (
    typeof val === "object" &&
    val !== null &&
    "content" in val &&
    typeof (val as { readonly content?: unknown }).content === "string"
  );
}

interface KeyedLine {
  readonly id: string;
  readonly text: string;
}

function keyLines(lines: readonly string[], prefix: string): KeyedLine[] {
  const seen = new Map<string, number>();
  return lines.map((text) => {
    const count = (seen.get(text) ?? 0) + 1;
    seen.set(text, count);
    return { id: `${prefix}-${text.slice(0, 32)}-${count}`, text };
  });
}

function RenderNoteMarkdown({ content }: { readonly content: string }) {
  const keyed = keyLines(content.split("\n"), "note");
  return (
    <div className="flex flex-col gap-1 text-xs leading-relaxed">
      {keyed.map(({ id, text: line }) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith("### ")) {
          return (
            <h4
              key={id}
              className="mt-2 font-mono text-xs font-semibold text-violet-300"
            >
              {trimmed.slice(4)}
            </h4>
          );
        }
        if (trimmed.startsWith("## ") || trimmed.startsWith("# ")) {
          return (
            <h3
              key={id}
              className="mt-2 font-mono text-xs font-bold text-sky-300"
            >
              {trimmed.replace(/^#+\s*/, "")}
            </h3>
          );
        }
        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
          return (
            <div key={id} className="flex gap-2 pl-2 text-foreground/90">
              <span className="text-muted-foreground">•</span>
              <span>{trimmed.slice(2)}</span>
            </div>
          );
        }
        if (trimmed.length === 0) {
          return <div key={id} className="h-1.5" />;
        }
        return (
          <p key={id} className="text-foreground/85">
            {line}
          </p>
        );
      })}
    </div>
  );
}

function LogTailLines({ logText }: { readonly logText: string }) {
  const trimmed = logText.trim();
  if (!trimmed) {
    return (
      <div className="font-mono text-[11px] text-muted-foreground">
        (daemon stderr log is empty or missing)
      </div>
    );
  }
  const keyed = keyLines(trimmed.split("\n").slice(-80), "dblog");
  return (
    <div className="flex flex-col gap-0.5 font-mono text-[11px] leading-snug">
      {keyed.map(({ id, text: line }) => {
        const isErr = line.includes("ERROR") || line.includes("Traceback");
        const isWarn = !isErr && line.includes("WARNING");
        return (
          <div
            key={id}
            className={cn(
              "break-all whitespace-pre-wrap",
              isErr
                ? "text-destructive"
                : isWarn
                  ? "text-amber-300"
                  : "text-muted-foreground",
            )}
          >
            {line}
          </div>
        );
      })}
    </div>
  );
}

export interface LedgerPaneProps {
  readonly state: DashboardState;
  readonly tab: LedgerTab;
  readonly selectedTaskId: string | null;
  readonly daemonLog: string;
  readonly actionBusy: boolean;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly onFocus: () => void;
  readonly onTabChange: (tab: LedgerTab) => void;
  readonly onPinSession: (sessionPath: string) => void;
  readonly onResolveOutbox: (outboxId: string, approved: boolean) => void;
  readonly onToggleZoom: () => void;
}

export function LedgerPane({
  state,
  tab,
  selectedTaskId,
  daemonLog,
  actionBusy,
  focused,
  zoomed,
  onFocus,
  onTabChange,
  onPinSession,
  onResolveOutbox,
  onToggleZoom,
}: LedgerPaneProps) {
  const [inspectedAttempt, setInspectedAttempt] = useState<Attempt | null>(
    null,
  );
  const [inspectedSkill, setInspectedSkill] = useState<Skill | null>(null);
  const [noteState, setNoteState] = useState<{
    readonly taskId: string;
    readonly content: string;
    readonly bytes: number;
    readonly loading: boolean;
  }>({
    taskId: "",
    content: "",
    bytes: 0,
    loading: false,
  });

  const effectiveNoteTaskId = useMemo(() => {
    if (selectedTaskId) return selectedTaskId;
    const firstTask = state.snapshot.tasks[0]?.id;
    if (firstTask) return firstTask;
    const firstAttemptTask = state.snapshot.attempts[0]?.task_id;
    return firstAttemptTask ?? "SG-1";
  }, [selectedTaskId, state.snapshot.tasks, state.snapshot.attempts]);

  const snapshotUpdatedMs = state.snapshotUpdatedMs;
  useEffect(() => {
    if (tab !== "notes" || !effectiveNoteTaskId) return;
    let cancelled = false;
    setNoteState((prev) => ({ ...prev, loading: true }));

    const stamp = snapshotUpdatedMs ?? 0;
    fetch(
      `/api/files?kind=note&taskId=${encodeURIComponent(effectiveNoteTaskId)}&ts=${stamp}`,
    )
      .then(async (res) => {
        if (!res.ok) return null;
        const json: unknown = await res.json().catch(() => null);
        return isNotePayload(json) ? json : null;
      })
      .then((payload) => {
        if (cancelled) return;
        setNoteState({
          taskId: effectiveNoteTaskId,
          content: payload?.content ?? "",
          bytes: payload?.bytes ?? 0,
          loading: false,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setNoteState({
          taskId: effectiveNoteTaskId,
          content: "",
          bytes: 0,
          loading: false,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [tab, effectiveNoteTaskId, snapshotUpdatedMs]);

  const sortedOutbox = useMemo<readonly OutboxItem[]>(() => {
    return [...state.snapshot.outbox].sort((a, b) => {
      const aAct =
        a.kind === "approval_request" && a.status === "queued" ? 0 : 1;
      const bAct =
        b.kind === "approval_request" && b.status === "queued" ? 0 : 1;
      return aAct - bAct;
    });
  }, [state.snapshot.outbox]);

  const skillDiffLines = useMemo(() => {
    if (!inspectedSkill || inspectedSkill.previous_content === null) {
      return null;
    }
    const raw = computeLineDiff(
      inspectedSkill.previous_content,
      inspectedSkill.content,
    );
    const seen = new Map<string, number>();
    return raw.map((line) => {
      const baseKey = `${line.kind}:${line.text.slice(0, 32)}`;
      const count = (seen.get(baseKey) ?? 0) + 1;
      seen.set(baseKey, count);
      return { ...line, id: `${baseKey}:${count}` };
    });
  }, [inspectedSkill]);

  const approvalsQueued = state.snapshot.counts.approvals_queued;
  const counts = state.snapshot.counts;
  const dbHealth = state.snapshot.db_health;
  const paths = state.snapshot.paths;

  return (
    <section
      aria-label="4 Ledger"
      onMouseDown={onFocus}
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden bg-card/30",
        focused && "ring-1 ring-inset ring-sky-400/50",
      )}
    >
      <Tabs
        value={tab}
        onValueChange={(nextValue) => {
          if (
            nextValue === "attempts" ||
            nextValue === "skills" ||
            nextValue === "outbox" ||
            nextValue === "notes" ||
            nextValue === "database"
          ) {
            onTabChange(nextValue);
          }
        }}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        {/* Header + Tabs */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-card/70 px-3 py-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={cn(
                "font-mono text-[11px] font-semibold tracking-wider uppercase",
                focused ? "text-sky-300" : "text-muted-foreground",
              )}
            >
              4 LEDGER
            </span>

            <TabsList className="h-7 bg-background/60 p-0.5">
              <TabsTrigger
                value="attempts"
                className="px-2 font-mono text-[11px]"
              >
                Attempts({state.snapshot.attempts.length})
              </TabsTrigger>
              <TabsTrigger
                value="skills"
                className="px-2 font-mono text-[11px]"
              >
                Skills({counts.skills_active}/{counts.skills_total})
              </TabsTrigger>
              <TabsTrigger
                value="outbox"
                className={cn(
                  "px-2 font-mono text-[11px]",
                  approvalsQueued > 0 &&
                    "text-amber-300 data-active:text-amber-200",
                )}
              >
                {approvalsQueued > 0
                  ? `Outbox(${approvalsQueued}!)`
                  : `Outbox(${state.snapshot.outbox.length})`}
              </TabsTrigger>
              <TabsTrigger value="notes" className="px-2 font-mono text-[11px]">
                Notes
              </TabsTrigger>
              <TabsTrigger
                value="database"
                className="px-2 font-mono text-[11px]"
              >
                DB & Logs
              </TabsTrigger>
            </TabsList>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onToggleZoom}
            aria-label={zoomed ? "Exit zoom" : "Zoom ledger pane"}
            title="Zoom pane (z)"
          >
            {zoomed ? <Minimize2Icon /> : <ExpandIcon />}
          </Button>
        </div>

        {/* Attempts Tab */}
        <TabsContent
          value="attempts"
          className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
        >
          {state.snapshot.attempts.length === 0 ? (
            <div className="flex h-full items-center justify-center p-4 font-mono text-xs text-muted-foreground">
              No attempts recorded yet.
            </div>
          ) : (
            <Table className="font-mono text-xs">
              <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
                <TableRow>
                  <TableHead className="h-7 w-12 text-[10px]">#</TableHead>
                  <TableHead className="h-7 text-[10px]">task</TableHead>
                  <TableHead className="h-7 text-[10px]">role</TableHead>
                  <TableHead className="h-7 text-[10px]">outcome</TableHead>
                  <TableHead className="h-7 text-right text-[10px]">
                    $cost
                  </TableHead>
                  <TableHead className="h-7 text-right text-[10px]">
                    metric
                  </TableHead>
                  <TableHead className="h-7 text-[10px]">summary</TableHead>
                  <TableHead className="h-7 w-14 text-right text-[10px]">
                    view
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {state.snapshot.attempts.map((attempt) => (
                  <TableRow
                    key={attempt.id}
                    onClick={() => {
                      if (attempt.session_jsonl_path) {
                        onPinSession(attempt.session_jsonl_path);
                      } else {
                        setInspectedAttempt(attempt);
                      }
                    }}
                    className="cursor-pointer"
                  >
                    <TableCell className="py-1.5 text-muted-foreground tabular-nums">
                      #{attempt.id}
                    </TableCell>
                    <TableCell className="py-1.5 font-semibold text-sky-300">
                      {attempt.task_id}
                    </TableCell>
                    <TableCell className="py-1.5 text-violet-300">
                      {attempt.role}
                    </TableCell>
                    <TableCell
                      className={cn("py-1.5", outcomeClass(attempt.outcome))}
                    >
                      {attempt.outcome}
                    </TableCell>
                    <TableCell className="py-1.5 text-right text-amber-300 tabular-nums">
                      ${attempt.cost_usd.toFixed(4)}
                    </TableCell>
                    <TableCell className="py-1.5 text-right text-emerald-300 tabular-nums">
                      {attempt.metric_value ?? "—"}
                    </TableCell>
                    <TableCell className="max-w-64 truncate py-1.5 font-sans text-xs text-foreground/85">
                      {attempt.summary}
                    </TableCell>
                    <TableCell className="py-1.5 text-right">
                      <div className="inline-flex items-center justify-end gap-0.5">
                        {attempt.session_jsonl_path ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Pin session for attempt ${attempt.id}`}
                            title="Pin session .jsonl into Pi Session tab"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (attempt.session_jsonl_path) {
                                onPinSession(attempt.session_jsonl_path);
                              }
                            }}
                          >
                            <PinIcon />
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Inspect attempt ${attempt.id}`}
                          title="Inspect verify_output & diagnostic"
                          onClick={(e) => {
                            e.stopPropagation();
                            setInspectedAttempt(attempt);
                          }}
                        >
                          <EyeIcon />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </TabsContent>

        {/* Skills Tab */}
        <TabsContent
          value="skills"
          className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
        >
          {state.snapshot.skills.length === 0 ? (
            <div className="flex h-full items-center justify-center p-4 font-mono text-xs text-muted-foreground">
              No curated skills in state.db yet.
            </div>
          ) : (
            <Table className="font-mono text-xs">
              <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
                <TableRow>
                  <TableHead className="h-7 text-[10px]">slug</TableHead>
                  <TableHead className="h-7 w-10 text-[10px]">v</TableHead>
                  <TableHead className="h-7 text-[10px]">status</TableHead>
                  <TableHead className="h-7 text-right text-[10px]">
                    loads
                  </TableHead>
                  <TableHead className="h-7 text-right text-[10px]">
                    ok
                  </TableHead>
                  <TableHead className="h-7 text-right text-[10px]">
                    fail
                  </TableHead>
                  <TableHead className="h-7 text-[10px]">description</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {state.snapshot.skills.map((skill) => (
                  <TableRow
                    key={skill.slug}
                    onClick={() => setInspectedSkill(skill)}
                    className="cursor-pointer"
                  >
                    <TableCell className="py-1.5 font-semibold text-foreground">
                      {skill.slug}
                    </TableCell>
                    <TableCell className="py-1.5 text-sky-300 tabular-nums">
                      v{skill.version}
                    </TableCell>
                    <TableCell
                      className={cn("py-1.5", outcomeClass(skill.status))}
                    >
                      {skill.status}
                    </TableCell>
                    <TableCell className="py-1.5 text-right text-muted-foreground tabular-nums">
                      {skill.loads_since_update}
                    </TableCell>
                    <TableCell className="py-1.5 text-right text-emerald-300 tabular-nums">
                      {skill.successes_since_update}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "py-1.5 text-right tabular-nums",
                        skill.failures_since_update >= 2
                          ? "font-semibold text-destructive"
                          : skill.failures_since_update === 1
                            ? "text-amber-300"
                            : "text-muted-foreground",
                      )}
                    >
                      {skill.failures_since_update}
                    </TableCell>
                    <TableCell className="max-w-72 truncate py-1.5 font-sans text-xs text-muted-foreground">
                      {skill.description}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </TabsContent>

        {/* Outbox Tab */}
        <TabsContent
          value="outbox"
          className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
        >
          {sortedOutbox.length === 0 ? (
            <div className="flex h-full items-center justify-center p-4 font-mono text-xs text-muted-foreground">
              Outbox is empty.
            </div>
          ) : (
            <div className="divide-y divide-border/50">
              {sortedOutbox.map((item, idx) => {
                const actionable =
                  item.kind === "approval_request" && item.status === "queued";
                const isFirstApproval =
                  actionable &&
                  sortedOutbox.findIndex(
                    (o) =>
                      o.kind === "approval_request" && o.status === "queued",
                  ) === idx;

                return (
                  <div
                    key={item.id}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-xs",
                      actionable
                        ? "bg-amber-500/10 ring-1 ring-inset ring-amber-500/25"
                        : "hover:bg-muted/30",
                    )}
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                        <span className="text-muted-foreground">{item.id}</span>
                        <Badge
                          variant={actionable ? "default" : "outline"}
                          className="h-4 px-1.5 font-mono text-[9px]"
                        >
                          {item.kind}
                        </Badge>
                        <span className={outcomeClass(item.status)}>
                          {item.status}
                        </span>
                        {item.task_id ? (
                          <span className="text-sky-300">· {item.task_id}</span>
                        ) : null}
                        <span className="text-[10px] text-muted-foreground/70">
                          {item.created_at}
                        </span>
                      </div>
                      <p
                        className={cn(
                          "leading-snug",
                          actionable
                            ? "font-medium text-amber-100"
                            : "text-foreground/85",
                        )}
                      >
                        {item.summary_spoken}
                      </p>
                    </div>

                    {actionable ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          type="button"
                          variant="default"
                          size="xs"
                          disabled={actionBusy}
                          onClick={() => onResolveOutbox(item.id, true)}
                          className="bg-emerald-600 font-mono text-white hover:bg-emerald-500"
                        >
                          <CheckIcon />
                          Approve
                          {isFirstApproval ? (
                            <Kbd className="h-4 min-w-4 bg-black/30 px-1 text-[10px] text-emerald-100">
                              a
                            </Kbd>
                          ) : null}
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          size="xs"
                          disabled={actionBusy}
                          onClick={() => onResolveOutbox(item.id, false)}
                          className="font-mono"
                        >
                          <XIcon />
                          Reject
                          {isFirstApproval ? (
                            <Kbd className="h-4 min-w-4 bg-black/30 px-1 text-[10px]">
                              r
                            </Kbd>
                          ) : null}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* Notes Tab */}
        <TabsContent
          value="notes"
          className="min-h-0 flex-1 overflow-y-auto p-3 scrollbar-thin"
        >
          <div className="mb-2 flex items-center justify-between font-mono text-[11px]">
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">progress note ·</span>
              <span className="font-semibold text-sky-300">
                {effectiveNoteTaskId}
              </span>
            </div>
            <span className="text-muted-foreground tabular-nums">
              {noteState.loading
                ? "loading…"
                : `${bytesHuman(noteState.bytes)}`}
            </span>
          </div>

          {noteState.content.trim().length > 0 ? (
            <div className="rounded-lg border border-border/60 bg-background/45 p-3">
              <RenderNoteMarkdown content={noteState.content} />
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-border/60 p-4 text-center font-mono text-xs text-muted-foreground">
              {noteState.loading
                ? "Fetching progress handoff notes…"
                : `No handoff notes recorded for ${effectiveNoteTaskId} yet.`}
            </div>
          )}
        </TabsContent>

        {/* DB & Logs Tab */}
        <TabsContent
          value="database"
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 scrollbar-thin"
        >
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-border/60 bg-background/50 p-2.5 font-mono text-[11px] sm:grid-cols-3">
            <div>
              <div className="text-[10px] text-muted-foreground">SQLite DB</div>
              <div className="font-medium text-foreground tabular-nums">
                {bytesHuman(dbHealth.db_bytes)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">WAL / SHM</div>
              <div className="font-medium text-foreground tabular-nums">
                {bytesHuman(dbHealth.wal_bytes)} /{" "}
                {bytesHuman(dbHealth.shm_bytes)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">
                Pages / Freelist
              </div>
              <div className="font-medium text-foreground tabular-nums">
                {dbHealth.page_count.toLocaleString()} /{" "}
                {dbHealth.freelist_count.toLocaleString()} ({dbHealth.page_size}
                B)
              </div>
            </div>
            <div className="col-span-2 sm:col-span-3">
              <div className="text-[10px] text-muted-foreground">
                Row Counts
              </div>
              <div className="text-foreground/90 tabular-nums">
                tasks {counts.tasks} · attempts {counts.attempts} · skills{" "}
                {counts.skills_active}/{counts.skills_total} · outbox{" "}
                {counts.outbox_queued} queued ({counts.approvals_queued}{" "}
                approvals)
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1 rounded-lg border border-border/60 bg-background/40 p-2.5 font-mono text-[11px]">
            <div className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
              State Paths
            </div>
            <div className="truncate text-muted-foreground">
              <span className="text-foreground/80">db: </span>
              {paths.db_path || "—"}
            </div>
            <div className="truncate text-muted-foreground">
              <span className="text-foreground/80">sessions: </span>
              {paths.sessions_dir || "—"}
            </div>
            <div className="truncate text-muted-foreground">
              <span className="text-foreground/80">skills: </span>
              {paths.skills_dir || "—"}
            </div>
            <div className="truncate text-muted-foreground">
              <span className="text-foreground/80">traces: </span>
              {paths.traces_dir || "—"}
            </div>
            <div className="truncate text-muted-foreground">
              <span className="text-foreground/80">logs: </span>
              {paths.logs_dir || "—"}
            </div>
          </div>

          <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-background/45 p-2.5">
            <div className="font-mono text-[10px] font-semibold tracking-wider text-violet-300 uppercase">
              Daemon Log Tail · jarvis.err.log
            </div>
            <LogTailLines logText={daemonLog} />
          </div>
        </TabsContent>
      </Tabs>

      {/* Attempt Detail Dialog */}
      <Dialog
        open={inspectedAttempt !== null}
        onOpenChange={(open) => {
          if (!open) setInspectedAttempt(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          {inspectedAttempt ? (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    Attempt #{inspectedAttempt.id}
                  </Badge>
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    {inspectedAttempt.task_id}
                  </Badge>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {inspectedAttempt.role}
                  </Badge>
                  <span
                    className={cn(
                      "font-mono text-xs font-semibold",
                      outcomeClass(inspectedAttempt.outcome),
                    )}
                  >
                    {inspectedAttempt.outcome}
                  </span>
                </div>
                <DialogTitle className="pt-1 text-sm">
                  {inspectedAttempt.summary || "(no summary)"}
                </DialogTitle>
                <DialogDescription className="font-mono text-xs">
                  ${inspectedAttempt.cost_usd.toFixed(4)}
                  {inspectedAttempt.metric_value !== null
                    ? ` · metric ${inspectedAttempt.metric_value}`
                    : ""}
                  {inspectedAttempt.git_branch
                    ? ` · ${inspectedAttempt.git_branch}`
                    : ""}
                  {inspectedAttempt.git_sha
                    ? ` (${inspectedAttempt.git_sha.slice(0, 8)})`
                    : ""}{" "}
                  · {inspectedAttempt.created_at}
                </DialogDescription>
              </DialogHeader>

              <div className="flex flex-col gap-3 text-xs">
                {inspectedAttempt.skills_used.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                    <span className="text-muted-foreground">Skills:</span>
                    {inspectedAttempt.skills_used.map((slug) => (
                      <Badge
                        key={slug}
                        variant="outline"
                        className="font-mono text-[10px]"
                      >
                        {slug}
                      </Badge>
                    ))}
                  </div>
                ) : null}

                {inspectedAttempt.diagnostic ? (
                  <CodeBlock variant="destructive" size="sm">
                    <CodeBlockHeader>
                      <CodeBlockTitle>Diagnostic</CodeBlockTitle>
                      <CodeBlockActions>
                        <CodeBlockCopyButton
                          value={inspectedAttempt.diagnostic}
                        />
                      </CodeBlockActions>
                    </CodeBlockHeader>
                    <CodeBlockContent wrap>
                      {inspectedAttempt.diagnostic}
                    </CodeBlockContent>
                  </CodeBlock>
                ) : null}

                {inspectedAttempt.verify_output ? (
                  <CodeBlock size="sm">
                    <CodeBlockHeader>
                      <CodeBlockTitle>Verify Output</CodeBlockTitle>
                      <CodeBlockActions>
                        <CodeBlockCopyButton
                          value={inspectedAttempt.verify_output}
                        />
                      </CodeBlockActions>
                    </CodeBlockHeader>
                    <CodeBlockContent wrap className="max-h-72">
                      {inspectedAttempt.verify_output}
                    </CodeBlockContent>
                  </CodeBlock>
                ) : (
                  <div className="font-mono text-xs text-muted-foreground">
                    No verify output attached to this attempt.
                  </div>
                )}
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Skill Detail + Revision Diff Dialog */}
      <Dialog
        open={inspectedSkill !== null}
        onOpenChange={(open) => {
          if (!open) setInspectedSkill(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          {inspectedSkill ? (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    v{inspectedSkill.version}
                  </Badge>
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    {inspectedSkill.status}
                  </Badge>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    loads {inspectedSkill.loads_since_update} · ok{" "}
                    {inspectedSkill.successes_since_update} · fail{" "}
                    {inspectedSkill.failures_since_update}
                  </span>
                </div>
                <DialogTitle className="pt-1 font-mono text-base">
                  {inspectedSkill.slug}
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {inspectedSkill.description}
                </DialogDescription>
              </DialogHeader>

              <div className="flex flex-col gap-3 text-xs">
                {inspectedSkill.lesson ? (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-amber-200">
                    <span className="font-mono text-[10px] font-semibold uppercase">
                      Lesson:{" "}
                    </span>
                    {inspectedSkill.lesson}
                  </div>
                ) : null}

                <div className="grid grid-cols-2 gap-2 rounded-lg border border-border/60 bg-background/50 p-2.5 font-mono text-[11px]">
                  <div className="col-span-2 truncate">
                    <span className="text-muted-foreground">sha256: </span>
                    {inspectedSkill.sha256}
                  </div>
                  <div>
                    <span className="text-muted-foreground">evidence: </span>
                    {inspectedSkill.evidence_attempt_ids.length > 0
                      ? inspectedSkill.evidence_attempt_ids
                          .map((id) => `#${id}`)
                          .join(", ")
                      : "—"}
                  </div>
                  <div>
                    <span className="text-muted-foreground">updated: </span>
                    {inspectedSkill.updated_at}
                  </div>
                </div>

                {skillDiffLines ? (
                  <CodeBlock size="sm">
                    <CodeBlockHeader>
                      <CodeBlockTitle>
                        Diff vs previous_content ({skillDiffLines.length} lines)
                      </CodeBlockTitle>
                      <CodeBlockActions>
                        <CodeBlockCopyButton value={inspectedSkill.content} />
                      </CodeBlockActions>
                    </CodeBlockHeader>
                    <CodeBlockContent className="max-h-72">
                      {skillDiffLines.map((line) => (
                        <CodeBlockLine
                          key={line.id}
                          variant={
                            line.kind === "add"
                              ? "added"
                              : line.kind === "remove"
                                ? "removed"
                                : "default"
                          }
                        >
                          {line.text}
                        </CodeBlockLine>
                      ))}
                    </CodeBlockContent>
                  </CodeBlock>
                ) : (
                  <CodeBlock size="sm">
                    <CodeBlockHeader>
                      <CodeBlockTitle>Skill Content</CodeBlockTitle>
                      <CodeBlockActions>
                        <CodeBlockCopyButton value={inspectedSkill.content} />
                      </CodeBlockActions>
                    </CodeBlockHeader>
                    <CodeBlockContent wrap className="max-h-72">
                      {inspectedSkill.content}
                    </CodeBlockContent>
                  </CodeBlock>
                )}
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
