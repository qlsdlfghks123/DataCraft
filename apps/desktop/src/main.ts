/**
 * DataCraft Studio desktop window (ADR-035). It replaced the Edge app window
 * and the PowerShell launcher (ADR-033, ADR-034; both retired by ADR-037): it starts the app, shows it
 * in a frameless window whose title bar the app draws itself (window buttons
 * included), and stops what it started when the window closes.
 *
 * An installer that carries the runtime runs the API and the web server as
 * child processes, without Docker (ADR-036, local.ts); otherwise, or when the
 * settings say "docker", it starts the Docker stack (stack.ts).
 */
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { NsisUpdater } from "electron-updater";

import {
  LOCAL_PORTS,
  settingsFromEnv,
  startLocal,
  stopLocal,
  type Child,
  type LocalDeps,
  type LocalLayout,
  type LocalRun,
} from "./local";
import { createLogger } from "./log";
import {
  activeWorkText,
  askDockerText,
  CHOOSE_PROJECT_TEXT,
  CLOSING_RELAUNCH_TEXT,
  CLOSING_TEXT,
  DOCKER_AFTER_MOVE_TEXT,
  LOCAL_LOG_HINT,
  LOCAL_STEP_TEXT,
  localErrorText,
  LOG_HINT,
  MOVE_BUTTONS,
  MOVE_DETAIL,
  MOVE_QUESTION,
  MOVED_STOPPING_TEXT,
  moveErrorText,
  MOVING_TEXT,
  NOT_A_PROJECT_TEXT,
  RESTARTING_TEXT,
  startErrorText,
  STEP_TEXT,
  TITLE,
  UNSAVED_DETAIL,
  UNSAVED_TITLE,
} from "./messages";
import { hasData, migrateFromDocker, type MigrateDeps } from "./migrate";
import {
  isProjectDir,
  loadSettings,
  parseProjectEnv,
  readProjectEnv,
  sanitizeWindowState,
  saveSettings,
  type DesktopSettings,
  type ProjectEnv,
} from "./settings";
import { startStack, stopStack, type Container, type RunResult, type StackDeps, type StackOptions } from "./stack";
import {
  AUTO_CHECK_DEFAULT,
  AUTO_CHECK_DELAY_MS,
  AUTO_CHECK_INTERVAL_MS,
  installerArgs,
  isStaleInstaller,
  releaseNotesUrl,
  UpdateController,
  type Updater,
} from "./update";
import { countActiveWork } from "./work";
import { DEFAULT_ZOOM, sanitizeZoom, stepZoom, ZOOM_STEPS } from "./zoom";

const PROJECT = "datacraft-studio";
/** `--sidebar` (tokens.ts): the title bar's tone, shown before the first paint. */
const TITLE_BAR_COLOR = "#ebeeed";

const dataDir = path.join(process.env.LOCALAPPDATA ?? app.getPath("appData"), "DataCraftStudio");
// Everything the window keeps (settings, browser storage) sits next to the
// launcher log, in one folder of the app's own.
app.setPath("userData", path.join(dataDir, "desktop"));
const settingsFile = path.join(app.getPath("userData"), "settings.json");
const log = createLogger(path.join(dataDir, "launcher.log"), PROJECT);

const startPage = path.join(__dirname, "..", "static", "start.html");
const startPageUrl = pathToFileURL(startPage).href;
const iconPath = app.isPackaged
  ? path.join(process.resourcesPath, "icon.ico")
  : path.join(__dirname, "..", "..", "web", "app", "favicon.ico");

type Phase = "starting" | "failed" | "running" | "stopping";

interface StartStatus {
  kind: "progress" | "error" | "choose" | "closing";
  text: string;
  detail?: string;
}

