/**
 * Starting and stopping the app's Docker stack (ADR-033, ported from the
 * retired PowerShell launcher by ADR-035). Everything that touches the system goes
 * through `StackDeps`, so the order of steps can be tested without Docker.
 *
 * Stopping keeps the rules of ADR-033: the app's own containers are stopped
 * (never removed, volumes untouched); Docker Desktop is quit unless other
 * containers keep it busy and the close mode says to keep it; and
 * `wsl --shutdown` runs only when no WSL distribution is running any more, so
 * another distribution (Ubuntu, ...) is never stopped.
 */

export type CloseMode = "ask" | "docker" | "app" | "none";

export const CLOSE_MODES: readonly CloseMode[] = ["ask", "docker", "app", "none"];

export interface RunResult {
  /** Exit code; -1 when the program could not start or ran past its timeout. */
  code: number;
  out: string;
}

export interface Container {
  id: string;
  name: string;
}

export interface StackDeps {
  run(file: string, args: string[], timeoutMs: number): Promise<RunResult>;
  /** True when the app answers on its health route. */
  appHealthy(): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(text: string): void;
  fileExists(path: string): boolean;
  /** Starts a program and does not wait for it (Docker Desktop itself). */
  launch(path: string): void;
}

export interface StackOptions {
  /** Compose project name (`datacraft-studio`). */
  project: string;
  composeFile: string;
  /** Full path of wsl.exe. */
  wsl: string;
  /** Full path of "Docker Desktop.exe", the fallback when `docker desktop start` is missing. */
  dockerDesktopExe: string;
  dockerTimeoutMs: number;
  appTimeoutMs: number;
}

export type StartStep = "checking" | "startingDocker" | "startingApp" | "waitingApp";

export type StartError =
  | { kind: "noDocker" }
  | { kind: "dockerTimeout"; seconds: number }
  | { kind: "notInstalled" }
  | { kind: "startFailed" }
  | { kind: "appTimeout"; seconds: number };

export type StartResult = { ok: true } | { ok: false; error: StartError };

export const APP_IMAGES = ["datacraft-studio/api:local", "datacraft-studio/web:local"];

const POLL_MS = 1000;

