# Jarvis

One repository, four apps. The **voice layer** (`jarvis-voice`, Pipecat) talks to the user and hands work to
agents: coding to T3 Code (or Claude Code or OpenCode when named), everything else to **the brain** (`brain`), the daemon
that always runs with it. The **dashboard** (`apps/dashboard`, Next.js + Pipecat UI) shows the brain's board and live
voice telemetry in the browser, and **Connect** (`Jarvis.app`, SwiftUI) brings another Mac's mic and speaker over the
network. No wake word. Jarvis stays thin: it routes and relays; the work, tools and memory live in each app's or agent's
own harness. Architecture: `docs/architecture.md`. Choices with known limits: `docs/DECISIONS.md`. Setup: `README.md`.

## Commands

- Production is a checkout, not a package: `curl -fsSL https://sangdth.github.io/jarvis/install.sh | sh`
  (`site/install.sh`: uv, clone into `~/Projects/jarvis`, `uv sync`, `~/.local/bin/jarvis` shim, `jarvis init`).
  An edit or `git pull` plus `jarvis start` is live; `jarvis --version` names the running branch and commit (`+dirty`).
  Commands: `jarvis`, `jarvis serve [--meeting|--connect X]`, `jarvis start|stop|logs` (launchd 24/7 service),
  `jarvis pair` / `jarvis devices`, `jarvis meeting`, `jarvis connect [claude|opencode|pi]`,
  `jarvis health|status|board|tasks|add|mode|research|improve|traces|timers|remind|schedule` (`--url` for remote),
  `jarvis dashboard`, `jarvis init`, `jarvis enroll`. One listens at a time (`~/.config/jarvis/jarvis.lock`).
- Needs: nothing extra for the brain; T3 Code on loopback (`t3 serve --mode desktop` auto-started on `:3773`);
  OpenCode 2's service only when named; Node 22 + `pnpm` for building/running the web dashboard.
- Test: `uv run pytest` and `pnpm --dir apps/dashboard test` (`just test` runs both).
- Lint & types: `uv run ruff check src apps packages tests scripts`, `uv run mypy`, and
  `pnpm --dir apps/dashboard check` (`just lint` runs all).
- Build the dashboard: `pnpm --dir apps/dashboard build` (supervised on `:8644`; `jarvis dashboard` opens it).
- Benchmarks: `uv run python scripts/bench_intent.py` (≥97%) and `uv run python scripts/bench_routing.py` (≥95%).
- Landing page: `site/index.html`, published by `.github/workflows/pages.yml` on push to master touching `site/`.

## Repository layout

| Path                           | What lives there                                                          |
| :----------------------------- | :------------------------------------------------------------------------ |
| `apps/voice/src/jarvis_voice/` | voice layer (`jarvis-voice`): ear, speech check, executive model, watchers|
| `apps/brain/src/brain/`        | brain (`brain`): board, reconciler, `pi` workers, HTTP/SSE/WS server      |
| `apps/dashboard/`              | web dashboard (Next.js + Pipecat UI): BFF routes, live flow, x-ray, board |
| `apps/connect/`                | Connect app (`Jarvis.app`, SwiftUI): served at `/Jarvis.app.zip`          |
| `packages/jarvis-core/`        | shared core: `REPO_ROOT`/`JARVIS_HOME`, `.env`, tokens, devices, `SOUL.md`|
| `src/jarvis/`                  | `jarvis` CLI: dispatch, `init`, `dashboard`, launchd, supervisor          |
| `schemas/`                     | cross-language contracts (`schemas/openapi.json`, see `schemas/README.md`)|

Each language keeps its native workspace (`pyproject.toml` + `uv.lock`, `apps/dashboard/package.json` + `pnpm-lock.yaml`).
`justfile` is the one task runner, `mise.toml` pins the toolchains.

## Where to fix "Jarvis"

Paths are inside `apps/voice/src/jarvis_voice/` unless they name another app. Read `[User Transcript]` in the log first.

