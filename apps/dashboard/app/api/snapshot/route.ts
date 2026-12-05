import { type NextRequest, NextResponse } from "next/server";
import { requireAuth, SESSION_COOKIE_NAME } from "@/lib/server/auth";
import { loadServerConfig } from "@/lib/server/config";
import { fetchDashboardSnapshot } from "@/lib/server/gateway";

export async function GET(request: NextRequest): Promise<NextResponse> {
  void request.cookies.get(SESSION_COOKIE_NAME);
  const cfg = loadServerConfig();
  const unauthorized = requireAuth(request, cfg);
  if (unauthorized) {
    return unauthorized;
  }

  const snapshot = await fetchDashboardSnapshot(cfg);
  return NextResponse.json(snapshot, {
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