export function lines(text: string): string[] {
  return text
    .replace(/\0/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export async function waitUntil(
  deps: StackDeps,
  condition: () => Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = deps.now() + timeoutMs;
  while (deps.now() < deadline) {
    if (await condition()) return true;
    await deps.sleep(POLL_MS);
  }
  return condition();
}

function compose(options: StackOptions, ...args: string[]): string[] {
  return ["compose", "-p", options.project, "-f", options.composeFile, ...args];
}

export async function dockerRunning(deps: StackDeps): Promise<boolean> {
  return (await deps.run("docker", ["info", "--format", "{{.ServerVersion}}"], 15_000)).code === 0;
}

/**
 * Brings the app up: Docker Desktop first when it is off, then the app's
 * containers. Existing containers are only started, never recreated, so
 * opening the app never switches to a newer image; without containers they
 * are created from the installed images, and nothing is ever built.
 */
export async function startStack(
  deps: StackDeps,
  options: StackOptions,
  onStep: (step: StartStep) => void,
): Promise<StartResult> {
  if (await deps.appHealthy()) return { ok: true };
  onStep("checking");

  if (!(await dockerRunning(deps))) {
    onStep("startingDocker");
    deps.log("starting Docker Desktop");
    const started = (await deps.run("docker", ["desktop", "start", "--detach"], 60_000)).code === 0;
    if (!started) {
      if (!deps.fileExists(options.dockerDesktopExe)) return { ok: false, error: { kind: "noDocker" } };
      deps.launch(options.dockerDesktopExe);
    }
    if (!(await waitUntil(deps, () => dockerRunning(deps), options.dockerTimeoutMs))) {
      return { ok: false, error: { kind: "dockerTimeout", seconds: Math.round(options.dockerTimeoutMs / 1000) } };
    }
  }

  // Docker Desktop restarts the containers by itself (restart: unless-stopped);
  // give that a moment before starting anything.
  if (await waitUntil(deps, () => deps.appHealthy(), 10_000)) return { ok: true };

  onStep("startingApp");
  const existing = await deps.run("docker", compose(options, "ps", "-a", "-q"), 30_000);
  let result: RunResult;
  if (existing.code === 0 && existing.out.trim()) {
    deps.log("starting the app containers");
    result = await deps.run("docker", compose(options, "start"), 120_000);
  } else {
    for (const image of APP_IMAGES) {
      if ((await deps.run("docker", ["image", "inspect", image], 30_000)).code !== 0) {
        return { ok: false, error: { kind: "notInstalled" } };
      }
    }
    deps.log("creating the app containers from the installed images");
    result = await deps.run("docker", compose(options, "up", "-d", "--no-build"), 180_000);
  }
  if (result.code !== 0) return { ok: false, error: { kind: "startFailed" } };

  onStep("waitingApp");
  if (!(await waitUntil(deps, () => deps.appHealthy(), options.appTimeoutMs))) {
    return { ok: false, error: { kind: "appTimeout", seconds: Math.round(options.appTimeoutMs / 1000) } };
  }
  return { ok: true };
}

export async function runningContainers(deps: StackDeps, filter: string[] = []): Promise<Container[]> {
  const result = await deps.run("docker", ["ps", "--format", "{{.ID}} {{.Names}}", ...filter], 30_000);
  if (result.code !== 0) return [];
  return lines(result.out).map((line) => {
    const space = line.indexOf(" ");
    return space < 0 ? { id: line, name: line } : { id: line.slice(0, space), name: line.slice(space + 1) };
  });
}

export async function runningWsl(deps: StackDeps, options: StackOptions): Promise<string[]> {
  const installed = lines((await deps.run(options.wsl, ["--list", "--quiet"], 30_000)).out);
  // With nothing running wsl prints a (localized) sentence instead of names;
  // only names of installed distributions count.
  return lines((await deps.run(options.wsl, ["--list", "--running", "--quiet"], 30_000)).out).filter((name) =>
    installed.includes(name),
  );
}

export type StopOutcome =
  | "dockerNotRunning"
  | "keptForOthers"
  | "dockerStopFailed"
  | "wslKept"
  | "wslShutDown";

/**
 * Stops what the app started, after its window closed (ADR-033 step 2) or
 * after the data moved out of Docker (ADR-036).
 * `confirmStopDocker` is asked only in "ask" mode and only when other
 * containers are running.
 */
export async function stopStack(
  deps: StackDeps,
  options: StackOptions,
  mode: Exclude<CloseMode, "none">,
  confirmStopDocker: (others: Container[]) => Promise<boolean>,
): Promise<StopOutcome> {
  deps.log(`stopping Docker; close mode '${mode}'`);
  if (!(await dockerRunning(deps))) {
    deps.log("Docker is not running; nothing to stop");
    return "dockerNotRunning";
  }

  // 1. The app's own containers. Stopped, not removed; the volume stays.
  let result = await deps.run("docker", compose(options, "stop"), 180_000);
  const left = await runningContainers(deps, ["--filter", `label=com.docker.compose.project=${options.project}`]);
  if (left.length > 0) {
    // For example the AI relay when its profile is no longer in .env.
    result = await deps.run("docker", ["stop", ...left.map((container) => container.id)], 120_000);
  }
  deps.log(`app containers stopped (exit ${result.code})`);

  // 2. Docker Desktop, unless other containers keep it busy.
  const others = await runningContainers(deps);
  if (others.length > 0) {
    const names = others.map((container) => container.name).join(", ");
    const stopDocker =
      mode === "docker" ? true : mode === "ask" ? await confirmStopDocker(others) : false;
    if (!stopDocker) {
      deps.log(`Docker Desktop left running for other containers: ${names}`);
      return "keptForOthers";
    }
    deps.log(`quitting Docker Desktop although other containers run: ${names}`);
  }
  result = await deps.run("docker", ["desktop", "stop"], 180_000);
  deps.log(`docker desktop stop (exit ${result.code})`);
  if (result.code !== 0) return "dockerStopFailed";

  // 3. The WSL VM (VmmemWSL). It ends by itself a minute after its last
  // distribution stops; shut it down right away when nothing else uses it.
  await waitUntil(
    deps,
    async () => (await runningWsl(deps, options)).every((name) => !name.startsWith("docker-desktop")),
    60_000,
  );
  const running = await runningWsl(deps, options);
  if (running.length > 0) {
    deps.log(`WSL left running for: ${running.join(", ")}`);
    return "wslKept";
  }
  result = await deps.run(options.wsl, ["--shutdown"], 60_000);
  deps.log(`wsl --shutdown (exit ${result.code})`);
  return "wslShutDown";
}