| Symptom                                   | Where                                                               |
| :---------------------------------------- | :------------------------------------------------------------------ |
| Doesn't react to something said           | `executive_filter.py` `INTENT_QUESTION`, Laya `jarvis-intent`       |
| Mute / unmute phrase missed               | `state.py` `_MUTE_PATTERNS`, `_UNMUTE_PATTERNS`                     |
| Which model answered, corrections         | `~/.config/jarvis/feedback/intent.jsonl`, `feedback.py`             |
| Heard right, reached the model wrong      | `[Cleanup]` log, `prompts.py` `CLEANUP_PROMPT`, `cleanup.py`        |
| Reacts, but the reply is wrong            | `prompts.py` `JARVIS_EXECUTIVE_SYSTEM_PROMPT`, `languages.json`     |
| Says the user's name too often            | `prompts.py` rule 9, `soul.py` `render_soul`, user's `SOUL.md`      |
| Lists sessions wrong, no titles           | `agent_tools.py` `list_sessions`, `prompts.py` rule 10              |
| Says something wrong about an agent       | `brain_client.py` / `pi_adapter.py` `_surface` call sites           |
| Retold agent turn is long or odd          | `prompts.py` `AGENT_REPORT_PROMPT`, `state.py` `_retell`            |
| Wrong agent gets a task                   | `agents.json` `role`, `prompts.py` `agent_roster`                   |
| Brain runs nothing overnight              | `apps/brain/src/brain/reconciler.py`, `DEFAULT_MODE`                |
| Brain spends too much, or stops           | `db.py` budget breaker, `config.py` `max_*_cost_usd`, `_run_pi`     |
| Dashboard shows nothing / auth fails      | `apps/dashboard/lib/server/`, `telemetry.py`, `jarvis dashboard`    |
| Reminder or scheduled check never fires   | `schedule.py`, `db.py` `fire_due_timers`, `reconciler.py`           |
| Work finished but Jarvis said nothing     | `server.py` `_deliver_outbox`, `brain_client.py` `_events_loop`     |
| Worker repeats itself / forgets fact      | `memory.py`, `_finalize_attempt_artifacts`, `run_skill_improver`    |
| `jarvis` starts a second brain            | `src/jarvis/cli.py` (`hold_lock`: one mic, one brain)               |
| Answer or stop hits the wrong agent       | `server.py` `pending_approval_future`, each runner `interrupt`      |
| Correction runs as a second task          | `agent_tools.py` `send` (`replace`), `server.py` `handle_create_run`|
| "Still waiting" timing or wording         | `remind_while_busy`, `waiting_lines.py`, `WAITING_PROMPT`           |
| Brain runs, approvals, stop               | `brain_client.py` `BrainClientAdapter`, `server.py`                 |
| Which runner a turn takes                 | `apps/brain/src/brain/orchestrator.py` `route`, `runners/`          |
| T3 Code threads, approvals, stop          | `apps/brain/src/brain/runners/t3.py` (auto-starts `t3 serve`)       |
| `jarvis connect <agent>`, sessions        | `sessions.py` `CodingSessionAdapter`, `main.py` `pick_session`      |
| Pi windows                                | `pi_adapter.py` `PiAdapter`, `defaults/pi/jarvis.ts`                |
| Beeps, muted queue, unmute digest         | `state.py` `JarvisState`                                            |
| Mic, Whisper, interruptions               | `main.py` pipeline, `voice_gates.py`                                |
| Hears itself / "Mic is silent" log        | `mac_audio.py` `MacVoiceAudio`, `SILENT_MIC_WARNING` (Multi-Output) |
| Other Mac / Connect app audio or pairing  | `remote_audio.py`, `apps/connect/src/AudioRelay.swift`, `Ear.accept`|
| Meeting call audio in or out              | `mac_audio.py` `MeetingAudioBridge`, `meet_voice.py`, `jarvis.js`   |
| Drops my voice / guest naming             | `[Speaker] score=`, `SPEAKER_THRESHOLD`, `SpeakerBeliefTracker`     |
| Cut off, splits sentence, or slow reply   | `SMART_TURN`, `SpeakerVerifiedWhisperSTT`, `[Latency]`, `latency.py`|
| Screen unseen, voice emotion, or memory   | `screen.py`, `ElevenLabsDialogueTTSService`, `memory.py` (Mem0)     |
| Model names, keys                         | `config.py`, `~/.config/jarvis/.env`, `defaults/env.example`        |

## Rules

- **Speech check & routing benchmarks.** Edits to `INTENT_QUESTION`, `FILTER_MODEL` or `LAYA_MODEL` require quoting
  `scripts/bench_intent.py` before/after (≥97%); new real-use misses become cases there. Edits to agent `role`,
  `agent_roster` or the system prompt require `scripts/bench_routing.py` before/after (≥95%).
