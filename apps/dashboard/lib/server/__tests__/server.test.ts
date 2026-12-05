import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as actionPost } from "@/app/api/action/route";
import { GET as callbackGet } from "@/app/api/auth/callback/route";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { GET as filesGet } from "@/app/api/files/route";
import { GET as snapshotGet } from "@/app/api/snapshot/route";
import { GET as telemetryGet } from "@/app/api/telemetry/events/route";
import {
  buildSessionCookieOptions,
  createSessionCookieValue,
  isLoginRateLimited,
  recordLoginFailure,
  resetLoginFailures,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECS,
  verifyBootstrapTicket,
  verifySameOrigin,
  verifySessionCookieValue,
  verifyTokenInput,
} from "@/lib/server/auth";
import { loadServerConfig } from "@/lib/server/config";
import {
  InvalidTaskIdError,
  loadDiskSpeakers,
  PathConfinementError,
  parseOwnerName,
  parsePiJsonlLine,
  readDaemonLogTail,
  readProgressNote,
  readSessionTail,
  resolveConfinedPath,
} from "@/lib/server/files";

function mintBootstrapTicket(
  secret: string,
  expSecs: number,
  nonceHex: string,
): string {
  const hmac = crypto
    .createHmac("sha256", secret)
    .update(`ticket:${expSecs}:${nonceHex}`, "utf8")
    .digest("hex");
  return `${expSecs}.${nonceHex}.${hmac}`;
}

describe("loadServerConfig", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-dash-cfg-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("applies .env precedence, loopback connectHost for wildcards, and IPv6 bracketing", async () => {
    const jarvisHome = path.join(tmpDir, "home");
    const brainHome = path.join(jarvisHome, "brain");
    await fs.mkdir(brainHome, { recursive: true });

    await fs.writeFile(
      path.join(brainHome, ".env"),
      [
        "# brain defaults",
        'BRAIN_API_KEY="from-brain-env"',
        "BRAIN_PORT=9001",
        "export BRAIN_HOST=0.0.0.0",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(jarvisHome, ".env"),
      ["BRAIN_API_KEY='from-jarvis-env'", "BRAIN_PORT=9123"].join("\n"),
      "utf8",
    );

    const cfg = loadServerConfig({
      JARVIS_HOME: jarvisHome,
    });

    expect(cfg.jarvisHome).toBe(jarvisHome);
    expect(cfg.brainHome).toBe(brainHome);
    expect(cfg.host).toBe("0.0.0.0");
    expect(cfg.connectHost).toBe("127.0.0.1");
    expect(cfg.port).toBe(9123);
    expect(cfg.endpointUrl).toBe("http://127.0.0.1:9123");
    expect(cfg.apiKey).toBe("from-jarvis-env");

    const envOverrideCfg = loadServerConfig({
      JARVIS_HOME: jarvisHome,
      JARVIS_TOKEN: "explicit-token",
      BRAIN_HOST: "::1",
      BRAIN_PORT: "8643",
    });
    expect(envOverrideCfg.connectHost).toBe("::1");
    expect(envOverrideCfg.endpointUrl).toBe("http://[::1]:8643");
    expect(envOverrideCfg.apiKey).toBe("explicit-token");
  });

  it("falls back to workspace pyproject.toml and brain_token file", async () => {
    const repoDir = path.join(tmpDir, "repo");
    const nestedCwd = path.join(repoDir, "apps", "dashboard");
    await fs.mkdir(nestedCwd, { recursive: true });

    await fs.writeFile(
      path.join(repoDir, "pyproject.toml"),
      '[project]\nname = "jarvis"\n[tool.uv.workspace]\n',
      "utf8",
    );
    await fs.writeFile(
      path.join(nestedCwd, "pyproject.toml"),
      '[project]\nname = "subpkg"\n',
      "utf8",
    );
    await fs.writeFile(
      path.join(repoDir, "brain_token"),
      "disk-brain-token\n",
      "utf8",
    );

    const cfg = loadServerConfig({ HOME: tmpDir }, nestedCwd);
    expect(cfg.jarvisHome).toBe(repoDir);
    expect(cfg.apiKey).toBe("disk-brain-token");
  });

  it("falls back to legacy ~/.config/superbrain only when default home lacks brain/", async () => {
    const legacyDir = path.join(tmpDir, ".config", "superbrain");
    await fs.mkdir(legacyDir, { recursive: true });

    const nonWorkspaceCwd = path.join(tmpDir, "outside");
    await fs.mkdir(nonWorkspaceCwd, { recursive: true });

    const cfg = loadServerConfig({ HOME: tmpDir }, nonWorkspaceCwd);
    expect(cfg.jarvisHome).toBe(path.join(tmpDir, ".config", "jarvis"));
    expect(cfg.brainHome).toBe(legacyDir);
  });
});