let settings: DesktopSettings = {};
let phase: Phase = "starting";
let status: StartStatus = { kind: "progress", text: STEP_TEXT.checking };
let mainWindow: BrowserWindow | null = null;
let statusWindow: BrowserWindow | null = null;
let projectDir = "";
let projectEnv: ProjectEnv = parseProjectEnv("");
let allowClose = false;
let relaunchAfterStop = false;
/** How this run serves the app; decided in start(). */
let backend: "local" | "docker" = "docker";
let localRun: LocalRun | null = null;
let restarts: number[] = [];
/** How large the page is drawn (T53, zoom.ts); remembered in the settings. */
let zoom = DEFAULT_ZOOM;
/** New versions (T55, update.ts); made once the settings are read. */
let update: UpdateController | null = null;
let autoCheckStarted = false;
/** The downloaded installer to run once the app has stopped ("다시 시작해서 업데이트"). */
let pendingInstaller: string | null = null;

const storageDir = path.join(dataDir, "storage");
/** Where electron-updater keeps a downloaded installer (static/app-update.yml: updaterCacheDirName). */
const updatesDir = path.join(dataDir, "updates");
const logsDir = path.join(dataDir, "logs");
const backupsDir = path.join(dataDir, "backups");

function webPort(): number {
  return backend === "local" ? LOCAL_PORTS.web : projectEnv.webPort;
}

function appOrigin(): string {
  return `http://localhost:${webPort()}`;
}

/**
 * The runtime the installer carries (ADR-036): resources/backend/python,
 * resources/backend/api and resources/web. From a checkout, a runtime built
 * by `npm run runtime` (build/runtime) or DATACRAFT_DESKTOP_RUNTIME is used.
 */
function runtimeLayout(): LocalLayout | null {
  const root = app.isPackaged
    ? process.resourcesPath
    : (process.env.DATACRAFT_DESKTOP_RUNTIME ?? path.join(__dirname, "..", "build", "runtime"));
  const python =
    process.platform === "win32"
      ? path.join(root, "backend", "python", "python.exe")
      : path.join(root, "backend", "python", "bin", "python3");
  if (!fs.existsSync(python)) return null;
  return {
    python,
    apiDir: path.join(root, "backend", "api"),
    webDir: path.join(root, "web"),
    node: process.execPath,
    storageDir,
    logsDir,
  };
}

// --- system access ---------------------------------------------------------------

function run(file: string, args: string[], timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        encoding: "utf8",
        cwd: projectDir || undefined,
        // Compose reads WEB_PORT for the published port and the allowed hosts;
        // wsl.exe writes UTF-16 unless told otherwise.
        env: { ...process.env, DOCKER_CLI_HINTS: "false", WSL_UTF8: "1", WEB_PORT: String(projectEnv.webPort) },
      },
      (error, stdout) => {
        if (error) {
          resolve({ code: typeof error.code === "number" ? error.code : -1, out: stdout ?? "" });
          return;
        }
        resolve({ code: 0, out: stdout });
      },
    );
  });
}

async function fetchLocal(route: string): Promise<Response> {
  // 127.0.0.1, not localhost: the port is published on IPv4 loopback only.
  return fetch(`http://127.0.0.1:${webPort()}${route}`, { signal: AbortSignal.timeout(3000) });
}

const deps: StackDeps = {
  run,
  appHealthy: async () => {
    try {
      // The Docker stack's own port, also while moving data in local mode.
      const url = `http://127.0.0.1:${projectEnv.webPort}/backend/health`;
      return (await fetch(url, { signal: AbortSignal.timeout(3000) })).status === 200;
    } catch {
      return false;
    }
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  log,
  fileExists: (file) => fs.existsSync(file),
  launch: (file) => {
    spawn(file, [], { detached: true, stdio: "ignore", windowsHide: false }).unref();
  },
};

async function httpStatus(url: string, init: RequestInit = {}): Promise<number | null> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(3000) });
    await response.arrayBuffer().catch(() => undefined);
    return response.status;
  } catch {
    return null;
  }
}

