import { describe, expect, it, vi } from "vitest";
import {
  applySnapshot,
  applyTelemetry,
  budgetRatio,
  bytesHuman,
  computeLineDiff,
  createEmptySnapshot,
  createInitialDashboardState,
  createMicLevelStore,
  flattenTaskTree,
  formatPairCode,
  formatSpeakerConf,
  formatSpeakerSim,
  liveMicPeak,
  MAX_EPHEMERAL_SPEAKERS,
  MAX_EVENTS,
  MAX_TRACES,
  mapSessionTurnsToMessages,
  micDb,
  micRatio,
  nodeActive,
  pairSecondsLeft,
  speakerDisplayName,
  speakerStatusLabel,
  traceHeadline,
  traceSpoken,
} from "@/lib/dashboard-store";
import { COLUMNS, FLOW_WIRES, NODES } from "@/lib/flow-spec";
import type { DashboardSnapshot, Task, TelemetryEnvelope } from "@/lib/types";

function makeTask(id: string, parentId: string | null = null): Task {
  return {
    id,
    parent_id: parentId,
    kind: "problem",
    mode: "AUTONOMOUS",
    repo: "jarvis",
    title: `Task ${id}`,
    spec: "Spec",
    metric_target: null,
    verify_cmd: null,
    status: "ready",
    priority: 50,
    strike_count: 0,
    child_strategy: "all",
    runner: "pi",
    thread_id: null,
    best_metric: null,
    best_branch: null,
    best_sha: null,
    lease_until: null,
    created_at: "2026-12-05T00:00:00Z",
    updated_at: "2026-12-05T00:00:00Z",
  };
}

function makeEnvelope(
  event: string,
  fields: Readonly<Record<string, unknown>> = {},
): TelemetryEnvelope {
  return {
    seq: typeof fields.seq === "number" ? fields.seq : 0,
    ts: typeof fields.ts === "number" ? fields.ts : 1000,
    event,
    ...fields,
  };
}

describe("flow-spec", () => {
  it("defines all 15 canonical nodes across 5 columns with forward and return wires", () => {
    expect(NODES).toHaveLength(15);
    expect(COLUMNS).toHaveLength(5);
    expect(NODES.map((n) => n.id)).toEqual([
      "local",
      "remote",
      "meet",
      "vad",
      "stt",
      "intent",
      "mem0",
      "exec",
      "tts",
      "gw",
      "route",
      "runners",
      "db",
      "rec",
      "outbox",
    ]);
    expect(FLOW_WIRES.some((w) => w.isReturn)).toBe(true);
  });
});

