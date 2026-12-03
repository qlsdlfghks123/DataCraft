import fs from "node:fs";
import path from "node:path";

import { CLOSE_MODES, type CloseMode } from "./stack";

/** The `.env` values the window needs (the port and close mode are for the Docker mode). */
export interface ProjectEnv {
  webPort: number;
  closeMode: CloseMode;
  /** Every `NAME=value` line, for the processes started without Docker (ADR-036). */
  values: Record<string, string>;
}

/** `NAME=value` lines as Compose reads them: comments, blank lines, quotes, CRLF. */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!match) continue;
    let value = match[2];
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) {
      value = quoted[2];
    } else {
      // An unquoted value ends at a ` #` comment.
      value = value.replace(/\s+#.*$/, "");
    }
    values[match[1]] = value;
  }
  return values;
}

export function parseProjectEnv(text: string): ProjectEnv {
  const env: ProjectEnv = { webPort: 3000, closeMode: "ask", values: parseEnvFile(text) };
  for (const line of text.split(/\r?\n/)) {
    const port = /^\s*WEB_PORT\s*=\s*(\d+)\s*$/.exec(line);
    if (port) {
      const value = Number(port[1]);
      if (value > 0 && value < 65536) env.webPort = value;
    }
    const mode = /^\s*DATACRAFT_CLOSE_MODE\s*=\s*(\w+)\s*$/i.exec(line);
    if (mode) {
      const value = mode[1].toLowerCase() as CloseMode;
      if (CLOSE_MODES.includes(value)) env.closeMode = value;
    }
  }
  return env;
}

export function readProjectEnv(projectDir: string): ProjectEnv {
  try {
    return parseProjectEnv(fs.readFileSync(path.join(projectDir, ".env"), "utf8"));
  } catch {
    return parseProjectEnv("");
  }
}

/** A DataCraft checkout: the Compose file of the stack sits at its root. */
export function isProjectDir(dir: string): boolean {
  try {
    const composeFile = fs.readFileSync(path.join(dir, "compose.yaml"), "utf8");
    return /^name:\s*datacraft-studio\s*$/m.test(composeFile);
  } catch {
    return false;
  }
}

export type Backend = "local" | "docker";

export interface DesktopSettings {
  /** The DataCraft checkout whose compose.yaml runs the app (chosen once). */
  projectDir?: string;
  /**
   * How the app runs (ADR-036): "local" without Docker, "docker" with the
   * Compose stack. Unset until the first start of an installer that carries
   * the runtime decides it.
   */
  backend?: Backend;
  /** When the data was moved from the Docker volume (ISO time). */
  migratedAt?: string;
  window?: WindowState;
  /** The page zoom factor the person chose (T53); unset means the default. */
  zoom?: number;
  /** Whether the app checks GitHub Releases for a new version by itself (T55); unset means off. */
  updateCheck?: boolean;
}

export interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export function loadSettings(file: string): DesktopSettings {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" ? (value as DesktopSettings) : {};
  } catch {
    return {};
  }
}

export function saveSettings(file: string, settings: DesktopSettings): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(settings, null, 2), "utf8");
    fs.renameSync(temp, file);
  } catch {
    // Not remembered; the next start asks again or uses the default size.
  }
}

/** Keeps a remembered window size sane (screens change between runs). */
export function sanitizeWindowState(state: WindowState | undefined): WindowState {
  const fallback: WindowState = { width: 1440, height: 900, maximized: false };
  if (!state || !Number.isFinite(state.width) || !Number.isFinite(state.height)) return fallback;
  return {
    x: Number.isFinite(state.x) ? state.x : undefined,
    y: Number.isFinite(state.y) ? state.y : undefined,
    width: Math.max(960, Math.min(state.width, 7680)),
    height: Math.max(600, Math.min(state.height, 4320)),
    maximized: Boolean(state.maximized),
  };
}