/** The variables a child needs from this environment; nothing else is passed on. */
function baseEnv(): Record<string, string> {
  const names = [
    "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "Path", "PATH", "TEMP", "TMP",
    "USERPROFILE", "LOCALAPPDATA", "APPDATA", "HOMEDRIVE", "HOMEPATH", "USERNAME", "COMPUTERNAME",
    "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "HOME", "LANG",
  ];
  const env: Record<string, string> = {};
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function rotate(file: string, limit: number): void {
  try {
    if (fs.statSync(file).size > limit) fs.renameSync(file, `${file}.1`);
  } catch {
    // No file yet.
  }
}

const localDeps: LocalDeps = {
  spawn: (file, args, options): Child => {
    fs.mkdirSync(path.dirname(options.logFile), { recursive: true });
    rotate(options.logFile, 5 * 1024 * 1024);
    const output = fs.openSync(options.logFile, "a");
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: ["ignore", output, output],
    });
    fs.closeSync(output);
    const exited = new Promise<number | null>((resolve) => {
      child.once("exit", (code) => resolve(code));
      child.once("error", () => resolve(-1));
    });
    return {
      pid: child.pid,
      exited,
      kill: () => {
        child.kill();
      },
    };
  },
  get: (url) => httpStatus(url),
  post: (url, headers) => httpStatus(url, { method: "POST", headers }),
  portFree: (port) =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    }),
  fileExists: (file) => fs.existsSync(file),
  token: () => randomBytes(32).toString("hex"),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  log,
  parentPid: process.pid,
  baseEnv: baseEnv(),
};

const migrateDeps: MigrateDeps = {
  run: (file, args, timeoutMs) => run(file, args, timeoutMs),
  exists: (file) => fs.existsSync(file),
  readText: (file) => fs.readFileSync(file, "utf8"),
  sha256: (file) =>
    new Promise((resolve, reject) => {
      const hash = createHash("sha256");
      fs.createReadStream(file)
        .on("data", (chunk) => hash.update(chunk))
        .on("end", () => resolve(hash.digest("hex")))
        .on("error", reject);
    }),
  mkdir: (dir) => fs.mkdirSync(dir, { recursive: true }),
  remove: (target) => fs.rmSync(target, { recursive: true, force: true }),
  rename: (from, to) => fs.renameSync(from, to),
  list: (dir) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  },
  stamp: () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, ""),
  log,
};

function stackOptions(): StackOptions {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
  return {
    project: PROJECT,
    composeFile: path.join(projectDir, "compose.yaml"),
    wsl: path.join(systemRoot, "System32", "wsl.exe"),
    dockerDesktopExe: path.join(programFiles, "Docker", "Docker", "Docker Desktop.exe"),
    dockerTimeoutMs: 240_000,
    appTimeoutMs: 180_000,
  };
}

// --- start screen ------------------------------------------------------------------

function setStatus(next: StartStatus): void {
  status = next;
  for (const window of [mainWindow, statusWindow]) {
    if (window && !window.isDestroyed() && window.webContents.getURL().startsWith(startPageUrl)) {
      window.webContents.send("start:status", status);
    }
  }
}

function resolveProjectDir(): string | undefined {
  const candidates = [
    settings.projectDir,
    process.env.DATACRAFT_PROJECT_DIR,
    // Run from a checkout (npm start): apps/desktop/dist -> the repository root.
    app.isPackaged ? undefined : path.resolve(__dirname, "..", "..", ".."),
  ];
  return candidates.find((dir): dir is string => Boolean(dir) && isProjectDir(dir as string));
}

async function start(): Promise<void> {
  phase = "starting";
  setStatus({ kind: "progress", text: STEP_TEXT.checking });
  const layout = runtimeLayout();
  if (layout && settings.backend !== "docker") {
    await startWithoutDocker(layout);
    return;
  }
  backend = "docker";
  const dir = resolveProjectDir();
  if (!dir) {
    phase = "failed";
    setStatus({ kind: "choose", text: CHOOSE_PROJECT_TEXT });
    return;
  }
  projectDir = dir;
  projectEnv = readProjectEnv(dir);
  log(`opening the app window (desktop ${app.getVersion()}, port ${projectEnv.webPort})`);
  if (settings.migratedAt && mainWindow) {
    void dialog.showMessageBox(mainWindow, { type: "warning", title: TITLE, message: DOCKER_AFTER_MOVE_TEXT, noLink: true });
  }
  const result = await startStack(deps, stackOptions(), (step) => setStatus({ kind: "progress", text: STEP_TEXT[step] }));
  if (!result.ok) {
    phase = "failed";
    log(`starting failed: ${result.error.kind}`);
    setStatus({ kind: "error", text: startErrorText(result.error), detail: LOG_HINT });
    return;
  }
  await showApp();
}

