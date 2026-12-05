import crypto from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import type { ServerConfig } from "@/lib/server/config";

export const SESSION_COOKIE_NAME = "jarvis_dash_session";
export const SESSION_TTL_SECS = 30 * 24 * 60 * 60;

const TICKET_MAX_SKEW_SECS = 60;
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_FAILURES = 5;

const HEX_64_RE = /^[0-9a-f]{64}$/;
const NONCE_32_HEX_RE = /^[0-9a-f]{32}$/;
const DIGITS_RE = /^\d+$/;

const consumedTicketNonces = new Map<string, number>();
const loginFailureTimestamps: number[] = [];

function hmacSha256Hex(secret: string, message: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(message, "utf8")
    .digest("hex");
}

function timingSafeHexDigestEqual(
  providedHex: string,
  expectedHex: string,
): boolean {
  if (!HEX_64_RE.test(providedHex) || !HEX_64_RE.test(expectedHex)) {
    return false;
  }
  const providedBuf = Buffer.from(providedHex, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (providedBuf.byteLength !== expectedBuf.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function createSessionCookieValue(
  secret: string,
  nowSecs?: number,
): string {
  const now = Math.floor(nowSecs ?? Date.now() / 1000);
  const expUnixSecs = now + SESSION_TTL_SECS;
  const sig = hmacSha256Hex(secret, `session:${expUnixSecs}`);
  return `${expUnixSecs}.${sig}`;
}

export function verifySessionCookieValue(
  cookieValue: string | undefined,
  secret: string,
  nowSecs?: number,
): boolean {
  if (secret.length === 0 || !cookieValue) {
    return false;
  }
  const parts = cookieValue.split(".");
  if (parts.length !== 2) {
    return false;
  }
  const [expRaw, sigHex] = parts;
  if (!expRaw || !sigHex || !DIGITS_RE.test(expRaw)) {
    return false;
  }
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp)) {
    return false;
  }
  const now = Math.floor(nowSecs ?? Date.now() / 1000);
  const expectedHex = hmacSha256Hex(secret, `session:${expRaw}`);
  const validSig = timingSafeHexDigestEqual(sigHex, expectedHex);
  return validSig && exp > now;
}

export function verifyTokenInput(candidate: string, secret: string): boolean {
  if (secret.length === 0) {
    return false;
  }
  const candidateDigest = crypto
    .createHash("sha256")
    .update(candidate, "utf8")
    .digest();
  const secretDigest = crypto
    .createHash("sha256")
    .update(secret, "utf8")
    .digest();
  return crypto.timingSafeEqual(candidateDigest, secretDigest);
}

function pruneConsumedNonces(nowSecs: number): void {
  for (const [nonce, exp] of consumedTicketNonces.entries()) {
    if (exp < nowSecs) {
      consumedTicketNonces.delete(nonce);
    }
  }
}

export function verifyBootstrapTicket(
  ticket: string,
  secret: string,
  nowSecs?: number,
): boolean {
  if (secret.length === 0 || !ticket) {
    return false;
  }
  const parts = ticket.split(".");
  if (parts.length !== 3) {
    return false;
  }
  const [expRaw, nonce, hmacHex] = parts;
  if (
    !expRaw ||
    !nonce ||
    !hmacHex ||
    !DIGITS_RE.test(expRaw) ||
    !NONCE_32_HEX_RE.test(nonce) ||
    !HEX_64_RE.test(hmacHex)
  ) {
    return false;
  }
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp)) {
    return false;
  }

  const now = Math.floor(nowSecs ?? Date.now() / 1000);
  pruneConsumedNonces(now);

  if (now > exp || exp > now + TICKET_MAX_SKEW_SECS) {
    return false;
  }
  if (consumedTicketNonces.has(nonce)) {
    return false;
  }

  const expectedHex = hmacSha256Hex(secret, `ticket:${expRaw}:${nonce}`);
  if (!timingSafeHexDigestEqual(hmacHex, expectedHex)) {
    return false;
  }

  consumedTicketNonces.set(nonce, exp);
  return true;
}

function pruneLoginFailures(nowMs: number): void {
  let writeIdx = 0;
  for (const ts of loginFailureTimestamps) {
    if (nowMs - ts < LOGIN_WINDOW_MS) {
      loginFailureTimestamps[writeIdx] = ts;
      writeIdx += 1;
    }
  }
  loginFailureTimestamps.length = writeIdx;
}

export function isLoginRateLimited(nowMs: number = Date.now()): boolean {
  pruneLoginFailures(nowMs);
  return loginFailureTimestamps.length >= LOGIN_MAX_FAILURES;
}

export function recordLoginFailure(nowMs: number = Date.now()): void {
  pruneLoginFailures(nowMs);
  loginFailureTimestamps.push(nowMs);
}

export function resetLoginFailures(): void {
  loginFailureTimestamps.length = 0;
}

function extractUrlHost(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.host || null;
  } catch {
    return null;
  }
}

export function verifySameOrigin(request: Request): boolean {
  const forwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const hostHeader = request.headers.get("host")?.trim();
  const expectedHost =
    forwardedHost || hostHeader || extractUrlHost(request.url);
  if (!expectedHost) {
    return false;
  }

  const originHeader = request.headers.get("origin");
  if (originHeader !== null && originHeader.trim().length > 0) {
    const originHost = extractUrlHost(originHeader.trim());
    if (!originHost) {
      return false;
    }
    return originHost.toLowerCase() === expectedHost.toLowerCase();
  }

  const refererHeader = request.headers.get("referer");
  if (refererHeader !== null && refererHeader.trim().length > 0) {
    const refererHost = extractUrlHost(refererHeader.trim());
    if (!refererHost) {
      return false;
    }
    return refererHost.toLowerCase() === expectedHost.toLowerCase();
  }

  return false;
}

export function requireAuth(
  request: NextRequest,
  cfg: ServerConfig,
): NextResponse | null {
  const cookieValue = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!verifySessionCookieValue(cookieValue, cfg.apiKey)) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  return null;
}

export function buildSessionCookieOptions(request: Request, maxAge?: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAge ?? SESSION_TTL_SECS,
    secure: new URL(request.url).protocol === "https:",
  };
}
