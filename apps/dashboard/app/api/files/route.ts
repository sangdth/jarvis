import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth, SESSION_COOKIE_NAME } from "@/lib/server/auth";
import { loadServerConfig } from "@/lib/server/config";
import {
  InvalidTaskIdError,
  isValidSafeId,
  PathConfinementError,
  readDaemonLogTail,
  readProgressNote,
  readSessionTail,
} from "@/lib/server/files";

const FilesQuerySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("session"),
    path: z.string().optional(),
    offset: z.coerce.number().int().min(0).default(0),
  }),
  z.object({
    kind: z.literal("note"),
    taskId: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,64}$/)
      .refine(isValidSafeId, "Invalid taskId"),
  }),
  z.object({
    kind: z.literal("log"),
    lines: z.coerce.number().int().min(1).default(120),
  }),
]);

export async function GET(request: NextRequest): Promise<NextResponse> {
  void request.cookies.get(SESSION_COOKIE_NAME);
  const cfg = loadServerConfig();
  const unauthorized = requireAuth(request, cfg);
  if (unauthorized) {
    return unauthorized;
  }

  const params = request.nextUrl.searchParams;
  const rawQuery: Record<string, string> = {};
  const kind = params.get("kind");
  if (kind !== null) {
    rawQuery.kind = kind;
  }
  const pathParam = params.get("path");
  if (pathParam !== null && pathParam.length > 0) {
    rawQuery.path = pathParam;
  }
  const offsetParam = params.get("offset");
  if (offsetParam !== null && offsetParam.length > 0) {
    rawQuery.offset = offsetParam;
  }
  const taskIdParam = params.get("taskId") ?? params.get("task_id");
  if (taskIdParam !== null) {
    rawQuery.taskId = taskIdParam;
  }
  const linesParam = params.get("lines");
  if (linesParam !== null && linesParam.length > 0) {
    rawQuery.lines = linesParam;
  }

  const parsed = FilesQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid file query parameters" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    if (parsed.data.kind === "session") {
      const result = await readSessionTail(
        cfg,
        parsed.data.path,
        parsed.data.offset,
      );
      return NextResponse.json(result, {
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (parsed.data.kind === "note") {
      const result = await readProgressNote(cfg, parsed.data.taskId);
      return NextResponse.json(result, {
        headers: { "Cache-Control": "no-store" },
      });
    }
    const result = await readDaemonLogTail(cfg, parsed.data.lines);
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (
      err instanceof PathConfinementError ||
      err instanceof InvalidTaskIdError
    ) {
      return NextResponse.json(
        { error: err.message },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { error: "Failed to read local file" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
