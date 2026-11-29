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

const desktop: Record<string, unknown> = {
  minimize: () => ipcRenderer.send("window:minimize"),
  toggleMaximize: () => ipcRenderer.send("window:toggle-maximize"),
  close: () => ipcRenderer.send("window:close"),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke("window:is-maximized"),
  onMaximizedChange: (listener: Listener<boolean>) => subscribe("window:maximized", listener),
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
