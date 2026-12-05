"use client";

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ExpandIcon,
  Minimize2Icon,
  PinIcon,
  PinOffIcon,
  RadioIcon,
} from "lucide-react";
import { useMemo } from "react";

import { ConversationView } from "@/components/pipecat/conversation";
import { TextInputView } from "@/components/pipecat/text-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type DashboardState,
  mapSessionTurnsToMessages,
  traceHeadline,
  tracePreparedText,
  traceStage,
} from "@/lib/dashboard-store";
import type { LiveTrace, PayloadTab, SessionTurn } from "@/lib/types";
import { cn } from "@/lib/utils";

interface PayloadBlockProps {
  readonly title: string;
  readonly meta?: string;
  readonly body: string | null | undefined;
  readonly toneClass?: string;
  readonly mono?: boolean;
}

function PayloadBlock({
  title,
  meta,
  body,
  toneClass = "text-foreground",
  mono = false,
}: PayloadBlockProps) {
  const hasBody = Boolean(body && body.trim().length > 0);
  return (
    <div className="rounded-lg border border-border/60 bg-background/45 p-2.5">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-semibold tracking-wider text-violet-300 uppercase">
          {title}
        </span>
        {meta ? (
          <span className="truncate font-mono text-[10px] text-muted-foreground tabular-nums">
            {meta}
          </span>
        ) : null}
      </div>
      {hasBody ? (
        <div
          className={cn(
            "text-xs leading-relaxed break-words whitespace-pre-wrap",
            mono && "font-mono text-[11px]",
            toneClass,
          )}
        >
          {body}
        </div>
      ) : (
        <div className="font-mono text-[11px] text-muted-foreground/60">
          (not yet)
        </div>
      )}
    </div>
  );
}

function VoiceCtxPanel({ trace }: { readonly trace: LiveTrace | null }) {
  if (!trace) {
    return (
      <div className="flex h-full items-center justify-center p-4 font-mono text-xs text-muted-foreground">
        Waiting for a voice turn…
      </div>
    );
  }
  const prep = traceStage(trace, "PREP");
  const mem = traceStage(trace, "MEM");
  const clean = traceStage(trace, "CLEAN");
  const intent = traceStage(trace, "INTENT");
  const think = traceStage(trace, "THINK");

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <PayloadBlock
        title="Prepared Request"
        meta={prep?.detail}
        body={prep?.text}
        toneClass="text-sky-200"
      />
      <PayloadBlock
        title="Memory Injected"
        meta={mem?.detail}
        body={mem?.text}
        toneClass="text-violet-200"
      />
      <PayloadBlock
        title="Cleaned Sentence"
        meta={clean?.detail ?? "as Whisper heard it"}
        body={tracePreparedText(trace)}
      />
      <PayloadBlock
        title="Intent Verdict"
        meta={intent?.detail}
        body={intent?.text}
        toneClass={
          intent?.tone === "bad"
            ? "text-destructive font-mono"
            : "text-emerald-300 font-mono"
        }
      />
      <PayloadBlock
        title="Model Reasoning"
        meta={think ? `${think.text.length} chars` : undefined}
        body={think?.text}
        toneClass="text-muted-foreground"
        mono
      />
    </div>
  );
}

function RunnerPanel({ trace }: { readonly trace: LiveTrace | null }) {
  if (!trace) {
    return (
      <div className="flex h-full items-center justify-center p-4 font-mono text-xs text-muted-foreground">
        No turn selected yet.
      </div>
    );
  }
  const dispatch = traceStage(trace, "DISPATCH");
  const routeSeen = new Map<string, number>();
  const routes = trace.stages
    .filter((s) => s.kind === "ROUTE")
    .map((stage) => {
      const base = `route-${stage.ts}-${stage.text}`;
      const count = (routeSeen.get(base) ?? 0) + 1;
      routeSeen.set(base, count);
      return { stage, id: `${base}-${count}` };
    });
  const toolSeen = new Map<string, number>();
  const tools = trace.stages
    .filter((s) => s.kind === "TOOL")
    .map((stage) => {
      const base = `tool-${stage.ts}-${stage.text}`;
      const count = (toolSeen.get(base) ?? 0) + 1;
      toolSeen.set(base, count);
      return { stage, id: `${base}-${count}` };
    });
  const returned = traceStage(trace, "RETURN");

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <PayloadBlock
        title="Dispatched to Brain"
        meta={dispatch?.detail}
        body={dispatch?.text}
        toneClass="text-emerald-200"
      />

      {routes.length > 0 ? (
        routes.map(({ stage: route, id }) => (
          <PayloadBlock
            key={id}
            title="Brain Route"
            meta={route.detail}
            body={route.text}
            toneClass="text-sky-300"
            mono
          />
        ))
      ) : (
        <PayloadBlock title="Brain Route" body={null} />
      )}

      {tools.length > 0 ? (
        tools.map(({ stage: tool, id }) => (
          <PayloadBlock
            key={id}
            title={`Agent Tool · ${tool.text}`}
            meta={tool.detail === "called" ? "invoked" : "result"}
            body={tool.detail}
            mono
          />
        ))
      ) : (
        <PayloadBlock title="Agent Tool Calls" body={null} />
      )}

      <PayloadBlock
        title="Runner Output"
        meta={returned?.detail}
        body={returned?.text}
        toneClass={
          returned?.tone === "bad" ? "text-destructive" : "text-amber-100"
        }
      />
    </div>
  );
}