describe("cold-start snapshot synthesis & disk speakers", () => {
  it("synthesizes STT -> ROUTE -> RETURN traces in chronological order on cold start", () => {
    const initial = createInitialDashboardState();
    const snapshot: DashboardSnapshot = {
      ...createEmptySnapshot(),
      traces: [
        // SQLite DESC order: newest first
        {
          trace_id: "tr-2",
          turn_id: "t2",
          source: "voice",
          surface: "t3",
          runner: "T3Runner",
          repo: "jarvis",
          task_id: null,
          attempt_id: null,
          outcome: "errored",
          friction_kind: "timeout",
          causal_sig: "",
          latency_ms: 400,
          cost_usd: 0.02,
          git_sha: "abc",
          prompt_sha: "def",
          skills_used: [],
          user_input: "second question",
          output_summary: "Runner timed out",
          created_at: "2026-12-05T10:05:00Z",
        },
        {
          trace_id: "tr-1",
          turn_id: "t1",
          source: "voice",
          surface: "pi",
          runner: "EphemeralPiRunner",
          repo: "jarvis",
          task_id: null,
          attempt_id: null,
          outcome: "ok",
          friction_kind: null,
          causal_sig: "",
          latency_ms: 180,
          cost_usd: 0.01,
          git_sha: "abc",
          prompt_sha: "def",
          skills_used: [],
          user_input: "first question",
          output_summary: "Answered cleanly",
          created_at: "2026-12-05T10:01:00Z",
        },
      ],
    };

    const next = applySnapshot(initial, snapshot, 5000);
    expect(next.traces).toHaveLength(2);
    expect(next.traces[0]?.id).toBe("t1");
    expect(next.traces[1]?.id).toBe("t2");
    expect(next.selectedTraceIndex).toBe(1);

    const first = next.traces[0];
    expect(first?.done).toBe(true);
    expect(first?.stages.map((s) => s.kind)).toEqual([
      "STT",
      "ROUTE",
      "RETURN",
    ]);
    expect(first?.stages[2]?.tone).toBe("ok");

    const second = next.traces[1];
    expect(second?.stages[2]?.tone).toBe("bad");
    expect(second?.stages[2]?.detail).toBe("errored/timeout");

    // Subsequent snapshots do not clobber live traces
    const live = applyTelemetry(
      next,
      makeEnvelope("voice.stt", {
        turn_id: "t3",
        ts: 100,
        text: "live turn",
        passed: true,
        score: 0.88,
        ms: 95,
      }),
      6000,
    );
    const refreshed = applySnapshot(live, snapshot, 7000);
    expect(refreshed.traces).toHaveLength(3);
    expect(refreshed.traces[2]?.id).toBe("t3");
  });

  it("merges disk speakers without losing live heard, turns, and dropped counters", () => {
    let state = createInitialDashboardState();
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        seq: 1,
        ts: 10,
        turn_id: "t1",
        text: "hey",
        passed: true,
        score: 0.84,
        profile_id: "owner",
      }),
    );
    state = applyTelemetry(
      state,
      makeEnvelope("voice.speaker", {
        seq: 2,
        ts: 11,
        turn_id: "t1",
        label: "Owner",
        known: true,
        confidence: 1.0,
        profile_id: "owner",
      }),
    );

    const snap: DashboardSnapshot = {
      ...createEmptySnapshot(),
      speakers: {
        owner_name: "Sang",
        owner_voiceprint: true,
        guests: [
          {
            id: "voice_1",
            name: "David",
            clips: 4,
            speech_secs: 12.5,
            vouched: true,
          },
        ],
      },
    };
    state = applySnapshot(state, snap, 12_000);

    const owner = state.speakers.find((s) => s.id === "owner");
    expect(owner?.label).toBe("Sang");
    expect(owner?.heard).toBe(1);
    expect(owner?.turns).toBe(1);
    expect(owner?.last_sim).toBe(0.84);
    expect(state.speakerLabel).toBe("Sang");

    const david = state.speakers.find((s) => s.id === "voice_1");
    expect(david?.label).toBe("David");
    expect(david?.vouched).toBe(true);
    expect(david?.enrolled).toBe(true);
  });
});

