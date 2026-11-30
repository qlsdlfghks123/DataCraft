/**
 * Running the app without Docker (ADR-036). The installer carries a Python
 * runtime with the API's locked packages and the web's standalone server;
 * this module starts them as child processes and stops them again. Every
 * system call goes through `LocalDeps`, so the order is tested without them.
 *
 * Starting: the ports must be free, then the API (its runner takes the
 * storage lock, migrates the catalog and reconciles unfinished work), then the
 * optional AI relay, then the web server. Stopping: the web server is ended
 * (it holds no data), the relay and the API are asked to stop with the run's
 * token so DuckDB closes cleanly, and only when they do not finish in time are
 * they ended by force.
 */

export interface LocalLayout {
  /** python.exe of the bundled runtime. */
  python: string;
  /** Folder holding the API code (`app/`, `alembic/`); the API's working directory. */
  apiDir: string;
  /** Folder of the web's standalone server (`server.js`, `launch.js`). */
  webDir: string;
  /** The program that runs `launch.js` as Node (Electron itself). */
  node: string;
  storageDir: string;
  logsDir: string;
}

export interface LocalPorts {
  web: number;
  api: number;
  relay: number;
}

export const LOCAL_PORTS: LocalPorts = { web: 3210, api: 8210, relay: 8211 };

/** The container's `mem_limit` (compose.yaml `API_MEMORY_LIMIT`, default 4g). */
export const DEFAULT_API_MEMORY_MB = 4096;
const RELAY_MEMORY_MB = 256;

/** Exit codes of `python -m app.local_server` (apps/api/app/local_server.py). */
export const EXIT_BAD_CONFIG = 2;
export const EXIT_LOCKED = 3;

export interface AiSettings {
  /** The OpenAI key; passed to the relay process only and never logged. */
  key: string;
  /** Other `DATACRAFT_AI_*` values for the relay (model, tokens, timeout). */
  relayEnv: Record<string, string>;
}

export interface LocalOptions {
  ports: LocalPorts;
  apiMemoryMb: number;
  /** `DATACRAFT_*` API settings from the project's `.env` (fixed ones removed). */
  apiEnv: Record<string, string>;
  /** Only when the `ai` profile is on and a key is set. */
  ai?: AiSettings;
  apiTimeoutMs: number;
  webTimeoutMs: number;
  stopTimeoutMs: number;
}

export interface Child {
  readonly pid: number | undefined;
  /** Resolves with the exit code (null when ended by a signal) once the process ends. */
  readonly exited: Promise<number | null>;
  kill(): void;
}

export interface SpawnOptions {
  cwd: string;
  env: Record<string, string>;
  /** Output of the process is appended here. */
  logFile: string;
}

export interface LocalDeps {
  spawn(file: string, args: string[], options: SpawnOptions): Child;
  /** HTTP status of a GET, or null when nothing answers. */
  get(url: string): Promise<number | null>;
  /** HTTP status of a POST with these headers, or null when nothing answers. */
  post(url: string, headers: Record<string, string>): Promise<number | null>;
  portFree(port: number): Promise<boolean>;
  fileExists(path: string): boolean;
  token(): string;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(text: string): void;
  /** The process id the children watch (this app's main process). */
  parentPid: number;
  /** The variables every child inherits (SystemRoot, TEMP, PATH, ...). */
  baseEnv: Record<string, string>;
}

export type LocalStep = "startingApi" | "startingWeb";

export type LocalError =
  | { kind: "missingRuntime" }
  | { kind: "portInUse"; port: number }
  | { kind: "storageInUse" }
  | { kind: "apiFailed"; code: number | null }
  | { kind: "apiTimeout"; seconds: number }
  | { kind: "webFailed"; code: number | null }
  | { kind: "webTimeout"; seconds: number };

export interface Service {
  name: "api" | "relay" | "web";
  child: Child;
  /** Set for the Python processes, which stop on request. */
  shutdownUrl?: string;
  token?: string;
}

export interface LocalRun {
  services: Service[];
  ports: LocalPorts;
}

export type LocalStartResult = { ok: true; run: LocalRun } | { ok: false; error: LocalError };

const POLL_MS = 250;
const SHUTDOWN_HEADER = "X-DataCraft-Shutdown";

