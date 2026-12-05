"use client";

import { Loader2Icon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { FlowPane } from "@/components/dashboard/flow-pane";
import { HeaderBar } from "@/components/dashboard/header-bar";
import { LedgerPane } from "@/components/dashboard/ledger-pane";
import { LoginGate } from "@/components/dashboard/login-form";
import { PairBanner } from "@/components/dashboard/pair-banner";
import { PayloadPane } from "@/components/dashboard/payload-pane";
import { ShortcutsDialog } from "@/components/dashboard/shortcuts-dialog";
import { SpeakersPane } from "@/components/dashboard/speakers-pane";
import { TasksPane } from "@/components/dashboard/tasks-pane";
import { XrayPane } from "@/components/dashboard/xray-pane";
import { Kbd } from "@/components/ui/kbd";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { toast } from "@/components/ui/toast";
import {
  applySnapshot,
  applyTelemetry,
  createInitialDashboardState,
  createMicLevelStore,
  type DashboardState,
  formatPairCode,
} from "@/lib/dashboard-store";
import type {
  BrainMode,
  DashboardSnapshot,
  LedgerTab,
  LogFilter,
  PaneId,
  PayloadTab,
  SessionTailResponse,
  SessionTurn,
  TelemetryEnvelope,
} from "@/lib/types";

const PAYLOAD_TAB_ORDER: readonly PayloadTab[] = [
  "voice",
  "runner",
  "retell",
  "session",
];

const LEDGER_TAB_ORDER: readonly LedgerTab[] = [
  "attempts",
  "skills",
  "outbox",
  "notes",
  "database",
];

const PANE_BY_DIGIT: Readonly<Record<string, PaneId>> = {
  "1": "flow",
  "2": "payload",
  "3": "tasks",
  "4": "ledger",
  "5": "xray",
  "6": "speakers",
};

const PANE_LABELS: Readonly<Record<PaneId, string>> = {
  flow: "1 FLOW",
  payload: "2 PAYLOAD",
  tasks: "3 TASKS",
  ledger: "4 LEDGER",
  xray: "5 X-RAY",
  speakers: "6 SPEAKERS",
};

const MAX_SESSION_TURNS = 600;

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

function isTelemetryEnvelope(val: unknown): val is TelemetryEnvelope {
  return (
    isRecord(val) &&
    typeof val.event === "string" &&
    typeof val.seq === "number" &&
    typeof val.ts === "number"
  );
}

function isDashboardSnapshot(val: unknown): val is DashboardSnapshot {
  return (
    isRecord(val) &&
    isRecord(val.state) &&
    Array.isArray(val.tasks) &&
    Array.isArray(val.attempts) &&
    Array.isArray(val.skills) &&
    Array.isArray(val.outbox)
  );
}

function isSessionTailResponse(val: unknown): val is SessionTailResponse {
  return (
    isRecord(val) &&
    typeof val.offset === "number" &&
    typeof val.reset === "boolean" &&
    Array.isArray(val.turns)
  );
}

function isLogPayload(
  val: unknown,
): val is { readonly lines: number; readonly content: string } {
  return isRecord(val) && typeof val.content === "string";
}

function isActionResponse(val: unknown): val is {
  readonly ok?: boolean;
  readonly spoken?: string;
  readonly error?: string;
} {
  return isRecord(val);
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return target.isContentEditable;
}

export function DashboardShell() {
  const [authState, setAuthState] = useState<
    "checking" | "authenticated" | "unauthenticated"
  >("checking");
  const [state, setState] = useState<DashboardState>(() =>
    createInitialDashboardState(),
  );
  const [micStore] = useState(() => createMicLevelStore());

  const [focusedPane, setFocusedPane] = useState<PaneId>("flow");
  const [zoomedPane, setZoomedPane] = useState<PaneId | null>(null);
  const [payloadTab, setPayloadTab] = useState<PayloadTab>("voice");
  const [ledgerTab, setLedgerTab] = useState<LedgerTab>("attempts");
  const [logFilter, setLogFilter] = useState<LogFilter>("all");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const [pinnedSessionPath, setPinnedSessionPath] = useState<string | null>(
    null,
  );
  const [sessionPath, setSessionPath] = useState<string | null>(null);
  const [sessionTurns, setSessionTurns] = useState<readonly SessionTurn[]>([]);
  const sessionCursorRef = useRef<{ path: string | null; offset: number }>({
    path: null,
    offset: 0,
  });

  const [daemonLog, setDaemonLog] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const composerRef = useRef<HTMLDivElement | null>(null);

  const refreshSnapshot = useCallback(async () => {
    try {
      const res = await fetch("/api/snapshot", { cache: "no-store" });
      if (res.status === 401) {
        setAuthState("unauthenticated");
        return;
      }
      if (!res.ok) {
        setState((prev) => ({
          ...prev,
          snapshotError: `Snapshot HTTP ${res.status}`,
        }));
        return;
      }
      const payload: unknown = await res.json();
      if (isDashboardSnapshot(payload)) {
        setAuthState("authenticated");
        setState((prev) => applySnapshot(prev, payload, Date.now()));
      }
    } catch {
      setState((prev) => ({
        ...prev,
        snapshotError: "Failed to reach /api/snapshot",
      }));
    }
  }, []);

  // Initial snapshot probe on mount
  useEffect(() => {
    void refreshSnapshot();
  }, [refreshSnapshot]);

  // Periodic snapshot poll while authenticated
  useEffect(() => {
    if (authState !== "authenticated") return;
    const interval = setInterval(() => {
      void refreshSnapshot();
    }, 2500);
    return () => clearInterval(interval);
  }, [authState, refreshSnapshot]);

  // Clock tick for pairing countdowns, pulse decay, and speaker age labels
  useEffect(() => {
    if (authState !== "authenticated") return;
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => clearInterval(interval);
  }, [authState]);

  // SSE live telemetry stream
  useEffect(() => {
    if (authState !== "authenticated") return;

    setState((prev) => ({ ...prev, sseState: "connecting" }));
    const es = new EventSource("/api/telemetry/events");
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleSnapshotRefresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void refreshSnapshot();
      }, 250);
    };

    es.onopen = () => {
      setState((prev) => ({
        ...prev,
        sseState: "connected",
        daemonConnected: true,
        daemonError: null,
      }));
    };

    es.onmessage = (messageEvent) => {
      if (typeof messageEvent.data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(messageEvent.data);
      } catch {
        return;
      }
      if (!isTelemetryEnvelope(parsed)) return;

      const stampMs = Date.now();
      if (parsed.event === "voice.level") {
        micStore.updateFromEnvelope(parsed, stampMs);
        return;
      }

      setState((prev) =>
        applyTelemetry(prev, parsed, stampMs, performance.now()),
      );

      if (parsed.event === "pair.requested") {
        const code = typeof parsed.code === "string" ? parsed.code : "";
        const expires =
          typeof parsed.expires_at === "number" ? parsed.expires_at : 0;
        if (code && expires > stampMs / 1000) {
          toast.add({
            title: `Pairing code ${formatPairCode(code)}`,
            description:
              typeof parsed.name === "string" && parsed.name
                ? `Requested by ${parsed.name}`
                : "Enter code in Jarvis.app",
            type: "info",
          });
        }
      } else if (parsed.event === "pair.resolved") {
        const ok = parsed.ok === true;
        const device = typeof parsed.device === "string" ? parsed.device : "";
        const reason = typeof parsed.reason === "string" ? parsed.reason : "";
        toast.add({
          title: ok ? `Paired ${device || "device"}` : "Pairing reset",
          description: ok ? "Remote audio device authorized." : reason,
          type: ok ? "success" : "warning",
        });
      }

      if (
        parsed.event === "attempt.finished" ||
        parsed.event === "approval.request" ||
        parsed.event === "approval.responded" ||
        parsed.event === "board.rpc"
      ) {
        scheduleSnapshotRefresh();
      }
    };

    es.onerror = () => {
      const closed = es.readyState === EventSource.CLOSED;
      setState((prev) => ({
        ...prev,
        sseState: closed ? "disconnected" : "connecting",
        daemonConnected: false,
      }));
      if (closed) {
        void refreshSnapshot();
      }
    };

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      es.close();
    };
  }, [authState, micStore, refreshSnapshot]);

  // Reset session cursor when pinned path changes
  useEffect(() => {
    sessionCursorRef.current = { path: null, offset: 0 };
    setSessionTurns([]);
    setSessionPath(pinnedSessionPath);
  }, [pinnedSessionPath]);

  // Poll Pi session `.jsonl` tail
  useEffect(() => {
    if (authState !== "authenticated") return;
    let cancelled = false;

    const pollSession = async () => {
      const cursor = sessionCursorRef.current;
      const params = new URLSearchParams({
        kind: "session",
        offset: String(cursor.offset),
      });
      if (pinnedSessionPath) {
        params.set("path", pinnedSessionPath);
      }

      try {
        const res = await fetch(`/api/files?${params.toString()}`, {
          cache: "no-store",
        });
        if (res.status === 401) {
          if (!cancelled) setAuthState("unauthenticated");
          return;
        }
        if (!res.ok) return;
        const payload: unknown = await res.json();
        if (!isSessionTailResponse(payload) || cancelled) return;

        const pathChanged =
          payload.path !== null &&
          cursor.path !== null &&
          payload.path !== cursor.path;
        const shouldReset = payload.reset || pathChanged;

        sessionCursorRef.current = {
          path: payload.path,
          offset: payload.offset,
        };
        setSessionPath(payload.path);

        if (shouldReset) {
          setSessionTurns(payload.turns.slice(-MAX_SESSION_TURNS));
        } else if (payload.turns.length > 0) {
          setSessionTurns((prev) => {
            const combined = [...prev, ...payload.turns];
            return combined.length > MAX_SESSION_TURNS
              ? combined.slice(combined.length - MAX_SESSION_TURNS)
              : combined;
          });
        }
      } catch {
        // Transient network hiccup; next poll recovers from stored offset.
      }
    };

    void pollSession();
    const interval = setInterval(() => {
      void pollSession();
    }, 1800);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [authState, pinnedSessionPath]);

  // Poll daemon stderr log tail
  useEffect(() => {
    if (authState !== "authenticated") return;
    let cancelled = false;

    const pollLog = async () => {
      try {
        const res = await fetch("/api/files?kind=log&lines=120", {
          cache: "no-store",
        });
        if (!res.ok) return;
        const payload: unknown = await res.json();
        if (!cancelled && isLogPayload(payload)) {
          setDaemonLog(payload.content);
        }
      } catch {
        // Ignore transient log read errors.
      }
    };

    void pollLog();
    const interval = setInterval(() => {
      void pollLog();
    }, 4000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [authState]);

  // Operator Actions (`POST /api/action`)
  const postAction = useCallback(
    async (body: Readonly<Record<string, unknown>>) => {
      const res = await fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        setAuthState("unauthenticated");
        throw new Error("Session expired");
      }
      const json: unknown = await res.json().catch(() => ({}));
      const parsed = isActionResponse(json) ? json : {};
      if (!res.ok || parsed.ok === false) {
        throw new Error(parsed.error || `Action failed (HTTP ${res.status})`);
      }
      return parsed;
    },
    [],
  );

  const handleSendCommand = useCallback(
    async (input: string) => {
      setActionBusy(true);
      try {
        const result = await postAction({ action: "ask", input });
        toast.add({
          title: "Jarvis",
          description: result.spoken || `Sent: ${input}`,
          type: "success",
        });
        void refreshSnapshot();
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to send command";
        toast.add({
          title: "Command failed",
          description: message,
          type: "error",
        });
        throw err;
      } finally {
        setActionBusy(false);
      }
    },
    [postAction, refreshSnapshot],
  );

  const handleToggleMode = useCallback(
    async (nextMode: BrainMode) => {
      setActionBusy(true);
      try {
        await postAction({ action: "mode", mode: nextMode });
        toast.add({
          title: `Mode → ${nextMode}`,
          description:
            nextMode === "AUTONOMOUS"
              ? "Reconciler will claim ready autonomous tasks."
              : "Switched to Assist mode.",
          type: "info",
        });
        void refreshSnapshot();
      } catch (err) {
        toast.add({
          title: "Mode switch failed",
          description: err instanceof Error ? err.message : "Request failed",
          type: "error",
        });
      } finally {
        setActionBusy(false);
      }
    },
    [postAction, refreshSnapshot],
  );

  const handleResolveOutbox = useCallback(
    async (outboxId: string, approved: boolean) => {
      setActionBusy(true);
      try {
        await postAction({
          action: "resolve_outbox",
          outboxId,
          approved,
        });
        toast.add({
          title: approved ? `Approved ${outboxId}` : `Rejected ${outboxId}`,
          type: approved ? "success" : "warning",
        });
        void refreshSnapshot();
      } catch (err) {
        toast.add({
          title: "Approval resolution failed",
          description: err instanceof Error ? err.message : "Request failed",
          type: "error",
        });
      } finally {
        setActionBusy(false);
      }
    },
    [postAction, refreshSnapshot],
  );

  const handleStopRun = useCallback(
    async (runId: string) => {
      setActionBusy(true);
      try {
        await postAction({ action: "stop_run", runId });
        toast.add({
          title: `Stopping run ${runId}`,
          type: "warning",
        });
        void refreshSnapshot();
      } catch (err) {
        toast.add({
          title: "Failed to stop run",
          description: err instanceof Error ? err.message : "Request failed",
          type: "error",
        });
      } finally {
        setActionBusy(false);
      }
    },
    [postAction, refreshSnapshot],
  );

  const handleLogout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    } finally {
      micStore.reset();
      setAuthState("unauthenticated");
    }
  }, [micStore]);

  const handlePinSession = useCallback((path: string) => {
    setPinnedSessionPath(path);
    setPayloadTab("session");
    setFocusedPane("payload");
    setState((prev) => ({ ...prev, follow: false }));
  }, []);

  const handleUnpinSession = useCallback(() => {
    setPinnedSessionPath(null);
    setState((prev) => ({ ...prev, follow: true }));
  }, []);

  const handleToggleFollow = useCallback(() => {
    setState((prev) => {
      const nextFollow = !prev.follow;
      return {
        ...prev,
        follow: nextFollow,
        selectedTraceIndex:
          nextFollow && prev.traces.length > 0
            ? prev.traces.length - 1
            : prev.selectedTraceIndex,
      };
    });
    setPinnedSessionPath((prevPin) => (prevPin !== null ? null : prevPin));
  }, []);

  const toggleZoomFor = useCallback((pane: PaneId) => {
    setFocusedPane(pane);
    setZoomedPane((prev) => (prev === pane ? null : pane));
  }, []);

  const focusComposer = useCallback(() => {
    setFocusedPane("payload");
    requestAnimationFrame(() => {
      const input = composerRef.current?.querySelector<
        HTMLInputElement | HTMLTextAreaElement
      >("input, textarea");
      input?.focus();
    });
  }, []);

  // Global single-key operator shortcuts
  useEffect(() => {
    if (authState !== "authenticated") return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "Escape") {
        if (isEditableTarget(e.target) && e.target instanceof HTMLElement) {
          e.target.blur();
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (zoomedPane !== null) {
          setZoomedPane(null);
        }
        return;
      }

      if (isEditableTarget(e.target)) return;

      const digitPane = PANE_BY_DIGIT[e.key];
      if (digitPane) {
        e.preventDefault();
        setFocusedPane(digitPane);
        return;
      }

      switch (e.key) {
        case "?":
          e.preventDefault();
          setShortcutsOpen((prev) => !prev);
          break;

        case "z":
          e.preventDefault();
          setZoomedPane((prev) => (prev === focusedPane ? null : focusedPane));
          break;

        case "p":
          e.preventDefault();
          setPayloadTab((prev) => {
            const idx = PAYLOAD_TAB_ORDER.indexOf(prev);
            return (
              PAYLOAD_TAB_ORDER[(idx + 1) % PAYLOAD_TAB_ORDER.length] ?? "voice"
            );
          });
          break;

        case "]":
          e.preventDefault();
          setLedgerTab((prev) => {
            const idx = LEDGER_TAB_ORDER.indexOf(prev);
            return (
              LEDGER_TAB_ORDER[(idx + 1) % LEDGER_TAB_ORDER.length] ??
              "attempts"
            );
          });
          break;

        case "[":
          e.preventDefault();
          setLedgerTab((prev) => {
            const idx = LEDGER_TAB_ORDER.indexOf(prev);
            const nextIdx =
              (idx - 1 + LEDGER_TAB_ORDER.length) % LEDGER_TAB_ORDER.length;
            return LEDGER_TAB_ORDER[nextIdx] ?? "attempts";
          });
          break;

        case "A":
          e.preventDefault();
          setLogFilter("all");
          break;

        case "v":
          e.preventDefault();
          setLogFilter("voice");
          break;

        case "b":
          e.preventDefault();
          setLogFilter("brain");
          break;

        case "e":
          e.preventDefault();
          setLogFilter("errors");
          break;

        case "f":
          e.preventDefault();
          handleToggleFollow();
          break;

        case "a":
        case "r": {
          e.preventDefault();
          const queued = state.snapshot.outbox.find(
            (o) => o.kind === "approval_request" && o.status === "queued",
          );
          if (!queued) {
            toast.add({
              title: "No queued approval",
              description:
                "There are no pending approval requests in the outbox.",
              type: "info",
            });
            return;
          }
          void handleResolveOutbox(queued.id, e.key === "a");
          break;
        }

        case "m": {
          e.preventDefault();
          const nextMode: BrainMode =
            state.snapshot.state.mode === "AUTONOMOUS"
              ? "ASSIST"
              : "AUTONOMOUS";
          void handleToggleMode(nextMode);
          break;
        }

        case "x": {
          e.preventDefault();
          if (!state.activeRun) {
            toast.add({
              title: "No active run to stop",
              type: "info",
            });
            return;
          }
          void handleStopRun(state.activeRun);
          break;
        }

        case "/":
        case ":":
          e.preventDefault();
          focusComposer();
          break;

        default:
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    authState,
    focusComposer,
    focusedPane,
    handleResolveOutbox,
    handleStopRun,
    handleToggleFollow,
    handleToggleMode,
    shortcutsOpen,
    state.activeRun,
    state.snapshot.outbox,
    state.snapshot.state.mode,
    zoomedPane,
  ]);

  if (authState === "unauthenticated") {
    return (
      <LoginGate
        onAuthenticated={() => {
          setAuthState("authenticated");
          void refreshSnapshot();
        }}
      />
    );
  }

  if (authState === "checking" && !state.hasSnapshot) {
    return (
      <div className="flex h-screen w-full items-center justify-center gap-2 bg-background font-mono text-xs text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin text-active" />
        <span>Connecting to Jarvis gateway…</span>
      </div>
    );
  }

  const renderPane = (paneId: PaneId) => {
    switch (paneId) {
      case "flow":
        return (
          <FlowPane
            state={state}
            nowMs={nowMs}
            focused={focusedPane === "flow"}
            zoomed={zoomedPane === "flow"}
            onFocus={() => setFocusedPane("flow")}
            onToggleZoom={() => toggleZoomFor("flow")}
          />
        );
      case "payload":
        return (
          <PayloadPane
            state={state}
            tab={payloadTab}
            sessionTurns={sessionTurns}
            sessionPath={sessionPath}
            pinnedSessionPath={pinnedSessionPath}
            focused={focusedPane === "payload"}
            zoomed={zoomedPane === "payload"}
            composerRef={composerRef}
            onFocus={() => setFocusedPane("payload")}
            onTabChange={setPayloadTab}
            onSelectTraceIndex={(idx) =>
              setState((prev) => ({
                ...prev,
                selectedTraceIndex: idx,
                follow: false,
              }))
            }
            onToggleFollow={handleToggleFollow}
            onUnpinSession={handleUnpinSession}
            onSendCommand={handleSendCommand}
            onToggleZoom={() => toggleZoomFor("payload")}
          />
        );
      case "tasks":
        return (
          <TasksPane
            state={state}
            selectedTaskId={selectedTaskId}
            focused={focusedPane === "tasks"}
            zoomed={zoomedPane === "tasks"}
            onFocus={() => setFocusedPane("tasks")}
            onSelectTask={setSelectedTaskId}
            onToggleZoom={() => toggleZoomFor("tasks")}
          />
        );
      case "ledger":
        return (
          <LedgerPane
            state={state}
            tab={ledgerTab}
            selectedTaskId={selectedTaskId}
            daemonLog={daemonLog}
            actionBusy={actionBusy}
            focused={focusedPane === "ledger"}
            zoomed={zoomedPane === "ledger"}
            onFocus={() => setFocusedPane("ledger")}
            onTabChange={setLedgerTab}
            onPinSession={handlePinSession}
            onResolveOutbox={(id, ok) => void handleResolveOutbox(id, ok)}
            onToggleZoom={() => toggleZoomFor("ledger")}
          />
        );
      case "xray":
        return (
          <XrayPane
            state={state}
            micStore={micStore}
            logFilter={logFilter}
            daemonLog={daemonLog}
            nowMs={nowMs}
            focused={focusedPane === "xray"}
            zoomed={zoomedPane === "xray"}
            onFocus={() => setFocusedPane("xray")}
            onChangeFilter={setLogFilter}
            onToggleZoom={() => toggleZoomFor("xray")}
          />
        );
      case "speakers":
        return (
          <SpeakersPane
            state={state}
            nowMs={nowMs}
            focused={focusedPane === "speakers"}
            zoomed={zoomedPane === "speakers"}
            onFocus={() => setFocusedPane("speakers")}
            onToggleZoom={() => toggleZoomFor("speakers")}
          />
        );
    }
  };

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-background text-foreground">
      <HeaderBar
        state={state}
        zoomedPane={zoomedPane}
        actionBusy={actionBusy}
        onToggleMode={(mode) => void handleToggleMode(mode)}
        onStopRun={(runId) => void handleStopRun(runId)}
        onResetZoom={() => setZoomedPane(null)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onLogout={() => void handleLogout()}
      />

      <PairBanner pendingPair={state.pendingPair} nowMs={nowMs} />

      {/* Main Mission-Control Workspace */}
      <main className="min-h-0 flex-1 overflow-hidden">
        {zoomedPane !== null ? (
          <div className="h-full w-full">{renderPane(zoomedPane)}</div>
        ) : (
          <ResizablePanelGroup
            orientation="horizontal"
            className="h-full w-full"
          >
            {/* Left Workspace Column */}
            <ResizablePanel defaultSize="69%" minSize="45%">
              <ResizablePanelGroup
                orientation="vertical"
                className="h-full w-full"
              >
                {/* Row 1: 1 LIVE FLOW */}
                <ResizablePanel defaultSize="33%" minSize="18%">
                  {renderPane("flow")}
                </ResizablePanel>

                <ResizableHandle />

                {/* Row 2: 2 PAYLOAD & SESSION + 6 SPEAKERS */}
                <ResizablePanel defaultSize="37%" minSize="22%">
                  <ResizablePanelGroup
                    orientation="horizontal"
                    className="h-full w-full"
                  >
                    <ResizablePanel defaultSize="64%" minSize="35%">
                      {renderPane("payload")}
                    </ResizablePanel>
                    <ResizableHandle />
                    <ResizablePanel defaultSize="36%" minSize="22%">
                      {renderPane("speakers")}
                    </ResizablePanel>
                  </ResizablePanelGroup>
                </ResizablePanel>

                <ResizableHandle />

                {/* Row 3: 3 TASKS + 4 LEDGER */}
                <ResizablePanel defaultSize="30%" minSize="18%">
                  <ResizablePanelGroup
                    orientation="horizontal"
                    className="h-full w-full"
                  >
                    <ResizablePanel defaultSize="44%" minSize="25%">
                      {renderPane("tasks")}
                    </ResizablePanel>
                    <ResizableHandle />
                    <ResizablePanel defaultSize="56%" minSize="30%">
                      {renderPane("ledger")}
                    </ResizablePanel>
                  </ResizablePanelGroup>
                </ResizablePanel>
              </ResizablePanelGroup>
            </ResizablePanel>

            <ResizableHandle withHandle />

            {/* Right Full-Height Sidebar: 5 X-RAY, DUPLEX & LOGS */}
            <ResizablePanel defaultSize="31%" minSize="22%">
              {renderPane("xray")}
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
      </main>

      {/* Compact Operator Status & Shortcut Footer */}
      <footer className="flex shrink-0 items-center justify-between gap-3 overflow-x-auto border-t border-border/70 bg-card/70 px-3 py-1 font-mono text-[10px] text-muted-foreground whitespace-nowrap">
        <div className="flex items-center gap-2.5">
          <span className="font-semibold text-violet-300">
            [{PANE_LABELS[focusedPane]}]
          </span>
          <span>
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">1-6</Kbd> focus
          </span>
          <span>
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">z</Kbd> zoom
          </span>
          <span>
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">p</Kbd> payload
          </span>
          <span>
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">[</Kbd>/
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">]</Kbd> ledger
          </span>
          <span>
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">A/v/b/e</Kbd> filter
          </span>
          <span>
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">f</Kbd> follow
          </span>
          <span>
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">a/r</Kbd> approve
          </span>
          <span>
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">/</Kbd> ask
          </span>
          <span>
            <Kbd className="h-4 min-w-4 px-1 text-[9px]">?</Kbd> help
          </span>
        </div>

        <div className="flex items-center gap-2 tabular-nums">
          {state.snapshotError ? (
            <span className="text-destructive">{state.snapshotError}</span>
          ) : null}
          {state.daemonError ? (
            <span className="text-amber-300">{state.daemonError}</span>
          ) : null}
          <span>
            turns {state.traces.length} · events {state.events.length}
          </span>
        </div>
      </footer>

      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </div>
  );
}