/** The start page is replaced by the app's own address. */
async function showApp(): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  phase = "running";
  startAutoCheck();
  try {
    await mainWindow.loadURL(`${appOrigin()}/`);
  } catch (error) {
    // The start page still loading when the app replaces it rejects with
    // ERR_ABORTED (-3); the app itself loads fine, so that is not a failure.
    if ((error as { code?: string }).code === "ERR_ABORTED") return;
    log(`loading the app failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Asks once, on the first start without Docker, what to do with the data in Docker. */
async function firstStartChoice(dir: string | undefined): Promise<"move" | "empty" | "docker"> {
  if (!dir || !mainWindow) return "empty";
  // Without the Docker CLI there is no Docker data to move.
  if ((await run("docker", ["--version"], 15_000)).code !== 0) return "empty";
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "question",
    title: TITLE,
    message: MOVE_QUESTION,
    detail: MOVE_DETAIL,
    buttons: MOVE_BUTTONS,
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  return response === 0 ? "move" : response === 2 ? "docker" : "empty";
}

/** Copies the Docker volume into the storage folder; Docker is started and stopped again. */
async function moveData(): Promise<boolean> {
  setStatus({ kind: "progress", text: MOVING_TEXT });
  log("moving the data from Docker to the storage folder");
  const up = await startStack(deps, stackOptions(), () => setStatus({ kind: "progress", text: MOVING_TEXT }));
  if (!up.ok) {
    log(`moving the data: Docker did not start (${up.error.kind})`);
    setStatus({ kind: "error", text: startErrorText(up.error), detail: LOG_HINT });
    return false;
  }
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const result = await migrateFromDocker(migrateDeps, {
    projectDir,
    project: PROJECT,
    storageDir,
    backupDir: backupsDir,
    powershell: path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    tar: path.join(systemRoot, "System32", "tar.exe"),
  });
  if (result.ok) {
    settings.migratedAt = new Date().toISOString();
    saveSettings(settingsFile, settings);
  }
  // Docker is put back the way the close mode says, moved or not.
  if (projectEnv.closeMode !== "none") {
    setStatus({ kind: "progress", text: MOVED_STOPPING_TEXT });
    log("moving finished; putting Docker back as the close mode says");
    try {
      await stopStack(deps, stackOptions(), projectEnv.closeMode, askStopDocker);
    } catch (error) {
      log(`stopping Docker after moving failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!result.ok && result.error.kind !== "noVolume") {
    setStatus({ kind: "error", text: moveErrorText(result.error), detail: LOG_HINT });
    return false;
  }
  if (!result.ok) log("moving the data: Docker holds no DataCraft data; starting empty");
  return true;
}

async function startWithoutDocker(layout: LocalLayout): Promise<void> {
  backend = "local";
  const dir = resolveProjectDir();
  projectDir = dir ?? "";
  projectEnv = dir ? readProjectEnv(dir) : parseProjectEnv("");
  log(`opening the app window without Docker (desktop ${app.getVersion()}, port ${LOCAL_PORTS.web})`);

  if (settings.backend === undefined && !hasData(migrateDeps, storageDir)) {
    const choice = await firstStartChoice(dir);
    if (choice === "docker") {
      settings.backend = "docker";
      saveSettings(settingsFile, settings);
      await start();
      return;
    }
    if (choice === "move" && !(await moveData())) {
      phase = "failed";
      return;
    }
  }
  if (settings.backend !== "local") {
    settings.backend = "local";
    saveSettings(settingsFile, settings);
  }

  const fromEnv = settingsFromEnv(projectEnv.values);
  const result = await startLocal(
    localDeps,
    layout,
    {
      ports: LOCAL_PORTS,
      apiMemoryMb: fromEnv.apiMemoryMb,
      apiEnv: fromEnv.apiEnv,
      ai: fromEnv.ai,
      apiTimeoutMs: 180_000,
      webTimeoutMs: 60_000,
      stopTimeoutMs: 15_000,
    },
    (step) => setStatus({ kind: "progress", text: LOCAL_STEP_TEXT[step] }),
  );
  if (!result.ok) {
    phase = "failed";
    log(`starting without Docker failed: ${result.error.kind}`);
    setStatus({ kind: "error", text: localErrorText(result.error), detail: LOCAL_LOG_HINT });
    return;
  }
  localRun = result.run;
  watchLocal(result.run);
  await showApp();
}

