import fs from "node:fs/promises";
import type { ServerConfig } from "@/lib/server/config";
import { loadDiskSpeakers } from "@/lib/server/files";
import type {
  Attempt,
  BrainMode,
  Counts,
  DashboardPaths,
  DashboardSnapshot,
  DbHealth,
  OutboxItem,
  Skill,
  StatusSummary,
  SystemState,
  Task,
  TimerItem,
  TraceRunSummary,
} from "@/lib/types";

const SNAPSHOT_TIMEOUT_MS = 3_000;

export interface GatewayJsonResult {
  readonly status: number;
  readonly ok: boolean;
  readonly data: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asBrainMode(value: unknown): BrainMode {
  return value === "AUTONOMOUS" ? "AUTONOMOUS" : "ASSIST";
}

function asStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

function asNumberArray(value: unknown): readonly number[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (item): item is number => typeof item === "number" && Number.isFinite(item),
  );
}

export function buildDashboardPaths(cfg: ServerConfig): DashboardPaths {
  return {
    db_path: cfg.dbPath,
    sessions_dir: cfg.sessionsDir,
    skills_dir: cfg.skillsDir,
    traces_dir: cfg.tracesDir,
    logs_dir: cfg.logsDir,
    owner_voiceprint_path: cfg.ownerVoiceprintPath,
    speakers_path: cfg.speakersPath,
  };
}

async function fallbackDbHealth(dbPath: string): Promise<DbHealth> {
  const sizeOf = async (target: string): Promise<number> => {
    try {
      const stat = await fs.stat(target);
      return stat.size;
    } catch {
      return 0;
    }
  };
  const [dbBytes, walBytes, shmBytes] = await Promise.all([
    sizeOf(dbPath),
    sizeOf(`${dbPath}-wal`),
    sizeOf(`${dbPath}-shm`),
  ]);
  return {
    db_bytes: dbBytes,
    wal_bytes: walBytes,
    shm_bytes: shmBytes,
    page_count: 0,
    freelist_count: 0,
    page_size: 0,
  };
}

function defaultSystemState(): SystemState {
  return {
    mode: "ASSIST",
    daily_budget_usd: 200,
    spent_today_usd: 0,
    spend_date: "",
    last_good_sha: null,
    upgrade_runs: 0,
    upgrade_failures: 0,
  };
}

function defaultCounts(): Counts {
  return {
    tasks: 0,
    attempts: 0,
    skills_active: 0,
    skills_total: 0,
    outbox_queued: 0,
    approvals_queued: 0,
  };
}