/** API settings the desktop app sets itself; a value in `.env` is not used. */
const FIXED_API_SETTINGS = new Set([
  "DATACRAFT_STORAGE_DIR",
  "DATACRAFT_ALLOWED_HOSTS",
  "DATACRAFT_INTERNAL_HOSTS",
  "DATACRAFT_AI_RELAY_URL",
  "DATACRAFT_AI_RELAY_TOKEN",
  "DATACRAFT_PORT",
  "DATACRAFT_PARENT_PID",
  "DATACRAFT_SHUTDOWN_TOKEN",
  "DATACRAFT_MEMORY_LIMIT_MB",
  "DATACRAFT_CLOSE_MODE",
]);

/** Relay settings forwarded from `.env` (compose.yaml's ai-relay service). */
const RELAY_SETTINGS = ["DATACRAFT_AI_MODEL", "DATACRAFT_AI_MAX_OUTPUT_TOKENS", "DATACRAFT_AI_UPSTREAM_TIMEOUT_SECONDS"];

/** Splits a project `.env` into what the API and the relay may receive. */
export function settingsFromEnv(values: Record<string, string>): {
  apiEnv: Record<string, string>;
  apiMemoryMb: number;
  ai?: AiSettings;
} {
  const apiEnv: Record<string, string> = {};
  for (const [name, value] of Object.entries(values)) {
    if (!name.startsWith("DATACRAFT_") || FIXED_API_SETTINGS.has(name) || RELAY_SETTINGS.includes(name)) continue;
    apiEnv[name] = value;
  }
  const profiles = (values.COMPOSE_PROFILES ?? "").split(",").map((profile) => profile.trim());
  const key = (values.OPENAI_API_KEY ?? "").trim();
  let ai: AiSettings | undefined;
  if (profiles.includes("ai") && key) {
    const relayEnv: Record<string, string> = {};
    for (const name of RELAY_SETTINGS) {
      if (values[name]) relayEnv[name] = values[name];
    }
    ai = { key, relayEnv };
  }
  return { apiEnv, apiMemoryMb: parseMemory(values.API_MEMORY_LIMIT) ?? DEFAULT_API_MEMORY_MB, ai };
}

/** Docker's memory notation (`4g`, `3072m`) in MiB; undefined when unreadable. */
export function parseMemory(value: string | undefined): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([kmg]?)b?\s*$/i.exec(value ?? "");
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const mib = unit === "g" ? amount * 1024 : unit === "m" ? amount : unit === "k" ? amount / 1024 : amount / 1048576;
  return mib >= 256 ? Math.round(mib) : undefined;
}

function hosts(port: number): string {
  return `localhost:${port},127.0.0.1:${port}`;
}

async function waitFor(
  deps: LocalDeps,
  child: Child,
  ready: () => Promise<boolean>,
  timeoutMs: number,
): Promise<"ready" | "exited" | "timeout"> {
  let exited = false;
  void child.exited.then(() => {
    exited = true;
  });
  const deadline = deps.now() + timeoutMs;
  while (deps.now() < deadline) {
    if (exited) return "exited";
    if (await ready()) return "ready";
    await deps.sleep(POLL_MS);
  }
  return (await ready()) ? "ready" : "timeout";
}

async function exitCode(child: Child): Promise<number | null> {
  return child.exited;
}

