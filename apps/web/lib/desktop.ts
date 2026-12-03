/**
 * The desktop window's bridge (ADR-035). The Electron window's preload script
 * puts these functions on `window.datacraftDesktop`; in a browser tab there is
 * no bridge and the app works as before.
 */
export type DesktopBridge = {
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  isMaximized: () => Promise<boolean>;
  /** Calls back with the new state; returns a function that stops listening. */
  onMaximizedChange: (listener: (maximized: boolean) => void) => () => void;
  /** How the desktop app runs: "local" without Docker (ADR-036) or "docker". Older windows omit it. */
  backend?: "local" | "docker" | null;
  /** Page zoom (T53). Older windows omit these. */
  zoomSteps?: number[];
  defaultZoom?: number;
  getZoom?: () => number;
  setZoom?: (factor: number) => void;
  onZoomChange?: (listener: (factor: number) => void) => () => void;
  /** New versions (T55, ADR-039). Older windows omit it. */
  update?: UpdateBridge;
};

/** What the desktop window knows about new versions (apps/desktop/src/update.ts). */
export type AppUpdateState = {
  /** False when this build cannot update itself (run from a checkout). */
  supported: boolean;
  current: string;
  auto: boolean;
  phase: "idle" | "checking" | "latest" | "available" | "downloading" | "ready" | "error";
  latest?: string;
  percent?: number;
  checkedAt?: string;
  error?: "offline" | "noRelease" | "failed";
};

export type UpdateBridge = {
  getState: () => Promise<AppUpdateState | null>;
  onState: (listener: (state: AppUpdateState) => void) => () => void;
  check: () => void;
  download: () => void;
  install: () => void;
  setAuto: (on: boolean) => void;
  openNotes: () => void;
};

export function updateBridge(): UpdateBridge | null {
  const update = desktopBridge()?.update;
  return update && typeof update.getState === "function" && typeof update.onState === "function" ? update : null;
}

export function desktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined") {
    return null;
  }
  const candidate = (window as unknown as { datacraftDesktop?: Partial<DesktopBridge> }).datacraftDesktop;
  return candidate && typeof candidate.minimize === "function" && typeof candidate.onMaximizedChange === "function"
    ? (candidate as DesktopBridge)
    : null;
}

/** The bridge never appears or goes away while a page is open. */
export function subscribeDesktop(): () => void {
  return () => {};
}

export function isDesktopWindow(): boolean {
  return desktopBridge() !== null;
}

/**
 * Where the app's data lives, as the screens describe it: "local" is the
 * desktop app's storage folder (ADR-036), "docker" the Compose volume (also a
 * browser tab, which only the Docker stack serves on port 3000).
 */
export type StorageKind = "local" | "docker";

export function storageKind(): StorageKind {
  return desktopBridge()?.backend === "local" ? "local" : "docker";
}

/** The desktop app's folder under %LOCALAPPDATA% (apps/desktop/src/main.ts). */
export const DESKTOP_DATA_DIR = "%LOCALAPPDATA%\\DataCraftStudio";
