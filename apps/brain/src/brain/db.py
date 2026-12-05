from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from importlib.resources import files
from pathlib import Path
from typing import Any, Callable, Literal

from brain import schedule

_METRIC_COMPARATOR_RE = re.compile(r"(?<![-=!<>])(<=|>=|==|<|>)\s*(-?\d+(?:\.\d+)?)")
_TASK_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")


def _fts_phrase_query(raw: str) -> str:
    """Quote whitespace tokens so FTS5 operators (`-`, `:`, `*`, `\"`) never raise syntax errors."""
    words = [w.replace('"', "") for w in raw.split() if w.replace('"', "")]
    return " ".join(f'"{w}"' for w in words)


def has_metric_comparator(metric_target: str | None) -> bool:
    return bool(metric_target and _METRIC_COMPARATOR_RE.search(metric_target))


def check_metric_target(metric_target: str | None, metric_value: float | None) -> bool:
    """Evaluates whether `metric_value` satisfies a quantitative comparator in `metric_target`."""
    if not metric_target or metric_value is None:
        return True
    match = _METRIC_COMPARATOR_RE.search(metric_target)
    if not match:
        return True
    op, raw_val = match.group(1), float(match.group(2))
    if op == "<":
        return metric_value < raw_val
    if op == "<=":
        return metric_value <= raw_val
    if op == ">":
        return metric_value > raw_val
    if op == ">=":
        return metric_value >= raw_val
    return abs(metric_value - raw_val) < 1e-9


def is_better_metric(
    metric_target: str | None, candidate: float, incumbent: float | None
) -> bool:
    """Returns True when `candidate` strictly improves over `incumbent` given `metric_target` direction."""
    if incumbent is None:
        return True
    target_text = (metric_target or "").lower()
    match = _METRIC_COMPARATOR_RE.search(target_text)
    if match:
        minimize = match.group(1) in ("<", "<=")
    else:
        minimize = any(
            k in target_text for k in ("min", "latency", "ms", "cycle", "cost", "error", "loss")
        )
    return candidate < incumbent if minimize else candidate > incumbent

Mode = Literal["ASSIST", "AUTONOMOUS"]
TaskKind = Literal["goal", "problem"]
TaskStatus = Literal["draft", "ready", "in_progress", "done", "blocked"]
ChildStrategy = Literal["all", "any"]
# `pi` is the worktree Builder; the rest are coding clients the brain drives (T3 Code, Claude Code, OpenCode).
RunnerName = Literal["pi", "t3", "claude", "opencode"]
WorkerRole = Literal["planner", "builder", "improver", "t3", "ephemeral", "claude", "opencode"]
SkillStatus = Literal["active", "retired"]
AttemptOutcome = Literal[
    "pushed",
    "decomposed",
    "failed_verify",
    "deferred_approval",
    "timed_out",
    "errored",
    "reaped",
]
OutboxKind = Literal["approval_request", "morning_brief", "blocker", "report"]
OutboxStatus = Literal["queued", "spoken", "approved", "rejected"]
TimerKind = Literal["followup", "schedule"]
TimerAction = Literal["task", "check"]
TimerStatus = Literal["active", "firing", "paused", "done"]


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _median(values: list[float]) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    middle = len(ordered) // 2
    return ordered[middle] if len(ordered) % 2 else (ordered[middle - 1] + ordered[middle]) / 2


def _counts(rows: list[tuple[int, float]]) -> tuple[int, int, float]:
    """`(ok, total, average cost)` for the lift comparison; an empty side is `(0, 0, 0.0)`."""
    if not rows:
        return (0, 0, 0.0)
    return (sum(ok for ok, _ in rows), len(rows), sum(cost for _, cost in rows) / len(rows))


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _local_date_str() -> str:
    return datetime.now().astimezone().strftime("%Y-%m-%d")


@dataclass(frozen=True)
class SystemState:
    mode: Mode
    daily_budget_usd: float
    spent_today_usd: float
    spend_date: str
    last_good_sha: str | None = None
    upgrade_runs: int = 0
    upgrade_failures: int = 0

    @property
    def budget_remaining_usd(self) -> float:
        return max(0.0, self.daily_budget_usd - self.spent_today_usd)


@dataclass(frozen=True)
class TaskRow:
    id: str
    parent_id: str | None
    kind: TaskKind
    repo: str
    title: str
    spec: str
    metric_target: str | None
    verify_cmd: str | None
    status: TaskStatus
    priority: int
    strike_count: int
    lease_until: str | None
    created_at: str
    updated_at: str
    mode: Mode = "AUTONOMOUS"
    child_strategy: ChildStrategy = "all"
    runner: RunnerName = "pi"
    thread_id: str | None = None
    best_metric: float | None = None
    best_branch: str | None = None
    best_sha: str | None = None
    dedupe_key: str | None = None


@dataclass(frozen=True)
class AttemptRow:
    id: int
    task_id: str
    role: WorkerRole
    pi_session_id: str | None
    session_jsonl_path: str | None
    summary: str
    git_branch: str | None
    git_sha: str | None
    cost_usd: float
    outcome: AttemptOutcome
    verify_output: str | None
    created_at: str
    metric_value: float | None = None
    skills_used: tuple[str, ...] = field(default_factory=tuple)
    diagnostic: str | None = None
    reflected: bool = False
    thread_id: str | None = None


@dataclass(frozen=True)
class ThreadRow:
    """One long-lived coding-client thread the brain continues for a repo."""

    repo: str
    runner: RunnerName
    thread_id: str
    project_id: str | None
    title: str
    worktree_path: str | None
    branch: str
    last_sequence: int | None
    updated_at: str


@dataclass(frozen=True)
class SkillRow:
    slug: str
    name: str
    description: str
    version: int
    sha256: str
    status: SkillStatus
    content: str
    previous_content: str | None
    lesson: str
    evidence_attempt_ids: tuple[int, ...]
    loads_since_update: int
    successes_since_update: int
    failures_since_update: int
    created_at: str
    updated_at: str


@dataclass(frozen=True)
class OutboxRow:
    id: str
    kind: OutboxKind
    task_id: str | None
    resume_session_id: str | None
    summary_spoken: str
    details_json: str
    status: OutboxStatus
    created_at: str


@dataclass(frozen=True)
class TimerRow:
    """A follow-up or a schedule: `next_run_at` is UTC, `timezone` is the zone the cron is read in."""
    id: str
    kind: TimerKind
    action: TimerAction
    cron_expr: str | None
    timezone: str
    next_run_at: str
    repo: str | None
    mode: Mode
    title: str
    prompt_spec: str
    verify_cmd: str | None
    max_cost_usd: float | None
    created_by: str
    status: TimerStatus
    task_id: str | None
    chain_count: int
    created_at: str
    updated_at: str


@dataclass(frozen=True)
class TraceRunRow:
    """One observable unit of work: a voice turn, an interactive run, a timer check or a board attempt."""

    trace_id: str
    turn_id: str
    source: str
    surface: str
    runner: str
    repo: str
    task_id: str | None
    attempt_id: int | None
    outcome: str
    friction_kind: str | None
    causal_sig: str
    latency_ms: int | None
    ttfb_ms: int | None
    tokens_in: int
    tokens_out: int
    cost_usd: float
    git_sha: str
    prompt_sha: str
    skills_used: tuple[str, ...]
    user_input: str
    output_summary: str
    trace_path: str
    superseded_by: str | None
    reflected: int
    created_at: str = ""


@dataclass(frozen=True)
class HarnessProposalRow:
    """One harness fix the Improver proposed, with the score it predicted and what became of it."""

    id: int
    task_id: str | None
    surface: str
    spec_hash: str
    title: str
    spec: str
    predicted_fix: str
    at_risk_regressions: str
    baseline_fail_rate: float
    baseline_runs: int
    outcome: str
    applied_at: str | None = None
    applied_sha: str | None = None
    rollback_sha: str | None = None
    created_at: str = ""
    updated_at: str = ""


