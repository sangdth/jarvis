import type { ConversationMessage } from "@pipecat-ai/client-react";
import {
  DUPLEX_TIMELINE_INITIAL_STATE,
  type DuplexTimelineState,
  reduceDuplexTimeline,
} from "@/components/pipecat/duplex-timeline-markers";
import type { FlowNodeId } from "@/lib/flow-spec";
import type {
  DashboardSnapshot,
  DiskSpeakers,
  LiveTrace,
  LogFilter,
  PendingPair,
  SessionTurn,
  Speaker,
  StageTone,
  SystemState,
  Task,
  TelemetryEnvelope,
  TraceRunSummary,
  TraceStage,
} from "@/lib/types";

export const MAX_EVENTS = 500;
export const MAX_TRACES = 50;
// shortcut: mirrors `MAX_EPHEMERAL` in `apps/voice/src/jarvis_voice/speaker.py`; both must move together. Upgrade to shared schema constant if the cap changes.
export const MAX_EPHEMERAL_SPEAKERS = 8;
export const PULSE_TTL_MS = 1500;
export const MIC_STALE_MS = 1500;
export const THINK_MAX_CHARS = 2000;

export type SseConnectionState =
  | "connecting"
  | "connected"
  | "disconnected"
  | "error";

export interface DashboardState {
  readonly snapshot: DashboardSnapshot;
  readonly hasSnapshot: boolean;
  readonly snapshotUpdatedMs: number | null;
  readonly snapshotError: string | null;

  readonly sseState: SseConnectionState;
  readonly daemonConnected: boolean;
  readonly daemonError: string | null;
  readonly daemonPid: number | null;
  readonly daemonUptime: number;
  readonly activeRun: string | null;

  readonly phase: string;
  readonly phaseTask: string | null;
  readonly phaseRole: string | null;
  readonly liveCost: number;
  readonly liveElapsed: number;

  readonly events: readonly TelemetryEnvelope[];
  readonly traces: readonly LiveTrace[];
  readonly selectedTraceIndex: number;
  readonly follow: boolean;

  readonly ear: string;
  readonly voiceMode: string;
  readonly checkMode: string;

  readonly speakerLabel: string;
  readonly speakerKnown: boolean;
  readonly speakerConfidence: number;
  readonly speakerUpdatedMs: number | null;
  readonly speakers: readonly Speaker[];
  readonly maxSpeakerSeq: number;
  readonly lastEarTs: number;

  readonly pulses: Readonly<Record<string, number>>;
  readonly nodeErrors: Readonly<Record<string, number>>;
  readonly pendingPair: PendingPair | null;
  readonly duplex: DuplexTimelineState;
}

export interface FlattenedTaskRow {
  readonly task: Task;
  readonly depth: number;
}

export interface MicLevelSnapshot {
  readonly micPeak: number;
  readonly micSource: string;
  readonly micUpdatedMs: number | null;
}

export interface MicLevelStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => MicLevelSnapshot;
  readonly getServerSnapshot: () => MicLevelSnapshot;
  readonly update: (peak: number, source: string, nowMs?: number) => void;
  readonly updateFromEnvelope: (ev: TelemetryEnvelope, nowMs?: number) => void;
  readonly reset: () => void;
}

const SERVER_MIC_SNAPSHOT: MicLevelSnapshot = {
  micPeak: 0,
  micSource: "",
  micUpdatedMs: null,
};

export function createMicLevelStore(): MicLevelStore {
  let current: MicLevelSnapshot = SERVER_MIC_SNAPSHOT;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const update = (peak: number, source: string, nowMs = Date.now()) => {
    const clamped = Number.isFinite(peak) ? Math.min(1, Math.max(0, peak)) : 0;
    current = {
      micPeak: clamped,
      micSource: source,
      micUpdatedMs: nowMs,
    };
    notify();
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => current,
    getServerSnapshot: () => SERVER_MIC_SNAPSHOT,
    update,
    updateFromEnvelope: (ev, nowMs = Date.now()) => {
      if (ev.event !== "voice.level") return;
      const rawPeak = typeof ev.peak === "number" ? ev.peak : 0;
      const source = typeof ev.source === "string" ? ev.source : "";
      update(rawPeak, source, nowMs);
    },
    reset: () => {
      current = SERVER_MIC_SNAPSHOT;
      notify();
    },
  };
}

export function liveMicPeak(
  snap: MicLevelSnapshot,
  nowMs = Date.now(),
): number | null {
  if (snap.micUpdatedMs === null) return null;
  return nowMs - snap.micUpdatedMs <= MIC_STALE_MS ? snap.micPeak : null;
}

export function micDb(peak: number | null | undefined): number | null {
  if (peak === null || peak === undefined || !Number.isFinite(peak)) {
    return null;
  }
  return peak >= 0.001 ? 20 * Math.log10(peak) : null;
}

export function micRatio(peak: number | null | undefined): number {
  const db = micDb(peak);
  if (db === null) return 0;
  return Math.min(1, Math.max(0, (db + 55) / 52));
}

export function createEmptySnapshot(): DashboardSnapshot {
  return {
    state: {
      mode: "ASSIST",
      daily_budget_usd: 0,
      spent_today_usd: 0,
      spend_date: "",
      last_good_sha: null,
      upgrade_runs: 0,
      upgrade_failures: 0,
    },
    status: null,
    tasks: [],
    attempts: [],
    skills: [],
    outbox: [],
    timers: [],
    traces: [],
    speakers: {
      owner_name: null,
      owner_voiceprint: false,
      guests: [],
    },
    counts: {
      tasks: 0,
      attempts: 0,
      skills_active: 0,
      skills_total: 0,
      outbox_queued: 0,
      approvals_queued: 0,
    },
    db_health: {
      db_bytes: 0,
      wal_bytes: 0,
      shm_bytes: 0,
      page_count: 0,
      freelist_count: 0,
      page_size: 4096,
    },
    paths: {
      db_path: "",
      sessions_dir: "",
      skills_dir: "",
      traces_dir: "",
      logs_dir: "",
      owner_voiceprint_path: "",
      speakers_path: "",
    },
    daemon_connected: false,
    daemon_error: null,
  };
}

export function createInitialDashboardState(): DashboardState {
  return {
    snapshot: createEmptySnapshot(),
    hasSnapshot: false,
    snapshotUpdatedMs: null,
    snapshotError: null,
    sseState: "connecting",
    daemonConnected: false,
    daemonError: null,
    daemonPid: null,
    daemonUptime: 0,
    activeRun: null,
    phase: "starting",
    phaseTask: null,
    phaseRole: null,
    liveCost: 0,
    liveElapsed: 0,
    events: [],
    traces: [],
    selectedTraceIndex: 0,
    follow: true,
    ear: "—",
    voiceMode: "—",
    checkMode: "—",
    speakerLabel: "—",
    speakerKnown: false,
    speakerConfidence: 0,
    speakerUpdatedMs: null,
    speakers: [],
    maxSpeakerSeq: 0,
    lastEarTs: 0,
    pulses: {},
    nodeErrors: {},
    pendingPair: null,
    duplex: DUPLEX_TIMELINE_INITIAL_STATE,
  };
}

// ------------------------------------------------------------------ formatters & helpers

export function formatPairCode(code: string): string {
  if (code.length === 6 && /^[\x20-\x7E]{6}$/.test(code)) {
    return `${code.slice(0, 3)} ${code.slice(3)}`;
  }
  return code;
}

export function pairSecondsLeft(
  pair: PendingPair | null,
  nowMs = Date.now(),
): number | null {
  if (!pair) return null;
  const left = Math.round(pair.expires_at - nowMs / 1000);
  return left > 0 ? left : null;
}

export function budgetRatio(
  state: Pick<SystemState, "daily_budget_usd" | "spent_today_usd">,
): number {
  if (state.daily_budget_usd <= 0) return 0;
  return Math.min(
    1,
    Math.max(0, state.spent_today_usd / state.daily_budget_usd),
  );
}

export function budgetRemaining(
  state: Pick<SystemState, "daily_budget_usd" | "spent_today_usd">,
): number {
  return Math.max(0, state.daily_budget_usd - state.spent_today_usd);
}

