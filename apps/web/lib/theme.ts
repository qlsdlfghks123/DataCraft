/**
 * Light or dark screens (ADR-041). The choice is "light", "dark" or "system"
 * (follow Windows); what is drawn is always light or dark. Like the side menu
 * state (lib/sidebar.ts) it lives on <html class="dark"> so CSS switches the
 * tokens before the first paint (an inline script in layout.tsx applies the
 * saved choice there), and in localStorage so it is remembered. The desktop
 * window keeps localStorage between runs.
 */
export type ThemeChoice = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "datacraft.theme";
export const THEME_CHANGE_EVENT = "datacraft:theme";
/** Used until the person picks a theme. */
export const DEFAULT_THEME: ThemeChoice = "light";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * Paper is printed light whatever the screen shows: the dark class comes off
 * for the print and goes back after it. The change event lets charts redraw.
 */
const PRINT_LIGHT = `(function(){var d=document.documentElement,w=false;function e(){window.dispatchEvent(new Event(${JSON.stringify(
  THEME_CHANGE_EVENT,
)}))}addEventListener("beforeprint",function(){w=d.classList.contains("dark");if(w){d.classList.remove("dark");e()}});addEventListener("afterprint",function(){if(w){d.classList.add("dark");e()}})})();`;

/**
 * Runs before the first paint; must stay self-contained (no imports) and
 * repeat the rules of `resolveTheme`.
 */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)});if(t==="dark"||(t==="system"&&matchMedia(${JSON.stringify(
  DARK_QUERY,
)}).matches))document.documentElement.classList.add("dark")}catch(e){}${PRINT_LIGHT}`;

function readChoice(): ThemeChoice {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "light" || saved === "dark" || saved === "system" ? saved : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

let choice: ThemeChoice | null = null;

export function themeChoice(): ThemeChoice {
  choice ??= readChoice();
  return choice;
}

function systemIsDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(DARK_QUERY).matches;
}

export function resolveTheme(value: ThemeChoice, systemDark: boolean): ResolvedTheme {
  return value === "dark" || (value === "system" && systemDark) ? "dark" : "light";
}

/** The theme drawn now, read from <html> (the boot script may have set it). */
export function currentTheme(): ResolvedTheme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function apply(): void {
  const dark = resolveTheme(themeChoice(), systemIsDark()) === "dark";
  document.documentElement.classList.toggle("dark", dark);
}

export function setThemeChoice(next: ThemeChoice): void {
  choice = next;
  try {
    if (next === DEFAULT_THEME) {
      localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    }
  } catch {
    // Storage can be unavailable; the choice then lasts until the next load.
  }
  apply();
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

/**
 * Calls `onChange` when the choice or, under "system", the Windows setting
 * changes (the theme is applied first).
 */
export function subscribeTheme(onChange: () => void): () => void {
  const media = typeof window.matchMedia === "function" ? window.matchMedia(DARK_QUERY) : null;
  const onSystem = () => {
    if (themeChoice() === "system") {
      apply();
      onChange();
    }
  };
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  media?.addEventListener("change", onSystem);
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
    media?.removeEventListener("change", onSystem);
  };
}

/** Forgets the cached choice (tests). */
export function resetThemeForTests(): void {
  choice = null;
}