class BrainDB:
    """Thread-safe SQLite WAL state store for Brain."""

    def __init__(
        self,
        db_path: Path,
        allowed_repos: set[str],
        default_mode: Mode = "ASSIST",
        daily_budget_usd: float = 200.0,
    ) -> None:
        self.db_path = db_path
        self.allowed_repos = {r.strip().strip("/") for r in allowed_repos if r.strip().strip("/")}
        self._lock = threading.RLock()
        self._outbox_subscribers: list[Callable[[OutboxRow], None]] = []

        self.db_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.db_path.parent, 0o700)

        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        if self.db_path.exists():
            os.chmod(self.db_path, 0o600)

        schema_sql = files("brain").joinpath("schema.sql").read_text(encoding="utf-8")
        with self._lock, self._conn:
            self._conn.executescript(schema_sql)
            self._ensure_attempt_columns_locked()
            self._conn.execute(
                """
                INSERT INTO system_state (id, mode, daily_budget_usd, spent_today_usd, spend_date)
                VALUES (1, ?, ?, 0.0, ?)
                ON CONFLICT(id) DO UPDATE SET daily_budget_usd = excluded.daily_budget_usd
                """,
                (default_mode, daily_budget_usd, _local_date_str()),
            )

    def _ensure_attempt_columns_locked(self) -> None:
        sys_cols = {
            str(r["name"])
            for r in self._conn.execute("PRAGMA table_info(system_state)").fetchall()
        }
        if "last_good_sha" not in sys_cols:
            self._conn.execute("ALTER TABLE system_state ADD COLUMN last_good_sha TEXT")
        if "upgrade_runs" not in sys_cols:
            self._conn.execute(
                "ALTER TABLE system_state ADD COLUMN upgrade_runs INTEGER NOT NULL DEFAULT 0"
            )
        if "upgrade_failures" not in sys_cols:
            self._conn.execute(
                "ALTER TABLE system_state ADD COLUMN upgrade_failures INTEGER NOT NULL DEFAULT 0"
            )

        task_cols = {
            str(r["name"])
            for r in self._conn.execute("PRAGMA table_info(tasks)").fetchall()
        }
        if "mode" not in task_cols:
            self._conn.execute(
                "ALTER TABLE tasks ADD COLUMN mode TEXT NOT NULL DEFAULT 'AUTONOMOUS'"
            )
        if "child_strategy" not in task_cols:
            self._conn.execute(
                "ALTER TABLE tasks ADD COLUMN child_strategy TEXT NOT NULL DEFAULT 'all'"
            )
        if "best_metric" not in task_cols:
            self._conn.execute("ALTER TABLE tasks ADD COLUMN best_metric REAL")
        if "best_branch" not in task_cols:
            self._conn.execute("ALTER TABLE tasks ADD COLUMN best_branch TEXT")
        if "best_sha" not in task_cols:
            self._conn.execute("ALTER TABLE tasks ADD COLUMN best_sha TEXT")
        if "runner" not in task_cols:
            self._conn.execute("ALTER TABLE tasks ADD COLUMN runner TEXT NOT NULL DEFAULT 'pi'")
        if "thread_id" not in task_cols:
            self._conn.execute("ALTER TABLE tasks ADD COLUMN thread_id TEXT")
        if "dedupe_key" not in task_cols:
            self._conn.execute("ALTER TABLE tasks ADD COLUMN dedupe_key TEXT")
        state_cols = {
            str(r["name"])
            for r in self._conn.execute("PRAGMA table_info(system_state)").fetchall()
        }
        for column in ("improver_probation_until", "improver_rollback_sha", "improver_baseline_json"):
            if column not in state_cols:
                self._conn.execute(f"ALTER TABLE system_state ADD COLUMN {column} TEXT")
        if "status" in task_cols:
            self._conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS tasks_dedupe_active "
                "ON tasks(dedupe_key) WHERE dedupe_key IS NOT NULL "
                "AND status IN ('draft', 'ready', 'in_progress')"
            )

        cols = {
            str(r["name"])
            for r in self._conn.execute("PRAGMA table_info(attempts)").fetchall()
        }
        if "metric_value" not in cols:
            self._conn.execute("ALTER TABLE attempts ADD COLUMN metric_value REAL")
        if "skills_used" not in cols:
            self._conn.execute("ALTER TABLE attempts ADD COLUMN skills_used TEXT NOT NULL DEFAULT '[]'")
        if "diagnostic" not in cols:
            self._conn.execute("ALTER TABLE attempts ADD COLUMN diagnostic TEXT")
        if "reflected" not in cols:
            self._conn.execute("ALTER TABLE attempts ADD COLUMN reflected INTEGER NOT NULL DEFAULT 0")
        self._ensure_attempts_runner_columns_locked()

    def _ensure_attempts_runner_columns_locked(self) -> None:
        """Widen `attempts.role` and add `thread_id`; SQLite cannot ALTER a CHECK, so rebuild the table once."""
        row = self._conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attempts'"
        ).fetchone()
        sql = str(row["sql"] or "") if row is not None else ""
        if not sql:
            return
        if "'t3'" in sql and "thread_id" in sql:
            return
        self._conn.executescript(
            """
            CREATE TABLE attempts_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_id TEXT NOT NULL REFERENCES tasks(id),
                role TEXT NOT NULL CHECK (role IN (
                    'planner', 'builder', 'improver', 't3', 'ephemeral', 'claude', 'opencode'
                )),
                pi_session_id TEXT,
                session_jsonl_path TEXT,
                thread_id TEXT,
                summary TEXT NOT NULL,
                git_branch TEXT,
                git_sha TEXT,
                cost_usd REAL NOT NULL DEFAULT 0.0,
                outcome TEXT NOT NULL CHECK (
                    outcome IN ('pushed', 'decomposed', 'failed_verify', 'deferred_approval',
                                'timed_out', 'errored', 'reaped')
                ),
                verify_output TEXT,
                metric_value REAL,
                skills_used TEXT NOT NULL DEFAULT '[]',
                diagnostic TEXT,
                reflected INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            INSERT INTO attempts_new (
                id, task_id, role, pi_session_id, session_jsonl_path, summary,
                git_branch, git_sha, cost_usd, outcome, verify_output, metric_value,
                skills_used, diagnostic, reflected, created_at
            )
            SELECT id, task_id, role, pi_session_id, session_jsonl_path, summary,
                   git_branch, git_sha, cost_usd, outcome, verify_output, metric_value,
                   COALESCE(skills_used, '[]'), diagnostic, COALESCE(reflected, 0), created_at
            FROM attempts;
            DROP TABLE attempts;
            ALTER TABLE attempts_new RENAME TO attempts;
            """
        )

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def validate_repo(self, repo: str) -> str:
        cleaned = repo.strip().strip("/")
        if not cleaned or ".." in Path(cleaned).parts:
            raise ValueError(f"Invalid repository path: {repo!r}")
        if cleaned not in self.allowed_repos:
            raise ValueError(
                f"Repository {cleaned!r} is not in ALLOWED_REPOS ({sorted(self.allowed_repos)})."
            )
        return cleaned

    @staticmethod
    def validate_runner(runner: RunnerName | str) -> RunnerName:
        cleaned = str(runner).strip().lower()
        if cleaned not in ("pi", "t3", "claude", "opencode"):
            raise ValueError(f"Invalid runner: {runner!r} (use pi, t3, claude or opencode).")
        return cleaned  # type: ignore[return-value]

    def get_state(self) -> SystemState:
        today = _local_date_str()
        with self._lock, self._conn:
            row = self._conn.execute("SELECT * FROM system_state WHERE id = 1").fetchone()
            assert row is not None
            if row["spend_date"] != today:
                self._conn.execute(
                    """
                    UPDATE system_state
                    SET spent_today_usd = 0.0, spend_date = ?, updated_at = ?
                    WHERE id = 1
                    """,
                    (today, _iso(_utc_now())),
                )
                row = self._conn.execute("SELECT * FROM system_state WHERE id = 1").fetchone()
                assert row is not None
            return SystemState(
                mode=row["mode"],
                daily_budget_usd=float(row["daily_budget_usd"]),
                spent_today_usd=float(row["spent_today_usd"]),
                spend_date=row["spend_date"],
                last_good_sha=row["last_good_sha"] if "last_good_sha" in row.keys() else None,
                upgrade_runs=int(row["upgrade_runs"]) if "upgrade_runs" in row.keys() else 0,
                upgrade_failures=(
                    int(row["upgrade_failures"]) if "upgrade_failures" in row.keys() else 0
                ),
            )

    def set_last_good_sha(self, sha: str) -> SystemState:
        with self._lock, self._conn:
            self._conn.execute(
                """
                UPDATE system_state
                SET last_good_sha = ?, upgrade_runs = 0, upgrade_failures = 0, updated_at = ?
                WHERE id = 1
                """,
                (sha.strip(), _iso(_utc_now())),
            )
        return self.get_state()

    def clear_last_good_sha(self) -> SystemState:
        with self._lock, self._conn:
            self._conn.execute(
                """
                UPDATE system_state
                SET last_good_sha = NULL, upgrade_runs = 0, upgrade_failures = 0, updated_at = ?
                WHERE id = 1
                """,
                (_iso(_utc_now()),),
            )
        return self.get_state()

    def record_post_upgrade_outcome(self, *, succeeded: bool) -> str | None:
        """
        Tracks runtime health of the active Brain self-upgrade. If the first 2 task attempts
        after a self-upgrade fail with 0 successes, clears probation and returns `last_good_sha`
        for automatic git rollback + daemon restart. Once a post-upgrade attempt succeeds (or the
        2-attempt window passes without 2/2 failures), clears `last_good_sha` so unrelated future
        restarts never roll back to an old commit.
        """
        with self._lock, self._conn:
            st = self.get_state()
            if not st.last_good_sha:
                return None
            runs = st.upgrade_runs + 1
            fails = st.upgrade_failures + (0 if succeeded else 1)
            now = _iso(_utc_now())
            if fails >= 2 and runs == fails:
                rollback_sha = st.last_good_sha
                self._conn.execute(
                    """
                    UPDATE system_state
                    SET last_good_sha = NULL, upgrade_runs = 0, upgrade_failures = 0, updated_at = ?
                    WHERE id = 1
                    """,
                    (now,),
                )
                return rollback_sha
            if succeeded or runs >= 2:
                self._conn.execute(
                    """
                    UPDATE system_state
                    SET last_good_sha = NULL, upgrade_runs = 0, upgrade_failures = 0, updated_at = ?
                    WHERE id = 1
                    """,
                    (now,),
                )
                return None
            self._conn.execute(
                """
                UPDATE system_state
                SET upgrade_runs = ?, upgrade_failures = ?, updated_at = ?
                WHERE id = 1
                """,
                (runs, fails, now),
            )
            return None

    def set_mode(self, mode: Mode) -> SystemState:
        if mode not in ("ASSIST", "AUTONOMOUS"):
            raise ValueError(f"Invalid mode: {mode!r}")
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE system_state SET mode = ?, updated_at = ? WHERE id = 1",
                (mode, _iso(_utc_now())),
            )
        return self.get_state()

    def add_spend(self, cost_usd: float) -> SystemState:
        if cost_usd <= 0:
            return self.get_state()
        with self._lock, self._conn:
            self.get_state()
            self._conn.execute(
                """
                UPDATE system_state
                SET spent_today_usd = spent_today_usd + ?, updated_at = ?
                WHERE id = 1
                """,
                (float(cost_usd), _iso(_utc_now())),
            )
        return self.get_state()

    def _next_task_id(self, kind: TaskKind) -> str:
        prefix = "SG" if kind == "goal" else "PRB"
        rows = self._conn.execute(
            "SELECT id FROM tasks WHERE id LIKE ?", (f"{prefix}-%",)
        ).fetchall()
        max_num = 0
        for row in rows:
            suffix = str(row["id"]).removeprefix(f"{prefix}-").split(".")[0]
            if suffix.isdigit():
                max_num = max(max_num, int(suffix))
        return f"{prefix}-{max_num + 1}"

    def upsert_task(
        self,
        *,
        kind: TaskKind,
        repo: str,
        title: str,
        spec: str,
        task_id: str | None = None,
        parent_id: str | None = None,
        mode: Mode | str | None = None,
        metric_target: str | None = None,
        verify_cmd: str | None = None,
        priority: int = 50,
        child_strategy: ChildStrategy | None = None,
        runner: RunnerName | str | None = None,
        thread_id: str | None = None,
        dedupe_key: str | None = None,
        ready: bool | None = None,
    ) -> TaskRow:
        cleaned_repo = self.validate_repo(repo)
        if kind not in ("goal", "problem"):
            raise ValueError(f"Invalid task kind: {kind!r}")
        normalized_runner = self.validate_runner(runner) if runner is not None else None
        normalized_mode: Mode | None = None
        if mode is not None and str(mode).strip():
            upper_mode = str(mode).strip().upper()
            if upper_mode not in ("ASSIST", "AUTONOMOUS"):
                raise ValueError(f"Invalid task mode: {mode!r}")
            normalized_mode = upper_mode  # type: ignore[assignment]
        if child_strategy is not None and child_strategy not in ("all", "any"):
            raise ValueError(f"Invalid child_strategy: {child_strategy!r}")
        cleaned_metric = metric_target.strip() if metric_target and metric_target.strip() else None
        cleaned_verify = verify_cmd.strip() if verify_cmd and verify_cmd.strip() else None
        cleaned_dedupe = dedupe_key.strip() if dedupe_key and dedupe_key.strip() else None
        if kind == "goal" and not cleaned_metric:
            raise ValueError("Goals require a non-empty metric_target.")

        with self._lock, self._conn:
            if cleaned_dedupe is not None and not task_id:
                active = self._conn.execute(
                    """
                    SELECT * FROM tasks
                    WHERE dedupe_key = ? AND status IN ('draft', 'ready', 'in_progress')
                    """,
                    (cleaned_dedupe,),
                ).fetchone()
                if active is not None:
                    return self._row_to_task(active)
            state = self.get_state()
            resolved_id = (task_id or "").strip() or self._next_task_id(kind)
            if not _TASK_ID_RE.fullmatch(resolved_id) or ".." in resolved_id:
                raise ValueError(f"Invalid task id: {resolved_id!r}")
            existing = self._conn.execute(
                "SELECT * FROM tasks WHERE id = ?", (resolved_id,)
            ).fetchone()

            if normalized_mode is not None:
                resolved_mode: Mode = normalized_mode
            elif (
                existing is not None
                and "mode" in existing.keys()
                and existing["mode"] in ("ASSIST", "AUTONOMOUS")
            ):
                resolved_mode = existing["mode"]
            elif parent_id:
                parent_row = self._conn.execute(
                    "SELECT mode FROM tasks WHERE id = ?", (parent_id,)
                ).fetchone()
                if (
                    parent_row is not None
                    and "mode" in parent_row.keys()
                    and parent_row["mode"] in ("ASSIST", "AUTONOMOUS")
                ):
                    resolved_mode = parent_row["mode"]
                else:
                    resolved_mode = state.mode
            else:
                resolved_mode = state.mode

            if existing is not None and existing["status"] == "in_progress":
                if ready is not None:
                    raise ValueError(f"Cannot change status of in_progress task {resolved_id!r}.")
                status: TaskStatus = "in_progress"
            elif ready is True:
                status = "ready"
            elif ready is False:
                status = "draft"
            elif existing is not None:
                status = existing["status"]
            else:
                status = "ready" if state.mode == "AUTONOMOUS" else "draft"

            resolved_strategy: ChildStrategy = (
                child_strategy
                if child_strategy is not None
                else (existing["child_strategy"] if existing is not None else "all")
            )
            resolved_runner: RunnerName = (
                normalized_runner
                if normalized_runner is not None
                else (str(existing["runner"]) if existing is not None and "runner" in existing.keys() else "pi")  # type: ignore[assignment]
            )
            resolved_dedupe = (
                cleaned_dedupe
                if cleaned_dedupe is not None
                else (
                    existing["dedupe_key"]
                    if existing is not None and "dedupe_key" in existing.keys()
                    else None
                )
            )
            now = _iso(_utc_now())
            if existing is None:
                try:
                    self._conn.execute(
                        """
                        INSERT INTO tasks (
                            id, parent_id, kind, mode, repo, title, spec, metric_target,
                            verify_cmd, status, priority, strike_count, child_strategy,
                            runner, thread_id, dedupe_key, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            resolved_id,
                            parent_id,
                            kind,
                            resolved_mode,
                            cleaned_repo,
                            title.strip(),
                            spec.strip(),
                            cleaned_metric,
                            cleaned_verify,
                            status,
                            int(priority),
                            resolved_strategy,
                            resolved_runner,
                            thread_id,
                            resolved_dedupe,
                            now,
                            now,
                        ),
                    )
                except sqlite3.IntegrityError:
                    active = self._conn.execute(
                        """
                        SELECT * FROM tasks
                        WHERE dedupe_key = ? AND status IN ('draft', 'ready', 'in_progress')
                        """,
                        (resolved_dedupe,),
                    ).fetchone()
                    if active is None:
                        raise
                    return self._row_to_task(active)
            else:
                self._conn.execute(
                    """
                    UPDATE tasks
                    SET parent_id = ?, kind = ?, mode = ?, repo = ?, title = ?, spec = ?,
                        metric_target = ?, verify_cmd = ?, status = ?, priority = ?,
                        child_strategy = ?, runner = ?, thread_id = ?, dedupe_key = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        parent_id if parent_id is not None else existing["parent_id"],
                        kind,
                        resolved_mode,
                        cleaned_repo,
                        title.strip(),
                        spec.strip(),
                        cleaned_metric if metric_target is not None else existing["metric_target"],
                        cleaned_verify if verify_cmd is not None else existing["verify_cmd"],
                        status,
                        int(priority),
                        resolved_strategy,
                        resolved_runner,
                        thread_id if thread_id is not None else existing["thread_id"],
                        resolved_dedupe,
                        now,
                        resolved_id,
                    ),
                )
            return self.get_task(resolved_id)

    def get_task(self, task_id: str) -> TaskRow:
        with self._lock:
            row = self._conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if row is None:
                raise KeyError(f"Task {task_id!r} not found")
            return self._row_to_task(row)

    def list_tasks(
        self, status: TaskStatus | None = None, mode: Mode | None = None
    ) -> list[TaskRow]:
        with self._lock:
            clauses: list[str] = []
            params: list[Any] = []
            if status:
                clauses.append("status = ?")
                params.append(status)
            if mode:
                clauses.append("mode = ?")
                params.append(mode)
            where = f"WHERE {' AND '.join(clauses)} " if clauses else ""
            rows = self._conn.execute(
                f"SELECT * FROM tasks {where}ORDER BY priority ASC, created_at ASC",
                tuple(params),
            ).fetchall()
            return [self._row_to_task(r) for r in rows]

    def get_thread_binding(self, repo: str) -> ThreadRow | None:
        """The long-lived thread the brain continues for this repo, if one is bound."""
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM threads WHERE repo = ?", (repo.strip().strip("/"),)
            ).fetchone()
            return self._row_to_thread(row) if row is not None else None

    def list_thread_bindings(self) -> list[ThreadRow]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM threads ORDER BY updated_at DESC").fetchall()
            return [self._row_to_thread(r) for r in rows]

    def set_thread_binding(
        self,
        *,
        repo: str,
        runner: RunnerName | str,
        thread_id: str,
        project_id: str | None = None,
        title: str = "",
        worktree_path: str | None = None,
        branch: str = "",
        last_sequence: int | None = None,
    ) -> ThreadRow:
        """Bind (or re-bind) one repo to one thread. The runner continues it instead of opening a new one."""
        cleaned_repo = repo.strip().strip("/")
        cleaned_runner = self.validate_runner(runner)
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO threads (
                    repo, runner, thread_id, project_id, title, worktree_path, branch,
                    last_sequence, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(repo) DO UPDATE SET
                    runner = excluded.runner,
                    thread_id = excluded.thread_id,
                    project_id = excluded.project_id,
                    title = excluded.title,
                    worktree_path = excluded.worktree_path,
                    branch = excluded.branch,
                    last_sequence = excluded.last_sequence,
                    updated_at = excluded.updated_at
                """,
                (
                    cleaned_repo,
                    cleaned_runner,
                    thread_id,
                    project_id,
                    title,
                    worktree_path,
                    branch,
                    last_sequence,
                    _iso(_utc_now()),
                ),
            )
            row = self._conn.execute(
                "SELECT * FROM threads WHERE repo = ?", (cleaned_repo,)
            ).fetchone()
            assert row is not None
            return self._row_to_thread(row)

    def clear_thread_binding(self, repo: str) -> None:
        with self._lock, self._conn:
            self._conn.execute("DELETE FROM threads WHERE repo = ?", (repo.strip().strip("/"),))

    # ------------------------------------------------------------------ timers

    def add_timer(
        self,
        *,
        kind: TimerKind | str,
        title: str,
        prompt_spec: str,
        action: TimerAction | str = "check",
        cron_expr: str | None = None,
        run_at: datetime | None = None,
        timezone_name: str | None = None,
        repo: str | None = None,
        mode: Mode | str = "ASSIST",
        verify_cmd: str | None = None,
        max_cost_usd: float | None = None,
        created_by: str = "owner",
        task_id: str | None = None,
        chain_count: int = 0,
    ) -> TimerRow:
        """Create a due-time row. A schedule needs `cron_expr`; a follow-up needs `run_at`."""
        kind_value = str(kind).strip().lower()
        if kind_value not in ("followup", "schedule"):
            raise ValueError(f"Invalid timer kind: {kind!r}")
        action_value = str(action).strip().lower()
        if action_value not in ("task", "check"):
            raise ValueError(f"Invalid timer action: {action!r}")
        mode_value = str(mode).strip().upper()
        if mode_value not in ("ASSIST", "AUTONOMOUS"):
            raise ValueError(f"Invalid timer mode: {mode!r}")
        if created_by not in ("owner", "agent"):
            raise ValueError(f"Invalid timer creator: {created_by!r}")
        cleaned_title = " ".join(str(title).split())
        cleaned_prompt = str(prompt_spec).strip()
        if not cleaned_title or not cleaned_prompt:
            raise ValueError("a timer needs a title and a prompt")
        cleaned_repo = self.validate_repo(repo) if repo else None
        cleaned_verify = verify_cmd.strip() if verify_cmd and verify_cmd.strip() else None
        tz_name, _ = schedule.resolve_timezone(timezone_name)

        if kind_value == "schedule":
            if not cron_expr or not cron_expr.strip():
                raise ValueError("a schedule needs a cron expression")
            next_run = schedule.next_occurrence(cron_expr, tz_name)
        else:
            if run_at is None:
                raise ValueError("a follow-up needs a run time")
            next_run = run_at if run_at.tzinfo else run_at.replace(tzinfo=timezone.utc)
            next_run = next_run.astimezone(timezone.utc)
        now = _iso(_utc_now())
        timer_id = f"TM-{uuid.uuid4().hex[:8]}"
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO timers (
                    id, kind, action, cron_expr, timezone, next_run_at, repo, mode, title,
                    prompt_spec, verify_cmd, max_cost_usd, created_by, status, task_id,
                    chain_count, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
                """,
                (
                    timer_id,
                    kind_value,
                    action_value,
                    (cron_expr or "").strip() or None,
                    tz_name,
                    schedule.iso_utc(next_run),
                    cleaned_repo,
                    mode_value,
                    cleaned_title,
                    cleaned_prompt,
                    cleaned_verify,
                    float(max_cost_usd) if max_cost_usd is not None else None,
                    created_by,
                    task_id,
                    int(chain_count),
                    now,
                    now,
                ),
            )
            row = self._conn.execute("SELECT * FROM timers WHERE id = ?", (timer_id,)).fetchone()
            assert row is not None
            return self._row_to_timer(row)

    def list_timers(self, status: TimerStatus | None = None) -> list[TimerRow]:
        with self._lock:
            if status is None:
                rows = self._conn.execute(
                    "SELECT * FROM timers ORDER BY next_run_at ASC, created_at ASC"
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM timers WHERE status = ? ORDER BY next_run_at ASC",
                    (status,),
                ).fetchall()
            return [self._row_to_timer(r) for r in rows]

    def get_timer(self, timer_id: str) -> TimerRow:
        with self._lock:
            row = self._conn.execute("SELECT * FROM timers WHERE id = ?", (timer_id,)).fetchone()
            if row is None:
                raise KeyError(f"Timer {timer_id!r} not found")
            return self._row_to_timer(row)

    def cancel_timer(self, timer_id: str) -> TimerRow | None:
        with self._lock, self._conn:
            row = self._conn.execute("SELECT * FROM timers WHERE id = ?", (timer_id,)).fetchone()
            if row is None:
                return None
            self._conn.execute(
                "UPDATE timers SET status = 'done', updated_at = ? WHERE id = ?",
                (_iso(_utc_now()), timer_id),
            )
            updated = self._conn.execute("SELECT * FROM timers WHERE id = ?", (timer_id,)).fetchone()
            assert updated is not None
            return self._row_to_timer(updated)

    def fire_due_timers(self, now: datetime | None = None) -> list[TimerRow]:
        """Atomically mark due timers `firing` and advance schedules to their next slot.

        The caller must finish each timer (`finish_timer`) after acting on it. A schedule that has no next
        occurrence, and a one-shot follow-up, end `done` once their work is done.
        """
        moment = now or _utc_now()
        now_iso = _iso(moment)
        fired: list[TimerRow] = []
        with self._lock, self._conn:
            rows = self._conn.execute(
                """
                SELECT * FROM timers
                WHERE status = 'active' AND next_run_at <= ?
                ORDER BY next_run_at ASC, created_at ASC
                """,
                (now_iso,),
            ).fetchall()
            for row in rows:
                timer = self._row_to_timer(row)
                if timer.kind == "schedule" and timer.cron_expr:
                    try:
                        nxt = schedule.next_occurrence(
                            timer.cron_expr, timer.timezone, after=moment
                        )
                    except ValueError:
                        self._conn.execute(
                            "UPDATE timers SET status = 'done', updated_at = ? WHERE id = ?",
                            (now_iso, timer.id),
                        )
                        fired.append(timer)
                        continue
                    self._conn.execute(
                        "UPDATE timers SET status = 'firing', next_run_at = ?, updated_at = ? WHERE id = ?",
                        (schedule.iso_utc(nxt), now_iso, timer.id),
                    )
                else:
                    self._conn.execute(
                        "UPDATE timers SET status = 'firing', updated_at = ? WHERE id = ?",
                        (now_iso, timer.id),
                    )
                fired.append(timer)
        return fired

    def finish_timer(self, timer_id: str, *, keep_active: bool = True) -> TimerRow | None:
        """After a fired timer has acted: a schedule goes back to `active`, a follow-up to `done`."""
        with self._lock, self._conn:
            row = self._conn.execute("SELECT * FROM timers WHERE id = ?", (timer_id,)).fetchone()
            if row is None:
                return None
            timer = self._row_to_timer(row)
            if timer.status == "done":
                status = "done"
            else:
                status = "active" if (timer.kind == "schedule" and keep_active) else "done"
            self._conn.execute(
                "UPDATE timers SET status = ?, updated_at = ? WHERE id = ?",
                (status, _iso(_utc_now()), timer_id),
            )
            updated = self._conn.execute("SELECT * FROM timers WHERE id = ?", (timer_id,)).fetchone()
            assert updated is not None
            return self._row_to_timer(updated)

    def recover_firing_timers(self, *, max_age_seconds: int = 1800) -> list[str]:
        """A crash between firing and finishing leaves `firing`; after a grace period, retry the timer."""
        cutoff = _iso(_utc_now() - timedelta(seconds=max_age_seconds))
        with self._lock, self._conn:
            rows = self._conn.execute(
                "SELECT id FROM timers WHERE status = 'firing' AND updated_at <= ?",
                (cutoff,),
            ).fetchall()
            ids = [str(r["id"]) for r in rows]
            for timer_id in ids:
                self._conn.execute(
                    "UPDATE timers SET status = 'active', updated_at = ? WHERE id = ?",
                    (_iso(_utc_now()), timer_id),
                )
            return ids

    def requeue_firing_timer(self, timer_id: str) -> None:
        """Return an interrupted `firing` timer to `active` so a clean restart does not drop a reminder."""
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE timers SET status = 'active', updated_at = ? WHERE id = ? AND status = 'firing'",
                (_iso(_utc_now()), timer_id),
            )

    def count_agent_followups(self, task_id: str | None) -> int:
        with self._lock:
            if task_id is None:
                row = self._conn.execute(
                    "SELECT COUNT(*) AS cnt FROM timers WHERE task_id IS NULL AND created_by = 'agent'"
                ).fetchone()
            else:
                row = self._conn.execute(
                    "SELECT COUNT(*) AS cnt FROM timers WHERE task_id = ? AND created_by = 'agent'",
                    (task_id,),
                ).fetchone()
            return int(row["cnt"]) if row is not None else 0

    def reap_stale_leases(self, now: datetime | None = None) -> list[str]:
        now_dt = now or _utc_now()
        now_iso = _iso(now_dt)
        reaped: list[str] = []
        with self._lock, self._conn:
            rows = self._conn.execute(
                """
                SELECT * FROM tasks
                WHERE status = 'in_progress' AND lease_until IS NOT NULL AND lease_until < ?
                """,
                (now_iso,),
            ).fetchall()
            for row in rows:
                task_id = str(row["id"])
                reaped.append(task_id)
                role: WorkerRole = "builder" if row["verify_cmd"] else "planner"
                self._record_attempt_locked(
                    task_id=task_id,
                    role=role,
                    summary="Worker lease expired before completion; reaped by reconciler.",
                    outcome="reaped",
                    cost_usd=0.0,
                    now_iso=now_iso,
                )
        return reaped

    def reap_orphaned_tasks(self, now: datetime | None = None) -> list[str]:
        """On daemon startup no prior worker is alive: return any `in_progress` tasks to `ready` immediately."""
        now_iso = _iso(now or _utc_now())
        reaped: list[str] = []
        with self._lock, self._conn:
            rows = self._conn.execute(
                "SELECT id, verify_cmd FROM tasks WHERE status = 'in_progress'"
            ).fetchall()
            for row in rows:
                task_id = str(row["id"])
                reaped.append(task_id)
                role: WorkerRole = "builder" if row["verify_cmd"] else "planner"
                self._record_attempt_locked(
                    task_id=task_id,
                    role=role,
                    summary="Daemon restarted while task was in progress; returned to ready.",
                    outcome="reaped",
                    cost_usd=0.0,
                    now_iso=now_iso,
                )
        return reaped

    def claim_next_task(
        self,
        *,
        lease_seconds: int = 1200,
        task_id: str | None = None,
        mode: Mode | None = None,
        now: datetime | None = None,
    ) -> TaskRow | None:
        now_dt = now or _utc_now()
        now_iso = _iso(now_dt)
        lease_iso = _iso(now_dt + timedelta(seconds=lease_seconds))
        with self._lock, self._conn:
            busy_repos = {
                str(r["repo"])
                for r in self._conn.execute(
                    "SELECT repo FROM tasks WHERE status = 'in_progress'"
                ).fetchall()
            }
            if task_id is not None:
                row = self._conn.execute(
                    "SELECT * FROM tasks WHERE id = ?", (task_id,)
                ).fetchone()
                if (
                    row is None
                    or row["status"] in ("in_progress", "done")
                    or int(row["strike_count"]) >= 3
                    or str(row["repo"]) in busy_repos
                ):
                    return None
            else:
                mode_clause = "AND mode = ? " if mode is not None else ""
                mode_params: tuple[Any, ...] = (mode,) if mode is not None else ()
                row = self._conn.execute(
                    f"""
                    SELECT * FROM tasks
                    WHERE status = 'ready'
                      {mode_clause}AND strike_count < 3
                      AND repo NOT IN (SELECT repo FROM tasks WHERE status = 'in_progress')
                    ORDER BY CASE WHEN kind = 'problem' THEN 0 ELSE 1 END ASC,
                             priority ASC,
                             created_at ASC
                    LIMIT 1
                    """,
                    mode_params,
                ).fetchone()
                if row is None:
                    return None

            claimed_id = str(row["id"])
            self._conn.execute(
                """
                UPDATE tasks
                SET status = 'in_progress', lease_until = ?, updated_at = ?
                WHERE id = ?
                """,
                (lease_iso, now_iso, claimed_id),
            )
            return self.get_task(claimed_id)

    def finish_attempt(
        self,
        *,
        task_id: str,
        role: WorkerRole,
        summary: str,
        outcome: AttemptOutcome,
        cost_usd: float = 0.0,
        pi_session_id: str | None = None,
        session_jsonl_path: str | None = None,
        git_branch: str | None = None,
        git_sha: str | None = None,
        verify_output: str | None = None,
        metric_value: float | None = None,
        skills_used: list[str] | None = None,
        diagnostic: str | None = None,
        thread_id: str | None = None,
        notify_owner: bool = True,
    ) -> TaskRow:
        now_iso = _iso(_utc_now())
        with self._lock, self._conn:
            if cost_usd > 0:
                self.add_spend(cost_usd)
            return self._record_attempt_locked(
                task_id=task_id,
                role=role,
                summary=summary,
                outcome=outcome,
                cost_usd=cost_usd,
                pi_session_id=pi_session_id,
                session_jsonl_path=session_jsonl_path,
                thread_id=thread_id,
                git_branch=git_branch,
                git_sha=git_sha,
                verify_output=verify_output,
                metric_value=metric_value,
                skills_used=skills_used,
                diagnostic=diagnostic,
                notify_owner=notify_owner,
                now_iso=now_iso,
            )

    def _record_attempt_locked(
        self,
        *,
        task_id: str,
        role: WorkerRole,
        summary: str,
        outcome: AttemptOutcome,
        cost_usd: float,
        now_iso: str,
        pi_session_id: str | None = None,
        session_jsonl_path: str | None = None,
        git_branch: str | None = None,
        git_sha: str | None = None,
        verify_output: str | None = None,
        metric_value: float | None = None,
        skills_used: list[str] | None = None,
        diagnostic: str | None = None,
        thread_id: str | None = None,
        notify_owner: bool = True,
    ) -> TaskRow:
        task = self.get_task(task_id)
        dedup_skills = list(dict.fromkeys(s.strip() for s in (skills_used or []) if s.strip()))
        self._conn.execute(
            """
            INSERT INTO attempts (
                task_id, role, pi_session_id, session_jsonl_path, thread_id, summary,
                git_branch, git_sha, cost_usd, outcome, verify_output,
                metric_value, skills_used, diagnostic, reflected, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (
                task_id,
                role,
                pi_session_id,
                session_jsonl_path,
                thread_id,
                summary,
                git_branch,
                git_sha,
                float(cost_usd),
                outcome,
                verify_output,
                float(metric_value) if metric_value is not None else None,
                json.dumps(dedup_skills),
                diagnostic.strip() if diagnostic and diagnostic.strip() else None,
                now_iso,
            ),
        )

        best_metric = task.best_metric
        best_branch = task.best_branch
        best_sha = task.best_sha

        if outcome == "pushed":
            new_status: TaskStatus = "done"
            strikes = task.strike_count
            if metric_value is not None and is_better_metric(
                task.metric_target, metric_value, best_metric
            ):
                best_metric = float(metric_value)
                best_branch = git_branch or best_branch
                best_sha = git_sha or best_sha
            elif best_branch is None and git_branch:
                best_branch = git_branch
                best_sha = git_sha
            metric_suffix = f" (metric={metric_value})" if metric_value is not None else ""
            if notify_owner:
                self._queue_outbox_locked(
                    kind="report",
                    task_id=task_id,
                    summary_spoken=(
                        f"Completed {task_id} ({task.title}) on branch "
                        f"{git_branch or f'brain/{task_id}'}{metric_suffix}."
                    ),
                    details={
                        "git_branch": git_branch,
                        "git_sha": git_sha,
                        "metric_value": metric_value,
                        "summary": summary,
                    },
                    now_iso=now_iso,
                )
        elif outcome == "decomposed":
            pending_children = self._conn.execute(
                "SELECT COUNT(*) AS cnt FROM tasks WHERE parent_id = ? AND status != 'done'",
                (task_id,),
            ).fetchone()
            has_pending = bool(pending_children and int(pending_children["cnt"]) > 0)
            new_status = "draft" if has_pending else "done"
            strikes = task.strike_count
        elif outcome == "deferred_approval":
            new_status = "draft"
            strikes = task.strike_count
        elif outcome == "reaped":
            new_status = "ready"
            strikes = task.strike_count
        else:
            strikes = task.strike_count + 1
            if strikes >= 3:
                new_status = "blocked"
                if notify_owner:
                    self._queue_outbox_locked(
                        kind="blocker",
                        task_id=task_id,
                        summary_spoken=f"Task {task_id} ({task.title}) is blocked after 3 failed attempts.",
                        details={"summary": summary, "verify_output": verify_output},
                        now_iso=now_iso,
                    )
            else:
                new_status = "ready"

        self._conn.execute(
            """
            UPDATE tasks
            SET status = ?, strike_count = ?, best_metric = ?, best_branch = ?, best_sha = ?,
                lease_until = NULL, updated_at = ?
            WHERE id = ?
            """,
            (new_status, strikes, best_metric, best_branch, best_sha, now_iso, task_id),
        )
        if task.parent_id:
            parent = self.get_task(task.parent_id)
            parent_target = parent.metric_target or task.metric_target
            p_metric = parent.best_metric
            p_branch = parent.best_branch
            p_sha = parent.best_sha
            if outcome == "pushed":
                if metric_value is not None and is_better_metric(
                    parent_target, metric_value, p_metric
                ):
                    p_metric = float(metric_value)
                    p_branch = git_branch or p_branch
                    p_sha = git_sha or p_sha
                elif p_branch is None and git_branch:
                    p_branch = git_branch
                    p_sha = git_sha

            if parent.child_strategy == "any":
                met_target = outcome == "pushed" and (
                    (metric_value is not None and check_metric_target(parent_target, metric_value))
                    if has_metric_comparator(parent_target)
                    else True
                )
                if met_target:
                    self._conn.execute(
                        """
                        UPDATE tasks
                        SET status = 'done', updated_at = ?
                        WHERE parent_id = ? AND status IN ('draft', 'ready')
                        """,
                        (now_iso, task.parent_id),
                    )
                    self._conn.execute(
                        """
                        UPDATE tasks
                        SET status = 'done', best_metric = ?, best_branch = ?, best_sha = ?,
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (p_metric, p_branch, p_sha, now_iso, task.parent_id),
                    )
                else:
                    active_or_done = self._conn.execute(
                        """
                        SELECT COUNT(*) AS cnt FROM tasks
                        WHERE parent_id = ? AND status != 'blocked'
                        """,
                        (task.parent_id,),
                    ).fetchone()
                    all_blocked = active_or_done is not None and int(active_or_done["cnt"]) == 0
                    self._conn.execute(
                        """
                        UPDATE tasks
                        SET status = CASE WHEN ? THEN 'blocked' ELSE status END,
                            best_metric = ?, best_branch = ?, best_sha = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            1 if all_blocked else 0,
                            p_metric,
                            p_branch,
                            p_sha,
                            now_iso,
                            task.parent_id,
                        ),
                    )
            elif outcome == "pushed":
                rem = self._conn.execute(
                    "SELECT COUNT(*) AS cnt FROM tasks WHERE parent_id = ? AND status != 'done'",
                    (task.parent_id,),
                ).fetchone()
                parent_done = rem is not None and int(rem["cnt"]) == 0
                self._conn.execute(
                    """
                    UPDATE tasks
                    SET status = CASE WHEN ? AND verify_cmd IS NULL THEN 'done' ELSE status END,
                        best_metric = ?, best_branch = ?, best_sha = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (1 if parent_done else 0, p_metric, p_branch, p_sha, now_iso, task.parent_id),
                )
        return self.get_task(task_id)

    def list_attempts(
        self, task_id: str | None = None, *, limit: int | None = None
    ) -> list[AttemptRow]:
        with self._lock:
            if task_id is not None:
                if limit is not None:
                    rows = list(
                        reversed(
                            self._conn.execute(
                                "SELECT * FROM attempts WHERE task_id = ? ORDER BY id DESC LIMIT ?",
                                (task_id, max(1, int(limit))),
                            ).fetchall()
                        )
                    )
                else:
                    rows = self._conn.execute(
                        "SELECT * FROM attempts WHERE task_id = ? ORDER BY id ASC", (task_id,)
                    ).fetchall()
            elif limit is not None:
                rows = list(
                    reversed(
                        self._conn.execute(
                            "SELECT * FROM attempts ORDER BY id DESC LIMIT ?",
                            (max(1, int(limit)),),
                        ).fetchall()
                    )
                )
            else:
                rows = self._conn.execute("SELECT * FROM attempts ORDER BY id ASC").fetchall()
            return [self._row_to_attempt(r) for r in rows]

    def existing_attempt_ids(self, attempt_ids: tuple[int, ...] | list[int]) -> set[int]:
        clean = sorted({int(i) for i in attempt_ids})
        if not clean:
            return set()
        placeholders = ",".join("?" for _ in clean)
        with self._lock:
            rows = self._conn.execute(
                f"SELECT id FROM attempts WHERE id IN ({placeholders})", tuple(clean)
            ).fetchall()
            return {int(r["id"]) for r in rows}

    def list_unreflected_attempts(self, limit: int = 20) -> list[AttemptRow]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM attempts
                WHERE reflected = 0 AND outcome != 'reaped'
                ORDER BY id ASC LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return [self._row_to_attempt(r) for r in rows]

    def mark_attempts_reflected(self, attempt_ids: list[int]) -> None:
        if not attempt_ids:
            return
        placeholders = ",".join("?" for _ in attempt_ids)
        with self._lock, self._conn:
            self._conn.execute(
                f"UPDATE attempts SET reflected = 1 WHERE id IN ({placeholders})",
                tuple(int(i) for i in attempt_ids),
            )

    # ------------------------------------------------------------------ traces

    def upsert_trace_run(self, row: TraceRunRow) -> None:
        """Insert one trace row, or refresh a row that a later layer filled in (friction, outcome, cost)."""
        now = row.created_at or _iso(_utc_now())
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO trace_runs (
                    trace_id, turn_id, source, surface, runner, repo, task_id, attempt_id,
                    outcome, friction_kind, causal_sig, latency_ms, ttfb_ms, tokens_in, tokens_out,
                    cost_usd, git_sha, prompt_sha, skills_used, user_input, output_summary,
                    trace_path, superseded_by, reflected, created_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(trace_id) DO UPDATE SET
                    outcome = excluded.outcome,
                    friction_kind = COALESCE(excluded.friction_kind, trace_runs.friction_kind),
                    causal_sig = CASE WHEN excluded.causal_sig != '' THEN excluded.causal_sig
                                      ELSE trace_runs.causal_sig END,
                    surface = CASE WHEN excluded.surface != '' THEN excluded.surface ELSE trace_runs.surface END,
                    latency_ms = COALESCE(excluded.latency_ms, trace_runs.latency_ms),
                    tokens_in = MAX(excluded.tokens_in, trace_runs.tokens_in),
                    tokens_out = MAX(excluded.tokens_out, trace_runs.tokens_out),
                    cost_usd = MAX(excluded.cost_usd, trace_runs.cost_usd),
                    output_summary = CASE WHEN excluded.output_summary != '' THEN excluded.output_summary
                                          ELSE trace_runs.output_summary END,
                    trace_path = CASE WHEN excluded.trace_path != '' THEN excluded.trace_path
                                      ELSE trace_runs.trace_path END,
                    superseded_by = COALESCE(excluded.superseded_by, trace_runs.superseded_by)
                """,
                (
                    row.trace_id,
                    row.turn_id,
                    row.source,
                    row.surface,
                    row.runner,
                    row.repo,
                    row.task_id,
                    row.attempt_id,
                    row.outcome,
                    row.friction_kind,
                    row.causal_sig,
                    row.latency_ms,
                    row.ttfb_ms,
                    row.tokens_in,
                    row.tokens_out,
                    row.cost_usd,
                    row.git_sha,
                    row.prompt_sha,
                    json.dumps(list(row.skills_used)),
                    row.user_input,
                    row.output_summary,
                    row.trace_path,
                    row.superseded_by,
                    row.reflected,
                    now,
                ),
            )
            # A re-indexed row keeps both FTS rows in step: delete then insert.
            self._conn.execute("DELETE FROM trace_fts WHERE trace_id = ?", (row.trace_id,))
            self._conn.execute(
                "INSERT INTO trace_fts (trace_id, user_input, output_summary, causal_sig) VALUES (?,?,?,?)",
                (row.trace_id, row.user_input, row.output_summary, row.causal_sig),
            )

    def get_trace_run(self, trace_id: str) -> TraceRunRow | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM trace_runs WHERE trace_id = ?", (trace_id,)
            ).fetchone()
            return self._row_to_trace_run(row) if row is not None else None

    def mark_trace_friction(
        self,
        trace_id: str,
        *,
        friction_kind: str,
        surface: str = "",
        causal_sig: str = "",
        outcome: str = "friction",
        superseded_by: str | None = None,
    ) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                """
                UPDATE trace_runs SET
                    outcome = ?, friction_kind = ?,
                    surface = CASE WHEN ? != '' THEN ? ELSE surface END,
                    causal_sig = CASE WHEN ? != '' THEN ? ELSE causal_sig END,
                    superseded_by = COALESCE(?, superseded_by)
                WHERE trace_id = ?
                """,
                (outcome, friction_kind, surface, surface, causal_sig, causal_sig, superseded_by, trace_id),
            )

    def list_trace_runs(
        self,
        *,
        limit: int = 40,
        outcome: str | None = None,
        surface: str | None = None,
        query: str | None = None,
        reflected: int | None = None,
        exclude_boards: bool = False,
    ) -> list[TraceRunRow]:
        where: list[str] = []
        params: list[Any] = []
        if outcome:
            where.append("outcome = ?")
            params.append(outcome)
        if surface:
            where.append("surface = ?")
            params.append(surface)
        if reflected is not None:
            where.append("reflected = ?")
            params.append(int(reflected))
        if exclude_boards:
            where.append("source != 'board'")
        if query:
            fts_query = _fts_phrase_query(query)
            if not fts_query:
                return []
            where.append("trace_id IN (SELECT trace_id FROM trace_fts WHERE trace_fts MATCH ?)")
            params.append(fts_query)
        sql = "SELECT * FROM trace_runs"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY created_at DESC LIMIT ?"
        params.append(max(1, min(limit, 1000)))
        with self._lock:
            rows = self._conn.execute(sql, tuple(params)).fetchall()
            return [self._row_to_trace_run(r) for r in rows]

    def count_unreflected_traces(self, *, exclude_boards: bool = True) -> int:
        sql = "SELECT COUNT(*) AS n FROM trace_runs WHERE reflected = 0"
        if exclude_boards:
            sql += " AND source != 'board'"
        with self._lock:
            row = self._conn.execute(sql).fetchone()
            return int(row["n"]) if row is not None else 0

    def mark_traces_reflected(self, trace_ids: list[str]) -> None:
        if not trace_ids:
            return
        placeholders = ",".join("?" for _ in trace_ids)
        with self._lock, self._conn:
            self._conn.execute(
                f"UPDATE trace_runs SET reflected = 1 WHERE trace_id IN ({placeholders})",
                tuple(trace_ids),
            )

    def delete_traces_before(self, day: str) -> int:
        with self._lock, self._conn:
            stale = [
                str(r["trace_id"])
                for r in self._conn.execute(
                    "SELECT trace_id FROM trace_runs WHERE substr(created_at, 1, 10) < ?", (day,)
                ).fetchall()
            ]
            self._conn.execute("DELETE FROM trace_runs WHERE substr(created_at, 1, 10) < ?", (day,))
            for trace_id in stale:
                self._conn.execute("DELETE FROM trace_fts WHERE trace_id = ?", (trace_id,))
            return len(stale)

    def trace_sha_stats(self) -> list[dict[str, Any]]:
        """Per-commit health, so a self-upgrade that quietly degrades is visible without asking the model."""
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT COALESCE(git_sha, 'unknown') AS sha,
                       COUNT(*) AS runs,
                       SUM(CASE WHEN outcome = 'ok' AND friction_kind IS NULL THEN 1 ELSE 0 END) AS ok,
                       SUM(CASE WHEN outcome = 'ok' AND friction_kind IS NOT NULL THEN 1 ELSE 0 END) AS friction,
                       SUM(CASE WHEN outcome NOT IN ('ok', 'cancelled') THEN 1 ELSE 0 END) AS failed,
                       COALESCE(SUM(cost_usd), 0.0) AS cost,
                       GROUP_CONCAT(latency_ms) AS latencies
                FROM trace_runs
                GROUP BY COALESCE(git_sha, 'unknown')
                ORDER BY MAX(created_at) DESC
                LIMIT 20
                """
            ).fetchall()
        stats: list[dict[str, Any]] = []
        for row in rows:
            latencies = sorted(
                int(v) for v in str(row["latencies"] or "").split(",") if v.strip().isdigit()
            )
            stats.append(
                {
                    "git_sha": str(row["sha"]),
                    "runs": int(row["runs"]),
                    "ok": int(row["ok"] or 0),
                    "friction": int(row["friction"] or 0),
                    "failed": int(row["failed"] or 0),
                    "cost_usd": float(row["cost"] or 0.0),
                    "p50_latency_ms": latencies[len(latencies) // 2] if latencies else None,
                }
            )
        return stats

    def get_skill(self, slug: str) -> SkillRow | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM skills WHERE slug = ?", (slug,)).fetchone()
            return self._row_to_skill(row) if row is not None else None

    def list_skills(self, status: SkillStatus | None = "active") -> list[SkillRow]:
        with self._lock:
            if status is not None:
                rows = self._conn.execute(
                    "SELECT * FROM skills WHERE status = ? ORDER BY slug ASC", (status,)
                ).fetchall()
            else:
                rows = self._conn.execute("SELECT * FROM skills ORDER BY slug ASC").fetchall()
            return [self._row_to_skill(r) for r in rows]

    def save_skill(
        self,
        *,
        slug: str,
        name: str,
        description: str,
        content: str,
        lesson: str,
        evidence_attempt_ids: list[int],
    ) -> SkillRow:
        now = _iso(_utc_now())
        sha = hashlib.sha256(content.encode("utf-8")).hexdigest()
        ev_json = json.dumps(sorted({int(i) for i in evidence_attempt_ids}))
        with self._lock, self._conn:
            existing = self.get_skill(slug)
            if existing is None:
                self._conn.execute(
                    """
                    INSERT INTO skills (
                        slug, name, description, version, sha256, status, content,
                        previous_content, lesson, evidence_attempt_ids,
                        loads_since_update, successes_since_update, failures_since_update,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, 1, ?, 'active', ?, NULL, ?, ?, 0, 0, 0, ?, ?)
                    """,
                    (slug, name, description, sha, content, lesson.strip(), ev_json, now, now),
                )
            else:
                prev_content = existing.content if existing.status == "active" else existing.previous_content
                next_ver = existing.version + 1
                self._conn.execute(
                    """
                    UPDATE skills
                    SET name = ?, description = ?, version = ?, sha256 = ?, status = 'active',
                        content = ?, previous_content = ?, lesson = ?, evidence_attempt_ids = ?,
                        loads_since_update = 0, successes_since_update = 0, failures_since_update = 0,
                        updated_at = ?
                    WHERE slug = ?
                    """,
                    (
                        name,
                        description,
                        next_ver,
                        sha,
                        content,
                        prev_content,
                        lesson.strip(),
                        ev_json,
                        now,
                        slug,
                    ),
                )
            saved = self.get_skill(slug)
            assert saved is not None
            return saved

    def retire_skill(self, slug: str) -> SkillRow:
        now = _iso(_utc_now())
        with self._lock, self._conn:
            existing = self.get_skill(slug)
            if existing is None:
                raise KeyError(f"Skill {slug!r} not found")
            self._conn.execute(
                "UPDATE skills SET status = 'retired', updated_at = ? WHERE slug = ?",
                (now, slug),
            )
            retired = self.get_skill(slug)
            assert retired is not None
            return retired

    def record_skill_usage(self, slugs: list[str], *, succeeded: bool) -> list[SkillRow]:
        """
        Records skill load outcome for each used skill. If a skill accumulates >= 2 failures
        with 0 successes since its creation/update, automatically rolls it back to `previous_content`
        (or retires it if no previous version exists) and returns the rolled-back SkillRows.
        """
        rolled_back: list[SkillRow] = []
        now = _iso(_utc_now())
        with self._lock, self._conn:
            for slug in dict.fromkeys(slugs):
                skill = self.get_skill(slug)
                if skill is None or skill.status != "active":
                    continue
                loads = skill.loads_since_update + 1
                succ = skill.successes_since_update + (1 if succeeded else 0)
                fail = skill.failures_since_update + (0 if succeeded else 1)
                if fail >= 2 and succ == 0:
                    if skill.previous_content:
                        prev_sha = hashlib.sha256(skill.previous_content.encode("utf-8")).hexdigest()
                        self._conn.execute(
                            """
                            UPDATE skills
                            SET content = previous_content, previous_content = NULL, sha256 = ?,
                                version = version + 1, loads_since_update = 0,
                                successes_since_update = 0, failures_since_update = 0, updated_at = ?
                            WHERE slug = ?
                            """,
                            (prev_sha, now, slug),
                        )
                    else:
                        self._conn.execute(
                            """
                            UPDATE skills
                            SET status = 'retired', loads_since_update = ?,
                                successes_since_update = ?, failures_since_update = ?, updated_at = ?
                            WHERE slug = ?
                            """,
                            (loads, succ, fail, now, slug),
                        )
                    updated = self.get_skill(slug)
                    assert updated is not None
                    rolled_back.append(updated)
                else:
                    self._conn.execute(
                        """
                        UPDATE skills
                        SET loads_since_update = ?, successes_since_update = ?,
                            failures_since_update = ?, updated_at = ?
                        WHERE slug = ?
                        """,
                        (loads, succ, fail, now, slug),
                    )
        return rolled_back

    # ------------------------------------------------------------ harness proposals

    def record_harness_proposal(
        self,
        *,
        surface: str,
        spec_hash: str,
        title: str,
        spec: str,
        predicted_fix: str,
        at_risk_regressions: str,
        baseline_fail_rate: float,
        baseline_runs: int,
        task_id: str | None = None,
    ) -> HarnessProposalRow:
        now = _iso(_utc_now())
        with self._lock, self._conn:
            cur = self._conn.execute(
                """
                INSERT INTO harness_proposals (
                    task_id, surface, spec_hash, title, spec, predicted_fix, at_risk_regressions,
                    baseline_fail_rate, baseline_runs, outcome, created_at, updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?, 'proposed', ?, ?)
                """,
                (
                    task_id,
                    surface,
                    spec_hash,
                    title,
                    spec,
                    predicted_fix,
                    at_risk_regressions,
                    baseline_fail_rate,
                    baseline_runs,
                    now,
                    now,
                ),
            )
            row = self._conn.execute(
                "SELECT * FROM harness_proposals WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
        assert row is not None
        return self._row_to_harness_proposal(row)

    def list_harness_proposals(
        self,
        *,
        limit: int = 10,
        surface: str | None = None,
        since_days: int | None = None,
    ) -> list[HarnessProposalRow]:
        where: list[str] = []
        params: list[Any] = []
        if surface:
            where.append("surface = ?")
            params.append(surface)
        if since_days is not None:
            where.append("created_at >= ?")
            params.append(_iso(_utc_now() - timedelta(days=since_days)))
        sql = "SELECT * FROM harness_proposals"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY created_at DESC LIMIT ?"
        params.append(max(1, min(limit, 200)))
        with self._lock:
            rows = self._conn.execute(sql, tuple(params)).fetchall()
        return [self._row_to_harness_proposal(row) for row in rows]

    def pushed_harness_proposals(self, *, limit: int = 20) -> list[HarnessProposalRow]:
        """Applied proposals whose prediction has not been checked yet."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM harness_proposals WHERE outcome = 'pushed' ORDER BY applied_at ASC LIMIT ?",
                (limit,),
            ).fetchall()
        return [self._row_to_harness_proposal(row) for row in rows]

    def set_harness_outcome(
        self,
        *,
        proposal_id: int | None = None,
        task_id: str | None = None,
        outcome: str,
        applied_sha: str | None = None,
        rollback_sha: str | None = None,
    ) -> list[HarnessProposalRow]:
        """Moves a proposal along; `applied_at` is the window the falsifiability check reads from."""
        if proposal_id is None and task_id is None:
            return []
        now = _iso(_utc_now())
        sets = ["outcome = ?", "updated_at = ?"]
        params: list[Any] = [outcome, now]
        if applied_sha is not None:
            sets += ["applied_sha = ?", "applied_at = ?"]
            params += [applied_sha, now]
        if rollback_sha is not None:
            sets.append("rollback_sha = ?")
            params.append(rollback_sha)
        where = "id = ?" if proposal_id is not None else "task_id = ?"
        target = proposal_id if proposal_id is not None else task_id
        params.append(target)
        with self._lock, self._conn:
            ids = {
                int(row["id"])
                for row in self._conn.execute(
                    f"SELECT id FROM harness_proposals WHERE {where}", (target,)
                ).fetchall()
            }
            if ids:
                self._conn.execute(
                    f"UPDATE harness_proposals SET {', '.join(sets)} WHERE {where}", tuple(params)
                )
        return [row for row in self.list_harness_proposals(limit=200) if row.id in ids]

    def surface_run_stats(self, surface: str, *, since: str | None = None, limit: int = 50) -> tuple[int, int]:
        """`(failed or friction, total)` runs on one surface: what the proposal promised to move."""
        where = ["surface = ?"]
        params: list[Any] = [surface]
        if since:
            where.append("created_at >= ?")
            params.append(since)
        sql = (
            "SELECT COUNT(*) AS total, "
            "SUM(CASE WHEN outcome != 'ok' OR friction_kind IS NOT NULL THEN 1 ELSE 0 END) AS fails "
            f"FROM (SELECT * FROM trace_runs WHERE {' AND '.join(where)} "
            "ORDER BY created_at DESC LIMIT ?)"
        )
        params.append(max(1, limit))
        with self._lock:
            row = self._conn.execute(sql, tuple(params)).fetchone()
        return (int(row["fails"] or 0), int(row["total"] or 0)) if row is not None else (0, 0)

    @staticmethod
    def _row_to_harness_proposal(row: sqlite3.Row) -> HarnessProposalRow:
        keys = row.keys()
        return HarnessProposalRow(
            id=int(row["id"]),
            task_id=row["task_id"],
            surface=str(row["surface"]),
            spec_hash=str(row["spec_hash"]),
            title=str(row["title"]),
            spec=str(row["spec"]),
            predicted_fix=str(row["predicted_fix"] or ""),
            at_risk_regressions=str(row["at_risk_regressions"] or ""),
            baseline_fail_rate=float(row["baseline_fail_rate"] or 0.0),
            baseline_runs=int(row["baseline_runs"] or 0),
            outcome=str(row["outcome"]),
            applied_at=row["applied_at"] if "applied_at" in keys else None,
            applied_sha=row["applied_sha"] if "applied_sha" in keys else None,
            rollback_sha=row["rollback_sha"] if "rollback_sha" in keys else None,
            created_at=str(row["created_at"] or ""),
            updated_at=str(row["updated_at"] or ""),
        )

    def skill_lift_counts(self, slug: str, *, since: str) -> tuple[tuple[int, int, float], tuple[int, int, float]]:
        """`(ok, total, avg_cost)` with this skill loaded, and on the same repos without it.

        The baseline is what the same repositories did *without* the skill in the window, so a skill that
        changes nothing looks like one: the Lin et al. filter, and the reason a placebo can be retired.
        """
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT a.task_id, a.outcome, a.cost_usd, a.skills_used, t.repo
                FROM attempts a JOIN tasks t ON t.id = a.task_id
                WHERE a.role = 'builder' AND a.created_at >= ?
                """,
                (since,),
            ).fetchall()
        loaded_repos: set[str] = set()
        with_skill: list[tuple[int, float]] = []
        baseline: list[tuple[int, float]] = []
        for row in rows:
            used = slug in json.loads(row["skills_used"] or "[]")
            if used:
                loaded_repos.add(str(row["repo"]))
        for row in rows:
            ok = 1 if row["outcome"] in ("pushed", "decomposed", "deferred_approval") else 0
            cost = float(row["cost_usd"] or 0.0)
            if slug in json.loads(row["skills_used"] or "[]"):
                with_skill.append((ok, cost))
            elif str(row["repo"]) in loaded_repos:
                baseline.append((ok, cost))
        return _counts(with_skill), _counts(baseline)

    def compute_meta_utility(self, *, days: int = 7) -> dict[str, float]:
        """The Improver's own scorecard over a rolling window: pass rate, friction, cost and turns per task.

        Computed from `attempts` and `trace_runs` each time, so it needs no ledger of its own and cannot drift
        from what the board actually did.
        """
        since = _iso(_utc_now() - timedelta(days=days))
        with self._lock:
            builders = self._conn.execute(
                "SELECT id, task_id, outcome FROM attempts WHERE role = 'builder' AND created_at >= ? "
                "ORDER BY id ASC",
                (since,),
            ).fetchall()
            done = self._conn.execute(
                "SELECT id FROM tasks WHERE status = 'done' AND updated_at >= ?", (since,)
            ).fetchall()
            turns = self._conn.execute(
                "SELECT outcome, friction_kind FROM trace_runs "
                "WHERE created_at >= ? AND source IN ('voice', 'ask')",
                (since,),
            ).fetchall()
        first: dict[str, str] = {}
        per_task_turns: dict[str, int] = {}
        for row in builders:
            per_task_turns[str(row["task_id"])] = per_task_turns.get(str(row["task_id"]), 0) + 1
            first.setdefault(str(row["task_id"]), str(row["outcome"]))
        done_ids = {str(row["id"]) for row in done}
        costs: list[float] = []
        if done_ids:
            with self._lock:
                placeholders = ",".join("?" for _ in done_ids)
                rows = self._conn.execute(
                    f"SELECT task_id, SUM(cost_usd) AS spent FROM attempts "
                    f"WHERE task_id IN ({placeholders}) GROUP BY task_id",
                    tuple(done_ids),
                ).fetchall()
            costs = [float(row["spent"] or 0.0) for row in rows]
        attempted = len(first)
        return {
            "first_attempt_pass_rate": (
                sum(1 for outcome in first.values() if outcome in ("pushed", "decomposed")) / attempted
                if attempted
                else 0.0
            ),
            "friction_per_100_turns": (
                100.0
                * sum(1 for row in turns if row["outcome"] != "ok" or row["friction_kind"] is not None)
                / len(turns)
                if turns
                else 0.0
            ),
            "median_usd_per_solved_task": _median(costs),
            "median_turns_per_solved_task": _median(
                [float(per_task_turns.get(task_id, 0)) for task_id in done_ids]
            ),
            "attempted_tasks": float(attempted),
            "turns": float(len(turns)),
            "solved_tasks": float(len(done_ids)),
        }

    def start_improver_probation(
        self, *, rollback_sha: str, baseline_json: str, until_iso: str
    ) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE system_state SET improver_probation_until = ?, improver_rollback_sha = ?, "
                "improver_baseline_json = ?, updated_at = ? WHERE id = 1",
                (until_iso, rollback_sha, baseline_json, _iso(_utc_now())),
            )

    def improver_probation(self) -> dict[str, str] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT improver_probation_until, improver_rollback_sha, improver_baseline_json "
                "FROM system_state WHERE id = 1"
            ).fetchone()
        if row is None or not row["improver_probation_until"]:
            return None
        return {
            "until": str(row["improver_probation_until"]),
            "rollback_sha": str(row["improver_rollback_sha"] or ""),
            "baseline_json": str(row["improver_baseline_json"] or "{}"),
        }

    def clear_improver_probation(self) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE system_state SET improver_probation_until = NULL, improver_rollback_sha = NULL, "
                "improver_baseline_json = NULL, updated_at = ? WHERE id = 1",
                (_iso(_utc_now()),),
            )

    def subscribe_outbox(self, callback: Callable[[OutboxRow], None]) -> None:
        """Called for every newly queued outbox row; the server turns it into a voice event."""
        self._outbox_subscribers.append(callback)

    def _notify_outbox(self, row: OutboxRow) -> None:
        for callback in list(self._outbox_subscribers):
            try:
                callback(row)
            except Exception:
                pass  # a subscriber must never fail the write that queued the item

    def queue_outbox(
        self,
        *,
        kind: OutboxKind,
        summary_spoken: str,
        task_id: str | None = None,
        resume_session_id: str | None = None,
        details: dict[str, Any] | None = None,
    ) -> OutboxRow:
        with self._lock, self._conn:
            return self._queue_outbox_locked(
                kind=kind,
                summary_spoken=summary_spoken,
                task_id=task_id,
                resume_session_id=resume_session_id,
                details=details or {},
                now_iso=_iso(_utc_now()),
            )

    def _queue_outbox_locked(
        self,
        *,
        kind: OutboxKind,
        summary_spoken: str,
        now_iso: str,
        task_id: str | None = None,
        resume_session_id: str | None = None,
        details: dict[str, Any] | None = None,
    ) -> OutboxRow:
        outbox_id = f"OB-{uuid.uuid4().hex[:8]}"
        self._conn.execute(
            """
            INSERT INTO outbox (id, kind, task_id, resume_session_id, summary_spoken, details_json, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)
            """,
            (
                outbox_id,
                kind,
                task_id,
                resume_session_id,
                summary_spoken.strip(),
                json.dumps(details or {}),
                now_iso,
            ),
        )
        row = self._conn.execute("SELECT * FROM outbox WHERE id = ?", (outbox_id,)).fetchone()
        assert row is not None
        outbox_row = self._row_to_outbox(row)
        self._notify_outbox(outbox_row)
        return outbox_row

    def get_outbox(self, outbox_id: str) -> OutboxRow | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM outbox WHERE id = ?", (outbox_id,)).fetchone()
            return self._row_to_outbox(row) if row is not None else None

    def mark_outbox_spoken(self, outbox_id: str) -> OutboxRow | None:
        """The voice took the item; only a still-queued row changes, so a late ack cannot undo an approval."""
        with self._lock, self._conn:
            row = self._conn.execute("SELECT * FROM outbox WHERE id = ?", (outbox_id,)).fetchone()
            if row is None:
                return None
            if row["status"] == "queued":
                self._conn.execute(
                    "UPDATE outbox SET status = 'spoken' WHERE id = ?", (outbox_id,)
                )
            updated = self._conn.execute("SELECT * FROM outbox WHERE id = ?", (outbox_id,)).fetchone()
            assert updated is not None
            return self._row_to_outbox(updated)

    def list_outbox(self, limit: int = 200) -> list[OutboxRow]:
        """Queued approvals first, then newest: the order the dashboard draws."""
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM outbox
                ORDER BY CASE WHEN kind = 'approval_request' AND status = 'queued' THEN 0 ELSE 1 END ASC,
                         created_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return [self._row_to_outbox(r) for r in rows]

    def count_outbox(
        self, *, status: OutboxStatus | None = None, kind: OutboxKind | None = None
    ) -> int:
        clauses: list[str] = []
        params: list[Any] = []
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        if kind is not None:
            clauses.append("kind = ?")
            params.append(kind)
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._lock:
            row = self._conn.execute(
                f"SELECT COUNT(*) AS cnt FROM outbox{where}", tuple(params)
            ).fetchone()
            return int(row["cnt"]) if row is not None else 0

    def drain_digest(self) -> tuple[list[OutboxRow], OutboxRow | None]:
        """Marks queued non-approval items as spoken and returns them plus the oldest pending approval."""
        with self._lock, self._conn:
            rows = self._conn.execute(
                "SELECT * FROM outbox WHERE status = 'queued' ORDER BY created_at ASC"
            ).fetchall()
            items = [self._row_to_outbox(r) for r in rows]
            reports = [item for item in items if item.kind != "approval_request"]
            approvals = [item for item in items if item.kind == "approval_request"]
            for item in reports:
                self._conn.execute(
                    "UPDATE outbox SET status = 'spoken' WHERE id = ?", (item.id,)
                )
            return reports, (approvals[0] if approvals else None)

    def resolve_approval(self, outbox_id: str, approved: bool) -> OutboxRow | None:
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT * FROM outbox WHERE id = ?", (outbox_id,)
            ).fetchone()
            if row is None:
                return None
            new_status: OutboxStatus = "approved" if approved else "rejected"
            self._conn.execute(
                "UPDATE outbox SET status = ? WHERE id = ?", (new_status, outbox_id)
            )
            if row["task_id"] and approved:
                self._conn.execute(
                    "UPDATE tasks SET status = 'ready', updated_at = ? WHERE id = ?",
                    (_iso(_utc_now()), row["task_id"]),
                )
            updated = self._conn.execute(
                "SELECT * FROM outbox WHERE id = ?", (outbox_id,)
            ).fetchone()
            assert updated is not None
            return self._row_to_outbox(updated)

    def get_unconsumed_approved_outbox(self, task_id: str) -> OutboxRow | None:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM outbox
                WHERE task_id = ? AND kind = 'approval_request' AND status = 'approved'
                ORDER BY created_at DESC
                """,
                (task_id,),
            ).fetchall()
            for row in rows:
                try:
                    details = json.loads(row["details_json"] or "{}")
                except Exception:
                    details = {}
                if not details.get("consumed"):
                    return self._row_to_outbox(row)
            return None

    def mark_outbox_consumed(self, outbox_id: str) -> None:
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT details_json FROM outbox WHERE id = ?", (outbox_id,)
            ).fetchone()
            if row is None:
                return
            try:
                details = json.loads(row["details_json"] or "{}")
            except Exception:
                details = {}
            details["consumed"] = True
            self._conn.execute(
                "UPDATE outbox SET details_json = ? WHERE id = ?",
                (json.dumps(details), outbox_id),
            )

    @staticmethod
    def _row_to_task(row: sqlite3.Row) -> TaskRow:
        keys = set(row.keys())
        return TaskRow(
            id=str(row["id"]),
            parent_id=row["parent_id"],
            kind=row["kind"],
            repo=str(row["repo"]),
            title=str(row["title"]),
            spec=str(row["spec"]),
            metric_target=row["metric_target"],
            verify_cmd=row["verify_cmd"],
            status=row["status"],
            priority=int(row["priority"]),
            strike_count=int(row["strike_count"]),
            lease_until=row["lease_until"],
            created_at=str(row["created_at"]),
            updated_at=str(row["updated_at"]),
            mode=(
                row["mode"]
                if "mode" in keys and row["mode"] in ("ASSIST", "AUTONOMOUS")
                else "AUTONOMOUS"
            ),
            child_strategy=(
                row["child_strategy"]
                if "child_strategy" in keys and row["child_strategy"] in ("all", "any")
                else "all"
            ),
            runner=(
                row["runner"]
                if "runner" in keys and row["runner"] in ("pi", "t3", "claude", "opencode")
                else "pi"
            ),
            thread_id=row["thread_id"] if "thread_id" in keys else None,
            best_metric=(
                float(row["best_metric"])
                if "best_metric" in keys and row["best_metric"] is not None
                else None
            ),
            best_branch=row["best_branch"] if "best_branch" in keys else None,
            best_sha=row["best_sha"] if "best_sha" in keys else None,
            dedupe_key=row["dedupe_key"] if "dedupe_key" in keys else None,
        )

    @staticmethod
    def _row_to_attempt(row: sqlite3.Row) -> AttemptRow:
        keys = set(row.keys())
        raw_skills = row["skills_used"] if "skills_used" in keys else "[]"
        try:
            parsed_skills = tuple(str(x) for x in json.loads(raw_skills or "[]"))
        except Exception:
            parsed_skills = ()
        return AttemptRow(
            id=int(row["id"]),
            task_id=str(row["task_id"]),
            role=row["role"],
            pi_session_id=row["pi_session_id"],
            session_jsonl_path=row["session_jsonl_path"],
            summary=str(row["summary"]),
            git_branch=row["git_branch"],
            git_sha=row["git_sha"],
            cost_usd=float(row["cost_usd"]),
            outcome=row["outcome"],
            verify_output=row["verify_output"],
            created_at=str(row["created_at"]),
            metric_value=(
                float(row["metric_value"])
                if "metric_value" in keys and row["metric_value"] is not None
                else None
            ),
            skills_used=parsed_skills,
            diagnostic=row["diagnostic"] if "diagnostic" in keys else None,
            reflected=bool(row["reflected"]) if "reflected" in keys else False,
            thread_id=row["thread_id"] if "thread_id" in keys else None,
        )

    @staticmethod
    def _row_to_trace_run(row: sqlite3.Row) -> TraceRunRow:
        keys = set(row.keys())
        try:
            skills = tuple(str(x) for x in json.loads(str(row["skills_used"] or "[]")))
        except Exception:
            skills = ()
        return TraceRunRow(
            trace_id=str(row["trace_id"]),
            turn_id=str(row["turn_id"] or ""),
            source=str(row["source"]),
            surface=str(row["surface"] or ""),
            runner=str(row["runner"] or ""),
            repo=str(row["repo"] or ""),
            task_id=row["task_id"],
            attempt_id=(
                int(row["attempt_id"]) if "attempt_id" in keys and row["attempt_id"] is not None else None
            ),
            outcome=str(row["outcome"]),
            friction_kind=row["friction_kind"],
            causal_sig=str(row["causal_sig"] or ""),
            latency_ms=(
                int(row["latency_ms"]) if "latency_ms" in keys and row["latency_ms"] is not None else None
            ),
            ttfb_ms=int(row["ttfb_ms"]) if "ttfb_ms" in keys and row["ttfb_ms"] is not None else None,
            tokens_in=int(row["tokens_in"] or 0),
            tokens_out=int(row["tokens_out"] or 0),
            cost_usd=float(row["cost_usd"] or 0.0),
            git_sha=str(row["git_sha"] or ""),
            prompt_sha=str(row["prompt_sha"] or ""),
            skills_used=skills,
            user_input=str(row["user_input"] or ""),
            output_summary=str(row["output_summary"] or ""),
            trace_path=str(row["trace_path"] or ""),
            superseded_by=row["superseded_by"],
            reflected=int(row["reflected"] or 0),
            created_at=str(row["created_at"] or ""),
        )

    @staticmethod
    def _row_to_thread(row: sqlite3.Row) -> ThreadRow:
        raw_sequence = row["last_sequence"] if "last_sequence" in row.keys() else None
        return ThreadRow(
            repo=str(row["repo"]),
            runner=str(row["runner"]) if row["runner"] in ("pi", "t3", "claude", "opencode") else "t3",  # type: ignore[arg-type]
            thread_id=str(row["thread_id"]),
            project_id=row["project_id"] if "project_id" in row.keys() else None,
            title=str(row["title"] or ""),
            worktree_path=row["worktree_path"] if "worktree_path" in row.keys() else None,
            branch=str(row["branch"] or ""),
            last_sequence=int(raw_sequence) if raw_sequence is not None else None,
            updated_at=str(row["updated_at"]),
        )

    @staticmethod
    def _row_to_timer(row: sqlite3.Row) -> TimerRow:
        keys = set(row.keys())
        return TimerRow(
            id=str(row["id"]),
            kind=row["kind"],
            action=row["action"] if "action" in keys else "check",
            cron_expr=row["cron_expr"] if "cron_expr" in keys else None,
            timezone=str(row["timezone"] or "UTC"),
            next_run_at=str(row["next_run_at"]),
            repo=row["repo"] if "repo" in keys else None,
            mode=row["mode"] if "mode" in keys and row["mode"] in ("ASSIST", "AUTONOMOUS") else "ASSIST",
            title=str(row["title"]),
            prompt_spec=str(row["prompt_spec"]),
            verify_cmd=row["verify_cmd"] if "verify_cmd" in keys else None,
            max_cost_usd=(
                float(row["max_cost_usd"])
                if "max_cost_usd" in keys and row["max_cost_usd"] is not None
                else None
            ),
            created_by=str(row["created_by"] or "owner"),
            status=row["status"] if "status" in keys else "active",
            task_id=row["task_id"] if "task_id" in keys else None,
            chain_count=int(row["chain_count"]) if "chain_count" in keys else 0,
            created_at=str(row["created_at"]),
            updated_at=str(row["updated_at"]),
        )

    @staticmethod
    def _row_to_skill(row: sqlite3.Row) -> SkillRow:
        try:
            ev_ids = tuple(int(x) for x in json.loads(row["evidence_attempt_ids"] or "[]"))
        except Exception:
            ev_ids = ()
        return SkillRow(
            slug=str(row["slug"]),
            name=str(row["name"]),
            description=str(row["description"]),
            version=int(row["version"]),
            sha256=str(row["sha256"]),
            status=row["status"],
            content=str(row["content"]),
            previous_content=row["previous_content"],
            lesson=str(row["lesson"]),
            evidence_attempt_ids=ev_ids,
            loads_since_update=int(row["loads_since_update"]),
            successes_since_update=int(row["successes_since_update"]),
            failures_since_update=int(row["failures_since_update"]),
            created_at=str(row["created_at"]),
            updated_at=str(row["updated_at"]),
        )

    @staticmethod
    def _row_to_outbox(row: sqlite3.Row) -> OutboxRow:
        return OutboxRow(
            id=str(row["id"]),
            kind=row["kind"],
            task_id=row["task_id"],
            resume_session_id=row["resume_session_id"],
            summary_spoken=str(row["summary_spoken"]),
            details_json=str(row["details_json"]),
            status=row["status"],
            created_at=str(row["created_at"]),
        )

    def db_health(self) -> dict[str, int]:
        """SQLite file sizes and page counts for the dashboard's DB health view."""
        def _size(p: Path) -> int:
            try:
                return p.stat().st_size
            except OSError:
                return 0

        def _pragma(name: str) -> int:
            row = self._conn.execute(f"PRAGMA {name}").fetchone()
            return int(row[0]) if row is not None else 0

        wal_path = Path(f"{self.db_path}-wal")
        shm_path = Path(f"{self.db_path}-shm")
        with self._lock:
            page_count = _pragma("page_count")
            freelist_count = _pragma("freelist_count")
            page_size = _pragma("page_size")
        return {
            "db_bytes": _size(self.db_path),
            "wal_bytes": _size(wal_path),
            "shm_bytes": _size(shm_path),
            "page_count": page_count,
            "freelist_count": freelist_count,
            "page_size": page_size,
        }
