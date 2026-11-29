/**
 * Whether the side menu is shown. The state lives on <html data-sidebar> so
 * CSS hides the menu before the first paint (an inline script in layout.tsx
 * copies the saved choice there), and in localStorage so it is remembered.
 */
export const SIDEBAR_STORAGE_KEY = "datacraft.sidebar";
export const SIDEBAR_CHANGE_EVENT = "datacraft:sidebar";

/** Runs before the first paint; must stay self-contained (no imports). */
export const SIDEBAR_BOOT_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(
  SIDEBAR_STORAGE_KEY,
)})==="collapsed")document.documentElement.dataset.sidebar="collapsed"}catch(e){}`;

export function isSidebarCollapsed(): boolean {
  return document.documentElement.dataset.sidebar === "collapsed";
}

export function setSidebarCollapsed(collapsed: boolean): void {
  const root = document.documentElement;
  if (collapsed) {
    root.dataset.sidebar = "collapsed";
  } else {
    delete root.dataset.sidebar;
  }
  try {
    if (collapsed) {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, "collapsed");
    } else {
      localStorage.removeItem(SIDEBAR_STORAGE_KEY);
    }
  } catch {
    // Storage can be unavailable; the choice then lasts until the next load.
  }
  window.dispatchEvent(new Event(SIDEBAR_CHANGE_EVENT));
}

export function subscribeSidebar(onChange: () => void): () => void {
  window.addEventListener(SIDEBAR_CHANGE_EVENT, onChange);
  return () => window.removeEventListener(SIDEBAR_CHANGE_EVENT, onChange);
}