function RetellPanel({ trace }: { readonly trace: LiveTrace | null }) {
  if (!trace) {
    return (
      <div className="flex h-full items-center justify-center p-4 font-mono text-xs text-muted-foreground">
        No turn selected yet.
      </div>
    );
  }
  const returned = traceStage(trace, "RETURN");
  const retell = traceStage(trace, "RETELL");
  const tts = traceStage(trace, "TTS");
  const lat = traceStage(trace, "LAT");

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <PayloadBlock
        title="Raw Agent Output"
        meta={returned?.detail}
        body={returned?.text}
        toneClass="text-muted-foreground"
      />
      <PayloadBlock
        title="Retold for Voice (AGENT_REPORT_PROMPT)"
        meta={retell?.detail}
        body={retell?.text}
        toneClass="text-amber-200"
      />
      <PayloadBlock
        title="Spoken TTS"
        meta={tts?.detail}
        body={tts?.text}
        toneClass="text-emerald-300 font-medium"
      />
      <PayloadBlock
        title="Latency Breakdown"
        body={lat?.text}
        toneClass="text-muted-foreground"
        mono
      />
    </div>
  );
}

export interface PayloadPaneProps {
  readonly state: DashboardState;
  readonly tab: PayloadTab;
  readonly sessionTurns: readonly SessionTurn[];
  readonly sessionPath: string | null;
  readonly pinnedSessionPath: string | null;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly composerRef: React.RefObject<HTMLDivElement | null>;
  readonly onFocus: () => void;
  readonly onTabChange: (tab: PayloadTab) => void;
  readonly onSelectTraceIndex: (index: number) => void;
  readonly onToggleFollow: () => void;
  readonly onUnpinSession: () => void;
  readonly onSendCommand: (input: string) => Promise<void>;
  readonly onToggleZoom: () => void;
}

function shortFileName(fullPath: string): string {
  const parts = fullPath.split("/");
  return parts[parts.length - 1] || fullPath;
}

