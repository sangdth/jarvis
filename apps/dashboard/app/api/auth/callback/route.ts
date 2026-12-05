import { type NextRequest, NextResponse } from "next/server";
import {
  buildSessionCookieOptions,
  createSessionCookieValue,
  SESSION_COOKIE_NAME,
  verifyBootstrapTicket,
} from "@/lib/server/auth";
import { loadServerConfig } from "@/lib/server/config";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const ticket = request.nextUrl.searchParams.get("ticket") ?? "";
  const cfg = loadServerConfig();

  if (ticket.length > 0 && verifyBootstrapTicket(ticket, cfg.apiKey)) {
    const response = NextResponse.redirect(new URL("/", request.url), 303);
    response.headers.set("Cache-Control", "no-store");
    response.cookies.set(
      SESSION_COOKIE_NAME,
      createSessionCookieValue(cfg.apiKey),
      buildSessionCookieOptions(request),
    );
    return response;
  }

  const expiredResponse = NextResponse.redirect(
    new URL("/?auth_error=expired", request.url),
    303,
  );
  expiredResponse.headers.set("Cache-Control", "no-store");
  return expiredResponse;
}