- **Gateway & dashboard auth.** On `BrainServer` (`:8643`), every route except `/health` and client bootstrap
  (`/client.py`, `/Jarvis.app.zip`, `/install-app`, `POST /v1/pair/request`, `POST /v1/pair`) requires the owner token
  (`BRAIN_API_KEY` or `brain_token`; `REMOTE_TOKEN` overrides on `/ws`); paired device secrets (`devices.json` SHA-256)
  work only on `/ws` and `GET /v1/status`, and browser `Origin` headers are rejected (403). The Next.js dashboard BFF
  (`:8644`, blocked in Seatbelt) gates all `/api/*` routes with an `HttpOnly` HMAC cookie (`jarvis dashboard` mints a
  30s single-use bootstrap ticket; Tailscale/LAN signs in once) and proxies `:8643` server-to-server.
- **Thin layer, one orchestrator.** Voice routes every task to `brain` (the only agent in `agents.json`).
  `BrainOrchestrator.route` picks `EphemeralPiRunner`, `T3Runner`, `ClaudeRunner`/`OpenCodeRunner` (using the user's
  own Claude/T3 settings), or the board; new work types belong in `apps/brain/src/brain/runners/`.
- **The checkout is the runtime.** `supervisor.py` runs `brain`, `voice`, and `next start` (`apps/dashboard`) together.
  `jarvis start` syncs, builds `apps/dashboard` and `Jarvis.app`, kicks launchd, and opens the dashboard.
- **Sessions & projects.** `BrainClientAdapter` and `PiAdapter` share `CodingSessionAdapter` (`GET /v1/sessions`,
  `POST /v1/connect`; never switch mid-turn). Repos 1–2 levels under `projects_dir` (`SOUL.md`, default `~/Projects`)
  populate the prompt; `T3Runner` continues a repo's bound/newest idle thread or starts one with `"Sync with the master
  branch first. Then: <task>"`. `jarvis connect [t3|claude|opencode|pi]` pins one session as the default for the run;
  Pi uses open windows via `~/.config/jarvis/pi` (`0700`) and never auto-answers Pi dialogs.
- **All state lives in `JARVIS_HOME`** (`jarvis_core/home.py`, gitignored in a checkout; `~/.config/jarvis` when
  installed; one-mic lock always in `~/.config/jarvis/jarvis.lock`): `.env`, `agents.json`, `devices.json`, `SOUL.md`
  (tone + `projects_dir`, name stays Jarvis), optional `SYSTEM.md` (`## Cleanup`), `owner_voice.npy`, `models/`,
  `memory/` (local Mem0 + Qdrant + Ollama `bge-m3`, `MEM0_TELEMETRY=False`), `screen/` (only on `look_at_screen` /
  `include_screen`, `owner_only` in meetings), `feedback/intent.jsonl`, `brain/`, and `brain_token`.
- **"Stop" stops work (`stop_agent`); "shut up" / "be quiet" / "im đi" mutes (`BEEP_ONLY`), keeping agents working.**
- **Approvals and questions never go through an LLM** (spoken verbatim); only finished turns (`is_report`) are retold
  in first person (~10 words, `AGENT_REPORT_PROMPT`), never naming internal agents unless asked.
- **Timers and outbox delivery are code, not prompt.** Five-field cron in its IANA zone (`fire_due_timers`), skipping
  missed slots; `ASSIST` speaks queued outbox items (`POST /v1/outbox/{id}/spoken`), `AUTONOMOUS` holds them quiet.
- **User's `LANGUAGE` (`en` or `vi`) for speech; English for agent tasks/answers.** Waiting lines come from
  `EXECUTIVE_MODEL` (6 per task, refilled at 4) over `languages.json` base lines.
- **Meeting mode (`JarvisState.meeting`, switchable by master voice):** tags `[User]` / `[Room]`, buffers room speech
  until "Jarvis", blocks guest `answer_agent`/`stop_agent`/`replace`, gates guest tasks on `MEETING_GUESTS=ask`, skips
  memory, and exposes `add_comment` / `read_comments` (`JARVIS_HOME/meeting/<date>.md`).
- **Models & voice:** `EXECUTIVE_MODEL` (thinking on), `LAYA_MODEL` (`jarvis-intent` first, `FILTER_MODEL` parallel
  fallback), `EXTRACTION_MODEL` (thinking off), `CLEANUP_MODEL` (thinking off), ElevenLabs `eleven_v4_turbo` Dialogue,
  and `MASTER_CHECK=true` by default (`SpeakerVerifiedWhisperSTT` + `ExternalUserTurnStrategies`).
- **Tests:** Mock HTTP and SDKs in unit tests; live agent checks go in throwaway scripts, never `tests/`.

## Later, not now

- Pi as a routable agent in `agents.json`, and Codex as a runner or T3 provider.
- Parked ideas from Hex: `docs/research/hex-notes.md`. Transcript vector search only if lexical matching falls short.
