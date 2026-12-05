import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from jarvis import cli


class VersionTest(unittest.TestCase):
    def test_version_is_the_running_checkout(self) -> None:
        with patch.object(cli, "git_version", return_value="master @ abc1234"):
            self.assertEqual(cli.version(), "master @ abc1234")


class LockTest(unittest.TestCase):
    def test_second_jarvis_is_stopped_by_the_lock(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            first = cli.hold_lock(Path(tmp))
            with self.assertRaises(SystemExit) as stopped:
                cli.hold_lock(Path(tmp))
            self.assertIn("already running", str(stopped.exception))
            first.close()  # released: the next one starts
            cli.hold_lock(Path(tmp)).close()

    def test_lock_owner_names_the_listening_process(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            first = cli.hold_lock(Path(tmp))
            try:
                self.assertIsNotNone(cli.lock_owner(Path(tmp)))
            finally:
                first.close()
            self.assertIsNone(cli.lock_owner(Path(tmp)))


class EnrollTest(unittest.TestCase):
    def test_enroll_pauses_the_service_and_starts_it_again(self) -> None:
        # Recording a voiceprint needs the mic to itself: a live Jarvis answers every sentence it hears.
        order: list[object] = []
        done = subprocess.CompletedProcess(args=[], returncode=0, stdout="", stderr="")
        with patch.object(cli, "launchd_loaded", return_value=True), \
                patch.object(cli, "lock_owner", return_value=None), \
                patch.object(cli.subprocess, "run", side_effect=lambda *a, **k: order.append(a[0]) or done), \
                patch("jarvis_voice.enroll.main", side_effect=lambda: order.append("enroll")), \
                patch("builtins.print"):
            cli.dispatch(["enroll"])
        self.assertEqual([cmd[1] for cmd in order if isinstance(cmd, list)], ["bootout", "bootstrap"])
        self.assertEqual(order.index("enroll"), 1)

    def test_enroll_refuses_while_a_foreground_jarvis_listens(self) -> None:
        with patch.object(cli, "launchd_loaded", return_value=False), \
                patch.object(cli, "lock_owner", return_value="4321"):
            with self.assertRaises(SystemExit) as stopped:
                cli.dispatch(["enroll"])
        self.assertIn("4321", str(stopped.exception))


class ForegroundTest(unittest.TestCase):
    def _run(self, argv: list[str]):
        run = AsyncMock()
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".env").write_text("OPENROUTER_API_KEY=sk-test\n")
            with patch.object(cli.sys, "argv", ["jarvis", *argv]), patch.object(cli, "hold_lock"), \
                    patch.object(cli, "JARVIS_HOME", home), \
                    patch("jarvis.supervisor.prepare_environment"), \
                    patch("jarvis.supervisor.start_all", new=run):
                cli.main()
        return run

    def test_connect_names_what_to_connect_to(self) -> None:
        for argv, target in ((["connect"], "t3"), (["connect", "pi"], "pi"),
                             (["connect", "claude"], "claude"), (["serve", "--connect=opencode"], "opencode")):
            self._run(argv).assert_awaited_once_with(connect=target, meeting=False)

    def test_meeting_flag_and_subcommand_enable_meeting_mode(self) -> None:
        for argv, target in ((["meeting"], None), (["--meeting"], None), (["meeting", "connect"], "t3"),
                             (["connect", "pi", "--meeting"], "pi")):
            self._run(argv).assert_awaited_once_with(connect=target, meeting=True)

    def test_the_old_remote_word_is_a_no_op(self) -> None:
        # The thin client is always served, so `jarvis remote` just listens with this Mac's audio (and a paired Mac's).
        for argv in (["remote"], ["--remote"], ["serve", "--remote"]):
            self._run(argv).assert_awaited_once_with(connect=None, meeting=False)

    def test_a_checkout_without_its_env_stops_before_listening(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, patch.object(cli.sys, "argv", ["jarvis"]), \
                patch.object(cli, "JARVIS_HOME", Path(tmp)), patch.object(cli, "hold_lock") as lock, \
                patch("jarvis.supervisor.prepare_environment"), self.assertRaises(SystemExit) as stopped:
            cli.main()
        self.assertIn("No .env", str(stopped.exception))
        lock.assert_not_called()

    def test_remote_and_meeting_now_go_together(self) -> None:
        # A meeting's call audio is this Mac's, so the old refusal would have blocked driving it from a paired Mac.
        self._run(["remote", "meeting"]).assert_awaited_once_with(connect=None, meeting=True)


class UsageTest(unittest.TestCase):
    def test_help_and_unknown_commands(self) -> None:
        with patch("builtins.print") as printed, patch.object(cli.sys, "argv", ["jarvis", "--help"]):
            cli.main()
        self.assertIn("usage: jarvis", printed.call_args[0][0])
        with patch.object(cli.sys, "argv", ["jarvis", "bogus"]), self.assertRaises(SystemExit) as stopped:
            cli.main()
        self.assertEqual(stopped.exception.code, cli.USAGE)


class HttpTest(unittest.TestCase):
    def test_status_prints_what_the_server_reports(self) -> None:
        payload = {
            "version": "master @ abc1234",
            "pid": 42,
            "uptime_s": 90.0,
            "home": "/repo",
            "mode": "ASSIST",
            "spent_today_usd": 1.5,
            "daily_budget_usd": 200.0,
            "tasks": 3,
            "tasks_ready": 1,
            "tasks_running": 0,
            "skills_active": 2,
            "approvals_waiting": 1,
            "voice": {"state": "listening"},
        }
        with patch.object(cli, "call", return_value=payload) as called, patch("builtins.print") as printed:
            cli.dispatch(["status"])
        called.assert_called_once_with("GET", "/v1/status", url="")
        text = "\n".join(str(c.args[0]) for c in printed.call_args_list if c.args)
        self.assertIn("master @ abc1234", text)
        self.assertIn("ASSIST", text)
        self.assertIn("listening", text)

    def test_ask_posts_the_sentence_and_prints_the_answer(self) -> None:
        with patch.object(cli, "call", return_value={"spoken": "Done."}) as called, patch("builtins.print") as printed:
            cli.dispatch(["ask", "check", "my", "calendar"])
        called.assert_called_once_with("POST", "/v1/ask", json={"input": "check my calendar"}, timeout=900.0)
        printed.assert_called_once_with("Done.")

    def test_a_refused_token_explains_itself(self) -> None:
        import httpx

        request = httpx.Request("GET", "http://127.0.0.1:8643/v1/status")
        response = httpx.Response(401, json={"error": "Unauthorized"}, request=request)
        with patch.object(cli.httpx, "Client") as client, self.assertRaises(SystemExit) as stopped:
            client.return_value.__enter__.return_value.request.return_value = response
            cli.call("GET", "/v1/status")
        self.assertIn("refused the token", str(stopped.exception))

    def test_self_check_runs_brain_self_check_and_exits_with_its_code(self) -> None:
        for code in (0, 2):
            with patch("brain.cli.run_self_check", return_value=code) as check, \
                    self.assertRaises(SystemExit) as stopped:
                cli.dispatch(["self-check"])
            check.assert_called_once_with()
            self.assertEqual(stopped.exception.code, code)

    def test_traces_failed_filters_by_errored_outcome(self) -> None:
        with patch.object(cli, "call", return_value={"traces": []}) as called, patch("builtins.print"):
            cli.dispatch(["traces", "--failed"])
        called.assert_called_once_with("GET", "/v1/traces", params={"limit": 30, "outcome": "errored"})

        with patch.object(cli, "call", return_value={"traces": []}) as called, patch("builtins.print"):
            cli.dispatch(["traces", "--failed", "--outcome", "ok"])
        called.assert_called_once_with("GET", "/v1/traces", params={"limit": 30, "outcome": "ok"})

    def test_traces_diff_accepts_range_and_two_args(self) -> None:
        with patch.object(cli, "call", return_value={"stats": []}) as called, patch("builtins.print"):
            cli.dispatch(["traces", "diff", "abc..def"])
        called.assert_called_once_with("GET", "/v1/traces/diff", params={"base": "abc", "head": "def"})

        with patch.object(cli, "call", return_value={"stats": []}) as called, patch("builtins.print"):
            cli.dispatch(["traces", "diff", "abc", "def"])
        called.assert_called_once_with("GET", "/v1/traces/diff", params={"base": "abc", "head": "def"})


class ServiceTest(unittest.TestCase):
    def test_start_builds_everything_starts_it_and_opens_the_dashboard(self) -> None:
        # One path: the only service command builds, starts and opens the dashboard, so a `git pull` and a start never
        # serve a stale dashboard or mac app.
        with patch.object(cli, "PLIST_PATH", Path("/tmp/com.sangdth.jarvis.plist")), \
                patch.object(cli, "sync_dependencies") as sync, patch.object(cli, "build_dashboard") as build, \
                patch.object(cli, "build_mac_app") as mac, \
                patch.object(cli, "write_plist") as write, patch.object(cli, "launchd_loaded", return_value=True), \
                patch.object(cli, "launchd_kick") as kick, patch.object(cli, "run_dashboard") as dashboard, \
                patch.object(cli.sys, "platform", "darwin"), patch("builtins.print"):
            cli.service_start(["--meeting"])
        sync.assert_called_once_with()
        build.assert_called_once_with()
        mac.assert_called_once_with()
        write.assert_called_once_with(["--meeting"])
        kick.assert_called_once_with()
        dashboard.assert_called_once_with([])

    def test_start_bootstraps_when_the_agent_is_not_loaded(self) -> None:
        with patch.object(cli, "PLIST_PATH", Path("/tmp/com.sangdth.jarvis.plist")), \
                patch.object(cli, "sync_dependencies"), patch.object(cli, "build_dashboard"), \
                patch.object(cli, "build_mac_app"), patch.object(cli, "write_plist"), \
                patch.object(cli, "launchd_loaded", return_value=False), \
                patch.object(cli, "launchd_boot") as boot, patch.object(cli, "run_dashboard"), \
                patch.object(cli.sys, "platform", "darwin"), patch("builtins.print"):
            cli.service_start()
        boot.assert_called_once_with()

    def test_the_dashboard_is_skipped_when_there_is_no_terminal(self) -> None:
        # `jarvis start` over ssh: the restart worked, so it must not exit nonzero because a browser cannot open.
        with patch.object(cli, "_dashboard_answering", return_value=True), \
                patch.object(cli.sys.stdout, "isatty", return_value=False), \
                patch("jarvis_core.net.advertised_hosts", return_value=["mini.local"]), \
                patch.object(cli.subprocess, "run") as run, patch("builtins.print") as printed:
            self.assertEqual(cli.run_dashboard([]), 0)
        run.assert_not_called()
        self.assertIn("http://mini.local:8644", printed.call_args[0][0])

    def test_run_dashboard_opens_ticket_url_on_macos_tty_and_fails_when_stopped(self) -> None:
        with patch.object(cli, "_dashboard_answering", return_value=True), \
                patch.object(cli.sys.stdout, "isatty", return_value=True), \
                patch.object(cli.sys, "platform", "darwin"), \
                patch.dict(cli.os.environ, {}, clear=False), \
                patch.object(cli, "token", return_value="secret-tok"), \
                patch("jarvis_core.net.advertised_hosts", return_value=["mini.local"]), \
                patch.object(cli.subprocess, "run") as run, patch("builtins.print"):
            cli.os.environ.pop("SSH_CONNECTION", None)
            self.assertEqual(cli.run_dashboard([]), 0)
        opened = run.call_args[0][0]
        self.assertEqual(opened[0], "open")
        self.assertIn("http://127.0.0.1:8644/api/auth/callback?ticket=", opened[1])

        with patch.object(cli, "_dashboard_answering", return_value=False), \
                patch.object(cli, "launchd_loaded", return_value=False), \
                patch.object(cli, "lock_owner", return_value=None), \
                patch.object(cli, "dashboard_stale", return_value=False), \
                patch.object(cli.subprocess, "run") as run, patch("builtins.print"):
            self.assertEqual(cli.run_dashboard([]), 1)
        run.assert_not_called()

    def test_mint_dashboard_ticket_matches_hmac_contract(self) -> None:
        import hashlib
        import hmac
        import time

        before = int(time.time())
        ticket = cli.mint_dashboard_ticket("my-secret", ttl_s=30)
        after = int(time.time())
        parts = ticket.split(".")
        self.assertEqual(len(parts), 3)
        exp_str, nonce, sig = parts
        self.assertTrue(exp_str.isdigit())
        exp = int(exp_str)
        self.assertGreaterEqual(exp, before + 30)
        self.assertLessEqual(exp, after + 30)
        self.assertEqual(len(nonce), 32)
        self.assertEqual(nonce, nonce.lower())
        expected = hmac.new(
            b"my-secret",
            f"ticket:{exp}:{nonce}".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        self.assertEqual(sig, expected)

    def test_stale_dashboard_build_is_detected_from_sources(self) -> None:
        import os

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dash = root / "apps" / "dashboard"
            (dash / "app").mkdir(parents=True)
            pkg = dash / "package.json"
            pkg.write_text('{"name": "dashboard"}\n')
            page = dash / "app" / "page.tsx"
            page.write_text("export default function Page() { return null; }\n")
            self.assertTrue(cli.dashboard_stale(root))

            build_id = dash / ".next" / "BUILD_ID"
            build_id.parent.mkdir(parents=True)
            build_id.write_text("build-1\n")
            os.utime(pkg, (100.0, 100.0))
            os.utime(build_id, (100.0, 100.0))
            os.utime(page, (200.0, 200.0))
            self.assertTrue(cli.dashboard_stale(root))
            os.utime(build_id, (300.0, 300.0))
            self.assertFalse(cli.dashboard_stale(root))

    def test_build_dashboard_runs_pnpm_install_and_build(self) -> None:
        calls: list[list[str]] = []
        done = subprocess.CompletedProcess(args=[], returncode=0, stdout="", stderr="")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dash = root / "apps" / "dashboard"
            dash.mkdir(parents=True)
            (dash / "package.json").write_text('{"name": "dashboard"}\n')
            with patch.object(cli, "workspace_root", return_value=root), \
                    patch("jarvis.supervisor.find_pnpm", return_value="/fake/pnpm"), \
                    patch("jarvis.supervisor.find_node", return_value="/fake/node"), \
                    patch.object(cli.subprocess, "run", side_effect=lambda cmd, **_k: calls.append(cmd) or done):
                cli.build_dashboard()
            self.assertEqual(
                calls,
                [
                    ["/fake/pnpm", "--dir", str(dash), "install", "--frozen-lockfile"],
                    ["/fake/pnpm", "--dir", str(dash), "build"],
                ],
            )

    def test_sandbox_denies_outbound_to_dashboard_port(self) -> None:
        from brain.sandbox import build_ephemeral_sandbox_profile, build_sandbox_profile

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            profile = build_sandbox_profile(
                base / "wt", base / "sess", base / "notes", home_dir=base / "home", dashboard_port=9644
            )
            self.assertIn('(remote tcp "*:8643")', profile)
            self.assertIn('(remote tcp "*:8644")', profile)
            self.assertIn('(remote tcp "*:9644")', profile)
            self.assertIn('(remote tcp "*:3773")', profile)

            eph = build_ephemeral_sandbox_profile(base / "work", home_dir=base / "home")
            self.assertIn('(remote tcp "*:8644")', eph)

    def test_restart_keeps_the_mode_already_installed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            plist = Path(tmp) / "p.plist"
            plist.write_text(
                "<array><string>/x/python</string><string>-m</string><string>jarvis.cli</string>"
                "<string>serve</string><string>--meeting</string><string>--connect</string><string>pi</string></array>"
            )
            with patch.object(cli, "PLIST_PATH", plist):
                self.assertEqual(cli.plist_serve_args(), ["--meeting", "--connect", "pi"])

    def test_the_old_remote_flag_is_dropped_from_an_installed_plist(self) -> None:
        # It was its own mode; the thin client is always served now, so `jarvis start` cleans the plist as it goes.
        with tempfile.TemporaryDirectory() as tmp:
            plist = Path(tmp) / "p.plist"
            plist.write_text(
                "<array><string>/x/python</string><string>-m</string><string>jarvis.cli</string>"
                "<string>serve</string><string>--remote</string><string>--meeting</string></array>"
            )
            with patch.object(cli, "PLIST_PATH", plist):
                self.assertEqual(cli.plist_serve_args(), ["--meeting"])

    def test_a_missing_plist_starts_without_a_mode_flag(self) -> None:
        with patch.object(cli, "PLIST_PATH", Path("/tmp/nope-not-here.plist")):
            self.assertEqual(cli.plist_serve_args(), [])

    def test_launch_agent_runs_this_checkout(self) -> None:
        from brain.cli import build_launchd_plist

        plist = build_launchd_plist([])
        self.assertIn("-m", plist)
        self.assertIn("jarvis.cli", plist)
        self.assertIn("<string>serve</string>", plist)
        self.assertNotIn("<string>--remote</string>", plist)
        self.assertIn("WorkingDirectory", plist)

    def test_failed_mac_build_keeps_the_last_bundle(self) -> None:
        # `cli.build_mac_app` promises `/Jarvis.app.zip` keeps serving the last bundle when `swiftc` fails.
        import subprocess

        script = cli.REPO_ROOT / "apps" / "connect" / "build.sh"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_bin = root / "bin"
            fake_bin.mkdir()
            bad_swiftc = fake_bin / "swiftc"
            bad_swiftc.write_text("#!/bin/sh\nexit 1\n")
            bad_swiftc.chmod(0o755)
            out = root / "out"
            out.mkdir()
            (out / "Jarvis.app.zip").write_bytes(b"last-good-bundle")
            env = {**cli.os.environ, "PATH": f"{fake_bin}:{cli.os.environ.get('PATH', '')}", "JARVIS_CONNECT_OUT": str(out)}
            proc = subprocess.run(["/bin/sh", str(script)], cwd=str(cli.REPO_ROOT), env=env, capture_output=True)
            self.assertNotEqual(proc.returncode, 0)
            self.assertEqual((out / "Jarvis.app.zip").read_bytes(), b"last-good-bundle")


class SupervisorAndRollbackTest(unittest.IsolatedAsyncioTestCase):
    async def test_supervisor_starts_gateway_without_leaking_token_to_environ(self) -> None:
        import asyncio
        import os

        import httpx

        from brain.config import settings as brain_settings
        from jarvis import supervisor

        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".env").write_text("", encoding="utf-8")
            with patch.dict(os.environ, {"JARVIS_HOME": str(home), "BRAIN_HOME": str(home / "brain")}, clear=False):
                os.environ.pop("BRAIN_API_KEY", None)
                with patch("jarvis_core.home.JARVIS_HOME", home):
                    supervisor.prepare_environment()
                    self.assertNotIn("BRAIN_API_KEY", os.environ)
                    tok = (home / "brain_token").read_text(encoding="utf-8").strip()
                    self.assertTrue(tok)

                async def fake_voice(*, relay=None, status=None, **_kw):
                    status["state"] = "listening"
                    async with httpx.AsyncClient() as http:
                        health = await http.get(f"http://127.0.0.1:{relay.port}/health")
                        self.assertEqual(health.status_code, 200)
                        restart = await http.post(
                            f"http://127.0.0.1:{relay.port}/v1/restart",
                            headers={"Authorization": f"Bearer {tok}"},
                        )
                        self.assertEqual(restart.status_code, 200)
                    await asyncio.sleep(5.0)

                import socket

                with socket.socket() as s, socket.socket() as s2:
                    s.bind(("127.0.0.1", 0))
                    free_port = s.getsockname()[1]
                    s2.bind(("127.0.0.1", 0))
                    free_dash_port = s2.getsockname()[1]

                with patch.object(brain_settings, "home_dir", home / "brain"), \
                        patch.object(brain_settings, "brain_host", "127.0.0.1"), \
                        patch.object(brain_settings, "brain_port", free_port), \
                        patch.object(brain_settings, "dashboard_host", "127.0.0.1"), \
                        patch.object(brain_settings, "dashboard_port", free_dash_port), \
                        patch.object(brain_settings, "brain_api_key", tok), \
                        patch("jarvis_voice.main.run_pipecat_harness", side_effect=fake_voice):
                    await asyncio.wait_for(supervisor.start_all(), timeout=5.0)

    async def test_supervisor_starts_and_cleanly_terminates_dashboard_subprocess(self) -> None:
        import asyncio
        import os

        from brain.config import Settings
        from jarvis import supervisor

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home = root / "home"
            dash = root / "apps" / "dashboard"
            (dash / ".next").mkdir(parents=True)
            (dash / ".next" / "BUILD_ID").write_text("b1\n", encoding="utf-8")
            next_bin = dash / "node_modules" / ".bin" / "next"
            next_bin.parent.mkdir(parents=True)
            next_bin.write_text(
                "#!/bin/sh\necho \"key=${OPENROUTER_API_KEY:-empty} env=${NODE_ENV} home=${JARVIS_HOME}\"\nsleep 30\n",
                encoding="utf-8",
            )
            next_bin.chmod(0o755)

            cfg = Settings(
                home_dir=home / "brain",
                projects_dir=root / "Projects",
                brain_api_key="tok",
                dashboard_host="127.0.0.1",
                dashboard_port=18644,
            )
            with patch.object(supervisor, "REPO_ROOT", root), \
                    patch.object(supervisor, "JARVIS_HOME", home), \
                    patch.object(supervisor, "find_node", return_value="/bin/sh"), \
                    patch.dict(os.environ, {"OPENROUTER_API_KEY": "sk-secret"}, clear=False):
                proc = await supervisor._start_dashboard(cfg)
                self.assertIsNotNone(proc)
                assert proc is not None
                log_file = home / "logs" / "dashboard.log"
                deadline = asyncio.get_running_loop().time() + 5.0
                log_text = ""
                while asyncio.get_running_loop().time() < deadline:
                    if log_file.is_file():
                        log_text = log_file.read_text(encoding="utf-8")
                        if "env=production" in log_text:
                            break
                    await asyncio.sleep(0.02)
                await supervisor._stop_dashboard(proc)
                self.assertIsNotNone(proc.returncode)
                self.assertTrue(log_file.is_file())
                self.assertEqual(log_file.stat().st_mode & 0o777, 0o600)
                self.assertIn("key=empty", log_text)
                self.assertIn("env=production", log_text)

    def test_run_foreground_rolls_back_checkout_when_startup_crashes(self) -> None:
        from brain.db import BrainDB

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            for cmd in (
                ["git", "init", "-b", "master"],
                ["git", "config", "user.email", "t@example.com"],
                ["git", "config", "user.name", "Test"],
            ):
                subprocess.run(cmd, cwd=repo, check=True, capture_output=True)
            (repo / "app.py").write_text("V = 1\n", encoding="utf-8")
            subprocess.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
            subprocess.run(["git", "commit", "-m", "good"], cwd=repo, check=True, capture_output=True)
            good_sha = subprocess.run(
                ["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True
            ).stdout.strip()
            (repo / "app.py").write_text("V = 'broken'\n", encoding="utf-8")
            subprocess.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
            subprocess.run(["git", "commit", "-m", "bad"], cwd=repo, check=True, capture_output=True)

            home = root / "home"
            home.mkdir()
            (home / ".env").write_text("OPENROUTER_API_KEY=sk-test\n", encoding="utf-8")
            db = BrainDB(home / "brain" / "state.db", {"jarvis"})
            db.set_last_good_sha(good_sha)
            db.close()

            async def boom(**_kw):
                raise RuntimeError("voice crash on boot")

            with patch.dict(
                cli.os.environ,
                {"BRAIN_HOME": str(home / "brain"), "SELF_REPO_DIR": str(repo)},
                clear=False,
            ), patch.object(cli, "JARVIS_HOME", home), patch.object(cli, "hold_lock"), \
                    patch("jarvis.supervisor.prepare_environment"), \
                    patch("jarvis.supervisor.start_all", side_effect=boom):
                with self.assertRaisesRegex(RuntimeError, "voice crash on boot"):
                    cli.run_foreground([])

            self.assertEqual((repo / "app.py").read_text(encoding="utf-8"), "V = 1\n")
            db2 = BrainDB(home / "brain" / "state.db", {"jarvis"})
            try:
                self.assertIsNone(db2.get_state().last_good_sha)
            finally:
                db2.close()


if __name__ == "__main__":
    unittest.main()
