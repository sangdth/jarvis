"""
`jarvis` runs the whole thing: the brain, the voice harness and the web dashboard, on this checkout.

There is no wheel or tool install between the code and what runs. The repository is the runtime, so an edit plus
`jarvis start` is live. The gateway on `BRAIN_PORT` serves the brain's API, telemetry, thin-client audio and
operator routes; when `apps/dashboard` is built, `next start` is supervised alongside it on `DASHBOARD_PORT`.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import shutil
import signal
from pathlib import Path
from typing import IO, Any

from loguru import logger

from jarvis_core.home import JARVIS_HOME, REPO_ROOT, brain_home, brain_token, shared_dir

_DASHBOARD_STRIPPED_ENV = (
    "OPENROUTER_API_KEY",
    "ELEVENLABS_API_KEY",
    "LAYA_API_KEY",
    "OPENCODE_SERVER_PASSWORD",
    "GH_TOKEN",
    "GITHUB_TOKEN",
)


def prepare_environment() -> None:
    """
    Settle the paths and the one token file before any app builds its settings: the voice harness and the daemon
    then read the same `.env`, the same state folder and the same bearer token without leaking `BRAIN_API_KEY`
    into child agent environments.

    A pre-merge `~/.config/superbrain` is adopted into `JARVIS_HOME/brain` on first run, so an older board keeps
    working after the move to a checkout-owned state home.
    """
    from jarvis_core.home import migrate_legacy_brain_home

    migrate_legacy_brain_home()
    os.environ.setdefault("BRAIN_HOME", str(brain_home()))
    brain_token()
    shared_dir(brain_home())


async def start_all(
    *,
    connect: str | None = None,
    meeting: bool = False,
) -> None:
    """
    Run the brain and the voice together until the pipeline ends or a restart is requested.

    The thin client is always served: a paired Mac's mic and speaker reach this Jarvis on the same host and port,
    take over from this Mac's while connected, and hand them back when they go.
    """
    from brain.cli import running
    from jarvis_core.devices import DeviceStore
    from jarvis_voice.remote_audio import make_transport

    restart = asyncio.Event()
    loop = asyncio.get_running_loop()
    sigterm_installed = False
    with contextlib.suppress(NotImplementedError, RuntimeError):
        loop.add_signal_handler(signal.SIGTERM, restart.set)
        sigterm_installed = True
    voice_state: dict[str, Any] = {
        "state": "starting",
        "meeting": meeting,
        "remote": False,
        "client": False,
        "local_audio": True,
    }
    devices = DeviceStore.load()
    relay = make_transport(devices=devices)

    def voice_snapshot() -> dict[str, Any]:
        snapshot = dict(voice_state)
        # Both say the same thing now that there is no separate remote mode: a paired Mac is connected right now.
        snapshot["client"] = relay.hub.client is not None
        snapshot["remote"] = snapshot["client"]
        snapshot["port"] = relay.port
        return snapshot

    try:
        async with running(
            on_restart=restart.set,
            extra_routes=relay.routes(),
            voice_snapshot=voice_snapshot,
            devices=devices,
        ) as server:
            relay.port = server.cfg.brain_port
            relay.hub._hint = _relay_hint(relay)
            relay.announce()
            logger.info(f"Jarvis {server.status_payload()['version']} on {server.cfg.endpoint_url}")
            dashboard_proc = await _start_dashboard(server.cfg)
            try:
                from jarvis_voice.main import run_pipecat_harness

                voice = asyncio.create_task(
                    run_pipecat_harness(
                        connect=connect,
                        meeting=meeting,
                        relay=relay,
                        status=voice_state,
                        # The voice's turn stages ride the same bus the dashboard already subscribes to, so `jarvis dashboard`
                        # shows what was heard, how it was checked, and what came back without reading a log file.
                        hub_emit=server.hub.emit,
                    ),
                    name="jarvis-voice",
                )
                stop = asyncio.create_task(restart.wait(), name="jarvis-restart")
                try:
                    done, _ = await asyncio.wait({voice, stop}, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    if not voice.done():
                        voice.cancel()
                    stop.cancel()
                    for task in (voice, stop):
                        try:
                            await task
                        except (asyncio.CancelledError, Exception):
                            pass
                    voice_state["state"] = "stopped"
            finally:
                await _stop_dashboard(dashboard_proc)
            if restart.is_set():
                logger.info("Restart requested: stopping cleanly so the supervisor starts the new code.")
            if voice.done() and not voice.cancelled() and voice.exception() is not None:
                raise voice.exception()  # type: ignore[misc]
    finally:
        if sigterm_installed:
            with contextlib.suppress(NotImplementedError, RuntimeError):
                loop.remove_signal_handler(signal.SIGTERM)


def _version_sort_key(path: Path) -> tuple[int, ...]:
    raw = path.name.lstrip("v")
    return tuple(int(part) if part.isdigit() else 0 for part in raw.split("."))


def find_node() -> str | None:
    if found := shutil.which("node"):
        return found
    dirs: list[Path] = [
        Path("~/.local/share/mise/shims").expanduser(),
        Path("~/.volta/bin").expanduser(),
        Path("/opt/homebrew/bin"),
        Path("/usr/local/bin"),
    ]
    for nvm_root in (
        Path("~/.config/nvm/versions/node").expanduser(),
        Path("~/.nvm/versions/node").expanduser(),
    ):
        if nvm_root.is_dir():
            versions = sorted(
                (p for p in nvm_root.iterdir() if p.is_dir()),
                key=_version_sort_key,
                reverse=True,
            )
            dirs.extend(v / "bin" for v in versions)
    return shutil.which("node", path=os.pathsep.join(str(d) for d in dirs))


def find_pnpm() -> str | None:
    if found := shutil.which("pnpm"):
        return found
    extra = os.pathsep.join(
        str(p)
        for p in (
            Path("~/Library/pnpm/bin").expanduser(),
            Path("~/Library/pnpm").expanduser(),
            Path("~/.local/share/pnpm").expanduser(),
            Path("~/.local/share/mise/shims").expanduser(),
            Path("~/.volta/bin").expanduser(),
            Path("/opt/homebrew/bin"),
            Path("/usr/local/bin"),
        )
    )
    return shutil.which("pnpm", path=extra)


async def _start_dashboard(cfg: Any) -> asyncio.subprocess.Process | None:
    dash_dir = REPO_ROOT / "apps" / "dashboard"
    if not (dash_dir / ".next" / "BUILD_ID").is_file():
        logger.info("Dashboard build missing (`apps/dashboard/.next/BUILD_ID`); skipping web dashboard.")
        return None

    node_exe = find_node()
    next_bin = dash_dir / "node_modules" / ".bin" / "next"
    pnpm_exe = find_pnpm()
    if next_bin.is_file() and node_exe is not None:
        cmd = [str(next_bin), "start", "-H", cfg.dashboard_host, "-p", str(cfg.dashboard_port)]
    elif pnpm_exe is not None and node_exe is not None:
        cmd = [pnpm_exe, "start", "-H", cfg.dashboard_host, "-p", str(cfg.dashboard_port)]
    else:
        logger.info("`node` or `next` not found; skipping web dashboard.")
        return None

    env = os.environ.copy()
    for key in _DASHBOARD_STRIPPED_ENV:
        env.pop(key, None)
    node_dir = str(Path(node_exe).parent)
    path_parts = [p for p in env.get("PATH", "").split(os.pathsep) if p]
    if node_dir not in path_parts:
        env["PATH"] = os.pathsep.join([node_dir, *path_parts])
    env["JARVIS_HOME"] = str(JARVIS_HOME)
    env["BRAIN_HOME"] = str(brain_home())
    env["BRAIN_HOST"] = cfg.brain_host
    env["BRAIN_PORT"] = str(cfg.brain_port)
    env["DASHBOARD_HOST"] = cfg.dashboard_host
    env["DASHBOARD_PORT"] = str(cfg.dashboard_port)
    env["NODE_ENV"] = "production"

    log_fh: IO[bytes] | None = None
    out_target: int | IO[bytes] = asyncio.subprocess.DEVNULL
    try:
        log_dir = JARVIS_HOME / "logs"
        log_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(log_dir / "dashboard.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with contextlib.suppress(OSError):
            os.fchmod(fd, 0o600)
        log_fh = os.fdopen(fd, "ab")
        out_target = log_fh
    except OSError:
        log_fh = None
        out_target = asyncio.subprocess.DEVNULL

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=str(dash_dir),
            env=env,
            stdout=out_target,
            stderr=out_target,
            start_new_session=True,
        )
    except OSError as exc:
        logger.warning(f"Failed to start web dashboard ({exc}); continuing without it.")
        return None
    finally:
        if log_fh is not None:
            with contextlib.suppress(OSError):
                log_fh.close()

    logger.info(f"Dashboard on {cfg.dashboard_url}")
    return proc


def _signal_dashboard_group(proc: asyncio.subprocess.Process, sig: signal.Signals) -> None:
    pid = getattr(proc, "pid", None)
    if isinstance(pid, int) and pid > 1 and pid != os.getpid():
        with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
            if os.getpgid(pid) == pid:
                os.killpg(pid, sig)


async def _stop_dashboard(proc: asyncio.subprocess.Process | None) -> None:
    if proc is None or proc.returncode is not None:
        return
    _signal_dashboard_group(proc, signal.SIGTERM)
    with contextlib.suppress(ProcessLookupError):
        proc.terminate()
    try:
        await asyncio.wait_for(proc.wait(), timeout=3.0)
    except asyncio.TimeoutError:
        _signal_dashboard_group(proc, signal.SIGKILL)
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        with contextlib.suppress(Exception):
            await proc.wait()


def _relay_hint(relay: Any) -> str:
    from jarvis_voice.remote_audio import advertised_hosts, remote_command

    return remote_command(advertised_hosts(), relay.port)
