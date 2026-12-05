import fs from "node:fs/promises";
import path from "node:path";
import type { ServerConfig } from "@/lib/server/config";
import type {
  DiskSpeaker,
  DiskSpeakers,
  SessionTailResponse,
  SessionTurn,
} from "@/lib/types";

const SAFE_ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_SESSION_DEPTH = 4;
const MAX_INITIAL_TURNS = 600;
const MAX_LOG_TAIL_BYTES = 256 * 1024;
const MAX_LOG_LINES = 500;
const MAX_TOOL_ARGS_CHARS = 600;

export class PathConfinementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathConfinementError";
  }
}

export class InvalidTaskIdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTaskIdError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncateChars(text: string, limit: number): string {
  const chars = Array.from(text);
  if (chars.length <= limit) {
    return text;
  }
  return `${chars.slice(0, limit).join("")}…`;
}

export async function resolveConfinedPath(
  rootDir: string,
  targetPath: string,
): Promise<string | null> {
  if (!rootDir || !targetPath || targetPath.includes("\0")) {
    return null;
  }
  const resolvedTarget = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(rootDir, targetPath);

  try {
    const [realRoot, realTarget] = await Promise.all([
      fs.realpath(rootDir),
      fs.realpath(resolvedTarget),
    ]);
    const prefix = realRoot.endsWith(path.sep)
      ? realRoot
      : `${realRoot}${path.sep}`;
    if (realTarget === realRoot || realTarget.startsWith(prefix)) {
      return realTarget;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseOwnerName(text: string): string | null {
  const marker = "The user's name is \"";
  const start = text.indexOf(marker);
  if (start === -1) {
    return null;
  }
  const rest = text.slice(start + marker.length);
  const end = rest.indexOf('"');
  if (end === -1) {
    return null;
  }
  const name = rest.slice(0, end).trim();
  return name.length > 0 ? name : null;
}

export async function loadDiskSpeakers(
  cfg: ServerConfig,
): Promise<DiskSpeakers> {
  const [soulText, voiceStat, speakersRaw] = await Promise.all([
    fs.readFile(cfg.soulPath, "utf8").catch(() => null),
    fs.stat(cfg.ownerVoiceprintPath).catch(() => null),
    fs.readFile(cfg.speakersPath, "utf8").catch(() => null),
  ]);

  const ownerName = soulText !== null ? parseOwnerName(soulText) : null;
  const ownerVoiceprint = voiceStat?.isFile() ?? false;
  const guests: DiskSpeaker[] = [];

  if (speakersRaw !== null) {
    try {
      const parsed: unknown = JSON.parse(speakersRaw);
      if (isRecord(parsed)) {
        for (const [id, meta] of Object.entries(parsed)) {
          if (!isRecord(meta)) {
            continue;
          }
          const name = typeof meta.name === "string" ? meta.name.trim() : "";
          if (name.length === 0) {
            continue;
          }
          const clips =
            typeof meta.clips === "number" &&
            Number.isFinite(meta.clips) &&
            meta.clips >= 0
              ? Math.floor(meta.clips)
              : 1;
          const speechSecs =
            typeof meta.speech_secs === "number" &&
            Number.isFinite(meta.speech_secs)
              ? meta.speech_secs
              : 0;
          const vouched =
            typeof meta.vouched === "boolean" ? meta.vouched : false;
          guests.push({
            id,
            name,
            clips,
            speech_secs: speechSecs,
            vouched,
          });
        }
      }
    } catch {
      // Ignore malformed speakers.json and return empty guest list.
    }
  }

  guests.sort((a, b) => {
    const lowerA = a.name.toLowerCase();
    const lowerB = b.name.toLowerCase();
    if (lowerA < lowerB) {
      return -1;
    }
    if (lowerA > lowerB) {
      return 1;
    }
    if (a.id < b.id) {
      return -1;
    }
    if (a.id > b.id) {
      return 1;
    }
    return 0;
  });

  return {
    owner_name: ownerName,
    owner_voiceprint: ownerVoiceprint,
    guests,
  };
}

function extractText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (
        isRecord(item) &&
        item.type === "text" &&
        typeof item.text === "string"
      ) {
        parts.push(item.text);
      }
    }
    return parts.join("\n");
  }
  return "";
}

function positiveFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function extractUsageCost(usage: unknown): number | null {
  if (!isRecord(usage)) {
    return null;
  }
  const costUsd =
    positiveFiniteNumber(usage.cost_usd) ?? positiveFiniteNumber(usage.costUsd);
  if (costUsd !== null) {
    return costUsd;
  }
  const directCost = positiveFiniteNumber(usage.cost);
  if (directCost !== null) {
    return directCost;
  }
  if (isRecord(usage.cost)) {
    const total = positiveFiniteNumber(usage.cost.total);
    if (total !== null) {
      return total;
    }
  }
  return null;
}

function extractCost(
  outer: Record<string, unknown>,
  msg: Record<string, unknown>,
): number {
  const direct =
    positiveFiniteNumber(outer.cost_usd) ??
    positiveFiniteNumber(outer.costUsd) ??
    extractUsageCost(outer.usage) ??
    positiveFiniteNumber(msg.cost_usd) ??
    positiveFiniteNumber(msg.costUsd) ??
    extractUsageCost(msg.usage);
  return direct ?? 0;
}

function parseToolArgs(rawArgs: unknown): {
  readonly args?: Readonly<Record<string, unknown>>;
  readonly text: string;
} {
  if (isRecord(rawArgs)) {
    return {
      args: rawArgs,
      text: JSON.stringify(rawArgs),
    };
  }
  if (typeof rawArgs === "string") {
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      if (isRecord(parsed)) {
        return {
          args: parsed,
          text: rawArgs,
        };
      }
    } catch {
      // Keep raw string when arguments are not valid JSON object.
    }
    return { text: rawArgs };
  }
  if (rawArgs !== undefined) {
    return { text: JSON.stringify(rawArgs) };
  }
  return { text: "" };
}

function parseAssistantTurns(content: unknown): SessionTurn[] {
  if (typeof content === "string") {
    if (content.trim().length === 0) {
      return [];
    }
    return [
      {
        kind: "assistant",
        title: "ASSISTANT",
        body: content,
        isError: false,
        cost: 0,
      },
    ];
  }
  if (!Array.isArray(content)) {
    return [];
  }

  const turns: SessionTurn[] = [];
  for (const item of content) {
    if (!isRecord(item)) {
      continue;
    }
    const itemType = typeof item.type === "string" ? item.type : "";
    if (itemType === "thinking") {
      const thinking =
        typeof item.thinking === "string"
          ? item.thinking
          : typeof item.text === "string"
            ? item.text
            : "";
      if (thinking.trim().length > 0) {
        turns.push({
          kind: "system",
          title: "THINKING",
          body: thinking,
          isError: false,
          cost: 0,
        });
      }
    } else if (itemType === "text") {
      const text = typeof item.text === "string" ? item.text : "";
      if (text.trim().length > 0) {
        turns.push({
          kind: "assistant",
          title: "ASSISTANT",
          body: text,
          isError: false,
          cost: 0,
        });
      }
    } else if (itemType === "toolCall" || itemType === "tool_use") {
      const toolName =
        typeof item.name === "string" && item.name.length > 0
          ? item.name
          : typeof item.toolName === "string" && item.toolName.length > 0
            ? item.toolName
            : "tool";
      const rawArgs =
        item.arguments !== undefined
          ? item.arguments
          : item.input !== undefined
            ? item.input
            : item.args;
      const { args, text } = parseToolArgs(rawArgs);
      turns.push({
        kind: "tool",
        title: `» ${toolName}`,
        body: truncateChars(text, MAX_TOOL_ARGS_CHARS),
        toolName,
        ...(args ? { args } : {}),
        isError: false,
        cost: 0,
      });
    }
  }
  return turns;
}

