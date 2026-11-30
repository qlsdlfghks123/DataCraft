/**
 * DataCraft Studio desktop window (ADR-035). It replaces the Edge app window
 * and the PowerShell launcher (ADR-033, ADR-034): it starts the Docker stack
 * when needed, shows the app in a frameless window whose title bar the app
 * draws itself (window buttons included), and stops what the app started
 * when the window closes.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  session,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";

import { createLogger } from "./log";
import {
  activeWorkText,
  askDockerText,
  CHOOSE_PROJECT_TEXT,
  CLOSING_RELAUNCH_TEXT,
  CLOSING_TEXT,
  LOG_HINT,
  NOT_A_PROJECT_TEXT,
  startErrorText,
  STEP_TEXT,
  TITLE,
  UNSAVED_DETAIL,
  UNSAVED_TITLE,
} from "./messages";
import {
  isProjectDir,
  loadSettings,
  readProjectEnv,
  sanitizeWindowState,
  saveSettings,
  type DesktopSettings,
  type ProjectEnv,
} from "./settings";
import { startStack, stopStack, type Container, type RunResult, type StackDeps, type StackOptions } from "./stack";
import { countActiveWork } from "./work";

const PROJECT = "datacraft-studio";
/** `--sidebar` (tokens.ts): the title bar's tone, shown before the first paint. */
const TITLE_BAR_COLOR = "#f3f8f8";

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
let projectEnv: ProjectEnv = { webPort: 3000, closeMode: "ask" };
let allowClose = false;
let relaunchAfterStop = false;

function appOrigin(): string {
  return `http://localhost:${projectEnv.webPort}`;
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
  return fetch(`http://127.0.0.1:${projectEnv.webPort}${route}`, { signal: AbortSignal.timeout(3000) });
}

const deps: StackDeps = {
  run,
  appHealthy: async () => {
    try {
      return (await fetchLocal("/backend/health")).status === 200;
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
  const dir = resolveProjectDir();
  if (!dir) {
    phase = "failed";
    setStatus({ kind: "choose", text: CHOOSE_PROJECT_TEXT });
    return;
  }
  projectDir = dir;
  projectEnv = readProjectEnv(dir);
  log(`opening the app window (desktop ${app.getVersion()}, port ${projectEnv.webPort})`);
  const result = await startStack(deps, stackOptions(), (step) => setStatus({ kind: "progress", text: STEP_TEXT[step] }));
  if (!result.ok) {
    phase = "failed";
    log(`starting failed: ${result.error.kind}`);
    setStatus({ kind: "error", text: startErrorText(result.error), detail: LOG_HINT });
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  phase = "running";
  try {
    await mainWindow.loadURL(`${appOrigin()}/`);
  } catch (error) {
    // The start page still loading when the app replaces it rejects with
    // ERR_ABORTED (-3); the app itself loads fine, so that is not a failure.
    if ((error as { code?: string }).code === "ERR_ABORTED") return;
    log(`loading the app failed: ${error instanceof Error ? error.message : String(error)}`);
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
      contents.setZoomLevel(Math.min(contents.getZoomLevel() + 0.5, 5));
    } else if (ctrl && input.key === "-") {
      contents.setZoomLevel(Math.max(contents.getZoomLevel() - 0.5, -3));
    } else if (ctrl && input.key === "0") {
      contents.setZoomLevel(0);
    } else if (input.key === "F5" || (ctrl && input.key.toLowerCase() === "r")) {
      if (phase === "running") contents.reload();
    } else if (input.key === "F12" && !app.isPackaged) {
      contents.toggleDevTools();
    } else {
      return;
    }
    event.preventDefault();
  });
  // The mouse's back and forward buttons.
  window.on("app-command", (_event, command) => {
    const history = contents.navigationHistory;
    if (command === "browser-backward" && history.canGoBack()) history.goBack();
    if (command === "browser-forward" && history.canGoForward()) history.goForward();
  });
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
    if (response !== 0) return;
  }
  allowClose = true;
  window.close();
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
  const mode = projectEnv.closeMode;
  if (mode === "none") {
    log("app window closed; close mode 'none'");
  } else {
    setStatus({ kind: "closing", text: relaunchAfterStop ? CLOSING_RELAUNCH_TEXT : CLOSING_TEXT });
    statusWindow = createStatusWindow();
    try {
      await stopStack(deps, stackOptions(), mode, askStopDocker);
    } catch (error) {
      log(`stopping failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (relaunchAfterStop) {
    log("opening again after stopping");
    app.relaunch();
  }
  app.exit(0);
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
ipcMain.handle("start:get-status", (event) => (trusted(event) ? status : null));
ipcMain.on("start:retry", (event) => {
  if (trusted(event) && phase === "failed") void start();
});
ipcMain.on("start:choose-project", (event) => {
  if (trusted(event)) void chooseProject();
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
    mainWindow = createMainWindow();
    void start();
  });
}