describe("auth helpers", () => {
  beforeEach(() => {
    resetLoginFailures();
  });

  it("signs, verifies, and expires session cookies", () => {
    const secret = "owner-secret-key";
    const now = 1_700_000_000;
    const cookie = createSessionCookieValue(secret, now);

    expect(verifySessionCookieValue(cookie, secret, now + 60)).toBe(true);
    expect(
      verifySessionCookieValue(cookie, secret, now + SESSION_TTL_SECS),
    ).toBe(false);
    expect(verifySessionCookieValue(cookie, "wrong-secret", now)).toBe(false);
    expect(verifySessionCookieValue(cookie, "", now)).toBe(false);
    expect(verifySessionCookieValue(`${cookie}0`, secret, now)).toBe(false);
  });

  it("compares candidate tokens in constant time without throwing on length mismatch", () => {
    expect(verifyTokenInput("my-secret-token", "my-secret-token")).toBe(true);
    expect(verifyTokenInput("short", "my-secret-token")).toBe(false);
    expect(
      verifyTokenInput("a-much-longer-candidate-token-value", "short"),
    ).toBe(false);
    expect(verifyTokenInput("", "")).toBe(false);
  });

  it("verifies CLI bootstrap tickets once and rejects replays or expired tickets", () => {
    const secret = "cli-bootstrap-secret";
    const now = 1_750_000_000;
    const nonce = "0123456789abcdef0123456789abcdef";
    const validTicket = mintBootstrapTicket(secret, now + 30, nonce);

    expect(verifyBootstrapTicket(validTicket, secret, now)).toBe(true);
    // Single-use replay must be rejected.
    expect(verifyBootstrapTicket(validTicket, secret, now + 1)).toBe(false);

    // Expired ticket (exp < nowSecs) rejected.
    const expiredTicket = mintBootstrapTicket(
      secret,
      now - 1,
      "fedcba9876543210fedcba9876543210",
    );
    expect(verifyBootstrapTicket(expiredTicket, secret, now)).toBe(false);

    // Ticket > 60s in the future rejected.
    const futureTicket = mintBootstrapTicket(
      secret,
      now + 61,
      "11111111111111112222222222222222",
    );
    expect(verifyBootstrapTicket(futureTicket, secret, now)).toBe(false);
  });

  it("enforces sliding-window login rate limiting", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 4; i += 1) {
      recordLoginFailure(t0 + i * 1_000);
      expect(isLoginRateLimited(t0 + i * 1_000)).toBe(false);
    }
    recordLoginFailure(t0 + 4_000);
    expect(isLoginRateLimited(t0 + 5_000)).toBe(true);

    // After 60s from first failure, count drops to 4 -> allowed again.
    expect(isLoginRateLimited(t0 + 60_500)).toBe(false);

    resetLoginFailures();
    expect(isLoginRateLimited(t0 + 5_000)).toBe(false);
  });

  it("enforces same-origin CSRF checks on Origin and Referer", () => {
    const sameOriginReq = new Request("http://localhost:8644/api/action", {
      method: "POST",
      headers: {
        host: "localhost:8644",
        origin: "http://LOCALHOST:8644",
      },
    });
    expect(verifySameOrigin(sameOriginReq)).toBe(true);

    const refererFallbackReq = new Request("http://localhost:8644/api/action", {
      method: "POST",
      headers: {
        host: "localhost:8644",
        referer: "http://localhost:8644/dashboard?tab=flow",
      },
    });
    expect(verifySameOrigin(refererFallbackReq)).toBe(true);

    const crossOriginReq = new Request("http://localhost:8644/api/action", {
      method: "POST",
      headers: {
        host: "localhost:8644",
        origin: "https://evil.example.com",
      },
    });
    expect(verifySameOrigin(crossOriginReq)).toBe(false);

    const missingOriginAndReferer = new Request(
      "http://localhost:8644/api/action",
      {
        method: "POST",
        headers: { host: "localhost:8644" },
      },
    );
    expect(verifySameOrigin(missingOriginAndReferer)).toBe(false);

    const nullOriginWithReferer = new Request(
      "http://localhost:8644/api/action",
      {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "null",
          referer: "http://localhost:8644/",
        },
      },
    );
    expect(verifySameOrigin(nullOriginWithReferer)).toBe(false);

    expect(
      buildSessionCookieOptions(new Request("https://jarvis.ts.net/api/login"))
        .secure,
    ).toBe(true);
    expect(
      buildSessionCookieOptions(new Request("http://127.0.0.1:8644/api/login"))
        .secure,
    ).toBe(false);
  });
});

