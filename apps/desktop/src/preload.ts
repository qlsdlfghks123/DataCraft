/**
 * The only bridge between the app's pages and the desktop window (ADR-035).
 * It runs sandboxed with context isolation: pages get these few functions,
 * never Node or Electron themselves. The main process also checks that each
 * call comes from the app's own address or the start screen.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

type Listener<T> = (value: T) => void;

function subscribe<T>(channel: string, listener: Listener<T>): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

type Info = { backend: "local" | "docker"; zoom: number; zoomSteps: number[]; defaultZoom: number };

let info: Info | null = null;
try {
  info = ipcRenderer.sendSync("window:info") as Info | null;
} catch {
  info = null;
}

// Ctrl + wheel or Ctrl +/- change the zoom outside the page; keep the value current.
ipcRenderer.on("window:zoom", (_event: IpcRendererEvent, value: number) => {
  if (info) info.zoom = value;
});

const desktop: Record<string, unknown> = {
  /** "local" without Docker (ADR-036) or "docker"; null when not known. */
  backend: info?.backend ?? null,
  zoomSteps: info?.zoomSteps ?? [],
  defaultZoom: info?.defaultZoom ?? 1,
  getZoom: (): number => info?.zoom ?? 1,
  setZoom: (factor: number) => ipcRenderer.send("window:set-zoom", factor),
  onZoomChange: (listener: Listener<number>) => subscribe("window:zoom", listener),
  minimize: () => ipcRenderer.send("window:minimize"),
  toggleMaximize: () => ipcRenderer.send("window:toggle-maximize"),
  close: () => ipcRenderer.send("window:close"),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke("window:is-maximized"),
  onMaximizedChange: (listener: Listener<boolean>) => subscribe("window:maximized", listener),
  /** New versions (T55): asked for only when the person checks or turns the automatic check on. */
  update: {
    getState: (): Promise<unknown> => ipcRenderer.invoke("update:get-state"),
    onState: (listener: Listener<unknown>) => subscribe("update:state", listener),
    check: () => ipcRenderer.send("update:check"),
    download: () => ipcRenderer.send("update:download"),
    install: () => ipcRenderer.send("update:install"),
    setAuto: (on: boolean) => ipcRenderer.send("update:set-auto", on),
    openNotes: () => ipcRenderer.send("update:open-notes"),
  },
};

// The start screen (a file shipped with the app) also shows progress and
// offers retrying or choosing the project folder.
if (location.protocol === "file:") {
  desktop.startScreen = {
    getStatus: (): Promise<unknown> => ipcRenderer.invoke("start:get-status"),
    onStatus: (listener: Listener<unknown>) => subscribe("start:status", listener),
    retry: () => ipcRenderer.send("start:retry"),
    chooseProject: () => ipcRenderer.send("start:choose-project"),
  };
}

contextBridge.exposeInMainWorld("datacraftDesktop", desktop);
