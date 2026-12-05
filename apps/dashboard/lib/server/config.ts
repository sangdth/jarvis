import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ServerConfig {
  readonly jarvisHome: string;
  readonly brainHome: string;
  readonly dbPath: string;
  readonly sessionsDir: string;
  readonly tracesDir: string;
  readonly skillsDir: string;
  readonly notesDir: string;
  readonly logsDir: string;
  readonly speakersPath: string;
  readonly soulPath: string;
  readonly ownerVoiceprintPath: string;
  readonly host: string;
  readonly port: number;
  readonly connectHost: string;
  readonly endpointUrl: string;
  readonly apiKey: string;
}

export function expandPath(
  raw: string,
  env: Partial<NodeJS.ProcessEnv> = process.env,
): string {
  const trimmed = raw.trim();
  const home = env.HOME?.trim() || os.homedir();
  if (trimmed === "~") {
    return home || trimmed;
  }
  if (trimmed.startsWith("~/")) {
    return home ? path.join(home, trimmed.slice(2)) : trimmed;
  }
  return trimmed;
}

export function workspaceRootFrom(startPath: string): string | null {
  let current = path.resolve(startPath);
  while (true) {
    const pyproject = path.join(current, "pyproject.toml");
    try {
      if (fs.statSync(pyproject).isFile()) {
        const text = fs.readFileSync(pyproject, "utf8");
        if (text.includes("[tool.uv.workspace]")) {
          return current;
        }
      }
    } catch {
      // Ignore missing or unreadable pyproject.toml while walking up.
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export function parseEnvFile(
  filePath: string,
): Readonly<Record<string, string>> {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch {
    return {};
  }

  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const line = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    if (key.length === 0) {
      continue;
    }
    let value = line.slice(eqIndex + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function readToken(filePath: string): string | undefined {
  try {
    const token = fs.readFileSync(filePath, "utf8").trim();
    return token.length > 0 ? token : undefined;
  } catch {
    return undefined;
  }
}

function resolveBrainHome(
  jarvisHome: string,
  env: Partial<NodeJS.ProcessEnv>,
): string {
  const explicit = env.BRAIN_HOME?.trim() || env.SUPERBRAIN_HOME?.trim();
  if (explicit) {
    return expandPath(explicit, env);
  }
  const fresh = path.join(jarvisHome, "brain");
  const defaultJarvisHome = expandPath("~/.config/jarvis", env);
  const legacy = expandPath("~/.config/superbrain", env);
  if (
    !fs.existsSync(fresh) &&
    jarvisHome === defaultJarvisHome &&
    fs.existsSync(legacy)
  ) {
    return legacy;
  }
  return fresh;
}

function resolveConnectHost(host: string): string {
  const trimmed = host.trim();
  if (
    trimmed === "" ||
    trimmed === "0.0.0.0" ||
    trimmed === "::" ||
    trimmed === "[::]"
  ) {
    return "127.0.0.1";
  }
  return trimmed;
}

function parsePort(raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw.trim())) {
    return 8643;
  }
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? parsed
    : 8643;
}

export function loadServerConfig(
  env: Partial<NodeJS.ProcessEnv> = process.env,
  cwd?: string,
): ServerConfig {
  const explicitJarvisHome = env.JARVIS_HOME?.trim();
  const jarvisHome = explicitJarvisHome
    ? expandPath(explicitJarvisHome, env)
    : (workspaceRootFrom(cwd ?? process.cwd()) ??
      expandPath("~/.config/jarvis", env));

  const brainHome = resolveBrainHome(jarvisHome, env);

  const brainEnv = parseEnvFile(path.join(brainHome, ".env"));
  const jarvisEnv = parseEnvFile(path.join(jarvisHome, ".env"));
  const mergedFileEnv: Record<string, string> = {
    ...brainEnv,
    ...jarvisEnv,
  };

  const lookup = (key: string): string | undefined => {
    const fromEnv = env[key]?.trim();
    if (fromEnv) {
      return fromEnv;
    }
    const fromFile = mergedFileEnv[key]?.trim();
    return fromFile ? fromFile : undefined;
  };

  const host = lookup("BRAIN_HOST") ?? lookup("HOST") ?? "0.0.0.0";
  const port = parsePort(lookup("BRAIN_PORT") ?? lookup("PORT"));
  const connectHost = resolveConnectHost(host);
  const endpointHost =
    connectHost.includes(":") && !connectHost.startsWith("[")
      ? `[${connectHost}]`
      : connectHost;
  const endpointUrl = `http://${endpointHost}:${port}`;

  const apiKey =
    lookup("JARVIS_TOKEN") ??
    lookup("BRAIN_API_KEY") ??
    lookup("SUPERBRAIN_API_KEY") ??
    readToken(path.join(jarvisHome, "brain_token")) ??
    readToken(path.join(brainHome, "brain_token")) ??
    "";

  return {
    jarvisHome,
    brainHome,
    dbPath: path.join(brainHome, "state.db"),
    sessionsDir: path.join(brainHome, "sessions"),
    tracesDir: path.join(brainHome, "traces"),
    skillsDir: path.join(brainHome, "skills"),
    notesDir: path.join(brainHome, "memory", "progress"),
    logsDir: path.join(jarvisHome, "logs"),
    speakersPath: path.join(jarvisHome, "speakers", "speakers.json"),
    soulPath: path.join(jarvisHome, "SOUL.md"),
    ownerVoiceprintPath: path.join(jarvisHome, "owner_voice.npy"),
    host,
    port,
    connectHost,
    endpointUrl,
    apiKey,
  };
}
