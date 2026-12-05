export type FlowColumnTone = "blue" | "purple" | "green" | "amber" | "coral";

export type FlowNodeId =
  | "local"
  | "remote"
  | "meet"
  | "vad"
  | "stt"
  | "intent"
  | "mem0"
  | "exec"
  | "tts"
  | "gw"
  | "route"
  | "runners"
  | "db"
  | "rec"
  | "outbox";

export type FlowColumnIndex = 0 | 1 | 2 | 3 | 4;
export type FlowRowIndex = 0 | 1 | 2;

export interface FlowColumnSpec {
  readonly index: FlowColumnIndex;
  readonly id: string;
  readonly title: string;
  readonly tone: FlowColumnTone;
  readonly nodeIds: readonly [FlowNodeId, FlowNodeId, FlowNodeId];
}

export interface FlowNodeSpec {
  readonly id: FlowNodeId;
  readonly title: string;
  readonly summary: string;
  readonly detail: string;
  readonly file: string;
  readonly columnIndex: FlowColumnIndex;
  readonly rowIndex: FlowRowIndex;
  readonly tone: FlowColumnTone;
}

export interface FlowWireSpec {
  readonly id: string;
  readonly source: FlowNodeId;
  readonly target: FlowNodeId;
  readonly tone: FlowColumnTone;
  readonly isReturn?: boolean;
  readonly label?: string;
}

export const COLUMNS: readonly [
  FlowColumnSpec,
  FlowColumnSpec,
  FlowColumnSpec,
  FlowColumnSpec,
  FlowColumnSpec,
] = [
  {
    index: 0,
    id: "col-ear-io",
    title: "1 EAR/IO",
    tone: "blue",
    nodeIds: ["local", "remote", "meet"],
  },
  {
    index: 1,
    id: "col-voice-in",
    title: "2 VOICE IN",
    tone: "purple",
    nodeIds: ["vad", "stt", "intent"],
  },
  {
    index: 2,
    id: "col-exec-out",
    title: "3 EXEC/OUT",
    tone: "green",
    nodeIds: ["mem0", "exec", "tts"],
  },
  {
    index: 3,
    id: "col-gateway",
    title: "4 GATEWAY",
    tone: "amber",
    nodeIds: ["gw", "route", "runners"],
  },
  {
    index: 4,
    id: "col-brain",
    title: "5 BRAIN",
    tone: "coral",
    nodeIds: ["db", "rec", "outbox"],
  },
] as const;

