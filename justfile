# One command per job, whichever language it is in. `just` (https://github.com/casey/just) runs it.
set shell := ["bash", "-c"]

# The jobs below; `just` alone lists them.
default:
    @just --list

# Python and web dashboard dependencies, one lockfile each.
sync:
    uv sync
    pnpm --dir apps/dashboard install --frozen-lockfile

# Every suite: the CLI, the voice harness, the brain, and the web dashboard.
test:
    uv run pytest -q
    pnpm --dir apps/dashboard test

lint:
    uv run ruff check src apps packages tests scripts
    uv run mypy
    pnpm --dir apps/dashboard lint
    pnpm --dir apps/dashboard typecheck

fmt:
    uv run ruff check --fix src apps packages tests scripts
    pnpm --dir apps/dashboard format

# The web dashboard and the Connect app (Python is live as written).
build:
    pnpm --dir apps/dashboard build
    sh apps/connect/build.sh

# The Connect app alone: Jarvis.app, served at /Jarvis.app.zip.
mac:
    sh apps/connect/build.sh

# Listen in this terminal with this Mac's mic and speaker.
run:
    uv run jarvis

# The 24/7 service on this checkout: sync, build the dashboard and the mac app, relaunch, open the dashboard.
start:
    uv run jarvis start

status:
    uv run jarvis status

dashboard:
    uv run jarvis dashboard

# Set up the state home: .env, agents.json, SOUL.md, the brain folder and its token.
init:
    uv run jarvis init

# The speech check and the routing benchmarks (paid OpenRouter calls).
bench-intent:
    uv run python scripts/bench_intent.py

bench-routing:
    uv run python scripts/bench_routing.py