describe("turn stage folding & DuplexTimeline markers", () => {
  it("groups voice.stt -> streaming voice.thinking -> voice.tts and marks turn done", () => {
    let state = createInitialDashboardState();
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        turn_id: "t7",
        ts: 1.0,
        text: "fix the bug",
        passed: true,
        score: 0.8,
        ms: 120,
      }),
      1000,
      1000,
    );
    for (const chunk of [
      "Looking at the ",
      "project list, ",
      "then delegating.",
    ]) {
      state = applyTelemetry(
        state,
        makeEnvelope("voice.thinking", {
          turn_id: "t7",
          ts: 1.2,
          text: chunk,
        }),
        1200,
        1200,
      );
    }
    state = applyTelemetry(
      state,
      makeEnvelope("voice.tts", {
        turn_id: "t7",
        ts: 2.0,
        text: "Done.",
        mode: "VOICE",
      }),
      2000,
      2000,
    );

    expect(state.traces).toHaveLength(1);
    const trace = state.traces[0];
    expect(trace?.done).toBe(true);
    expect(trace ? traceHeadline(trace) : "").toBe("fix the bug");
    expect(trace ? traceSpoken(trace)?.text : "").toBe("Done.");

    const thinkingStages = trace?.stages.filter((s) => s.kind === "THINK");
    expect(thinkingStages).toHaveLength(1);
    expect(thinkingStages?.[0]?.text).toBe(
      "Looking at the project list, then delegating.",
    );

    // Duplex timeline received turn-end + reply latency marker
    expect(state.duplex.markers.some((m) => m.kind === "turn-end")).toBe(true);
    const replyMarker = state.duplex.markers.find((m) => m.kind === "reply");
    expect(replyMarker).toBeDefined();
    if (replyMarker?.kind === "reply") {
      expect(replyMarker.at - replyMarker.from).toBe(1000);
    }
  });

  it("caps streaming THINK stage at 2000 characters", () => {
    let state = createInitialDashboardState();
    state = applyTelemetry(
      state,
      makeEnvelope("voice.thinking", {
        turn_id: "t9",
        ts: 1.0,
        text: "a".repeat(1500),
      }),
    );
    state = applyTelemetry(
      state,
      makeEnvelope("voice.thinking", {
        turn_id: "t9",
        ts: 1.1,
        text: "b".repeat(1000),
      }),
    );
    const think = state.traces[0]?.stages.find((s) => s.kind === "THINK");
    expect(think?.text).toHaveLength(2000);
    expect(think?.text.startsWith("a".repeat(1500))).toBe(true);
    expect(think?.text.endsWith("b".repeat(500))).toBe(true);
  });

  it("marks rejected voice.stt turn done immediately with bad tone", () => {
    let state = createInitialDashboardState();
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        turn_id: "t8",
        ts: 1.0,
        text: "hello tv",
        passed: false,
        score: 0.21,
        ms: 90,
      }),
      3000,
    );
    const trace = state.traces[0];
    expect(trace?.done).toBe(true);
    expect(trace?.stages[0]?.tone).toBe("bad");
    expect(state.nodeErrors.stt).toBe(3000);
  });

  it("caps traces at 50 and events at 500", () => {
    let state = createInitialDashboardState();
    for (let i = 1; i <= 60; i += 1) {
      state = applyTelemetry(
        state,
        makeEnvelope("voice.stt", {
          seq: i,
          ts: i,
          turn_id: `t${i}`,
          text: `turn ${i}`,
          passed: true,
        }),
      );
    }
    expect(state.traces).toHaveLength(MAX_TRACES);
    expect(state.traces[0]?.id).toBe("t11");
    expect(state.traces[MAX_TRACES - 1]?.id).toBe("t60");

    for (let i = 61; i <= 580; i += 1) {
      state = applyTelemetry(
        state,
        makeEnvelope("board.rpc", { seq: i, ts: i, method: "check" }),
      );
    }
    expect(state.events).toHaveLength(MAX_EVENTS);
  });
});