describe("files helpers", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-dash-files-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("parses owner name and loads disk speakers", async () => {
    expect(
      parseOwnerName(
        '---\nprojects_dir: ~/Projects\n---\nThe user\'s name is "Sang"; be concise.\n',
      ),
    ).toBe("Sang");
    expect(parseOwnerName('The user\'s name is ""')).toBeNull();
    expect(parseOwnerName("No name line here")).toBeNull();

    const jarvisHome = path.join(tmpDir, "jarvis");
    await fs.mkdir(path.join(jarvisHome, "speakers"), { recursive: true });
    await fs.writeFile(
      path.join(jarvisHome, "SOUL.md"),
      'The user\'s name is "Sang"\n',
      "utf8",
    );
    await fs.writeFile(path.join(jarvisHome, "owner_voice.npy"), "npy", "utf8");
    await fs.writeFile(
      path.join(jarvisHome, "speakers", "speakers.json"),
      JSON.stringify({
        voice_2: { name: "Zoe", clips: 2, speech_secs: 4.5, vouched: false },
        voice_1: { name: "Alex", clips: 5, speech_secs: 12.1, vouched: true },
      }),
      "utf8",
    );

    const cfg = loadServerConfig({ JARVIS_HOME: jarvisHome });
    const speakers = await loadDiskSpeakers(cfg);
    expect(speakers.owner_name).toBe("Sang");
    expect(speakers.owner_voiceprint).toBe(true);
    expect(speakers.guests.map((g) => g.name)).toEqual(["Alex", "Zoe"]);
    expect(speakers.guests[0]?.vouched).toBe(true);
  });

  it("parses pi JSONL lines across roles, blocks, tool calls, results, and costs", () => {
    expect(
      parsePiJsonlLine(
        JSON.stringify({
          type: "message_update",
          message: { role: "assistant", content: "delta" },
        }),
      ),
    ).toEqual([]);

    expect(
      parsePiJsonlLine(JSON.stringify({ type: "session", id: "sess-42" })),
    ).toEqual([
      {
        kind: "meta",
        title: "sess-42",
        body: "",
        isError: false,
        cost: 0,
      },
    ]);

    const assistantLine = JSON.stringify({
      type: "message_end",
      usage: { cost: { total: 0.034 } },
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Checking config.ts" },
          { type: "text", text: "Updating the file now." },
          {
            type: "toolCall",
            name: "read",
            arguments: { path: "src/index.ts" },
          },
        ],
      },
    });
    const assistantTurns = parsePiJsonlLine(assistantLine);
    expect(assistantTurns).toHaveLength(3);
    expect(assistantTurns[0]).toMatchObject({
      kind: "system",
      title: "THINKING",
      body: "Checking config.ts",
      cost: 0.034,
    });
    expect(assistantTurns[1]).toMatchObject({
      kind: "assistant",
      title: "ASSISTANT",
      body: "Updating the file now.",
      cost: 0,
    });
    expect(assistantTurns[2]).toMatchObject({
      kind: "tool",
      title: "» read",
      toolName: "read",
      args: { path: "src/index.ts" },
      cost: 0,
    });

    const toolResultTurns = parsePiJsonlLine(
      JSON.stringify({
        costUsd: 0.005,
        message: {
          role: "toolResult",
          toolName: "bash",
          isError: true,
          content: [{ type: "text", text: "exit code 1" }],
        },
      }),
    );
    expect(toolResultTurns).toEqual([
      {
        kind: "tool_result",
        title: "bash · error",
        body: "exit code 1",
        toolName: "bash",
        isError: true,
        cost: 0.005,
      },
    ]);
  });

  it("enforces resolveConfinedPath against ../ traversal and external symlinks", async () => {
    const rootDir = path.join(tmpDir, "sessions");
    const outsideFile = path.join(tmpDir, "secret.txt");
    await fs.mkdir(rootDir, { recursive: true });
    await fs.writeFile(outsideFile, "top-secret", "utf8");
    const insideFile = path.join(rootDir, "ok.jsonl");
    await fs.writeFile(insideFile, "{}\n", "utf8");
    const symlinkOutside = path.join(rootDir, "escape.jsonl");
    await fs.symlink(outsideFile, symlinkOutside);

    const okResolved = await resolveConfinedPath(rootDir, "ok.jsonl");
    expect(okResolved).toBe(await fs.realpath(insideFile));

    expect(await resolveConfinedPath(rootDir, "../secret.txt")).toBeNull();
    expect(await resolveConfinedPath(rootDir, symlinkOutside)).toBeNull();
    expect(await resolveConfinedPath(rootDir, "missing.jsonl")).toBeNull();
  });

  it("tails session JSONL incrementally without dropping partial lines", async () => {
    const jarvisHome = path.join(tmpDir, "jarvis");
    const cfg = loadServerConfig({ JARVIS_HOME: jarvisHome });
    await fs.mkdir(cfg.sessionsDir, { recursive: true });

    const sessionFile = path.join(cfg.sessionsDir, "run-1.jsonl");
    const line1 = `${JSON.stringify({ message: { role: "user", content: "first" } })}\n`;
    const partialLine2 = '{"message":{"role":"assistant","content":"sec';

    await fs.writeFile(sessionFile, line1 + partialLine2, "utf8");

    const firstPoll = await readSessionTail(cfg, undefined, 0);
    expect(firstPoll.turns).toHaveLength(1);
    expect(firstPoll.turns[0]?.body).toBe("first");
    expect(firstPoll.offset).toBe(Buffer.byteLength(line1, "utf8"));
    expect(firstPoll.reset).toBe(false);

    // Append remainder of line 2 + newline.
    await fs.appendFile(sessionFile, 'ond"}}\n', "utf8");
    const secondPoll = await readSessionTail(
      cfg,
      firstPoll.path,
      firstPoll.offset,
    );
    expect(secondPoll.turns).toHaveLength(1);
    expect(secondPoll.turns[0]?.body).toBe("second");

    // Truncating file triggers reset: true.
    await fs.writeFile(sessionFile, line1, "utf8");
    const resetPoll = await readSessionTail(
      cfg,
      firstPoll.path,
      secondPoll.offset + 500,
    );
    expect(resetPoll.reset).toBe(true);
    expect(resetPoll.turns).toHaveLength(1);

    await expect(readSessionTail(cfg, "../outside.jsonl", 0)).rejects.toThrow(
      PathConfinementError,
    );
  });

  it("reads confined progress notes and bounded 256KB daemon log tails", async () => {
    const jarvisHome = path.join(tmpDir, "jarvis");
    const cfg = loadServerConfig({ JARVIS_HOME: jarvisHome });
    await fs.mkdir(cfg.notesDir, { recursive: true });
    await fs.mkdir(cfg.logsDir, { recursive: true });

    await fs.writeFile(
      path.join(cfg.notesDir, "task-01.md"),
      "# Progress\nDone.\n",
      "utf8",
    );
    const note = await readProgressNote(cfg, "task-01");
    expect(note.content).toBe("# Progress\nDone.\n");
    expect(note.bytes).toBeGreaterThan(0);

    const missingNote = await readProgressNote(cfg, "task-missing");
    expect(missingNote).toEqual({
      taskId: "task-missing",
      content: "",
      bytes: 0,
    });

    await expect(readProgressNote(cfg, "../secret")).rejects.toThrow(
      InvalidTaskIdError,
    );

    // Create a >300 KB log file and read the last 5 lines.
    const filler = Array.from(
      { length: 4_000 },
      (_, idx) =>
        `2026-12-05T00:00:00Z [Info] filler-line-${idx}-${"x".repeat(60)}`,
    ).join("\n");
    await fs.writeFile(
      path.join(cfg.logsDir, "jarvis.err.log"),
      `${filler}\n`,
      "utf8",
    );

    const logTail = await readDaemonLogTail(cfg, 5);
    expect(logTail.lines).toBe(5);
    expect(logTail.content.split("\n")).toHaveLength(5);
    expect(logTail.content).toContain("filler-line-3999-");
  });
});

