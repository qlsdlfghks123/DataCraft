/**
 * The desktop window's bridge (ADR-035). The Electron window's preload script
 * puts these functions on `window.datacraftDesktop`; in a browser tab or the
 * installed Edge app there is no bridge and the app works as before.
 */
export type DesktopBridge = {
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  isMaximized: () => Promise<boolean>;
  /** Calls back with the new state; returns a function that stops listening. */
  onMaximizedChange: (listener: (maximized: boolean) => void) => () => void;
};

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
