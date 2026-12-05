# apps/dashboard — Jarvis Web Dashboard (Next.js + Pipecat UI)

Live observability and operator console for Jarvis's voice pipeline (`apps/voice`) and brain (`apps/brain`), built on Next.js, shadcn/ui (`base-nova`), and [Pipecat UI](https://ui.pipecat.ai/docs).

## Architecture

- **Server-side BFF (`lib/server/`, `app/api/`):** Next.js Route Handlers run on the host Mac (`0.0.0.0:8644` by default, supervised by `jarvis`), authenticate browsers via an `HttpOnly` HMAC-signed session cookie (`jarvis_dash_session`), proxy `/v1/*` and `/v1/telemetry/events` to `BrainServer` (`127.0.0.1:8643`) server-to-server, and read confined local files (`SOUL.md`, `speakers/speakers.json`, `sessions/**/*.jsonl`, `memory/progress/*.md`, `logs/jarvis.err.log`). `brain_token` never reaches browser JavaScript unless typed once into the login screen over Tailscale/LAN.
- **Zero-prompt host CLI launch:** `jarvis dashboard` mints a 30-second single-use HMAC ticket (`/api/auth/callback?ticket=...`) that sets the session cookie and opens `/`.
- **Controlled Pipecat UI views:** Because `jarvis-voice` uses local `AVAudioEngine` + raw PCM `/ws` rather than browser WebRTC RTVI, the UI renders props-driven Pipecat UI components (`Graph`, `GraphNode`, `NodeGroup`, `NodeWire`, `ConversationView`, `TextInputView`, `DuplexTimelineView`, `Metric`, `ClientStatusValue`) and shadcn `Trace` over Jarvis's SSE telemetry stream.

## Panes

| Key | Pane        | What it shows                                                                      |
| :-- | :---------- | :--------------------------------------------------------------------------------- |
| `1` | Live Flow   | 5-stage pipeline graph (`EAR/IO` -> `BRAIN`) with live pulses and node inspector   |
| `2` | Payload     | `Voice Ctx`, `Runner`, `Retell`, `Pi Session` transcript + `/v1/ask` command input |
| `3` | Tasks       | Task DAG tree, strike badges, convergence chart, and task detail sheet             |
| `4` | Ledger      | `Attempts`, `Skills` (with diff), `Outbox` (Approve/Reject), `Notes`, `DB & Logs`  |
| `5` | X-Ray       | Live dBFS mic meter, `DuplexTimelineView`, turn stage `Trace`, events, daemon log  |
| `6` | Speakers    | Enrolled and ephemeral speaker roster, belief confidence, owner similarity         |

## Commands

```bash
pnpm --dir apps/dashboard install --frozen-lockfile
pnpm --dir apps/dashboard dev          # local dev server
pnpm --dir apps/dashboard check        # biome check + tsc --noEmit + vitest run
pnpm --dir apps/dashboard build        # production build supervised by `jarvis start`
```
