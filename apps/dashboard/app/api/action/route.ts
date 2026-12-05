import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth, verifySameOrigin } from "@/lib/server/auth";
import { loadServerConfig } from "@/lib/server/config";
import { isValidSafeId } from "@/lib/server/files";
import { fetchGatewayJson } from "@/lib/server/gateway";

const SafeEntityIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,64}$/)
  .refine(isValidSafeId, "Invalid identifier");

const ActionBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("ask"),
    input: z.string().trim().min(1).max(10000),
  }),
  z.object({
    action: z.literal("mode"),
    mode: z.enum(["ASSIST", "AUTONOMOUS"]),
  }),
  z.object({
    action: z.literal("resolve_outbox"),
    outboxId: SafeEntityIdSchema,
    approved: z.boolean(),
  }),
  z.object({
    action: z.literal("stop_run"),
    runId: SafeEntityIdSchema,
  }),
]);

export async function POST(request: NextRequest): Promise<NextResponse> {
  const cfg = loadServerConfig();
  const unauthorized = requireAuth(request, cfg);
  if (unauthorized) {
    return unauthorized;
  }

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

  const parsed = ActionBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid action payload" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const payload = parsed.data;
  try {
    let upstream: Awaited<ReturnType<typeof fetchGatewayJson>>;
    switch (payload.action) {
      case "ask":
        upstream = await fetchGatewayJson(cfg, "/v1/ask", {
          method: "POST",
          body: { input: payload.input },
          timeoutMs: 120_000,
          signal: request.signal,
        });
        break;
      case "mode":
        upstream = await fetchGatewayJson(cfg, "/v1/mode", {
          method: "POST",
          body: { mode: payload.mode },
          timeoutMs: 10_000,
          signal: request.signal,
        });
        break;
      case "resolve_outbox":
        upstream = await fetchGatewayJson(
          cfg,
          `/v1/outbox/${encodeURIComponent(payload.outboxId)}/resolve`,
          {
            method: "POST",
            body: { approved: payload.approved },
            timeoutMs: 15_000,
            signal: request.signal,
          },
        );
        break;
      case "stop_run":
        upstream = await fetchGatewayJson(
          cfg,
          `/v1/runs/${encodeURIComponent(payload.runId)}/stop`,
          {
            method: "POST",
            body: {},
            timeoutMs: 10_000,
            signal: request.signal,
          },
        );
        break;
    }

    return NextResponse.json(upstream.data, {
      status: upstream.status,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gateway unreachable";
    return NextResponse.json(
      { error: message },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