/** A process that ends while the app runs is started again, like a container (restart: unless-stopped). */
function watchLocal(current: LocalRun): void {
  for (const service of current.services) {
    void service.child.exited.then(async (code) => {
      if (localRun !== current || phase !== "running") return;
      log(`${service.name} ended unexpectedly (exit code ${code})`);
      if (service.name === "relay") return; // The assistant shows "off"; the app goes on.
      const now = Date.now();
      restarts = restarts.filter((time) => now - time < 10 * 60_000);
      restarts.push(now);
      phase = "starting";
      localRun = null;
      await stopLocal(localDeps, current, 15_000);
      if (!mainWindow || mainWindow.isDestroyed()) return;
      void mainWindow.loadFile(startPage);
      if (restarts.length > 3) {
        phase = "failed";
        setStatus({ kind: "error", text: localErrorText({ kind: "apiFailed", code }), detail: LOCAL_LOG_HINT });
        return;
      }
      setStatus({ kind: "progress", text: RESTARTING_TEXT });
      await start();
    });
  }
}

async function chooseProject(): Promise<void> {
  if (phase !== "failed" || !mainWindow) return;
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: "DataCraft Studio 프로젝트 폴더",
    properties: ["openDirectory"],
  });
  const dir = picked.filePaths[0];
  if (picked.canceled || !dir) return;
  if (!isProjectDir(dir)) {
    setStatus({ kind: "choose", text: NOT_A_PROJECT_TEXT });
    return;
  }
  settings.projectDir = dir;
  saveSettings(settingsFile, settings);
  await start();
}

// --- windows ---------------------------------------------------------------------

/** Calls from the app's own pages or the start screen only. */
function trusted(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? "";
  if (url.startsWith(startPageUrl)) return true;
  try {
    return phase === "running" && new URL(url).origin === appOrigin();
  } catch {
    return false;
  }
}

function allowedUrl(url: string): boolean {
  if (url.startsWith(startPageUrl)) return true;
  try {
    return new URL(url).origin === appOrigin();
  } catch {
    return false;
  }
}

function secureContents(window: BrowserWindow): void {
  const contents = window.webContents;
  // Only the app's own address: no other site, no new windows.
  contents.on("will-navigate", (event, url) => {
    if (!allowedUrl(url)) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!allowedUrl(url)) event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

function keyboardShortcuts(window: BrowserWindow): void {
  const contents = window.webContents;
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const history = contents.navigationHistory;
    const ctrl = input.control && !input.alt && !input.meta;
    if (input.alt && !input.control && input.key === "ArrowLeft") {
      if (history.canGoBack()) history.goBack();
    } else if (input.alt && !input.control && input.key === "ArrowRight") {
      if (history.canGoForward()) history.goForward();
    } else if (ctrl && (input.key === "=" || input.key === "+")) {
      setZoom(window, stepZoom(zoom, 1));
    } else if (ctrl && input.key === "-") {
      setZoom(window, stepZoom(zoom, -1));
    } else if (ctrl && input.key === "0") {
      setZoom(window, DEFAULT_ZOOM);
    } else if (input.key === "F5" || (ctrl && input.key.toLowerCase() === "r")) {
      if (phase === "running") contents.reload();
    } else if (input.key === "F12" && !app.isPackaged) {
      contents.toggleDevTools();
    } else {
      return;
    }
    event.preventDefault();
  });
  // Ctrl + mouse wheel.
  contents.on("zoom-changed", (_event, direction) => setZoom(window, stepZoom(zoom, direction === "in" ? 1 : -1)));
  // Chromium keeps a zoom per address; the start screen and the app share one.
  contents.on("did-navigate", () => contents.setZoomFactor(zoom));
  // The mouse's back and forward buttons.
  window.on("app-command", (_event, command) => {
    const history = contents.navigationHistory;
    if (command === "browser-backward" && history.canGoBack()) history.goBack();
    if (command === "browser-forward" && history.canGoForward()) history.goForward();
  });
}

