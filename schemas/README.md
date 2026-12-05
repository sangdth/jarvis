# Contracts between the apps

Each contract lives in exactly one place, and every app that reads it points here. Change a contract in the
owning app, then update the clients in the same commit.

| Contract             | Canonical file                   | Written by                       | Read by                                     |
| :------------------- | :------------------------------- | :------------------------------- | :------------------------------------------ |
| Gateway HTTP/SSE/WS  | `schemas/openapi.json`           | `apps/brain/src/brain/server.py` | `apps/voice`, `apps/dashboard`, `jarvis`    |
| Brain SQLite board   | `apps/brain/src/brain/schema.sql`| `apps/brain/src/brain/db.py`     | `apps/brain/src/brain/server.py`            |
| Agent roster         | `src/jarvis/defaults/agents.json`| the user (`JARVIS_HOME`)         | `apps/voice` (`orchestrator.py`)            |
| Settings             | `src/jarvis/defaults/env.example`| the user (`JARVIS_HOME/.env`)    | `jarvis_core`, `apps/dashboard/lib/server`  |

`schema.sql` stays inside the Python package because the daemon reads it as package data at startup. The web
dashboard reads board state over loopback HTTP (`/v1/board`, `/v1/status`, `/v1/traces`) and local files under
`JARVIS_HOME` through its server routes.

A contract test in `apps/brain/tests` covers the HTTP surface; the dashboard's Vitest suite covers its parsers.
