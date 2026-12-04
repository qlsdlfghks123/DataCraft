"use client";

import { useSyncExternalStore } from "react";

import {
  currentTheme,
  DEFAULT_THEME,
  subscribeTheme,
  themeChoice,
  type ResolvedTheme,
  type ThemeChoice,
} from "@/lib/theme";

/** The theme drawn now. The server render (and hydration) assume light. */
export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribeTheme, currentTheme, () => "light");
}

/** The saved choice: light, dark or follow the system. */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribeTheme, themeChoice, () => DEFAULT_THEME);
}