function setZoom(window: BrowserWindow, factor: number): void {
  zoom = sanitizeZoom(factor);
  window.webContents.setZoomFactor(zoom);
  settings.zoom = zoom;
  saveSettings(settingsFile, settings);
  window.webContents.send("window:zoom", zoom);
}

function saveWindowState(window: BrowserWindow): void {
  const bounds = window.getNormalBounds();
  settings.window = { ...bounds, maximized: window.isMaximized() };
  saveSettings(settingsFile, settings);
}

function createMainWindow(): BrowserWindow {
  const state = sanitizeWindowState(settings.window);
  const window = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 960,
    minHeight: 600,
    frame: false,
    show: false,
    title: TITLE,
    backgroundColor: TITLE_BAR_COLOR,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      zoomFactor: zoom,
    },
  });
  if (state.maximized) window.maximize();
  window.once("ready-to-show", () => window.show());
  secureContents(window);
  keyboardShortcuts(window);

  const sendMaximized = () => window.webContents.send("window:maximized", window.isMaximized());
  window.on("maximize", sendMaximized);
  window.on("unmaximize", sendMaximized);

  window.on("close", (event) => {
    saveWindowState(window);
    if (phase !== "running" || allowClose) return;
    event.preventDefault();
    void confirmClose(window);
  });
  // The app asks before leaving unsaved edits (beforeunload). Electron would
  // silently keep the window open instead, so the question is asked here.
  window.webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: "question",
      title: TITLE,
      message: UNSAVED_TITLE,
      detail: UNSAVED_DETAIL,
      buttons: ["나가기", "머무르기"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice === 0) {
      event.preventDefault();
    } else {
      allowClose = false;
      pendingInstaller = null;
    }
  });
  window.on("closed", () => {
    mainWindow = null;
    if (phase === "running") {
      void stopApp();
    } else if (phase !== "stopping") {
      // Closing while starting gives up waiting; nothing is stopped (as before).
      app.quit();
    }
  });

  void window.loadFile(startPage);
  return window;
}

async function confirmClose(window: BrowserWindow): Promise<void> {
  if (!(await confirmActiveWork(window))) return;
  allowClose = true;
  window.close();
}