export const NODES: readonly FlowNodeSpec[] = [
  {
    id: "local",
    title: "Local Mac",
    summary: "AVAudioEngine mic + speaker",
    detail:
      "One engine with macOS voice processing owns the mic and the speaker, so Jarvis cancels its own voice and you can talk over it. With no local hardware the ear waits for a paired Mac.",
    file: "apps/voice/src/jarvis_voice/mac_audio.py",
    columnIndex: 0,
    rowIndex: 0,
    tone: "blue",
  },
  {
    id: "remote",
    title: "Paired Mac",
    summary: "/ws · 16 kHz PCM",
    detail:
      "A paired Mac's mic and speaker ride the same gateway; the client runs the echo canceller where the speaker is. The ear follows whichever Mac hears you, one client at a time.",
    file: "apps/voice/src/jarvis_voice/remote_audio.py",
    columnIndex: 0,
    rowIndex: 1,
    tone: "blue",
  },
  {
    id: "meet",
    title: "Meet / CLI",
    summary: "Chrome tap · /v1/ask",
    detail:
      "Meeting mode hears the call through the system audio tap and speaks back through a Chrome extension. The CLI, the dashboard and an iPhone Shortcut are ordinary authenticated HTTP calls.",
    file: "apps/voice/src/jarvis_voice/meet_voice.py",
    columnIndex: 0,
    rowIndex: 2,
    tone: "blue",
  },
  {
    id: "vad",
    title: "VAD + Turn",
    summary: "Silero VAD · Smart Turn v3",
    detail:
      "Silero finds speech in under a millisecond; Smart Turn v3 (local ONNX) decides whether a pause ends the sentence, holding mid-thought up to 1.5 s so Whisper gets it whole.",
    file: "apps/voice/src/jarvis_voice/voice_gates.py",
    columnIndex: 1,
    rowIndex: 0,
    tone: "purple",
  },
  {
    id: "stt",
    title: "Whisper + Spk",
    summary: "MLX Whisper · master check",
    detail:
      "Whisper runs locally on the Apple GPU while a sherpa-onnx speaker embedding is scored against the enrolled voiceprint; a sentence below SPEAKER_THRESHOLD is dropped before it can start a turn.",
    file: "apps/voice/src/jarvis_voice/voice_gates.py",
    columnIndex: 1,
    rowIndex: 1,
    tone: "purple",
  },
  {
    id: "intent",
    title: "Intent + Clean",
    summary: "Laya jarvis-intent · cleanup",
    detail:
      "With no wake word, Laya's fine-tuned intent model (FILTER_MODEL as its fallback) decides whether the sentence was meant for Jarvis. Mute, unmute and meeting mode settle in code, with no model call.",
    file: "apps/voice/src/jarvis_voice/executive_filter.py",
    columnIndex: 1,
    rowIndex: 2,
    tone: "purple",
  },
  {
    id: "mem0",
    title: "Mem0 + Ctx",
    summary: "Qdrant · bge-m3",
    detail:
      "Mem0 searches local Qdrant with bge-m3 embeddings (~22 ms) and injects what it found right before the newest user message, so prompt caching stays warm. Guests and room talk get no memories.",
    file: "apps/voice/src/jarvis_voice/memory.py",
    columnIndex: 2,
    rowIndex: 0,
    tone: "green",
  },
  {
    id: "exec",
    title: "Exec LLM",
    summary: "OpenRouter · thinking on",
    detail:
      "The conversation model reads the prepared context and calls one tool: send_agent_task, answer_agent or stop_agent. Its reasoning stream and each tool call are teed to this dashboard.",
    file: "apps/voice/src/jarvis_voice/llm.py",
    columnIndex: 2,
    rowIndex: 1,
    tone: "green",
  },
  {
    id: "tts",
    title: "State + TTS",
    summary: "VOICE / BEEP_ONLY · ElevenLabs",
    detail:
      "VOICE mode speaks through ElevenLabs eleven_v4_turbo. 'Shut up' switches to BEEP_ONLY: playback stops, agent topics queue, and a chime marks each one until 'you can talk'.",
    file: "apps/voice/src/jarvis_voice/state.py",
    columnIndex: 2,
    rowIndex: 2,
    tone: "green",
  },
  {
    id: "gw",
    title: "BrainServer",
    summary: "aiohttp · SSE · auth",
    detail:
      "One aiohttp app on :8643 serves the brain's run API, the board, timers, the outbox, telemetry, the paired Mac's audio and the mac app. Every route but /health needs a token.",
    file: "apps/brain/src/brain/server.py",
    columnIndex: 3,
    rowIndex: 0,
    tone: "amber",
  },
  {
    id: "route",
    title: "Router",
    summary: "one cheap tool call",
    detail:
      "BrainOrchestrator turns one request into one runner call: delegate_project, ask_ephemeral_pi, list_sessions, queue_board_task or reply_direct, with a local rule when the router is unavailable.",
    file: "apps/brain/src/brain/orchestrator.py",
    columnIndex: 3,
    rowIndex: 1,
    tone: "amber",
  },
  {
    id: "runners",
    title: "T3 / Pi",
    summary: "threads · one-shot pi",
    detail:
      "T3Runner keeps one WebSocket to t3 serve, binds a repo to a thread and relays approvals verbatim; EphemeralPiRunner answers small questions in a 0700 temp dir. Claude and OpenCode run only when named.",
    file: "apps/brain/src/brain/runners/",
    columnIndex: 3,
    rowIndex: 2,
    tone: "amber",
  },
  {
    id: "db",
    title: "state.db",
    summary: "SQLite WAL · 7 tables",
    detail:
      "Single writer: tasks, attempts, threads, skills, outbox, timers and system_state. This dashboard reads the same file on a read-only connection, so it never blocks the daemon.",
    file: "apps/brain/src/brain/db.py",
    columnIndex: 4,
    rowIndex: 0,
    tone: "coral",
  },
  {
    id: "rec",
    title: "Reconciler",
    summary: "board · pi builders",
    detail:
      "The tick loop claims ready board tasks in the mode that matches, runs a sandboxed pi builder in a worktree on its own branch, verifies, and pushes — never merging to master on its own.",
    file: "apps/brain/src/brain/reconciler.py",
    columnIndex: 4,
    rowIndex: 1,
    tone: "coral",
  },
  {
    id: "outbox",
    title: "Improver / Out",
    summary: "reflection · outbox",
    detail:
      "The offline Improver curates memory and skills from attempt traces. Queued outbox items are spoken in ASSIST mode and stay quiet in AUTONOMOUS until you ask for the brief.",
    file: "apps/brain/src/brain/memory.py",
    columnIndex: 4,
    rowIndex: 2,
    tone: "coral",
  },
] as const;

