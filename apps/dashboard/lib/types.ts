export type BrainMode = "ASSIST" | "AUTONOMOUS";

export interface SystemState {
  readonly mode: BrainMode;
  readonly daily_budget_usd: number;
  readonly spent_today_usd: number;
  readonly spend_date: string;
  readonly last_good_sha: string | null;
  readonly upgrade_runs: number;
  readonly upgrade_failures: number;
}

export interface Task {
  readonly id: string;
  readonly parent_id: string | null;
  readonly kind: "goal" | "problem" | string;
  readonly mode: BrainMode | string;
  readonly repo: string;
  readonly title: string;
  readonly spec: string;
  readonly metric_target: string | null;
  readonly verify_cmd: string | null;
  readonly status:
    | "draft"
    | "ready"
    | "in_progress"
    | "done"
    | "blocked"
    | string;
  readonly priority: number;
  readonly strike_count: number;
  readonly child_strategy: "all" | "any" | string;
  readonly runner: string;
  readonly thread_id: string | null;
  readonly best_metric: number | null;
  readonly best_branch: string | null;
  readonly best_sha: string | null;
  readonly lease_until: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface Attempt {
  readonly id: number;
  readonly task_id: string;
  readonly role: string;
  readonly pi_session_id: string | null;
  readonly session_jsonl_path: string | null;
  readonly thread_id: string | null;
  readonly summary: string;
  readonly git_branch: string | null;
  readonly git_sha: string | null;
  readonly cost_usd: number;
  readonly outcome: string;
  readonly verify_output: string | null;
  readonly metric_value: number | null;
  readonly skills_used: readonly string[];
  readonly diagnostic: string | null;
  readonly reflected: boolean;
  readonly created_at: string;
}

export interface Skill {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly version: number;
  readonly sha256: string;
  readonly status: string;
  readonly content: string;
  readonly previous_content: string | null;
  readonly lesson: string;
  readonly evidence_attempt_ids: readonly number[];
  readonly loads_since_update: number;
  readonly successes_since_update: number;
  readonly failures_since_update: number;
  readonly created_at?: string;
  readonly updated_at: string;
}

export interface OutboxItem {
  readonly id: string;
  readonly kind: string;
  readonly task_id: string | null;
  readonly resume_session_id?: string | null;
  readonly summary_spoken: string;
  readonly details: Readonly<Record<string, unknown>>;
  readonly status: string;
  readonly created_at: string;
}

export interface TimerItem {
  readonly id: string;
  readonly kind: string;
  readonly action: string;
  readonly cron_expr: string | null;
  readonly timezone: string;
  readonly next_run_at: string;
  readonly repo: string | null;
  readonly mode: string;
  readonly title: string;
  readonly prompt: string;
  readonly status: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface DiskSpeaker {
  readonly id: string;
  readonly name: string;
  readonly clips: number;
  readonly speech_secs: number;
  readonly vouched: boolean;
}

export interface DiskSpeakers {
  readonly owner_name: string | null;
  readonly owner_voiceprint: boolean;
  readonly guests: readonly DiskSpeaker[];
}

export interface Speaker {
  readonly id: string;
  readonly label: string;
  readonly is_owner: boolean;
  readonly enrolled: boolean;
  readonly vouched: boolean;
  readonly known: boolean;
  readonly confidence: number | null;
  readonly heard: number;
  readonly turns: number;
  readonly dropped: number;
  readonly last_sim: number | null;
  readonly min_sim: number | null;
  readonly max_sim: number | null;
  readonly clips: number;
  readonly speech_secs: number;
  readonly last_ts: number | null;
}

export interface Counts {
  readonly tasks: number;
  readonly attempts: number;
  readonly skills_active: number;
  readonly skills_total: number;
  readonly outbox_queued: number;
  readonly approvals_queued: number;
}

export interface DbHealth {
  readonly db_bytes: number;
  readonly wal_bytes: number;
  readonly shm_bytes: number;
  readonly page_count: number;
  readonly freelist_count: number;
  readonly page_size: number;
}

export interface VoiceStatus {
  readonly state: string;
  readonly meeting?: boolean;
  readonly remote?: boolean;
  readonly client?: boolean;
  readonly local_audio?: boolean;
  readonly port?: number;
}

export interface StatusSummary {
  readonly ok: boolean;
  readonly version: string;
  readonly repo: string;
  readonly home: string;
  readonly pid: number;
  readonly uptime_s: number;
  readonly mode: BrainMode;
  readonly spent_today_usd: number;
  readonly daily_budget_usd: number;
  readonly budget_remaining_usd: number;
  readonly tasks: number;
  readonly tasks_ready: number;
  readonly tasks_running: number;
  readonly skills_active: number;
  readonly approvals_waiting: number;
  readonly timers_active: number;
  readonly outbox_queued: number;
  readonly telemetry_seq: number;
  readonly voice: VoiceStatus;
}

export interface TraceRunSummary {
  readonly trace_id: string;
  readonly turn_id: string;
  readonly source: string;
  readonly surface: string;
  readonly runner: string;
  readonly repo: string;
  readonly task_id: string | null;
  readonly attempt_id: number | null;
  readonly outcome: string;
  readonly friction_kind: string | null;
  readonly causal_sig: string;
  readonly latency_ms: number | null;
  readonly cost_usd: number;
  readonly git_sha: string;
  readonly prompt_sha: string;
  readonly skills_used: readonly string[];
  readonly user_input: string;
  readonly output_summary: string;
  readonly created_at: string;
}

export interface DashboardPaths {
  readonly db_path: string;
  readonly sessions_dir: string;
  readonly skills_dir: string;
  readonly traces_dir: string;
  readonly logs_dir: string;
  readonly owner_voiceprint_path: string;
  readonly speakers_path: string;
}

export interface DashboardSnapshot {
  readonly state: SystemState;
  readonly status: StatusSummary | null;
  readonly tasks: readonly Task[];
  readonly attempts: readonly Attempt[];
  readonly skills: readonly Skill[];
  readonly outbox: readonly OutboxItem[];
  readonly timers: readonly TimerItem[];
  readonly traces: readonly TraceRunSummary[];
  readonly speakers: DiskSpeakers;
  readonly counts: Counts;
  readonly db_health: DbHealth;
  readonly paths: DashboardPaths;
  readonly daemon_connected: boolean;
  readonly daemon_error: string | null;
}

export type TurnKind =
  | "user"
  | "assistant"
  | "tool"
  | "tool_result"
  | "system"
  | "meta";

export interface SessionTurn {
  readonly kind: TurnKind;
  readonly title: string;
  readonly body: string;
  readonly toolName?: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly isError: boolean;
  readonly cost: number;
}

export interface SessionTailResponse {
  readonly path: string | null;
  readonly offset: number;
  readonly reset: boolean;
  readonly turns: readonly SessionTurn[];
}

export interface TelemetryEnvelope {
  readonly seq: number;
  readonly ts: number;
  readonly event: string;
  readonly [key: string]: unknown;
}

export type StageTone = "info" | "ok" | "think" | "return" | "bad";

export interface TraceStage {
  readonly kind: string;
  readonly tone: StageTone;
  readonly ts: number;
  readonly text: string;
  readonly detail: string;
}

export interface LiveTrace {
  readonly id: string;
  readonly started: number;
  readonly stages: readonly TraceStage[];
  readonly done: boolean;
}

export interface PendingPair {
  readonly code: string;
  readonly name: string;
  readonly expires_at: number;
}

export type PaneId =
  | "flow"
  | "payload"
  | "tasks"
  | "ledger"
  | "xray"
  | "speakers";
export type PayloadTab = "voice" | "runner" | "retell" | "session";
export type LedgerTab = "attempts" | "skills" | "outbox" | "notes" | "database";
export type LogFilter = "all" | "voice" | "brain" | "errors";