describe("speaker tracking, cosine clearing, eviction & PID reset", () => {
  it("clears owner-cosine similarity once a non-owner guest is identified", () => {
    let state = applySnapshot(createInitialDashboardState(), {
      ...createEmptySnapshot(),
      speakers: {
        owner_name: "Sang",
        owner_voiceprint: true,
        guests: [
          {
            id: "voice_1",
            name: "David",
            clips: 5,
            speech_secs: 14.2,
            vouched: true,
          },
        ],
      },
    });

    // Owner keeps similarity
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        seq: 1,
        ts: 10,
        turn_id: "t1",
        text: "hi",
        passed: true,
        score: 0.83,
        role: "owner",
        profile_id: "owner",
      }),
    );

    // Ephemeral voice_3 initially unnamed: keeps owner-cosine while unidentified
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        seq: 2,
        ts: 12,
        turn_id: "t2",
        text: "hey",
        passed: false,
        score: 0.15,
        role: "guest",
        profile_id: "voice_3",
      }),
    );
    expect(state.speakers.find((s) => s.id === "voice_3")?.last_sim).toBe(0.15);

    // voice_3 speaks again and graduates / merges into enrolled David (voice_1)
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        seq: 3,
        ts: 13,
        turn_id: "t3",
        text: "I am David",
        passed: true,
        score: 0.22,
        role: "voice_3",
        profile_id: "voice_3",
      }),
    );
    state = applyTelemetry(
      state,
      makeEnvelope("voice.speaker", {
        seq: 4,
        ts: 14,
        turn_id: "t3",
        label: "David",
        known: true,
        confidence: 0.96,
        voice_id: "voice_3",
        profile_id: "voice_1",
      }),
    );

    const owner = state.speakers.find((s) => s.id === "owner");
    expect(owner?.last_sim).toBe(0.83);
    expect(owner ? formatSpeakerSim(owner) : "").toBe("0.83");

    const david = state.speakers.find((s) => s.id === "voice_1");
    expect(david).toBeDefined();
    expect(david?.heard).toBe(1);
    expect(david?.dropped).toBe(1);
    expect(david?.turns).toBe(1);
    expect(david?.last_sim).toBeNull();
    expect(david?.min_sim).toBeNull();
    expect(david?.max_sim).toBeNull();
    expect(david ? formatSpeakerSim(david) : "").toBe("—");
    expect(state.speakers.find((s) => s.id === "voice_3")).toBeUndefined();
  });

  it("evicts oldest ephemeral speaker beyond MAX_EPHEMERAL_SPEAKERS = 8", () => {
    let state = createInitialDashboardState();
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        seq: 1,
        ts: 1,
        turn_id: "t0",
        text: "hi",
        passed: true,
        score: 0.85,
        profile_id: "owner",
      }),
    );
    for (let i = 1; i <= 10; i += 1) {
      state = applyTelemetry(
        state,
        makeEnvelope("voice.stt", {
          seq: i + 1,
          ts: i + 1,
          turn_id: `t${i}`,
          text: "tv",
          passed: false,
          score: 0.12,
          role: "guest",
          profile_id: `voice_${i}`,
        }),
      );
    }
    expect(state.speakers).toHaveLength(1 + MAX_EPHEMERAL_SPEAKERS);
    expect(state.speakers.some((s) => s.id === "owner")).toBe(true);
    expect(state.speakers.some((s) => s.id === "voice_1")).toBe(false);
    expect(state.speakers.some((s) => s.id === "voice_2")).toBe(false);
    expect(state.speakers.some((s) => s.id === "voice_10")).toBe(true);
  });

  it("deduplicates replayed seq numbers and resets maxSpeakerSeq on daemon PID change", () => {
    let state = createInitialDashboardState();
    state = applyTelemetry(
      state,
      makeEnvelope("heartbeat", { pid: 100, uptime_s: 5 }),
    );
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        seq: 10,
        ts: 1005,
        turn_id: "t1",
        text: "hi",
        passed: true,
        score: 0.8,
        profile_id: "owner",
      }),
    );
    // Replayed seq 10 on reconnect to same PID
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        seq: 10,
        ts: 1005,
        turn_id: "t1",
        text: "hi",
        passed: true,
        score: 0.8,
        profile_id: "owner",
      }),
    );
    expect(state.speakers.find((s) => s.id === "owner")?.heard).toBe(1);

    // Daemon restarts with PID 200 and fresh seq = 2
    state = applyTelemetry(
      state,
      makeEnvelope("heartbeat", { pid: 200, uptime_s: 1 }),
    );
    expect(state.events).toHaveLength(2); // heartbeats never enter events
    state = applyTelemetry(
      state,
      makeEnvelope("voice.stt", {
        seq: 2,
        ts: 1060,
        turn_id: "t2",
        text: "back",
        passed: true,
        score: 0.82,
        profile_id: "owner",
      }),
    );
    expect(state.speakers.find((s) => s.id === "owner")?.heard).toBe(2);
  });

  it("handles live speaker rename without incrementing turns", () => {
    let state = applySnapshot(createInitialDashboardState(), {
      ...createEmptySnapshot(),
      speakers: {
        owner_name: "Song",
        owner_voiceprint: true,
        guests: [],
      },
    });
    state = applyTelemetry(
      state,
      makeEnvelope("voice.speaker", {
        seq: 2,
        ts: 100,
        turn_id: "t1",
        label: "Song",
        known: true,
        confidence: 1,
        voice_id: "owner",
        profile_id: "owner",
      }),
    );
    expect(state.speakerLabel).toBe("Song");
    expect(state.speakers.find((s) => s.id === "owner")?.turns).toBe(1);

    state = applyTelemetry(
      state,
      makeEnvelope("voice.speaker", {
        seq: 3,
        ts: 101,
        turn_id: "t1",
        label: "Sang",
        previous: "Song",
        known: true,
        confidence: 1,
        voice_id: "owner",
        profile_id: "owner",
        enrolled: true,
        renamed: true,
      }),
    );
    expect(state.speakerLabel).toBe("Sang");
    const owner = state.speakers.find((s) => s.id === "owner");
    expect(owner?.label).toBe("Sang");
    expect(owner?.turns).toBe(1);
  });
});

