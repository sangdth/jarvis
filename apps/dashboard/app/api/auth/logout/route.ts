import { type NextRequest, NextResponse } from "next/server";
import {
  buildSessionCookieOptions,
  SESSION_COOKIE_NAME,
  verifySameOrigin,
} from "@/lib/server/auth";

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!verifySameOrigin(request)) {
    return NextResponse.json(
      { error: "Forbidden: cross-origin request" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } },
  );
  response.cookies.set(
    SESSION_COOKIE_NAME,
    "",
    buildSessionCookieOptions(request, 0),
  );
  return response;
}