export const NODE_BY_ID: Readonly<Record<FlowNodeId, FlowNodeSpec>> = {
  local: NODES[0],
  remote: NODES[1],
  meet: NODES[2],
  vad: NODES[3],
  stt: NODES[4],
  intent: NODES[5],
  mem0: NODES[6],
  exec: NODES[7],
  tts: NODES[8],
  gw: NODES[9],
  route: NODES[10],
  runners: NODES[11],
  db: NODES[12],
  rec: NODES[13],
  outbox: NODES[14],
};

export const FLOW_WIRES: readonly FlowWireSpec[] = [
  // 1 EAR/IO -> 2 VOICE IN / 4 GATEWAY
  { id: "w-local-vad", source: "local", target: "vad", tone: "purple" },
  { id: "w-remote-vad", source: "remote", target: "vad", tone: "purple" },
  { id: "w-meet-stt", source: "meet", target: "stt", tone: "purple" },
  { id: "w-meet-gw", source: "meet", target: "gw", tone: "amber" },

  // 2 VOICE IN -> 3 EXEC/OUT
  { id: "w-vad-stt", source: "vad", target: "stt", tone: "purple" },
  { id: "w-stt-intent", source: "stt", target: "intent", tone: "purple" },
  { id: "w-intent-mem0", source: "intent", target: "mem0", tone: "green" },

  // 3 EXEC/OUT -> 4 GATEWAY
  { id: "w-mem0-exec", source: "mem0", target: "exec", tone: "green" },
  { id: "w-exec-tts", source: "exec", target: "tts", tone: "green" },
  { id: "w-exec-gw", source: "exec", target: "gw", tone: "amber" },

  // 4 GATEWAY -> 5 BRAIN
  { id: "w-gw-route", source: "gw", target: "route", tone: "amber" },
  { id: "w-route-runners", source: "route", target: "runners", tone: "amber" },
  { id: "w-route-db", source: "route", target: "db", tone: "coral" },
  { id: "w-db-rec", source: "db", target: "rec", tone: "coral" },
  { id: "w-rec-outbox", source: "rec", target: "outbox", tone: "coral" },

  // Return loops (agent output / outbox -> SSE -> retell -> TTS)
  {
    id: "w-return-runners-exec",
    source: "runners",
    target: "exec",
    tone: "amber",
    isReturn: true,
    label: "RETURN ↩",
  },
  {
    id: "w-return-outbox-tts",
    source: "outbox",
    target: "tts",
    tone: "amber",
    isReturn: true,
  },
] as const;

export function getFlowNodeSpec(id: string): FlowNodeSpec | undefined {
  return Object.hasOwn(NODE_BY_ID, id)
    ? NODE_BY_ID[id as FlowNodeId]
    : undefined;
}