describe("pairing lifecycle & formatPairCode", () => {
  it("shows live pairing code, ignores expired replay, and clears on pair.resolved", () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = nowMs / 1000;
    let state = createInitialDashboardState();

    // Expired replay ignored
    state = applyTelemetry(
      state,
      makeEnvelope("pair.requested", {
        code: "654321",
        name: "old",
        expires_at: nowSec - 5,
      }),
      nowMs,
    );
    expect(state.pendingPair).toBeNull();

    // Live code stored
    state = applyTelemetry(
      state,
      makeEnvelope("pair.requested", {
        code: "123456",
        name: "MacBook Pro",
        expires_at: nowSec + 120,
      }),
      nowMs,
    );
    expect(state.pendingPair?.code).toBe("123456");
    expect(formatPairCode(state.pendingPair?.code ?? "")).toBe("123 456");
    expect(pairSecondsLeft(state.pendingPair, nowMs)).toBe(120);

    // Resolved clears banner
    state = applyTelemetry(
      state,
      makeEnvelope("pair.resolved", { ok: true, device: "MacBook Pro" }),
      nowMs + 5000,
    );
    expect(state.pendingPair).toBeNull();
    expect(pairSecondsLeft(state.pendingPair, nowMs + 5000)).toBeNull();
  });

  it("formats ASCII 6-digit codes and leaves non-ASCII strings intact", () => {
    expect(formatPairCode("123456")).toBe("123 456");
    expect(formatPairCode("ééé")).toBe("ééé");
    expect(formatPairCode("éééééé")).toBe("éééééé");
    expect(formatPairCode("12345")).toBe("12345");
  });
});

describe("voice.level isolation & MicLevelStore", () => {
  it("does not allocate a new DashboardState on voice.level and updates MicLevelStore cleanly", () => {
    const state = createInitialDashboardState();
    const levelEvent = makeEnvelope("voice.level", {
      peak: 0.125,
      source: "relay",
    });
    const next = applyTelemetry(state, levelEvent, 1000);
    expect(next).toBe(state);

    const store = createMicLevelStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.updateFromEnvelope(levelEvent, 2000);
    expect(listener).toHaveBeenCalledTimes(1);

    const snap = store.getSnapshot();
    expect(snap.micSource).toBe("relay");
    expect(liveMicPeak(snap, 2500)).toBe(0.125);
    expect(liveMicPeak(snap, 4000)).toBeNull();

    const db = micDb(0.125);
    expect(db).not.toBeNull();
    expect(db ?? 0).toBeGreaterThan(-19);
    expect(db ?? 0).toBeLessThan(-18);
    expect(micRatio(0.125)).toBeGreaterThan(0.65);

    unsubscribe();
  });
});

