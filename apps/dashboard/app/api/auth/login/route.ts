import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  buildSessionCookieOptions,
  createSessionCookieValue,
  isLoginRateLimited,
  recordLoginFailure,
  resetLoginFailures,
  SESSION_COOKIE_NAME,
  verifySameOrigin,
  verifyTokenInput,
} from "@/lib/server/auth";
import { loadServerConfig } from "@/lib/server/config";

const LoginBodySchema = z.object({
  token: z.string().trim().min(1),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!verifySameOrigin(request)) {
    return NextResponse.json(
      { error: "Forbidden: cross-origin request" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = LoginBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Token is required" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (isLoginRateLimited()) {
    return NextResponse.json(
      { error: "Too many failed login attempts. Try again in a minute." },
      { status: 429, headers: { "Cache-Control": "no-store" } },
    );
  }

  const cfg = loadServerConfig();
  if (!verifyTokenInput(parsed.data.token, cfg.apiKey)) {
    recordLoginFailure();
    return NextResponse.json(
      { error: "Invalid token" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  resetLoginFailures();
  const response = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } },
  );
  response.cookies.set(
    SESSION_COOKIE_NAME,
    createSessionCookieValue(cfg.apiKey),
    buildSessionCookieOptions(request),
  );
  return response;
}