export function parsePiJsonlLine(line: string): SessionTurn[] {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [
      {
        kind: "meta",
        title: "raw",
        body: trimmed,
        isError: false,
        cost: 0,
      },
    ];
  }

  if (!isRecord(parsed)) {
    return [
      {
        kind: "meta",
        title: "raw",
        body: trimmed,
        isError: false,
        cost: 0,
      },
    ];
  }

  const entryType = typeof parsed.type === "string" ? parsed.type : "";
  if (entryType === "message_update") {
    return [];
  }
  if (entryType === "session") {
    const id = typeof parsed.id === "string" ? parsed.id : "?";
    return [
      {
        kind: "meta",
        title: id,
        body: "",
        isError: false,
        cost: 0,
      },
    ];
  }

  const msg = isRecord(parsed.message) ? parsed.message : parsed;
  const role = typeof msg.role === "string" ? msg.role : "";
  const cost = extractCost(parsed, msg);
  const content = msg.content;

  let turns: SessionTurn[] = [];
  if (role === "user") {
    const text = extractText(content);
    if (text.trim().length > 0) {
      turns = [
        {
          kind: "user",
          title: "USER",
          body: text,
          isError: false,
          cost: 0,
        },
      ];
    }
  } else if (role === "assistant") {
    turns = parseAssistantTurns(content);
  } else if (role === "toolResult") {
    const tool =
      typeof msg.toolName === "string" && msg.toolName.length > 0
        ? msg.toolName
        : typeof msg.name === "string" && msg.name.length > 0
          ? msg.name
          : "tool";
    const isError =
      typeof msg.isError === "boolean" ? msg.isError : Boolean(msg.is_error);
    const text = extractText(content);
    turns = [
      {
        kind: "tool_result",
        title: isError ? `${tool} · error` : `${tool} · result`,
        body: text,
        toolName: tool,
        isError,
        cost: 0,
      },
    ];
  } else if (role === "system") {
    const text = extractText(content);
    if (text.trim().length > 0) {
      turns = [
        {
          kind: "system",
          title: "SYSTEM",
          body: text,
          isError: false,
          cost: 0,
        },
      ];
    }
  }

  if (cost > 0 && turns.length > 0) {
    const [first, ...rest] = turns;
    if (first) {
      return [{ ...first, cost }, ...rest];
    }
  }
  return turns;
}

async function findNewestSessionFile(rootDir: string): Promise<string | null> {
  async function walk(
    dir: string,
    depth: number,
  ): Promise<{ mtimeMs: number; filePath: string } | null> {
    if (depth > MAX_SESSION_DEPTH) {
      return null;
    }
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    let best: { mtimeMs: number; filePath: string } | null = null;
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const subBest = await walk(fullPath, depth + 1);
        if (subBest && (best === null || subBest.mtimeMs > best.mtimeMs)) {
          best = subBest;
        }
        continue;
      }
      if (!entry.name.endsWith(".jsonl")) {
        continue;
      }
      const confined = await resolveConfinedPath(rootDir, fullPath);
      if (!confined) {
        continue;
      }
      try {
        const stat = await fs.stat(/*turbopackIgnore: true*/ confined);
        if (!stat.isFile()) {
          continue;
        }
        if (best === null || stat.mtimeMs > best.mtimeMs) {
          best = { mtimeMs: stat.mtimeMs, filePath: confined };
        }
      } catch {
        // Ignore transient deletion while scanning.
      }
    }
    return best;
  }

  const found = await walk(rootDir, 0);
  return found ? found.filePath : null;
}

async function readExactRange(
  handle: fs.FileHandle,
  position: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(
      buffer,
      totalRead,
      length - totalRead,
      position + totalRead,
    );
    if (bytesRead === 0) {
      break;
    }
    totalRead += bytesRead;
  }
  return totalRead === length ? buffer : buffer.subarray(0, totalRead);
}