/** Asks before ending running jobs; true when there are none or the person goes on. */
async function confirmActiveWork(window: BrowserWindow): Promise<boolean> {
  let active = 0;
  try {
    active = await countActiveWork(async (route) => (await fetchLocal(route)).json());
  } catch {
    active = 0;
  }
  if (active > 0) {
    const { response } = await dialog.showMessageBox(window, {
      type: "warning",
      title: TITLE,
      message: "실행 중인 작업이 있습니다",
      detail: activeWorkText(active),
      buttons: ["닫기", "취소"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return response === 0;
  }
  return true;
}

function createStatusWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 460,
    height: 180,
    resizable: false,
    minimizable: false,
    maximizable: false,
    frame: false,
    show: false,
    title: TITLE,
    backgroundColor: TITLE_BAR_COLOR,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  secureContents(window);
  // The window stays until stopping is done; it cannot be closed by hand.
  window.on("close", (event) => {
    if (phase === "stopping") event.preventDefault();
  });
  window.once("ready-to-show", () => window.show());
  void window.loadFile(startPage, { query: { mode: "closing" } });
  return window;
}

async function askStopDocker(others: Container[]): Promise<boolean> {
  const options = {
    type: "question" as const,
    title: TITLE,
    message: askDockerText(others),
    buttons: ["예", "아니요"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  const owner = statusWindow && !statusWindow.isDestroyed() ? statusWindow : undefined;
  const { response } = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
  return response === 0;
}

async function stopApp(): Promise<void> {
  phase = "stopping";
  if (backend === "local") {
    const current = localRun;
    localRun = null;
    log("app window closed; stopping the app");
    if (current) await stopLocal(localDeps, current, 15_000);
    log("app stopped");
    exitAfterStopping();
    return;
  }
  const mode = projectEnv.closeMode;
  if (mode === "none") {
    log("app window closed; close mode 'none'");
  } else {
    log("app window closed");
    setStatus({ kind: "closing", text: relaunchAfterStop ? CLOSING_RELAUNCH_TEXT : CLOSING_TEXT });
    statusWindow = createStatusWindow();
    try {
      await stopStack(deps, stackOptions(), mode, askStopDocker);
    } catch (error) {
      log(`stopping failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  exitAfterStopping();
}

/** The last step of closing: the new version's installer, or opening again, or nothing. */
function exitAfterStopping(): void {
  if (pendingInstaller) {
    // The installer waits for the app's files to be free, installs with its
    // progress window only and opens the new version (installer.nsi).
    log("starting the installer of the new version");
    try {
      const installer = spawn(pendingInstaller, installerArgs(), { detached: true, stdio: "ignore", windowsHide: false });
      installer.once("error", (error) => log(`starting the installer failed: ${error.message}`));
      installer.unref();
    } catch (error) {
      log(`starting the installer failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (relaunchAfterStop) {
    log("opening again after stopping");
    app.relaunch();
  }
  app.exit(0);
}

// --- new versions (T55, ADR-039) -------------------------------------------------------

/**
 * electron-updater, for the installed Windows app only. DATACRAFT_UPDATE_FEED
 * points it at a test feed (a folder with latest.yml and the installer, served
 * over HTTP) instead of GitHub Releases.
 */
function createUpdater(): Updater | null {
  const feed = process.env.DATACRAFT_UPDATE_FEED;
  if (!feed && !(app.isPackaged && process.platform === "win32")) return null;
  const updater = new NsisUpdater();
  updater.updateConfigPath = path.join(__dirname, "..", "static", "app-update.yml");
  if (feed) updater.setFeedURL({ provider: "generic", url: feed });
  updater.forceDevUpdateConfig = !app.isPackaged;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableDifferentialDownload = true;
  updater.disableWebInstaller = true;
  // Its own log lines carry addresses and paths; update.ts writes short ones.
  updater.logger = null;
  return updater;
}

function createUpdateController(): UpdateController {
  return new UpdateController({
    updater: createUpdater(),
    current: app.getVersion(),
    auto: settings.updateCheck ?? AUTO_CHECK_DEFAULT,
    saveAuto: (on) => {
      settings.updateCheck = on;
      saveSettings(settingsFile, settings);
    },
    emit: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("update:state", state);
    },
    now: () => new Date(),
    log,
  });
}

/** An installer left from an update that is now installed is removed (about 200 MB). */
function removeStaleInstaller(): void {
  const pending = path.join(updatesDir, "pending");
  try {
    for (const name of fs.readdirSync(pending)) {
      if (isStaleInstaller(name, app.getVersion())) {
        fs.rmSync(path.join(pending, name), { force: true });
        log(`removed the installed update's installer (${name})`);
      }
    }
  } catch {
    // Nothing downloaded.
  }
}

/** The automatic check (when turned on): shortly after the app opens, then every few hours. */
function startAutoCheck(): void {
  if (autoCheckStarted || !update) return;
  autoCheckStarted = true;
  setTimeout(() => void update?.autoCheck(), AUTO_CHECK_DELAY_MS).unref?.();
  setInterval(() => void update?.autoCheck(), AUTO_CHECK_INTERVAL_MS).unref?.();
}

/** "다시 시작해서 업데이트": closes as usual (asking about running jobs), then runs the installer. */
async function restartToUpdate(window: BrowserWindow): Promise<void> {
  const installer = update?.installer;
  if (!installer || phase !== "running") return;
  if (!(await confirmActiveWork(window))) return;
  log(`closing to install ${update?.snapshot.latest ?? "the new version"}`);
  pendingInstaller = installer;
  allowClose = true;
  window.close();
}

// --- messages from the pages --------------------------------------------------------

function senderWindow(event: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender);
}

ipcMain.on("window:minimize", (event) => {
  if (trusted(event)) senderWindow(event)?.minimize();
});
ipcMain.on("window:toggle-maximize", (event) => {
  if (!trusted(event)) return;
  const window = senderWindow(event);
  if (!window || !window.isMaximizable()) return;
  if (window.isMaximized()) window.unmaximize();
  else window.maximize();
});
ipcMain.on("window:close", (event) => {
  if (trusted(event)) senderWindow(event)?.close();
});
ipcMain.handle("window:is-maximized", (event) => (trusted(event) ? Boolean(senderWindow(event)?.isMaximized()) : false));
// Read once by the preload script as each page loads (synchronously, so the
// page knows at its first paint how the app runs).
ipcMain.on("window:info", (event) => {
  event.returnValue = trusted(event)
    ? { backend: backend === "local" ? "local" : "docker", zoom, zoomSteps: [...ZOOM_STEPS], defaultZoom: DEFAULT_ZOOM }
    : null;
});
ipcMain.on("window:set-zoom", (event, value: unknown) => {
  const window = senderWindow(event);
  if (trusted(event) && window && typeof value === "number") setZoom(window, value);
});
ipcMain.handle("start:get-status", (event) => (trusted(event) ? status : null));
ipcMain.on("start:retry", (event) => {
  if (trusted(event) && phase === "failed") void start();
});
ipcMain.on("start:choose-project", (event) => {
  if (trusted(event)) void chooseProject();
});
ipcMain.handle("update:get-state", (event) => (trusted(event) ? (update?.snapshot ?? null) : null));
ipcMain.on("update:check", (event) => {
  if (trusted(event)) void update?.check();
});
ipcMain.on("update:download", (event) => {
  if (trusted(event)) void update?.download();
});
ipcMain.on("update:set-auto", (event, on: unknown) => {
  if (!trusted(event) || typeof on !== "boolean" || !update) return;
  update.setAuto(on);
  // Turning it on checks right away rather than at the next start.
  if (on) void update.check();
});
ipcMain.on("update:install", (event) => {
  const window = senderWindow(event);
  if (trusted(event) && window) void restartToUpdate(window);
});
ipcMain.on("update:open-notes", (event) => {
  // A fixed GitHub address only; the version comes from the feed and is checked.
  if (trusted(event)) void shell.openExternal(releaseNotesUrl(update?.snapshot.latest));
});

// --- app lifecycle -------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  // One window only: the running app comes to the front (second-instance).
  app.quit();
} else {
  app.on("second-instance", () => {
    if (phase === "stopping") {
      // Clicked while stopping: open again once stopping is done (ADR-033).
      relaunchAfterStop = true;
      setStatus({ kind: "closing", text: CLOSING_RELAUNCH_TEXT });
      statusWindow?.show();
      return;
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  // Windows close as the phases decide (see "closed" above), not by default.
  app.on("window-all-closed", () => undefined);

  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    // The app needs no camera, location, notifications, ...; copying to the
    // clipboard is the one permission it uses.
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(permission === "clipboard-sanitized-write"),
    );
    session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === "clipboard-sanitized-write");
    settings = loadSettings(settingsFile);
    zoom = sanitizeZoom(settings.zoom ?? DEFAULT_ZOOM);
    update = createUpdateController();
    removeStaleInstaller();
    mainWindow = createMainWindow();
    void start();
  });
}