export async function startLocal(
  deps: LocalDeps,
  layout: LocalLayout,
  options: LocalOptions,
  onStep: (step: LocalStep) => void,
): Promise<LocalStartResult> {
  if (!deps.fileExists(layout.python) || !deps.fileExists(`${layout.webDir}/launch.js`)) {
    return { ok: false, error: { kind: "missingRuntime" } };
  }
  const { ports } = options;
  const wanted = options.ai ? [ports.web, ports.api, ports.relay] : [ports.web, ports.api];
  for (const port of wanted) {
    if (!(await deps.portFree(port))) return { ok: false, error: { kind: "portInUse", port } };
  }

  const services: Service[] = [];
  const common = { ...deps.baseEnv, DATACRAFT_PARENT_PID: String(deps.parentPid) };
  const python = (role: "api" | "relay", env: Record<string, string>, port: number, memoryMb: number): Service => {
    const token = deps.token();
    const child = deps.spawn(layout.python, ["-B", "-E", "-s", "-X", "utf8", "-m", "app.local_server", role], {
      cwd: layout.apiDir,
      env: {
        ...common,
        ...env,
        DATACRAFT_PORT: String(port),
        DATACRAFT_SHUTDOWN_TOKEN: token,
        DATACRAFT_MEMORY_LIMIT_MB: String(memoryMb),
      },
      logFile: `${layout.logsDir}/${role}.log`,
    });
    return { name: role, child, shutdownUrl: `http://127.0.0.1:${port}/_local/shutdown`, token };
  };
  const fail = async (error: LocalError): Promise<LocalStartResult> => {
    await stopLocal(deps, { services, ports }, options.stopTimeoutMs);
    return { ok: false, error };
  };

  onStep("startingApi");
  const relayToken = options.ai ? deps.token() : "";
  const api = python(
    "api",
    {
      ...options.apiEnv,
      DATACRAFT_STORAGE_DIR: layout.storageDir,
      DATACRAFT_ALLOWED_HOSTS: hosts(ports.web),
      DATACRAFT_INTERNAL_HOSTS: hosts(ports.api),
      DATACRAFT_AI_RELAY_URL: `http://127.0.0.1:${ports.relay}`,
      ...(relayToken ? { DATACRAFT_AI_RELAY_TOKEN: relayToken } : {}),
    },
    ports.api,
    options.apiMemoryMb,
  );
  services.push(api);
  deps.log(`starting the API without Docker (port ${ports.api}, memory limit ${options.apiMemoryMb} MB)`);
  const apiState = await waitFor(
    deps,
    api.child,
    async () => (await deps.get(`http://127.0.0.1:${ports.api}/api/v1/health`)) === 200,
    options.apiTimeoutMs,
  );
  if (apiState === "exited") {
    const code = await exitCode(api.child);
    deps.log(`the API ended while starting (exit code ${code})`);
    return fail(code === EXIT_LOCKED ? { kind: "storageInUse" } : { kind: "apiFailed", code });
  }
  if (apiState === "timeout") return fail({ kind: "apiTimeout", seconds: Math.round(options.apiTimeoutMs / 1000) });

  if (options.ai) {
    const relay = python(
      "relay",
      {
        ...options.ai.relayEnv,
        OPENAI_API_KEY: options.ai.key,
        DATACRAFT_AI_ALLOWED_HOSTS: hosts(ports.relay),
        DATACRAFT_AI_RELAY_TOKEN: relayToken,
      },
      ports.relay,
      RELAY_MEMORY_MB,
    );
    services.push(relay);
    deps.log(`starting the AI relay (port ${ports.relay})`);
    // The API runs fine without the relay (the assistant shows "off"), so
    // its start is not awaited.
  }

  onStep("startingWeb");
  const web: Service = {
    name: "web",
    child: deps.spawn(layout.node, ["launch.js"], {
      cwd: layout.webDir,
      env: {
        ...common,
        ELECTRON_RUN_AS_NODE: "1",
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        HOSTNAME: "127.0.0.1",
        PORT: String(ports.web),
      },
      logFile: `${layout.logsDir}/web.log`,
    }),
  };
  services.push(web);
  deps.log(`starting the web server (port ${ports.web})`);
  const webState = await waitFor(
    deps,
    web.child,
    async () => (await deps.get(`http://127.0.0.1:${ports.web}/backend/health`)) === 200,
    options.webTimeoutMs,
  );
  if (webState === "exited") return fail({ kind: "webFailed", code: await exitCode(web.child) });
  if (webState === "timeout") return fail({ kind: "webTimeout", seconds: Math.round(options.webTimeoutMs / 1000) });
  deps.log("the app answers without Docker");
  return { ok: true, run: { services, ports } };
}

async function ended(deps: LocalDeps, child: Child, timeoutMs: number): Promise<boolean> {
  let done = false;
  void child.exited.then(() => {
    done = true;
  });
  const deadline = deps.now() + timeoutMs;
  while (!done && deps.now() < deadline) await deps.sleep(POLL_MS);
  return done;
}

/** Stops the web first, then the relay and the API on request (forced only after the timeout). */
export async function stopLocal(deps: LocalDeps, run: LocalRun, timeoutMs: number): Promise<void> {
  const order: Service["name"][] = ["web", "relay", "api"];
  for (const name of order) {
    for (const service of run.services.filter((candidate) => candidate.name === name)) {
      if (service.shutdownUrl && service.token) {
        const status = await deps.post(service.shutdownUrl, { [SHUTDOWN_HEADER]: service.token });
        if (status === 202 && (await ended(deps, service.child, timeoutMs))) {
          deps.log(`${name} stopped`);
          continue;
        }
        if (await ended(deps, service.child, 0)) continue;
        deps.log(`${name} did not stop in time; ending it`);
      }
      service.child.kill();
      deps.log((await ended(deps, service.child, 5000)) ? `${name} ended` : `${name} did not end`);
    }
  }
}
