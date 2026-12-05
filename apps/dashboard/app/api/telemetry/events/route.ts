import { type NextRequest, NextResponse } from "next/server";
import { requireAuth, SESSION_COOKIE_NAME } from "@/lib/server/auth";
import { loadServerConfig } from "@/lib/server/config";

export async function GET(request: NextRequest): Promise<Response> {
  void request.cookies.get(SESSION_COOKIE_NAME);
  const cfg = loadServerConfig();
  const unauthorized = requireAuth(request, cfg);
  if (unauthorized) {
    return unauthorized;
  }

  const upstreamAbort = new AbortController();
  const onClientAbort = () => {
    upstreamAbort.abort();
  };

  if (request.signal.aborted) {
    upstreamAbort.abort();
  } else {
    request.signal.addEventListener("abort", onClientAbort, { once: true });
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${cfg.endpointUrl}/v1/telemetry/events`, {
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        Accept: "text/event-stream",
        "Cache-Control": "no-cache",
      },
      signal: upstreamAbort.signal,
      cache: "no-store",
    });
  } catch (err) {
    request.signal.removeEventListener("abort", onClientAbort);
    const message =
      err instanceof Error ? err.message : "Telemetry upstream unreachable";
    return NextResponse.json(
      { error: message },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (upstream.status !== 200 || !upstream.body) {
    request.signal.removeEventListener("abort", onClientAbort);
    await upstream.body?.cancel().catch(() => undefined);
    return NextResponse.json(
      { error: `Telemetry upstream returned HTTP ${upstream.status}` },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }

  const reader = upstream.body.getReader();
  const cleanup = () => {
    request.signal.removeEventListener("abort", onClientAbort);
  };

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          cleanup();
          controller.close();
          return;
        }
        if (value) {
          controller.enqueue(value);
        }
      } catch {
        cleanup();
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      }
    },
    async cancel() {
      cleanup();
      upstreamAbort.abort();
      await reader.cancel().catch(() => undefined);
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Content-Encoding": "identity",
      "X-Accel-Buffering": "no",
    },
  });
}