export async function readSessionTail(
  cfg: ServerConfig,
  requestedPath?: string | null,
  offset = 0,
): Promise<SessionTailResponse> {
  let targetPath: string | null = null;
  const trimmedRequest = requestedPath?.trim() ?? "";

  if (trimmedRequest.length > 0) {
    const confined = await resolveConfinedPath(cfg.sessionsDir, trimmedRequest);
    if (!confined) {
      throw new PathConfinementError(
        "Requested session path is missing or outside sessions directory",
      );
    }
    const stat = await fs
      .stat(/*turbopackIgnore: true*/ confined)
      .catch(() => null);
    if (!stat?.isFile()) {
      throw new PathConfinementError("Requested session path is not a file");
    }
    targetPath = confined;
  } else {
    targetPath = await findNewestSessionFile(cfg.sessionsDir);
  }

  if (!targetPath) {
    return {
      path: null,
      offset: 0,
      reset: false,
      turns: [],
    };
  }

  let startOffset =
    typeof offset === "number" && Number.isFinite(offset) && offset > 0
      ? Math.floor(offset)
      : 0;
  let reset = false;

  const handle = await fs.open(/*turbopackIgnore: true*/ targetPath, "r");
  try {
    const stat = await handle.stat();
    const fileSize = stat.size;
    if (fileSize < startOffset) {
      startOffset = 0;
      reset = true;
    }
    if (fileSize === startOffset) {
      return {
        path: targetPath,
        offset: startOffset,
        reset,
        turns: [],
      };
    }

    const bytesToRead = fileSize - startOffset;
    const chunk = await readExactRange(handle, startOffset, bytesToRead);
    const lastNewline = chunk.lastIndexOf(0x0a);
    if (lastNewline === -1) {
      return {
        path: targetPath,
        offset: startOffset,
        reset,
        turns: [],
      };
    }

    const completeSlice = chunk.subarray(0, lastNewline + 1);
    const nextOffset = startOffset + lastNewline + 1;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(
      completeSlice,
    );

    const turns: SessionTurn[] = [];
    for (const rawLine of text.split("\n")) {
      const line = rawLine.trim();
      if (line.length === 0) {
        continue;
      }
      turns.push(...parsePiJsonlLine(line));
    }

    const finalTurns =
      startOffset === 0 && turns.length > MAX_INITIAL_TURNS
        ? turns.slice(-MAX_INITIAL_TURNS)
        : turns;

    return {
      path: targetPath,
      offset: nextOffset,
      reset,
      turns: finalTurns,
    };
  } finally {
    await handle.close();
  }
}

export function isValidSafeId(id: string): boolean {
  return SAFE_ID_RE.test(id) && id !== "." && id !== ".." && !id.includes("..");
}

export async function readProgressNote(
  cfg: ServerConfig,
  taskId: string,
): Promise<{ taskId: string; content: string; bytes: number }> {
  if (!isValidSafeId(taskId)) {
    throw new InvalidTaskIdError("Invalid taskId");
  }

  const candidate = path.join(cfg.notesDir, `${taskId}.md`);
  const existingLstat = await fs.lstat(candidate).catch(() => null);
  if (!existingLstat) {
    return { taskId, content: "", bytes: 0 };
  }

  const confined = await resolveConfinedPath(cfg.notesDir, `${taskId}.md`);
  if (!confined) {
    throw new PathConfinementError("Progress note escapes notes directory");
  }

  const stat = await fs
    .stat(/*turbopackIgnore: true*/ confined)
    .catch(() => null);
  if (!stat?.isFile()) {
    return { taskId, content: "", bytes: 0 };
  }

  const buf = await fs.readFile(/*turbopackIgnore: true*/ confined);
  return {
    taskId,
    content: buf.toString("utf8"),
    bytes: buf.byteLength,
  };
}

export async function readDaemonLogTail(
  cfg: ServerConfig,
  maxLines = 120,
): Promise<{ lines: number; content: string }> {
  const limit = Math.min(
    Math.max(1, Number.isFinite(maxLines) ? Math.floor(maxLines) : 120),
    MAX_LOG_LINES,
  );

  const confined = await resolveConfinedPath(cfg.logsDir, "jarvis.err.log");
  if (!confined) {
    return { lines: 0, content: "" };
  }

  const handle = await fs
    .open(/*turbopackIgnore: true*/ confined, "r")
    .catch(() => null);
  if (!handle) {
    return { lines: 0, content: "" };
  }

  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size === 0) {
      return { lines: 0, content: "" };
    }

    const readStart = Math.max(0, stat.size - MAX_LOG_TAIL_BYTES);
    const readLen = stat.size - readStart;
    const buf = await readExactRange(handle, readStart, readLen);
    let text = new TextDecoder("utf-8", { fatal: false }).decode(buf);

    if (readStart > 0) {
      const firstNewline = text.indexOf("\n");
      if (firstNewline !== -1 && firstNewline < text.length - 1) {
        text = text.slice(firstNewline + 1);
      }
    }

    const normalized = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
    if (normalized.length === 0) {
      return { lines: 0, content: "" };
    }

    const allLines = normalized.split("\n");
    const tail = allLines.slice(-limit);
    return {
      lines: tail.length,
      content: tail.join("\n"),
    };
  } finally {
    await handle.close();
  }
}