export function bytesHuman(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = safe;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0
    ? `${Math.round(safe)} B`
    : `${value.toFixed(1)} ${units[unit]}`;
}

export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  const whole = Math.floor(seconds);
  if (whole < 60) return `${whole}s`;
  if (whole < 3600) return `${Math.floor(whole / 60)}m ${whole % 60}s`;
  const hours = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  if (hours < 24) return `${hours}h ${mins}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

export function taskGlyph(status: string): string {
  switch (status) {
    case "in_progress":
      return "▶";
    case "ready":
      return "●";
    case "done":
      return "✓";
    case "blocked":
      return "✗";
    default:
      return "○";
  }
}

export function flattenTaskTree(tasks: readonly Task[]): FlattenedTaskRow[] {
  const knownIds = new Set(tasks.map((t) => t.id));
  const children = new Map<string, number[]>();
  const roots: number[] = [];

  tasks.forEach((task, idx) => {
    if (task.parent_id !== null && knownIds.has(task.parent_id)) {
      const existing = children.get(task.parent_id);
      if (existing) {
        existing.push(idx);
      } else {
        children.set(task.parent_id, [idx]);
      }
    } else {
      roots.push(idx);
    }
  });

  const out: FlattenedTaskRow[] = [];
  const visited = new Set<number>();

  const walk = (idx: number, depth: number) => {
    if (depth > 12 || out.length > 2000 || visited.has(idx)) return;
    const task = tasks[idx];
    if (!task) return;
    visited.add(idx);
    out.push({ task, depth });
    const kids = children.get(task.id);
    if (kids) {
      for (const kid of kids) {
        walk(kid, depth + 1);
      }
    }
  };

  for (const root of roots) {
    walk(root, 0);
  }
  return out;
}

// ------------------------------------------------------------------ speaker helpers

export function isSpeakerIdentified(speaker: Speaker): boolean {
  return speaker.is_owner || speaker.enrolled || speaker.known;
}

export function isSpeakerEphemeral(speaker: Speaker): boolean {
  return !speaker.is_owner && !speaker.enrolled && speaker.id !== "room";
}

export function speakerDisplayName(speaker: Speaker): string {
  if (speaker.label.length > 0) return speaker.label;
  if (speaker.is_owner) return "Owner";
  if (speaker.id === "room") return "Room";
  return speaker.id;
}

export function speakerStatusLabel(
  speaker: Speaker,
  learningOwner: boolean,
): string {
  if (speaker.is_owner) {
    return learningOwner ? "learning" : "owner";
  }
  if (speaker.id === "room") {
    return "room";
  }
  if (speaker.enrolled) {
    return speaker.vouched ? "vouched" : "enrolled";
  }
  if (speaker.known) {
    return "known";
  }
  if (speaker.confidence !== null && speaker.confidence >= 0.5) {
    return `${Math.round(speaker.confidence * 100)}%?`;
  }
  return "guest";
}

export function speakerProfileLabel(
  speaker: Speaker,
  checkMode = "master check",
): string {
  if (speaker.is_owner) {
    if (checkMode === "any voice") return "check off";
    return speaker.enrolled ? "voiceprint" : "unclaimed";
  }
  if (speaker.enrolled && speaker.clips > 0) {
    return `${speaker.clips}c·${speaker.speech_secs.toFixed(1)}s`;
  }
  return speaker.id;
}

export function formatSpeakerConf(
  speaker: Speaker,
  learningOwner: boolean,
): string {
  if (speaker.is_owner) {
    return learningOwner ? "—" : "100%";
  }
  if (speaker.enrolled) {
    return "100%";
  }
  if (speaker.confidence !== null && speaker.confidence > 0) {
    return `${Math.round(speaker.confidence * 100)}%`;
  }
  return "—";
}

export function formatSpeakerSim(speaker: Speaker): string {
  if (!speaker.is_owner && (speaker.enrolled || speaker.known)) {
    return "—";
  }
  return speaker.last_sim !== null ? speaker.last_sim.toFixed(2) : "—";
}

export function formatSpeakerLast(
  speaker: Speaker,
  nowUnixSec = Date.now() / 1000,
): string {
  if (speaker.last_ts === null) {
    return speaker.enrolled || speaker.is_owner ? "saved" : "—";
  }
  if (speaker.last_ts < 1_000_000_000) {
    return "live";
  }
  const age = Math.floor(Math.max(0, nowUnixSec - speaker.last_ts));
  if (age < 5) return "now";
  if (age < 60) return `${age}s ago`;
  if (age < 3600) return `${Math.floor(age / 60)}m ago`;
  if (age < 86_400) return `${Math.floor(age / 3600)}h ago`;
  return `${Math.floor(age / 86_400)}d ago`;
}

function clearSpeakerSim(speaker: Speaker): Speaker {
  if (
    speaker.last_sim === null &&
    speaker.min_sim === null &&
    speaker.max_sim === null
  ) {
    return speaker;
  }
  return {
    ...speaker,
    last_sim: null,
    min_sim: null,
    max_sim: null,
  };
}

function recordSpeakerSim(speaker: Speaker, sim: number): Speaker {
  return {
    ...speaker,
    last_sim: sim,
    min_sim: speaker.min_sim === null ? sim : Math.min(speaker.min_sim, sim),
    max_sim: speaker.max_sim === null ? sim : Math.max(speaker.max_sim, sim),
  };
}

function normalizeProfileId(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "u" || trimmed === "owner") {
    return "owner";
  }
  if (trimmed === "room") {
    return "room";
  }
  return trimmed;
}

function isGenericRole(role: string): boolean {
  return (
    role === "" ||
    role === "owner" ||
    role === "u" ||
    role === "guest" ||
    role === "room" ||
    role.startsWith("voice_")
  );
}

function isGenericSpeakerLabel(label: string): boolean {
  const trimmed = label.trim();
  if (trimmed === "") return true;
  const low = trimmed.toLowerCase();
  if (low === "owner" || low === "room" || low === "guest") return true;
  return /^Speaker \d+$/.test(trimmed);
}

function speakerNumberFromId(id: string): number | null {
  if (!id.startsWith("voice_")) return null;
  const rest = id.slice("voice_".length);
  if (!/^\d+$/.test(rest)) return null;
  const parsed = Number.parseInt(rest, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function createDefaultSpeaker(id: string): Speaker {
  const isOwner = id === "owner";
  const voiceNum = speakerNumberFromId(id);
  const label = isOwner
    ? "Owner"
    : id === "room"
      ? "Room"
      : voiceNum !== null
        ? `Speaker ${voiceNum}`
        : id;
  return {
    id,
    label,
    is_owner: isOwner,
    enrolled: false,
    vouched: false,
    known: isOwner,
    confidence: null,
    heard: 0,
    turns: 0,
    dropped: 0,
    last_sim: null,
    min_sim: null,
    max_sim: null,
    clips: 0,
    speech_secs: 0,
    last_ts: null,
  };
}

function foldSpeakerInto(target: Speaker, src: Speaker): Speaker {
  const minSim =
    src.min_sim !== null
      ? target.min_sim === null
        ? src.min_sim
        : Math.min(target.min_sim, src.min_sim)
      : target.min_sim;
  const maxSim =
    src.max_sim !== null
      ? target.max_sim === null
        ? src.max_sim
        : Math.max(target.max_sim, src.max_sim)
      : target.max_sim;
  const srcNewer =
    (src.last_ts ?? Number.NEGATIVE_INFINITY) >
    (target.last_ts ?? Number.NEGATIVE_INFINITY);
  const lastSim =
    src.last_sim !== null && (target.last_sim === null || srcNewer)
      ? src.last_sim
      : target.last_sim;
  const lastTs =
    target.last_ts !== null && src.last_ts !== null
      ? Math.max(target.last_ts, src.last_ts)
      : (target.last_ts ?? src.last_ts);

  return {
    ...target,
    heard: target.heard + src.heard,
    turns: target.turns + src.turns,
    dropped: target.dropped + src.dropped,
    min_sim: minSim,
    max_sim: maxSim,
    last_sim: lastSim,
    last_ts: lastTs,
  };
}

function compareSpeakers(a: Speaker, b: Speaker): number {
  const rank = (s: Speaker): number => {
    if (s.is_owner) return 0;
    if (s.enrolled) return 1;
    if (s.id === "room") return 3;
    return 2;
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;

  const na = speakerNumberFromId(a.id);
  const nb = speakerNumberFromId(b.id);
  if (na !== null && nb !== null && !a.enrolled && !b.enrolled) {
    return na - nb;
  }
  const nameCmp = speakerDisplayName(a)
    .toLowerCase()
    .localeCompare(speakerDisplayName(b).toLowerCase());
  if (nameCmp !== 0) return nameCmp;
  return a.id.localeCompare(b.id);
}

export function normalizeSpeakers(speakers: readonly Speaker[]): Speaker[] {
  const next = [...speakers];
  while (next.filter(isSpeakerEphemeral).length > MAX_EPHEMERAL_SPEAKERS) {
    let oldestIdx = -1;
    let oldestSpeaker: Speaker | null = null;
    next.forEach((candidate, idx) => {
      if (!isSpeakerEphemeral(candidate)) return;
      if (!oldestSpeaker) {
        oldestIdx = idx;
        oldestSpeaker = candidate;
        return;
      }
      const tsA = candidate.last_ts ?? 0;
      const tsB = oldestSpeaker.last_ts ?? 0;
      if (tsA < tsB || (tsA === tsB && candidate.id < oldestSpeaker.id)) {
        oldestIdx = idx;
        oldestSpeaker = candidate;
      }
    });
    if (oldestIdx >= 0) {
      next.splice(oldestIdx, 1);
    } else {
      break;
    }
  }
  next.sort(compareSpeakers);
  return next;
}

function findSpeakerIndexByLabel(
  speakers: readonly Speaker[],
  label: string,
): number {
  if (isGenericSpeakerLabel(label)) return -1;
  const low = label.toLowerCase();
  return speakers.findIndex(
    (s) => !s.is_owner && s.label.toLowerCase() === low,
  );
}

function mergeSpeakerListById(
  speakers: readonly Speaker[],
  fromId: string,
  intoId: string,
): Speaker[] {
  if (!fromId || fromId === intoId) return [...speakers];
  const fromIdx = speakers.findIndex((s) => s.id === fromId);
  if (fromIdx < 0) return [...speakers];
  const src = speakers[fromIdx];
  if (!src) return [...speakers];
  const remaining = speakers.filter((_, idx) => idx !== fromIdx);
  const targetIdx = remaining.findIndex((s) => s.id === intoId);
  if (targetIdx >= 0) {
    const existing = remaining[targetIdx];
    if (!existing) return remaining;
    return remaining.map((row, idx) =>
      idx === targetIdx ? foldSpeakerInto(existing, src) : row,
    );
  }
  return [...remaining, foldSpeakerInto(createDefaultSpeaker(intoId), src)];
}

export function syncDiskSpeakers(
  speakers: readonly Speaker[],
  disk: DiskSpeakers,
  checkMode: string,
  currentSpeakerLabel: string,
): { readonly speakers: Speaker[]; readonly speakerLabel: string } {
  let list = [...speakers];
  let nextSpeakerLabel = currentSpeakerLabel;

  const ownerIdxExisting = list.findIndex((s) => s.id === "owner");
  if (
    disk.owner_voiceprint ||
    disk.owner_name !== null ||
    ownerIdxExisting >= 0
  ) {
    const checkEnrolled = checkMode === "master check";
    const prevOwner = ownerIdxExisting >= 0 ? list[ownerIdxExisting] : null;
    const prevLabel = prevOwner?.label ?? "";
    const baseOwner = prevOwner ?? createDefaultSpeaker("owner");
    const updatedOwner: Speaker = {
      ...baseOwner,
      is_owner: true,
      known: true,
      enrolled: disk.owner_voiceprint || checkEnrolled,
      label: disk.owner_name ?? baseOwner.label,
    };
    if (ownerIdxExisting >= 0) {
      list = list.map((row, idx) =>
        idx === ownerIdxExisting ? updatedOwner : row,
      );
    } else {
      list = [...list, updatedOwner];
    }
    if (disk.owner_name !== null) {
      if (
        nextSpeakerLabel === "Owner" ||
        (prevLabel.length > 0 &&
          nextSpeakerLabel.toLowerCase() === prevLabel.toLowerCase())
      ) {
        nextSpeakerLabel = disk.owner_name;
      }
    }
  }

  const diskIds = new Set<string>();
  for (const guest of disk.guests) {
    diskIds.add(guest.id);
    const hasGuestId = list.some((s) => s.id === guest.id);
    if (!hasGuestId) {
      const byNameIdx = findSpeakerIndexByLabel(list, guest.name);
      if (byNameIdx >= 0) {
        list = list.map((row, idx) =>
          idx === byNameIdx ? { ...row, id: guest.id } : row,
        );
      }
    } else {
      const dupIdx = list.findIndex(
        (s) =>
          !s.is_owner &&
          s.id !== guest.id &&
          s.label.toLowerCase() === guest.name.toLowerCase(),
      );
      if (dupIdx >= 0) {
        const dup = list[dupIdx];
        if (dup) {
          list = mergeSpeakerListById(list, dup.id, guest.id);
        }
      }
    }

    const rowIdx = list.findIndex((s) => s.id === guest.id);
    const baseRow =
      (rowIdx >= 0 ? list[rowIdx] : undefined) ??
      createDefaultSpeaker(guest.id);
    const prevGuestLabel = baseRow.label;
    const updatedGuest = clearSpeakerSim({
      ...baseRow,
      label: guest.name,
      enrolled: true,
      known: true,
      vouched: guest.vouched,
      clips: guest.clips,
      speech_secs: guest.speech_secs,
    });
    if (rowIdx >= 0) {
      list = list.map((row, idx) => (idx === rowIdx ? updatedGuest : row));
    } else {
      list = [...list, updatedGuest];
    }
    if (
      prevGuestLabel.length > 0 &&
      nextSpeakerLabel.toLowerCase() === prevGuestLabel.toLowerCase()
    ) {
      nextSpeakerLabel = guest.name;
    }
  }

  const retained: Speaker[] = [];
  for (const row of list) {
    if (!row.is_owner && row.enrolled && !diskIds.has(row.id)) {
      const demoted: Speaker = {
        ...row,
        enrolled: false,
        vouched: false,
        clips: 0,
        speech_secs: 0,
      };
      if (demoted.heard > 0 || demoted.turns > 0 || demoted.dropped > 0) {
        retained.push(demoted);
      }
    } else {
      retained.push(row);
    }
  }

  return {
    speakers: normalizeSpeakers(retained),
    speakerLabel: nextSpeakerLabel,
  };
}

// ------------------------------------------------------------------ trace helpers

export function traceHeadline(trace: LiveTrace): string {
  const stt = trace.stages.find((s) => s.kind === "STT") ?? trace.stages[0];
  return stt && stt.text.length > 0 ? stt.text : "(no text)";
}

export function traceSpoken(trace: LiveTrace): TraceStage | undefined {
  for (let i = trace.stages.length - 1; i >= 0; i -= 1) {
    const stage = trace.stages[i];
    if (stage && stage.kind === "TTS" && stage.text !== "(beep)") {
      return stage;
    }
  }
  return undefined;
}

export function traceStage(
  trace: LiveTrace,
  kind: string,
): TraceStage | undefined {
  return trace.stages.find((s) => s.kind === kind);
}

export function tracePreparedText(trace: LiveTrace): string {
  const clean = traceStage(trace, "CLEAN") ?? traceStage(trace, "STT");
  return clean?.text ?? "";
}

export function synthesizeColdTraces(
  summaries: readonly TraceRunSummary[],
): LiveTrace[] {
  if (summaries.length === 0) return [];
  // SQLite returns newest-first (`ORDER BY created_at DESC`); flip to chronological append order when descending.
  const first = summaries[0];
  const last = summaries[summaries.length - 1];
  const ordered =
    first && last && summaries.length >= 2 && first.created_at > last.created_at
      ? [...summaries].reverse()
      : [...summaries];

  const sliced =
    ordered.length > MAX_TRACES
      ? ordered.slice(ordered.length - MAX_TRACES)
      : ordered;

  return sliced.map((row, idx) => {
    const ts = idx;
    const stages: TraceStage[] = [
      {
        kind: "STT",
        tone: "info",
        ts,
        text: row.user_input,
        detail: row.created_at,
      },
    ];
    if (row.surface.length > 0 || row.runner.length > 0) {
      const routeText =
        row.surface.length > 0 && row.runner.length > 0
          ? `${row.surface} · ${row.runner}`
          : row.surface || row.runner;
      stages.push({
        kind: "ROUTE",
        tone: "think",
        ts: ts + 0.1,
        text: routeText,
        detail: row.repo,
      });
    }
    const ok = row.outcome === "ok" && !row.friction_kind;
    const detail = row.friction_kind
      ? `${row.outcome}/${row.friction_kind}`
      : row.outcome;
    stages.push({
      kind: "RETURN",
      tone: ok ? "ok" : "bad",
      ts: ts + 0.2,
      text: row.output_summary,
      detail,
    });

    return {
      id: row.turn_id || row.trace_id,
      started: ts,
      stages,
      done: true,
    };
  });
}

// ------------------------------------------------------------------ filter & topology status helpers

export function matchesStageFilter(
  filter: LogFilter,
  stage: TraceStage,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "voice":
      return stage.kind !== "ROUTE";
    case "brain":
      return (
        stage.kind === "DISPATCH" ||
        stage.kind === "ROUTE" ||
        stage.kind === "RETURN"
      );
    case "errors":
      return stage.tone === "bad";
  }
}

export function matchesLogFilter(
  filter: LogFilter,
  ev: TelemetryEnvelope,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "voice":
      return ev.event.startsWith("voice.");
    case "brain":
      return (
        ev.event.startsWith("brain.") ||
        ev.event.startsWith("run.") ||
        ev.event.startsWith("reconciler.") ||
        ev.event === "http.inbound" ||
        ev.event === "board.rpc" ||
        ev.event === "attempt.finished"
      );
    case "errors":
      return (
        ev.event.includes("failed") ||
        ev.passed === false ||
        (typeof ev.error === "string" && ev.error.length > 0)
      );
  }
}

export function isReconcilerRunning(phase: string): boolean {
  return (
    phase === "claimed" ||
    phase === "prepare" ||
    phase === "pi_running" ||
    phase === "verifying" ||
    phase === "pushing" ||
    phase === "auto_research" ||
    phase === "skill_improver"
  );
}

export function shortPhase(phase: string): string {
  switch (phase) {
    case "assist_idle":
      return "assist";
    case "budget_paused":
      return "budget";
    case "pi_running":
      return "pi running";
    case "pi_finished":
      return "done";
    case "skill_improver":
      return "reflect";
    case "auto_research":
      return "research";
    default:
      return phase.slice(0, 14);
  }
}

export function isNodePulsing(
  pulses: Readonly<Record<string, number>>,
  nodeId: FlowNodeId,
  nowMs: number,
): boolean {
  const at = pulses[nodeId];
  return typeof at === "number" && nowMs - at >= 0 && nowMs - at < PULSE_TTL_MS;
}

export function nodeHasError(
  state: DashboardState,
  nodeId: FlowNodeId,
  nowMs: number,
): boolean {
  const at = state.nodeErrors[nodeId];
  return typeof at === "number" && nowMs - at >= 0 && nowMs - at < 3500;
}

export function nodeActive(
  state: DashboardState,
  nodeId: FlowNodeId,
  nowMs: number,
): boolean {
  const pulsed = isNodePulsing(state.pulses, nodeId, nowMs);
  switch (nodeId) {
    case "db":
      return state.hasSnapshot || pulsed;
    case "gw":
      return state.daemonConnected || pulsed;
    case "rec":
      return isReconcilerRunning(state.phase) || pulsed;
    case "runners":
      return (
        state.activeRun !== null ||
        state.phase === "pi_running" ||
        state.phase === "verifying" ||
        state.phase === "pushing" ||
        pulsed
      );
    case "local":
      return state.ear.startsWith("local") || pulsed;
    case "remote":
      return state.ear.includes("paired") || pulsed;
    case "meet":
      return Boolean(state.snapshot.status?.voice?.meeting) || pulsed;
    case "outbox":
      return (
        state.phase === "skill_improver" ||
        state.snapshot.counts.approvals_queued > 0 ||
        pulsed
      );
    default:
      return pulsed;
  }
}

export function nodeLiveSubtitle(
  state: DashboardState,
  nodeId: FlowNodeId,
): string {
  const newest = state.traces[state.traces.length - 1];
  switch (nodeId) {
    case "local":
    case "remote":
      return state.ear === "—" ? "waiting" : state.ear;
    case "meet":
      return state.snapshot.status?.voice?.meeting
        ? "meeting on"
        : "tap · /v1/ask";
    case "vad":
      return "Silero · Smart Turn";
    case "stt": {
      const stt = newest ? traceStage(newest, "STT") : undefined;
      return stt?.detail || "Whisper + voiceprint";
    }
    case "intent": {
      const intent = newest ? traceStage(newest, "INTENT") : undefined;
      return intent ? `${intent.text} · ${intent.detail}` : "Laya + cleanup";
    }
    case "mem0": {
      const mem = newest ? traceStage(newest, "MEM") : undefined;
      return mem?.detail || "Qdrant · bge-m3";
    }
    case "exec": {
      const prep = newest ? traceStage(newest, "PREP") : undefined;
      return prep?.detail || "thinking on";
    }
    case "tts":
      return state.voiceMode === "—" ? "ElevenLabs" : state.voiceMode;
    case "gw":
      return state.daemonConnected ? ":8643 · live" : ":8643 · offline";
    case "route": {
      const route = newest ? traceStage(newest, "ROUTE") : undefined;
      return route ? `${route.text} ${route.detail}`.trim() : "one tool call";
    }
    case "runners": {
      const disp = newest ? traceStage(newest, "DISPATCH") : undefined;
      return (
        disp?.detail ||
        (state.activeRun ? `run ${state.activeRun}` : "threads · pi")
      );
    }
    case "db":
      return `${state.snapshot.counts.tasks} tasks · ${state.snapshot.counts.attempts} attempts`;
    case "rec":
      return shortPhase(state.phase);
    case "outbox":
      return `${state.snapshot.counts.outbox_queued} queued`;
  }
}

export function telemetryPrimaryText(ev: TelemetryEnvelope): string {
  const keys = [
    "text",
    "user_tail",
    "intent",
    "choice",
    "summary",
    "output_preview",
    "input_preview",
    "detail",
    "error",
    "phase",
    "status",
  ] as const;

  for (const key of keys) {
    const val = ev[key];
    if (typeof val === "string" && val.length > 0) {
      const tool = typeof ev.tool === "string" ? ev.tool : "";
      return tool.length > 0 ? `${tool} · ${val}` : val;
    }
  }
  return "";
}

export function telemetryShortKind(event: string): {
  readonly label: string;
  readonly tone: StageTone;
} {
  switch (event) {
    case "voice.stt":
      return { label: "STT", tone: "info" };
    case "voice.speaker":
      return { label: "SPK", tone: "think" };
    case "voice.intent":
      return { label: "INTENT", tone: "ok" };
    case "voice.fastcmd":
      return { label: "FAST", tone: "return" };
    case "voice.cleanup":
      return { label: "CLEAN", tone: "info" };
    case "voice.memory":
      return { label: "MEM", tone: "think" };
    case "voice.request":
      return { label: "PREP", tone: "info" };
    case "voice.thinking":
      return { label: "THINK", tone: "think" };
    case "voice.tool":
      return { label: "TOOL", tone: "ok" };
    case "voice.latency":
      return { label: "LAT", tone: "info" };
    case "voice.dispatch":
      return { label: "SEND", tone: "ok" };
    case "voice.return":
      return { label: "RET", tone: "return" };
    case "voice.retell":
      return { label: "RETELL", tone: "return" };
    case "voice.tts":
      return { label: "TTS", tone: "ok" };
    case "voice.mode":
      return { label: "MODE", tone: "return" };
    case "voice.ear":
      return { label: "EAR", tone: "info" };
    case "brain.route":
      return { label: "ROUTE", tone: "ok" };
    case "http.inbound":
      return { label: "HTTP", tone: "return" };
    case "http.completed":
      return { label: "DONE", tone: "info" };
    case "run.status":
      return { label: "RUN", tone: "info" };
    case "approval.request":
      return { label: "ASK", tone: "return" };
    case "approval.responded":
      return { label: "ANSWER", tone: "ok" };
    case "reconciler.phase":
      return { label: "PHASE", tone: "think" };
    case "pi.progress":
      return { label: "PI", tone: "info" };
    case "attempt.finished":
      return { label: "ATTEMPT", tone: "info" };
    case "board.rpc":
      return { label: "BOARD", tone: "think" };
    case "pair.requested":
      return { label: "PAIR", tone: "return" };
    case "pair.resolved":
      return { label: "PAIRED", tone: "ok" };
    default:
      return {
        label: event.slice(0, 8).toUpperCase(),
        tone: event.includes("failed") ? "bad" : "info",
      };
  }
}

export interface DiffLine {
  readonly kind: "equal" | "add" | "remove";
  readonly text: string;
}

/** Compact Myers/LCS line diff for skill revisions (capped to keep modal snappy). */
export function computeLineDiff(
  previousText: string,
  currentText: string,
): DiffLine[] {
  const a = previousText.replace(/\r\n/g, "\n").split("\n").slice(0, 220);
  const b = currentText.replace(/\r\n/g, "\n").split("\n").slice(0, 220);
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );

  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) continue;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const lineA = a[i] ?? "";
    const lineB = b[j] ?? "";
    if (lineA === lineB) {
      out.push({ kind: "equal", text: lineA });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      out.push({ kind: "remove", text: lineA });
      i += 1;
    } else {
      out.push({ kind: "add", text: lineB });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: "remove", text: a[i] ?? "" });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: "add", text: b[j] ?? "" });
    j += 1;
  }
  return out;
}

const SESSION_EPOCH_MS = 1_765_000_000_000;

export function mapSessionTurnsToMessages(
  turns: readonly SessionTurn[],
): ConversationMessage[] {
  const messages: ConversationMessage[] = [];
  let idx = 0;

  while (idx < turns.length) {
    const turn = turns[idx];
    if (!turn) {
      idx += 1;
      continue;
    }
    const createdAt = new Date(SESSION_EPOCH_MS + idx * 1000).toISOString();

    if (turn.kind === "tool") {
      const nextTurn = turns[idx + 1];
      const pairedResult =
        nextTurn && nextTurn.kind === "tool_result" ? nextTurn : undefined;
      const argsObj: Record<string, unknown> | undefined = turn.args
        ? { ...turn.args }
        : turn.body.trim().length > 0
          ? { detail: turn.body }
          : undefined;

      messages.push({
        role: "function_call",
        final: true,
        createdAt,
        parts: [],
        functionCall: {
          function_name: turn.toolName || turn.title || "tool",
          args: argsObj,
          result: pairedResult ? pairedResult.body : undefined,
          cancelled: pairedResult ? pairedResult.isError : turn.isError,
          status: pairedResult ? "completed" : "in_progress",
        },
      });
      idx += pairedResult ? 2 : 1;
      continue;
    }

    if (turn.kind === "tool_result") {
      messages.push({
        role: "function_call",
        final: true,
        createdAt,
        parts: [],
        functionCall: {
          function_name: turn.toolName || turn.title || "tool_result",
          result: turn.body,
          cancelled: turn.isError,
          status: "completed",
        },
      });
      idx += 1;
      continue;
    }

    const role: ConversationMessage["role"] =
      turn.kind === "user"
        ? "user"
        : turn.kind === "assistant"
          ? "assistant"
          : "system";

    const costSuffix = turn.cost > 0 ? `\n\n[$${turn.cost.toFixed(4)}]` : "";
    const textBody =
      turn.title && turn.title.toLowerCase() !== role && turn.kind === "meta"
        ? `[${turn.title}] ${turn.body}${costSuffix}`
        : `${turn.body}${costSuffix}`;

    messages.push({
      role,
      final: true,
      createdAt,
      parts: [
        {
          text: textBody || "(empty)",
          final: true,
          createdAt,
          displayMode: "block",
        },
      ],
    });
    idx += 1;
  }

  return messages;
}

// ------------------------------------------------------------------ pure reducers

function strField(ev: TelemetryEnvelope, key: string): string {
  const val = ev[key];
  return typeof val === "string" ? val : "";
}

function optStrField(ev: TelemetryEnvelope, key: string): string | null {
  const val = ev[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

function numField(
  ev: TelemetryEnvelope,
  key: string,
  fallback: number,
): number {
  const val = ev[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

function optNumField(ev: TelemetryEnvelope, key: string): number | null {
  const val = ev[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function boolField(
  ev: TelemetryEnvelope,
  key: string,
  fallback: boolean,
): boolean {
  const val = ev[key];
  return typeof val === "boolean" ? val : fallback;
}

function optBoolField(ev: TelemetryEnvelope, key: string): boolean | null {
  const val = ev[key];
  return typeof val === "boolean" ? val : null;
}

function withPulses(
  pulses: Readonly<Record<string, number>>,
  nodes: readonly FlowNodeId[],
  nowMs: number,
): Readonly<Record<string, number>> {
  const next: Record<string, number> = { ...pulses };
  for (const node of nodes) {
    next[node] = nowMs;
  }
  return next;
}

function upsertTraceStage(
  traces: readonly LiveTrace[],
  selectedIndex: number,
  follow: boolean,
  turnId: string,
  ts: number,
  updater: (trace: LiveTrace) => LiveTrace,
): { readonly traces: LiveTrace[]; readonly selectedTraceIndex: number } {
  if (!turnId) {
    return { traces: [...traces], selectedTraceIndex: selectedIndex };
  }
  let targetIdx = -1;
  for (let i = traces.length - 1; i >= 0; i -= 1) {
    if (traces[i]?.id === turnId) {
      targetIdx = i;
      break;
    }
  }

  let nextTraces: LiveTrace[];
  let nextSelected = selectedIndex;

  if (targetIdx >= 0) {
    nextTraces = traces.map((t, idx) => (idx === targetIdx ? updater(t) : t));
  } else {
    const created = updater({
      id: turnId,
      started: ts,
      stages: [],
      done: false,
    });
    const appended = [...traces, created];
    if (appended.length > MAX_TRACES) {
      const overflow = appended.length - MAX_TRACES;
      nextTraces = appended.slice(overflow);
      nextSelected = Math.max(0, selectedIndex - overflow);
    } else {
      nextTraces = appended;
    }
  }

  if (follow && nextTraces.length > 0) {
    nextSelected = nextTraces.length - 1;
  } else if (nextTraces.length === 0) {
    nextSelected = 0;
  } else {
    nextSelected = Math.min(nextSelected, nextTraces.length - 1);
  }

  return { traces: nextTraces, selectedTraceIndex: nextSelected };
}

function appendStage(
  state: DashboardState,
  turnId: string,
  stage: TraceStage,
  markDone = false,
): Pick<DashboardState, "traces" | "selectedTraceIndex"> {
  return upsertTraceStage(
    state.traces,
    state.selectedTraceIndex,
    state.follow,
    turnId,
    stage.ts,
    (trace) => ({
      ...trace,
      stages: [...trace.stages, stage],
      done: markDone ? true : trace.done,
    }),
  );
}

function recordSttSpeaker(
  state: DashboardState,
  ev: TelemetryEnvelope,
): Pick<DashboardState, "speakers" | "maxSpeakerSeq"> {
  if (ev.seq > 0) {
    if (ev.seq <= state.maxSpeakerSeq) {
      return {
        speakers: state.speakers,
        maxSpeakerSeq: state.maxSpeakerSeq,
      };
    }
  }
  const nextMaxSeq = ev.seq > 0 ? ev.seq : state.maxSpeakerSeq;

  const rawProfile = strField(ev, "profile_id");
  const role = strField(ev, "role");
  let id: string;
  if (rawProfile.length > 0) {
    id = normalizeProfileId(rawProfile);
  } else if (role === "" || role === "owner" || role === "u") {
    id = "owner";
  } else if (role === "room" || role === "guest") {
    id = "room";
  } else if (role.startsWith("voice_")) {
    id = role;
  } else {
    const byLabelIdx = findSpeakerIndexByLabel(state.speakers, role);
    const matched = byLabelIdx >= 0 ? state.speakers[byLabelIdx] : undefined;
    id = matched ? matched.id : role;
  }

  const passed = boolField(ev, "passed", true);
  const score = optNumField(ev, "score");
  const ts = ev.ts;

  const existingIdx = state.speakers.findIndex((s) => s.id === id);
  const base =
    (existingIdx >= 0 ? state.speakers[existingIdx] : undefined) ??
    createDefaultSpeaker(id);

  let updated: Speaker = {
    ...base,
    heard: passed ? base.heard + 1 : base.heard,
    dropped: passed ? base.dropped : base.dropped + 1,
    last_ts:
      ts > 0
        ? base.last_ts === null
          ? ts
          : Math.max(base.last_ts, ts)
        : base.last_ts,
  };

  if (!updated.is_owner && !isGenericRole(role)) {
    updated = {
      ...updated,
      label: role,
      known: true,
    };
  }

  if (updated.is_owner || !isSpeakerIdentified(updated)) {
    if (score !== null) {
      updated = recordSpeakerSim(updated, score);
    }
  } else {
    updated = clearSpeakerSim(updated);
  }

  const replaced =
    existingIdx >= 0
      ? state.speakers.map((s, idx) => (idx === existingIdx ? updated : s))
      : [...state.speakers, updated];

  return {
    speakers: normalizeSpeakers(replaced),
    maxSpeakerSeq: nextMaxSeq,
  };
}

function recordVoiceSpeaker(
  state: DashboardState,
  ev: TelemetryEnvelope,
): Pick<DashboardState, "speakers" | "maxSpeakerSeq"> {
  if (ev.seq > 0) {
    if (ev.seq <= state.maxSpeakerSeq) {
      return {
        speakers: state.speakers,
        maxSpeakerSeq: state.maxSpeakerSeq,
      };
    }
  }
  const nextMaxSeq = ev.seq > 0 ? ev.seq : state.maxSpeakerSeq;

  const label = strField(ev, "label");
  const rawProfile = strField(ev, "profile_id");
  const rawVoice = strField(ev, "voice_id");
  const known = boolField(ev, "known", false);
  const renamed = boolField(ev, "renamed", false);
  const enrolled = optBoolField(ev, "enrolled");
  const confidence = optNumField(ev, "confidence");
  const ts = ev.ts;

  let list = [...state.speakers];
  let id: string;

  if (rawProfile.length > 0) {
    const canonical = normalizeProfileId(rawProfile);
    if (rawVoice.startsWith("voice_") && rawVoice !== canonical) {
      list = mergeSpeakerListById(list, rawVoice, canonical);
    }
    id = canonical;
  } else if (rawVoice === "owner" || rawVoice === "u") {
    id = "owner";
  } else if (rawVoice === "room") {
    id = "room";
  } else if (rawVoice.length > 0) {
    if (list.some((s) => s.id === rawVoice)) {
      id = rawVoice;
    } else {
      const idx = findSpeakerIndexByLabel(list, rawVoice);
      const matched = idx >= 0 ? list[idx] : undefined;
      id = matched ? matched.id : rawVoice;
    }
  } else if (label.toLowerCase() === "owner") {
    id = "owner";
  } else if (label.toLowerCase() === "room") {
    id = "room";
  } else {
    const idx = findSpeakerIndexByLabel(list, label);
    const matched = idx >= 0 ? list[idx] : undefined;
    if (matched) {
      id = matched.id;
    } else if (label.length > 0) {
      id = label.toLowerCase();
    } else {
      id = "room";
    }
  }

  if (id !== "owner" && id !== "room" && !isGenericSpeakerLabel(label)) {
    const existingIdx = list.findIndex(
      (s) =>
        !s.is_owner &&
        s.id !== id &&
        s.label.toLowerCase() === label.toLowerCase(),
    );
    const existing = existingIdx >= 0 ? list[existingIdx] : undefined;
    if (existing?.enrolled) {
      list = mergeSpeakerListById(list, id, existing.id);
      const mergedIdx = list.findIndex((s) => s.id === existing.id);
      const base =
        (mergedIdx >= 0 ? list[mergedIdx] : undefined) ??
        createDefaultSpeaker(existing.id);
      const updated = clearSpeakerSim({
        ...base,
        turns: renamed ? base.turns : base.turns + 1,
        known: base.known || known,
        confidence: confidence ?? base.confidence,
        last_ts:
          !renamed && ts > 0
            ? base.last_ts === null
              ? ts
              : Math.max(base.last_ts, ts)
            : base.last_ts,
      });
      const finalList =
        mergedIdx >= 0
          ? list.map((s, idx) => (idx === mergedIdx ? updated : s))
          : [...list, updated];
      return {
        speakers: normalizeSpeakers(finalList),
        maxSpeakerSeq: nextMaxSeq,
      };
    }
  }

  const rowIdx = list.findIndex((s) => s.id === id);
  const base =
    (rowIdx >= 0 ? list[rowIdx] : undefined) ?? createDefaultSpeaker(id);
  const nextLabel =
    label.length > 0 &&
    (!base.is_owner || label !== "Owner" || base.label === "")
      ? label
      : base.label;
  const nextEnrolled = enrolled === true ? true : base.enrolled;
  const nextKnown = base.is_owner || nextEnrolled || known;

  let updated: Speaker = {
    ...base,
    turns: renamed ? base.turns : base.turns + 1,
    label: nextLabel,
    enrolled: nextEnrolled,
    known: nextKnown,
    confidence: confidence ?? base.confidence,
    last_ts:
      !renamed && ts > 0
        ? base.last_ts === null
          ? ts
          : Math.max(base.last_ts, ts)
        : base.last_ts,
  };

  if (!updated.is_owner && isSpeakerIdentified(updated)) {
    updated = clearSpeakerSim(updated);
  }

  const finalList =
    rowIdx >= 0
      ? list.map((s, idx) => (idx === rowIdx ? updated : s))
      : [...list, updated];

  return {
    speakers: normalizeSpeakers(finalList),
    maxSpeakerSeq: nextMaxSeq,
  };
}

export function applySnapshot(
  state: DashboardState,
  snapshot: DashboardSnapshot,
  nowMs = Date.now(),
): DashboardState {
  const synced = syncDiskSpeakers(
    state.speakers,
    snapshot.speakers,
    state.checkMode,
    state.speakerLabel,
  );

  let nextTraces = state.traces;
  let nextSelectedTrace = state.selectedTraceIndex;
  if (state.traces.length === 0 && snapshot.traces.length > 0) {
    const cold = synthesizeColdTraces(snapshot.traces);
    nextTraces = cold;
    nextSelectedTrace = Math.max(0, cold.length - 1);
  }

  const status = snapshot.status;
  const nextPid = status ? status.pid : state.daemonPid;
  const nextUptime = status ? status.uptime_s : state.daemonUptime;
  let nextVoiceMode = state.voiceMode;
  if (nextVoiceMode === "—" && status?.voice?.state) {
    nextVoiceMode = status.voice.state;
  }
  let nextEar = state.ear;
  if (nextEar === "—" && status?.voice) {
    const local = status.voice.local_audio !== false;
    const paired = Boolean(status.voice.client);
    nextEar =
      local && paired
        ? "local + paired"
        : local
          ? "local"
          : paired
            ? "paired only"
            : "none";
  }

  const daemonConnected =
    snapshot.daemon_connected || state.sseState === "connected";

  return {
    ...state,
    snapshot,
    hasSnapshot: true,
    snapshotUpdatedMs: nowMs,
    snapshotError: null,
    daemonConnected,
    daemonError: snapshot.daemon_error,
    daemonPid: nextPid,
    daemonUptime: nextUptime,
    voiceMode: nextVoiceMode,
    ear: nextEar,
    speakers: synced.speakers,
    speakerLabel: synced.speakerLabel,
    traces: nextTraces,
    selectedTraceIndex: nextSelectedTrace,
    pulses: daemonConnected
      ? withPulses(state.pulses, ["gw", "db"], nowMs)
      : state.pulses,
  };
}

export function applyTelemetry(
  state: DashboardState,
  ev: TelemetryEnvelope,
  nowMs = Date.now(),
  perfNowMs = nowMs,
): DashboardState {
  // High-frequency meter event is isolated in MicLevelStore; never allocate a new DashboardState!
  if (ev.event === "voice.level") {
    return state;
  }

  // Heartbeat updates liveness and resets speaker seq on daemon restart, without flooding the event stream.
  if (ev.event === "heartbeat") {
    const pid = optNumField(ev, "pid");
    const restarted =
      pid !== null && state.daemonPid !== null && pid !== state.daemonPid;
    return {
      ...state,
      daemonConnected: true,
      daemonPid: pid ?? state.daemonPid,
      daemonUptime: numField(ev, "uptime_s", state.daemonUptime),
      maxSpeakerSeq: restarted ? 0 : state.maxSpeakerSeq,
    };
  }

  let next: DashboardState = state;

  switch (ev.event) {
    case "http.inbound": {
      const source = strField(ev, "source");
      const entryNode: FlowNodeId =
        source.includes("remote") || source.includes("ws") ? "remote" : "meet";
      next = {
        ...next,
        pulses: withPulses(next.pulses, [entryNode, "gw"], nowMs),
      };
      break;
    }

    case "http.completed": {
      next = {
        ...next,
        activeRun: null,
        pulses: withPulses(next.pulses, ["gw"], nowMs),
      };
      break;
    }

    case "run.status": {
      const status = strField(ev, "status");
      const running = status === "running";
      next = {
        ...next,
        activeRun: running ? optStrField(ev, "run_id") : null,
        pulses: withPulses(
          next.pulses,
          running ? ["gw", "runners"] : ["gw"],
          nowMs,
        ),
      };
      break;
    }

    case "approval.request":
    case "approval.responded": {
      next = {
        ...next,
        pulses: withPulses(next.pulses, ["gw", "db", "outbox"], nowMs),
      };
      break;
    }

    case "reconciler.phase": {
      const phase = strField(ev, "phase");
      const pulsedNodes: FlowNodeId[] = ["rec", "db"];
      if (phase === "skill_improver") {
        pulsedNodes.push("outbox");
      }
      if (
        phase === "pi_running" ||
        phase === "verifying" ||
        phase === "pushing" ||
        phase === "prepare" ||
        phase === "auto_research"
      ) {
        pulsedNodes.push("runners");
      }
      next = {
        ...next,
        phase,
        phaseTask: optStrField(ev, "task_id"),
        phaseRole: optStrField(ev, "role"),
        liveCost: phase === "pi_running" ? next.liveCost : 0,
        liveElapsed: phase === "pi_running" ? next.liveElapsed : 0,
        pulses: withPulses(next.pulses, pulsedNodes, nowMs),
      };
      break;
    }

    case "board.rpc": {
      const method = strField(ev, "method");
      const pulsedNodes: FlowNodeId[] = ["db", "rec"];
      if (method === "propose_skill_change") {
        pulsedNodes.push("outbox");
      } else if (method === "defer_for_approval") {
        pulsedNodes.push("outbox", "gw");
      }
      next = {
        ...next,
        pulses: withPulses(next.pulses, pulsedNodes, nowMs),
      };
      break;
    }

    case "pi.progress": {
      const role = strField(ev, "role");
      const pulsedNodes: FlowNodeId[] = ["rec", "runners"];
      if (role === "improver") {
        pulsedNodes.push("outbox");
      }
      next = {
        ...next,
        liveCost: numField(ev, "cost_usd", 0),
        liveElapsed: numField(ev, "elapsed_s", 0),
        pulses: withPulses(next.pulses, pulsedNodes, nowMs),
      };
      break;
    }

    case "attempt.finished": {
      const outcome = strField(ev, "outcome");
      const isErr =
        outcome === "errored" ||
        outcome === "failed_verify" ||
        outcome === "timed_out";
      next = {
        ...next,
        pulses: withPulses(next.pulses, ["db", "rec", "outbox"], nowMs),
        nodeErrors: isErr
          ? { ...next.nodeErrors, rec: nowMs }
          : next.nodeErrors,
      };
      break;
    }

    case "pair.requested": {
      const code = strField(ev, "code");
      const expiresAt = numField(ev, "expires_at", 0);
      if (code.length > 0 && expiresAt > nowMs / 1000) {
        const pendingPair: PendingPair =
          next.pendingPair?.code === code
            ? { ...next.pendingPair, expires_at: expiresAt }
            : {
                code,
                name: strField(ev, "name"),
                expires_at: expiresAt,
              };
        next = {
          ...next,
          pendingPair,
          pulses: withPulses(next.pulses, ["gw", "remote"], nowMs),
        };
      }
      break;
    }

    case "pair.resolved": {
      next = {
        ...next,
        pendingPair: null,
        pulses: withPulses(next.pulses, ["gw", "remote"], nowMs),
      };
      break;
    }

    case "voice.ear": {
      const resetSeq =
        ev.seq > 0 &&
        ev.seq < next.maxSpeakerSeq &&
        ev.ts > next.lastEarTs + 0.5;
      const maxSpeakerSeq = resetSeq ? 0 : next.maxSpeakerSeq;
      const lastEarTs = Math.max(next.lastEarTs, ev.ts);
      const local = boolField(ev, "local_audio", true);
      const relay = boolField(ev, "relay", false);
      const ear =
        local && relay
          ? "local + paired"
          : local
            ? "local"
            : relay
              ? "paired only"
              : "none";
      const masterCheck = boolField(ev, "master_check", false);
      const ownerEnrolled = boolField(ev, "owner_enrolled", true);
      const checkMode = masterCheck
        ? ownerEnrolled
          ? "master check"
          : "learning owner"
        : "any voice";

      let speakers = next.speakers;
      if (masterCheck) {
        const existingIdx = speakers.findIndex((s) => s.id === "owner");
        const base =
          (existingIdx >= 0 ? speakers[existingIdx] : undefined) ??
          createDefaultSpeaker("owner");
        const updatedOwner: Speaker = {
          ...base,
          enrolled: ownerEnrolled || next.snapshot.speakers.owner_voiceprint,
        };
        speakers = normalizeSpeakers(
          existingIdx >= 0
            ? speakers.map((s, idx) => (idx === existingIdx ? updatedOwner : s))
            : [...speakers, updatedOwner],
        );
      }

      const earNodes: FlowNodeId[] = [];
      if (local) earNodes.push("local");
      if (relay) earNodes.push("remote");
      if (earNodes.length === 0) earNodes.push("local");

      next = {
        ...next,
        ear,
        checkMode,
        speakers,
        maxSpeakerSeq,
        lastEarTs,
        pulses: withPulses(next.pulses, earNodes, nowMs),
      };
      break;
    }

    case "voice.stt": {
      const spkResult = recordSttSpeaker(next, ev);
      const passed = boolField(ev, "passed", true);
      const ms = Math.round(numField(ev, "ms", 0));
      const score = optNumField(ev, "score");
      const detail =
        score !== null
          ? `spk ${score.toFixed(2)} · ${ms}ms`
          : `spk off · ${ms}ms`;
      const tone: StageTone = passed ? "ok" : "bad";
      const turnId = strField(ev, "turn_id");
      const text = strField(ev, "text");

      const stageResult = appendStage(
        next,
        turnId,
        {
          kind: "STT",
          tone,
          ts: ev.ts,
          text,
          detail,
        },
        !passed,
      );

      let duplex = next.duplex;
      if (passed) {
        const startedAt = Math.max(0, perfNowMs - Math.max(ms, 200));
        duplex = reduceDuplexTimeline(duplex, {
          type: "user-started-speaking",
          now: startedAt,
        });
        duplex = reduceDuplexTimeline(duplex, {
          type: "user-stopped-speaking",
          now: perfNowMs,
        });
      }

      const sttNodes: FlowNodeId[] = ["vad", "stt"];
      if (next.ear === "paired only") {
        sttNodes.push("remote");
      } else {
        sttNodes.push("local");
      }

      next = {
        ...next,
        ...spkResult,
        ...stageResult,
        duplex,
        pulses: withPulses(next.pulses, sttNodes, nowMs),
        nodeErrors: !passed
          ? { ...next.nodeErrors, stt: nowMs }
          : next.nodeErrors,
      };
      break;
    }

    case "voice.intent": {
      const intent = strField(ev, "intent");
      const tone: StageTone =
        intent === "ADDRESSED_TO_JARVIS"
          ? "ok"
          : intent === "IGNORE_BACKGROUND"
            ? "bad"
            : "info";
      const detail = `${Math.round(numField(ev, "ms", 0))}ms · ${strField(ev, "speaker")}`;
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "INTENT",
        tone,
        ts: ev.ts,
        text: intent,
        detail,
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["intent"], nowMs),
      };
      break;
    }

    case "voice.speaker": {
      const renamed = boolField(ev, "renamed", false);
      let speakerLabel = next.speakerLabel;
      let speakerKnown = next.speakerKnown;
      let speakerConfidence = next.speakerConfidence;
      let speakerUpdatedMs = next.speakerUpdatedMs;

      if (renamed) {
        const label = strField(ev, "label");
        const previous = strField(ev, "previous");
        const isOwner =
          normalizeProfileId(strField(ev, "profile_id")) === "owner";
        const matchesHeader =
          previous.length > 0 &&
          speakerLabel.toLowerCase() === previous.toLowerCase();
        const ownerRow = next.speakers.find((s) => s.id === "owner");
        const ownerHeader =
          isOwner &&
          (speakerLabel === "Owner" ||
            (ownerRow !== undefined &&
              speakerLabel.toLowerCase() === ownerRow.label.toLowerCase()));
        if (label.length > 0 && (matchesHeader || ownerHeader)) {
          speakerLabel = label;
        }
      } else {
        speakerLabel = strField(ev, "label");
        speakerKnown = boolField(ev, "known", false);
        speakerConfidence = numField(ev, "confidence", 0);
        speakerUpdatedMs = nowMs;
      }

      const spkResult = recordVoiceSpeaker(
        {
          ...next,
          speakerLabel,
          speakerKnown,
          speakerConfidence,
          speakerUpdatedMs,
        },
        ev,
      );
      next = {
        ...next,
        speakerLabel,
        speakerKnown,
        speakerConfidence,
        speakerUpdatedMs,
        ...spkResult,
      };
      break;
    }

    case "voice.fastcmd": {
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "FAST",
        tone: "ok",
        ts: ev.ts,
        text: strField(ev, "command"),
        detail: strField(ev, "text"),
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["intent", "tts"], nowMs),
      };
      break;
    }

    case "voice.cleanup": {
      const changed = boolField(ev, "changed", false);
      const ms = Math.round(numField(ev, "ms", 0));
      const detail = `${ms}ms · ${changed ? "changed" : "unchanged"}`;
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "CLEAN",
        tone: "info",
        ts: ev.ts,
        text: strField(ev, "text"),
        detail,
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["intent"], nowMs),
      };
      break;
    }

    case "voice.memory": {
      const detail = `${Math.round(numField(ev, "hits", 0))} hit(s) · ${Math.round(numField(ev, "ms", 0))}ms`;
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "MEM",
        tone: "info",
        ts: ev.ts,
        text: strField(ev, "text"),
        detail,
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["mem0"], nowMs),
      };
      break;
    }

    case "voice.request": {
      const detail = `${Math.round(numField(ev, "messages", 0))} msgs · ${strField(ev, "tools")}`;
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "PREP",
        tone: "info",
        ts: ev.ts,
        text: strField(ev, "user_tail"),
        detail,
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["mem0", "exec"], nowMs),
      };
      break;
    }

    case "voice.thinking": {
      const turnId = strField(ev, "turn_id");
      const chunk = strField(ev, "text");
      const stageResult = upsertTraceStage(
        next.traces,
        next.selectedTraceIndex,
        next.follow,
        turnId,
        ev.ts,
        (trace) => {
          const last = trace.stages[trace.stages.length - 1];
          if (last && last.kind === "THINK") {
            const combined = last.text + chunk;
            const chars = Array.from(combined);
            const capped =
              chars.length > THINK_MAX_CHARS
                ? chars.slice(0, THINK_MAX_CHARS).join("")
                : combined;
            const updatedStages = [...trace.stages];
            updatedStages[updatedStages.length - 1] = {
              ...last,
              text: capped,
            };
            return { ...trace, stages: updatedStages };
          }
          return {
            ...trace,
            stages: [
              ...trace.stages,
              {
                kind: "THINK",
                tone: "think",
                ts: ev.ts,
                text: Array.from(chunk).slice(0, THINK_MAX_CHARS).join(""),
                detail: "",
              },
            ],
          };
        },
      );
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["exec"], nowMs),
      };
      break;
    }

    case "voice.tool": {
      const tool = strField(ev, "tool");
      const phase = strField(ev, "phase");
      const detail = phase === "result" ? strField(ev, "result") : "called";
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "TOOL",
        tone: "ok",
        ts: ev.ts,
        text: `${tool} · ${phase}`,
        detail,
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["exec"], nowMs),
      };
      break;
    }

    case "voice.latency": {
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "LAT",
        tone: "info",
        ts: ev.ts,
        text: strField(ev, "text"),
        detail: "",
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["exec"], nowMs),
      };
      break;
    }

    case "voice.dispatch": {
      const detail = `run ${strField(ev, "run_id")} → ${strField(ev, "session")}`;
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "DISPATCH",
        tone: "ok",
        ts: ev.ts,
        text: strField(ev, "text"),
        detail,
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["exec", "gw", "route"], nowMs),
      };
      break;
    }

    case "voice.return": {
      const detail = `${Math.round(numField(ev, "chars", 0))} chars · ${strField(ev, "outcome")}`;
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "RETURN",
        tone: "return",
        ts: ev.ts,
        text: strField(ev, "text"),
        detail,
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["runners", "gw", "exec"], nowMs),
      };
      break;
    }

    case "voice.retell": {
      const detail = `${Math.round(numField(ev, "chars", 0))} chars`;
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "RETELL",
        tone: "return",
        ts: ev.ts,
        text: strField(ev, "text"),
        detail,
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(next.pulses, ["exec", "tts"], nowMs),
      };
      break;
    }

    case "voice.tts": {
      const text = strField(ev, "text");
      const mode = strField(ev, "mode");
      const stageResult = appendStage(
        next,
        strField(ev, "turn_id"),
        {
          kind: "TTS",
          tone: "ok",
          ts: ev.ts,
          text,
          detail: mode,
        },
        true,
      );

      let duplex = next.duplex;
      if (text !== "(beep)") {
        duplex = reduceDuplexTimeline(duplex, {
          type: "bot-started-speaking",
          now: perfNowMs,
        });
        duplex = reduceDuplexTimeline(duplex, {
          type: "bot-stopped-speaking",
          now: perfNowMs,
        });
      }

      next = {
        ...next,
        ...stageResult,
        duplex,
        pulses: withPulses(next.pulses, ["tts"], nowMs),
      };
      break;
    }

    case "voice.mode": {
      next = {
        ...next,
        voiceMode: strField(ev, "mode"),
        pulses: withPulses(next.pulses, ["tts"], nowMs),
      };
      break;
    }

    case "brain.route": {
      const phase = strField(ev, "phase");
      const tone: StageTone = phase === "done" ? "ok" : "info";
      const runner = strField(ev, "runner");
      const choice = strField(ev, "choice");
      const text = runner.length > 0 ? `${choice} · ${runner}` : choice;
      const detail =
        phase === "done"
          ? `${strField(ev, "outcome")} · ${strField(ev, "summary")}`
          : strField(ev, "project");
      const stageResult = appendStage(next, strField(ev, "turn_id"), {
        kind: "ROUTE",
        tone,
        ts: ev.ts,
        text,
        detail,
      });
      next = {
        ...next,
        ...stageResult,
        pulses: withPulses(
          next.pulses,
          phase === "done" ? ["route", "runners"] : ["route"],
          nowMs,
        ),
      };
      break;
    }

    default:
      break;
  }

  const nextEvents =
    next.events.length >= MAX_EVENTS
      ? [...next.events.slice(next.events.length - (MAX_EVENTS - 1)), ev]
      : [...next.events, ev];

  return {
    ...next,
    events: nextEvents,
  };
}
