import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeCard } from "@/components/theme-card";
import { THEME_BOOT_SCRIPT, THEME_STORAGE_KEY, resetThemeForTests } from "@/lib/theme";

/** A stand-in for the Windows light/dark setting. */
function fakeSystem(dark: boolean) {
  const listeners = new Set<() => void>();
  const media = {
    matches: dark,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", () => media);
  return {
    set(value: boolean) {
      media.matches = value;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}

beforeEach(() => {
  resetThemeForTests();
});

afterEach(() => {
  document.documentElement.classList.remove("dark");
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe("ThemeCard", () => {
  it("starts light, switches to dark and back, and remembers the choice", async () => {
    fakeSystem(false);
    const user = userEvent.setup();
    render(<ThemeCard />);

    const light = screen.getByRole("button", { name: /^밝게/ });
    const dark = screen.getByRole("button", { name: /^어둡게/ });
    expect(light.getAttribute("aria-pressed")).toBe("true");

    await user.click(dark);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(dark.getAttribute("aria-pressed")).toBe("true");
    expect(light.getAttribute("aria-pressed")).toBe("false");

    await user.click(light);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it("follows the system setting while it is chosen", async () => {
    const system = fakeSystem(true);
    const user = userEvent.setup();
    render(<ThemeCard />);

    await user.click(screen.getByRole("button", { name: /시스템 설정 따르기/ }));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("system");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    system.set(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    system.set(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it.each([
    ["dark", false, true],
    ["system", true, true],
    ["system", false, false],
    ["light", true, false],
    ["neon", true, false],
  ])("the boot script draws %s (system dark: %s) as dark: %s", (saved, systemDark, expected) => {
    fakeSystem(systemDark);
    window.localStorage.setItem(THEME_STORAGE_KEY, saved);
    new Function(THEME_BOOT_SCRIPT)();
    expect(document.documentElement.classList.contains("dark")).toBe(expected);
  });
});

describe("printing", () => {
  it("prints light and goes back to dark afterwards", () => {
    fakeSystem(false);
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");
    new Function(THEME_BOOT_SCRIPT)();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    window.dispatchEvent(new Event("beforeprint"));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    window.dispatchEvent(new Event("afterprint"));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });
});