describe("BFF Route Handlers", () => {
  let tmpDir: string;
  const originalEnv = process.env;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    resetLoginFailures();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-dash-routes-"));
    process.env = {
      ...originalEnv,
      JARVIS_HOME: tmpDir,
      JARVIS_TOKEN: "route-test-secret",
      BRAIN_HOST: "0.0.0.0",
      BRAIN_PORT: "8643",
    };
  });

  afterEach(async () => {
    process.env = originalEnv;
    globalThis.fetch = originalFetch;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("handles login CSRF, rate-limit, cookie issuance, callback ticket, and logout", async () => {
    const csrfBlocked = await loginPost(
      new NextRequest("http://localhost:8644/api/auth/login", {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "http://evil.local",
          "content-type": "application/json",
        },
        body: JSON.stringify({ token: "route-test-secret" }),
      }),
    );
    expect(csrfBlocked.status).toBe(403);

    const badLogin = await loginPost(
      new NextRequest("http://localhost:8644/api/auth/login", {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "http://localhost:8644",
          "content-type": "application/json",
        },
        body: JSON.stringify({ token: "wrong" }),
      }),
    );
    expect(badLogin.status).toBe(401);

    const goodLogin = await loginPost(
      new NextRequest("http://localhost:8644/api/auth/login", {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "http://localhost:8644",
          "content-type": "application/json",
        },
        body: JSON.stringify({ token: "route-test-secret" }),
      }),
    );
    expect(goodLogin.status).toBe(200);
    expect(goodLogin.cookies.get(SESSION_COOKIE_NAME)?.value).toBeTruthy();

    const now = Math.floor(Date.now() / 1000);
    const ticket = mintBootstrapTicket(
      "route-test-secret",
      now + 30,
      "abcdef0123456789abcdef0123456789",
    );
    const cbValid = await callbackGet(
      new NextRequest(
        `http://localhost:8644/api/auth/callback?ticket=${ticket}`,
      ),
    );
    expect(cbValid.status).toBe(303);
    expect(cbValid.headers.get("location")).toBe("http://localhost:8644/");
    expect(cbValid.cookies.get(SESSION_COOKIE_NAME)?.value).toBeTruthy();

    const cbReplay = await callbackGet(
      new NextRequest(
        `http://localhost:8644/api/auth/callback?ticket=${ticket}`,
      ),
    );
    expect(cbReplay.status).toBe(303);
    expect(cbReplay.headers.get("location")).toBe(
      "http://localhost:8644/?auth_error=expired",
    );

    const loggedOut = await logoutPost(
      new NextRequest("http://localhost:8644/api/auth/logout", {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "http://localhost:8644",
        },
      }),
    );
    expect(loggedOut.status).toBe(200);
    expect(loggedOut.cookies.get(SESSION_COOKIE_NAME)?.maxAge).toBe(0);
  });

  it("proxies snapshot, action, files, and telemetry SSE without forwarding Origin", async () => {
    const sessionCookie = createSessionCookieValue("route-test-secret");
    const cookieHeader = `${SESSION_COOKIE_NAME}=${sessionCookie}`;

    const unauthSnap = await snapshotGet(
      new NextRequest("http://localhost:8644/api/snapshot"),
    );
    expect(unauthSnap.status).toBe(401);

    const seenHeaders: Headers[] = [];
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        seenHeaders.push(new Headers(init?.headers));
        if (url.endsWith("/v1/board")) {
          return Response.json({
            state: {
              mode: "ASSIST",
              daily_budget_usd: 200,
              spent_today_usd: 1.25,
              spend_date: "2026-12-05",
              last_good_sha: null,
              upgrade_runs: 0,
              upgrade_failures: 0,
            },
            tasks: [],
            attempts: [],
            skills: [],
            outbox: [],
            counts: {
              tasks: 0,
              attempts: 0,
              skills_active: 0,
              skills_total: 0,
              outbox_queued: 0,
              approvals_queued: 0,
            },
            db_health: {
              db_bytes: 4096,
              wal_bytes: 0,
              shm_bytes: 0,
              page_count: 1,
              freelist_count: 0,
              page_size: 4096,
            },
          });
        }
        if (url.endsWith("/v1/status")) {
          return Response.json({
            ok: true,
            version: "master @ abc1234",
            repo: tmpDir,
            home: tmpDir,
            pid: 123,
            uptime_s: 42,
            mode: "ASSIST",
            spent_today_usd: 1.25,
            daily_budget_usd: 200,
            budget_remaining_usd: 198.75,
            tasks: 0,
            tasks_ready: 0,
            tasks_running: 0,
            skills_active: 0,
            approvals_waiting: 0,
            timers_active: 0,
            outbox_queued: 0,
            telemetry_seq: 7,
            voice: { state: "idle" },
          });
        }
        if (url.includes("/v1/traces")) {
          return Response.json({ traces: [] });
        }
        if (url.endsWith("/v1/timers")) {
          return Response.json({ timers: [] });
        }
        if (url.endsWith("/v1/mode")) {
          return Response.json({ ok: true, mode: "AUTONOMOUS" });
        }
        if (url.endsWith("/v1/ask")) {
          return Response.json({ spoken: "All clear." });
        }
        if (url.endsWith("/v1/outbox/ob-1/resolve")) {
          return Response.json({ ok: true, id: "ob-1", status: "approved" });
        }
        if (url.endsWith("/v1/runs/run-1/stop")) {
          return Response.json({ ok: true });
        }
        if (url.endsWith("/v1/telemetry/events")) {
          const encoder = new TextEncoder();
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode(
                    'data: {"seq":1,"ts":1,"event":"heartbeat"}\n\n',
                  ),
                );
                controller.close();
              },
            }),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        }
        return Response.json({ error: "Not mocked" }, { status: 404 });
      },
    );

    const snapRes = await snapshotGet(
      new NextRequest("http://localhost:8644/api/snapshot", {
        headers: { cookie: cookieHeader },
      }),
    );
    expect(snapRes.status).toBe(200);
    const snapJson = (await snapRes.json()) as { daemon_connected: boolean };
    expect(snapJson.daemon_connected).toBe(true);
    for (const h of seenHeaders) {
      expect(h.get("origin")).toBeNull();
      expect(h.get("authorization")).toBe("Bearer route-test-secret");
    }

    const actionRes = await actionPost(
      new NextRequest("http://localhost:8644/api/action", {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "http://localhost:8644",
          cookie: cookieHeader,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "mode", mode: "AUTONOMOUS" }),
      }),
    );
    expect(actionRes.status).toBe(200);
    expect(await actionRes.json()).toEqual({ ok: true, mode: "AUTONOMOUS" });

    const actionCsrf = await actionPost(
      new NextRequest("http://localhost:8644/api/action", {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "https://attacker.example",
          cookie: cookieHeader,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "ask", input: "hi" }),
      }),
    );
    expect(actionCsrf.status).toBe(403);

    const askRes = await actionPost(
      new NextRequest("http://localhost:8644/api/action", {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "http://localhost:8644",
          cookie: cookieHeader,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "ask", input: "status?" }),
      }),
    );
    expect(askRes.status).toBe(200);
    expect(await askRes.json()).toEqual({ spoken: "All clear." });

    const resolveRes = await actionPost(
      new NextRequest("http://localhost:8644/api/action", {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "http://localhost:8644",
          cookie: cookieHeader,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "resolve_outbox",
          outboxId: "ob-1",
          approved: true,
        }),
      }),
    );
    expect(resolveRes.status).toBe(200);

    const stopRes = await actionPost(
      new NextRequest("http://localhost:8644/api/action", {
        method: "POST",
        headers: {
          host: "localhost:8644",
          origin: "http://localhost:8644",
          cookie: cookieHeader,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "stop_run", runId: "run-1" }),
      }),
    );
    expect(stopRes.status).toBe(200);

    const filesBadPath = await filesGet(
      new NextRequest(
        "http://localhost:8644/api/files?kind=session&path=../secret.jsonl",
        {
          headers: { cookie: cookieHeader },
        },
      ),
    );
    expect(filesBadPath.status).toBe(400);

    const sseRes = await telemetryGet(
      new NextRequest("http://localhost:8644/api/telemetry/events", {
        headers: { cookie: cookieHeader },
      }),
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    expect(await sseRes.text()).toContain('"event":"heartbeat"');

    // Simulate offline gateway fallback on /api/snapshot.
    globalThis.fetch = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:8643");
    });
    const offlineSnap = await snapshotGet(
      new NextRequest("http://localhost:8644/api/snapshot", {
        headers: { cookie: cookieHeader },
      }),
    );
    expect(offlineSnap.status).toBe(200);
    const offlineBody = (await offlineSnap.json()) as {
      daemon_connected: boolean;
      daemon_error: string | null;
    };
    expect(offlineBody.daemon_connected).toBe(false);
    expect(offlineBody.daemon_error).toContain("ECONNREFUSED");
  });
});