export async function fetchGatewayJson(
  cfg: ServerConfig,
  pathname: string,
  options?: {
    readonly method?: "GET" | "POST";
    readonly body?: unknown;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  },
): Promise<GatewayJsonResult> {
  const method = options?.method ?? "GET";
  const timeoutSignal = AbortSignal.timeout(options?.timeoutMs ?? 10_000);
  const signal = options?.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  // Never include an Origin header: BrainServer rejects browser Origin headers with 403.
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.apiKey}`,
    Accept: "application/json",
  };
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(`${cfg.endpointUrl}${pathname}`, {
    method,
    headers,
    body:
      options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal,
    cache: "no-store",
  });

  const text = await response.text();
  let data: unknown = {};
  if (text.length > 0) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  return {
    status: response.status,
    ok: response.ok,
    data,
  };
}

function parseSystemState(raw: unknown): SystemState {
  if (!isRecord(raw)) {
    return defaultSystemState();
  }
  return {
    mode: asBrainMode(raw.mode),
    daily_budget_usd: asNumber(raw.daily_budget_usd, 200),
    spent_today_usd: asNumber(raw.spent_today_usd, 0),
    spend_date: asString(raw.spend_date),
    last_good_sha: asNullableString(raw.last_good_sha),
    upgrade_runs: asNumber(raw.upgrade_runs, 0),
    upgrade_failures: asNumber(raw.upgrade_failures, 0),
  };
}

function parseTask(raw: unknown): Task | null {
  if (!isRecord(raw) || typeof raw.id !== "string") {
    return null;
  }
  return {
    id: raw.id,
    parent_id: asNullableString(raw.parent_id),
    kind: asString(raw.kind, "goal"),
    mode: asString(raw.mode, "AUTONOMOUS"),
    repo: asString(raw.repo),
    title: asString(raw.title),
    spec: asString(raw.spec),
    metric_target: asNullableString(raw.metric_target),
    verify_cmd: asNullableString(raw.verify_cmd),
    status: asString(raw.status, "draft"),
    priority: asNumber(raw.priority, 50),
    strike_count: asNumber(raw.strike_count, 0),
    child_strategy: asString(raw.child_strategy, "all"),
    runner: asString(raw.runner, "pi"),
    thread_id: asNullableString(raw.thread_id),
    best_metric: asNullableNumber(raw.best_metric),
    best_branch: asNullableString(raw.best_branch),
    best_sha: asNullableString(raw.best_sha),
    lease_until: asNullableString(raw.lease_until),
    created_at: asString(raw.created_at),
    updated_at: asString(raw.updated_at),
  };
}

function parseAttempt(raw: unknown): Attempt | null {
  if (!isRecord(raw) || typeof raw.id !== "number") {
    return null;
  }
  return {
    id: raw.id,
    task_id: asString(raw.task_id),
    role: asString(raw.role),
    pi_session_id: asNullableString(raw.pi_session_id),
    session_jsonl_path: asNullableString(raw.session_jsonl_path),
    thread_id: asNullableString(raw.thread_id),
    summary: asString(raw.summary),
    git_branch: asNullableString(raw.git_branch),
    git_sha: asNullableString(raw.git_sha),
    cost_usd: asNumber(raw.cost_usd, 0),
    outcome: asString(raw.outcome),
    verify_output: asNullableString(raw.verify_output),
    metric_value: asNullableNumber(raw.metric_value),
    skills_used: asStringArray(raw.skills_used),
    diagnostic: asNullableString(raw.diagnostic),
    reflected: asBoolean(raw.reflected, false),
    created_at: asString(raw.created_at),
  };
}

function parseSkill(raw: unknown): Skill | null {
  if (!isRecord(raw) || typeof raw.slug !== "string") {
    return null;
  }
  return {
    slug: raw.slug,
    name: asString(raw.name),
    description: asString(raw.description),
    version: asNumber(raw.version, 1),
    sha256: asString(raw.sha256),
    status: asString(raw.status),
    content: asString(raw.content),
    previous_content: asNullableString(raw.previous_content),
    lesson: asString(raw.lesson),
    evidence_attempt_ids: asNumberArray(raw.evidence_attempt_ids),
    loads_since_update: asNumber(raw.loads_since_update, 0),
    successes_since_update: asNumber(raw.successes_since_update, 0),
    failures_since_update: asNumber(raw.failures_since_update, 0),
    ...(typeof raw.created_at === "string"
      ? { created_at: raw.created_at }
      : {}),
    updated_at: asString(raw.updated_at),
  };
}

function parseOutboxItem(raw: unknown): OutboxItem | null {
  if (!isRecord(raw) || typeof raw.id !== "string") {
    return null;
  }
  return {
    id: raw.id,
    kind: asString(raw.kind),
    task_id: asNullableString(raw.task_id),
    ...(raw.resume_session_id === null ||
    typeof raw.resume_session_id === "string"
      ? { resume_session_id: raw.resume_session_id }
      : {}),
    summary_spoken: asString(raw.summary_spoken),
    details: isRecord(raw.details) ? raw.details : {},
    status: asString(raw.status),
    created_at: asString(raw.created_at),
  };
}

function parseTimerItem(raw: unknown): TimerItem | null {
  if (!isRecord(raw) || typeof raw.id !== "string") {
    return null;
  }
  return {
    id: raw.id,
    kind: asString(raw.kind),
    action: asString(raw.action),
    cron_expr: asNullableString(raw.cron_expr),
    timezone: asString(raw.timezone),
    next_run_at: asString(raw.next_run_at),
    repo: asNullableString(raw.repo),
    mode: asString(raw.mode),
    title: asString(raw.title),
    prompt: asString(raw.prompt),
    status: asString(raw.status),
    created_at: asString(raw.created_at),
    updated_at: asString(raw.updated_at),
  };
}

function parseTraceSummary(raw: unknown): TraceRunSummary | null {
  if (!isRecord(raw) || typeof raw.trace_id !== "string") {
    return null;
  }
  return {
    trace_id: raw.trace_id,
    turn_id: asString(raw.turn_id),
    source: asString(raw.source),
    surface: asString(raw.surface),
    runner: asString(raw.runner),
    repo: asString(raw.repo),
    task_id: asNullableString(raw.task_id),
    attempt_id: asNullableNumber(raw.attempt_id),
    outcome: asString(raw.outcome),
    friction_kind: asNullableString(raw.friction_kind),
    causal_sig: asString(raw.causal_sig),
    latency_ms: asNullableNumber(raw.latency_ms),
    cost_usd: asNumber(raw.cost_usd, 0),
    git_sha: asString(raw.git_sha),
    prompt_sha: asString(raw.prompt_sha),
    skills_used: asStringArray(raw.skills_used),
    user_input: asString(raw.user_input),
    output_summary: asString(raw.output_summary),
    created_at: asString(raw.created_at),
  };
}

function parseCounts(raw: unknown): Counts {
  if (!isRecord(raw)) {
    return defaultCounts();
  }
  return {
    tasks: asNumber(raw.tasks, 0),
    attempts: asNumber(raw.attempts, 0),
    skills_active: asNumber(raw.skills_active, 0),
    skills_total: asNumber(raw.skills_total, 0),
    outbox_queued: asNumber(raw.outbox_queued, 0),
    approvals_queued: asNumber(raw.approvals_queued, 0),
  };
}

function parseDbHealth(raw: unknown, fallback: DbHealth): DbHealth {
  if (!isRecord(raw)) {
    return fallback;
  }
  return {
    db_bytes: asNumber(raw.db_bytes, fallback.db_bytes),
    wal_bytes: asNumber(raw.wal_bytes, fallback.wal_bytes),
    shm_bytes: asNumber(raw.shm_bytes, fallback.shm_bytes),
    page_count: asNumber(raw.page_count, 0),
    freelist_count: asNumber(raw.freelist_count, 0),
    page_size: asNumber(raw.page_size, 0),
  };
}

function parseStatusSummary(raw: unknown): StatusSummary | null {
  if (!isRecord(raw)) {
    return null;
  }
  const voiceRaw = isRecord(raw.voice) ? raw.voice : {};
  return {
    ok: asBoolean(raw.ok, true),
    version: asString(raw.version),
    repo: asString(raw.repo),
    home: asString(raw.home),
    pid: asNumber(raw.pid, 0),
    uptime_s: asNumber(raw.uptime_s, 0),
    mode: asBrainMode(raw.mode),
    spent_today_usd: asNumber(raw.spent_today_usd, 0),
    daily_budget_usd: asNumber(raw.daily_budget_usd, 200),
    budget_remaining_usd: asNumber(raw.budget_remaining_usd, 200),
    tasks: asNumber(raw.tasks, 0),
    tasks_ready: asNumber(raw.tasks_ready, 0),
    tasks_running: asNumber(raw.tasks_running, 0),
    skills_active: asNumber(raw.skills_active, 0),
    approvals_waiting: asNumber(raw.approvals_waiting, 0),
    timers_active: asNumber(raw.timers_active, 0),
    outbox_queued: asNumber(raw.outbox_queued, 0),
    telemetry_seq: asNumber(raw.telemetry_seq, 0),
    voice: {
      state: asString(voiceRaw.state, "offline"),
      ...(typeof voiceRaw.meeting === "boolean"
        ? { meeting: voiceRaw.meeting }
        : {}),
      ...(typeof voiceRaw.remote === "boolean"
        ? { remote: voiceRaw.remote }
        : {}),
      ...(typeof voiceRaw.client === "boolean"
        ? { client: voiceRaw.client }
        : {}),
      ...(typeof voiceRaw.local_audio === "boolean"
        ? { local_audio: voiceRaw.local_audio }
        : {}),
      ...(typeof voiceRaw.port === "number" ? { port: voiceRaw.port } : {}),
    },
  };
}

function gatewayErrorMessage(result: GatewayJsonResult, route: string): string {
  if (isRecord(result.data) && typeof result.data.error === "string") {
    return `${route} returned HTTP ${result.status}: ${result.data.error}`;
  }
  return `${route} returned HTTP ${result.status}`;
}

export async function fetchDashboardSnapshot(
  cfg: ServerConfig,
): Promise<DashboardSnapshot> {
  const paths = buildDashboardPaths(cfg);
  const speakersPromise = loadDiskSpeakers(cfg);

  try {
    const [boardRes, statusRes, tracesRes, timersRes, speakers] =
      await Promise.all([
        fetchGatewayJson(cfg, "/v1/board", { timeoutMs: SNAPSHOT_TIMEOUT_MS }),
        fetchGatewayJson(cfg, "/v1/status", { timeoutMs: SNAPSHOT_TIMEOUT_MS }),
        fetchGatewayJson(cfg, "/v1/traces?limit=40", {
          timeoutMs: SNAPSHOT_TIMEOUT_MS,
        }),
        fetchGatewayJson(cfg, "/v1/timers", { timeoutMs: SNAPSHOT_TIMEOUT_MS }),
        speakersPromise,
      ]);

    if (!boardRes.ok) {
      throw new Error(gatewayErrorMessage(boardRes, "/v1/board"));
    }
    if (!statusRes.ok) {
      throw new Error(gatewayErrorMessage(statusRes, "/v1/status"));
    }
    if (!tracesRes.ok) {
      throw new Error(gatewayErrorMessage(tracesRes, "/v1/traces"));
    }
    if (!timersRes.ok) {
      throw new Error(gatewayErrorMessage(timersRes, "/v1/timers"));
    }

    const boardData = isRecord(boardRes.data) ? boardRes.data : {};
    const tracesData = isRecord(tracesRes.data) ? tracesRes.data : {};
    const timersData = isRecord(timersRes.data) ? timersRes.data : {};

    const tasks = Array.isArray(boardData.tasks)
      ? boardData.tasks
          .map(parseTask)
          .filter((item): item is Task => item !== null)
      : [];
    const attempts = Array.isArray(boardData.attempts)
      ? boardData.attempts
          .map(parseAttempt)
          .filter((item): item is Attempt => item !== null)
      : [];
    const skills = Array.isArray(boardData.skills)
      ? boardData.skills
          .map(parseSkill)
          .filter((item): item is Skill => item !== null)
      : [];
    const outbox = Array.isArray(boardData.outbox)
      ? boardData.outbox
          .map(parseOutboxItem)
          .filter((item): item is OutboxItem => item !== null)
      : [];
    const traces = Array.isArray(tracesData.traces)
      ? tracesData.traces
          .map(parseTraceSummary)
          .filter((item): item is TraceRunSummary => item !== null)
      : [];
    const timers = Array.isArray(timersData.timers)
      ? timersData.timers
          .map(parseTimerItem)
          .filter((item): item is TimerItem => item !== null)
      : [];

    const emptyDb = {
      db_bytes: 0,
      wal_bytes: 0,
      shm_bytes: 0,
      page_count: 0,
      freelist_count: 0,
      page_size: 0,
    };

    return {
      state: parseSystemState(boardData.state),
      status: parseStatusSummary(statusRes.data),
      tasks,
      attempts,
      skills,
      outbox,
      timers,
      traces,
      speakers,
      counts: parseCounts(boardData.counts),
      db_health: parseDbHealth(boardData.db_health, emptyDb),
      paths,
      daemon_connected: true,
      daemon_error: null,
    };
  } catch (err) {
    const [speakers, dbHealth] = await Promise.all([
      speakersPromise,
      fallbackDbHealth(cfg.dbPath),
    ]);
    const message =
      err instanceof Error ? err.message : "Daemon gateway unreachable";

    return {
      state: defaultSystemState(),
      status: null,
      tasks: [],
      attempts: [],
      skills: [],
      outbox: [],
      timers: [],
      traces: [],
      speakers,
      counts: defaultCounts(),
      db_health: dbHealth,
      paths,
      daemon_connected: false,
      daemon_error: message,
    };
  }
}