export function PayloadPane({
  state,
  tab,
  sessionTurns,
  sessionPath,
  pinnedSessionPath,
  focused,
  zoomed,
  composerRef,
  onFocus,
  onTabChange,
  onSelectTraceIndex,
  onToggleFollow,
  onUnpinSession,
  onSendCommand,
  onToggleZoom,
}: PayloadPaneProps) {
  const totalTraces = state.traces.length;
  const clampedIdx =
    totalTraces > 0 ? Math.min(state.selectedTraceIndex, totalTraces - 1) : 0;
  const selectedTrace =
    totalTraces > 0 ? (state.traces[clampedIdx] ?? null) : null;

  const traceOptions = useMemo(() => {
    const seen = new Map<string, number>();
    return state.traces.map((t, index) => {
      const base = `${t.id}-${t.started}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return { trace: t, index, key: `${base}-${count}` };
    });
  }, [state.traces]);

  const conversationMessages = useMemo(
    () => mapSessionTurnsToMessages(sessionTurns),
    [sessionTurns],
  );

  return (
    <section
      aria-label="2 Turn Payload and Session"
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
            nextValue === "voice" ||
            nextValue === "runner" ||
            nextValue === "retell" ||
            nextValue === "session"
          ) {
            onTabChange(nextValue);
          }
        }}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        {/* Top Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-card/70 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "font-mono text-[11px] font-semibold tracking-wider uppercase",
                focused ? "text-sky-300" : "text-muted-foreground",
              )}
            >
              2 PAYLOAD
            </span>

            <TabsList className="h-7 bg-background/60 p-0.5">
              <TabsTrigger value="voice" className="px-2 text-xs">
                Voice Ctx
              </TabsTrigger>
              <TabsTrigger value="runner" className="px-2 text-xs">
                Runner
              </TabsTrigger>
              <TabsTrigger value="retell" className="px-2 text-xs">
                Retell
              </TabsTrigger>
              <TabsTrigger value="session" className="px-2 text-xs">
                Pi Session
                {sessionTurns.length > 0 ? (
                  <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                    ({sessionTurns.length})
                  </span>
                ) : null}
              </TabsTrigger>
            </TabsList>
          </div>

          {/* Turn Selector + Follow/Pin Controls */}
          <div className="flex items-center gap-1.5">
            {totalTraces > 0 ? (
              <div className="flex items-center gap-1 rounded-md border border-border/70 bg-background/60 px-1 py-0.5 font-mono text-[11px]">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={clampedIdx <= 0}
                  onClick={() =>
                    onSelectTraceIndex(Math.max(0, clampedIdx - 1))
                  }
                  aria-label="Previous turn"
                  className="size-5"
                >
                  <ChevronLeftIcon />
                </Button>
                <select
                  aria-label="Select turn"
                  value={String(clampedIdx)}
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    if (Number.isFinite(parsed)) {
                      onSelectTraceIndex(parsed);
                    }
                  }}
                  className="max-w-44 bg-transparent px-1 text-[11px] text-foreground outline-none"
                >
                  {traceOptions.map(({ trace: t, index: i, key }) => (
                    <option
                      key={key}
                      value={String(i)}
                      className="bg-popover text-popover-foreground"
                    >
                      #{t.id} ({i + 1}/{totalTraces}) ·{" "}
                      {traceHeadline(t).slice(0, 22)}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={clampedIdx >= totalTraces - 1}
                  onClick={() =>
                    onSelectTraceIndex(
                      Math.min(totalTraces - 1, clampedIdx + 1),
                    )
                  }
                  aria-label="Next turn"
                  className="size-5"
                >
                  <ChevronRightIcon />
                </Button>
              </div>
            ) : (
              <span className="font-mono text-[11px] text-muted-foreground">
                no turns yet
              </span>
            )}

            <button
              type="button"
              onClick={onToggleFollow}
              title="Toggle live follow (shortcut: f)"
              className={cn(
                "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2 font-mono text-[10px] font-medium transition-colors",
                state.follow
                  ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-300"
                  : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground",
              )}
            >
              <RadioIcon className="size-3" />
              {state.follow ? "Follow live" : "Paused"}
            </button>

            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={onToggleZoom}
              aria-label={zoomed ? "Exit zoom" : "Zoom payload pane"}
              title="Zoom pane (z)"
            >
              {zoomed ? <Minimize2Icon /> : <ExpandIcon />}
            </Button>
          </div>
        </div>

        {/* Tab Bodies */}
        <TabsContent
          value="voice"
          className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
        >
          <VoiceCtxPanel trace={selectedTrace} />
        </TabsContent>

        <TabsContent
          value="runner"
          className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
        >
          <RunnerPanel trace={selectedTrace} />
        </TabsContent>

        <TabsContent
          value="retell"
          className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
        >
          <RetellPanel trace={selectedTrace} />
        </TabsContent>

        <TabsContent
          value="session"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-background/40 px-3 py-1 font-mono text-[11px]">
            <div className="flex min-w-0 items-center gap-2">
              {pinnedSessionPath ? (
                <Badge
                  variant="outline"
                  className="border-amber-500/40 bg-amber-500/10 font-mono text-[10px] text-amber-300"
                >
                  <PinIcon className="size-2.5" />
                  Pinned: {shortFileName(pinnedSessionPath)}
                </Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="border-emerald-500/35 bg-emerald-500/10 font-mono text-[10px] text-emerald-300"
                >
                  Follow live
                </Badge>
              )}
              {sessionPath ? (
                <span className="truncate text-[10px] text-muted-foreground">
                  {shortFileName(sessionPath)}
                </span>
              ) : null}
            </div>
            {pinnedSessionPath ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={onUnpinSession}
                className="h-5 px-1.5 font-mono text-[10px]"
              >
                <PinOffIcon />
                Unpin
              </Button>
            ) : null}
          </div>

          <div className="min-h-0 flex-1">
            <ConversationView
              messages={conversationMessages}
              noAutoscroll={!state.follow}
              textRenderMode="instant"
              assistantLabel="Pi"
              clientLabel="Prompt"
              systemLabel="System"
              functionCallLabel="Tool"
              empty={
                <div className="px-4 text-center font-mono text-xs text-muted-foreground">
                  No Pi worker session messages yet. Start a board run or click
                  an attempt in the Ledger to inspect its session `.jsonl`.
                </div>
              }
            />
          </div>
        </TabsContent>
      </Tabs>

      {/* Persistent Operator Command Composer */}
      <div
        ref={composerRef}
        className="shrink-0 border-t border-border/60 bg-card/60 px-3 py-2"
      >
        <TextInputView
          placeholder="Ask Jarvis or send an operator command… (press / or :)"
          aria-label="Ask Jarvis or send an operator command"
          onSend={onSendCommand}
          className="bg-background/80 font-mono text-xs"
        />
      </div>
    </section>
  );
}