describe("DAG flattening & formatters", () => {
  it("flattens nested task DAG depth-first with indentation depths", () => {
    const tasks: Task[] = [
      makeTask("SG-1", null),
      makeTask("SG-1.1", "SG-1"),
      makeTask("SG-1.1.a", "SG-1.1"),
      makeTask("SG-1.2", "SG-1"),
      makeTask("SG-2", null),
      makeTask("ORPHAN", "MISSING"),
    ];
    const rows = flattenTaskTree(tasks);
    expect(rows.map((r) => [r.task.id, r.depth])).toEqual([
      ["SG-1", 0],
      ["SG-1.1", 1],
      ["SG-1.1.a", 2],
      ["SG-1.2", 1],
      ["SG-2", 0],
      ["ORPHAN", 0],
    ]);
  });

  it("maps telemetry pulses onto canonical 15 flow nodes and formats helpers", () => {
    let state = createInitialDashboardState();
    state = applyTelemetry(
      state,
      makeEnvelope("reconciler.phase", {
        phase: "skill_improver",
        task_id: "SG-1",
        role: "improver",
      }),
      5000,
    );
    expect(nodeActive(state, "rec", 5200)).toBe(true);
    expect(nodeActive(state, "outbox", 5200)).toBe(true);
    expect(nodeActive(state, "db", 5200)).toBe(true);

    expect(budgetRatio({ daily_budget_usd: 20, spent_today_usd: 25 })).toBe(1);
    expect(bytesHuman(512)).toBe("512 B");
    expect(bytesHuman(2048)).toBe("2.0 KB");

    const guest = {
      id: "voice_7",
      label: "",
      is_owner: false,
      enrolled: false,
      vouched: false,
      known: false,
      confidence: 0.72,
      heard: 1,
      turns: 1,
      dropped: 0,
      last_sim: 0.3,
      min_sim: 0.3,
      max_sim: 0.3,
      clips: 0,
      speech_secs: 0,
      last_ts: null,
    };
    expect(speakerDisplayName(guest)).toBe("voice_7");
    expect(speakerStatusLabel(guest, false)).toBe("72%?");
    expect(formatSpeakerConf(guest, false)).toBe("72%");

    const diff = computeLineDiff("line1\nold\nline3", "line1\nnew\nline3");
    expect(diff).toEqual([
      { kind: "equal", text: "line1" },
      { kind: "remove", text: "old" },
      { kind: "add", text: "new" },
      { kind: "equal", text: "line3" },
    ]);

    const mapped = mapSessionTurnsToMessages([
      {
        kind: "user",
        title: "USER",
        body: "Run tests",
        isError: false,
        cost: 0,
      },
      {
        kind: "tool",
        title: "bash",
        toolName: "bash",
        args: { cmd: "pytest" },
        body: "",
        isError: false,
        cost: 0,
      },
      {
        kind: "tool_result",
        title: "RESULT",
        body: "12 passed",
        isError: false,
        cost: 0,
      },
      {
        kind: "assistant",
        title: "ASSISTANT",
        body: "All tests passed.",
        isError: false,
        cost: 0.0042,
      },
    ]);
    expect(mapped).toHaveLength(3);
    expect(mapped[0]?.role).toBe("user");
    expect(mapped[1]?.role).toBe("function_call");
    expect(mapped[1]?.functionCall?.function_name).toBe("bash");
    expect(mapped[1]?.functionCall?.result).toBe("12 passed");
    expect(mapped[1]?.functionCall?.status).toBe("completed");
    expect(mapped[2]?.role).toBe("assistant");
  });
});
