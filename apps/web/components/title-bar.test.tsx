import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TitleBar } from "@/components/title-bar";
import { SIDEBAR_BOOT_SCRIPT, SIDEBAR_STORAGE_KEY } from "@/lib/sidebar";

vi.mock("next/navigation", () => ({
  usePathname: () => "/datasets/abc",
}));

afterEach(() => {
  delete (window as unknown as { datacraftDesktop?: unknown }).datacraftDesktop;
  delete document.documentElement.dataset.sidebar;
  delete (window as unknown as { navigation?: unknown }).navigation;
  vi.restoreAllMocks();
});

describe("TitleBar", () => {
  it("hides and shows the side menu and remembers the choice", async () => {
    const user = userEvent.setup();
    render(<TitleBar />);

    const hide = screen.getByRole("button", { name: "사이드바 숨기기" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    expect(hide.getAttribute("aria-controls")).toBe("app-sidebar");

    await user.click(hide);
    expect(document.documentElement.dataset.sidebar).toBe("collapsed");
    expect(window.localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe("collapsed");
    const show = screen.getByRole("button", { name: "사이드바 보이기" });
    expect(show.getAttribute("aria-expanded")).toBe("false");

    await user.click(show);
    expect(document.documentElement.dataset.sidebar).toBeUndefined();
    expect(window.localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBeNull();
  });

  it("applies the saved choice before the first paint", () => {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "collapsed");
    new Function(SIDEBAR_BOOT_SCRIPT)();
    expect(document.documentElement.dataset.sidebar).toBe("collapsed");
    render(<TitleBar />);
    expect(screen.getByRole("button", { name: "사이드바 보이기" })).toBeTruthy();
  });

  it("goes back and forward through the window's history", async () => {
    const user = userEvent.setup();
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    const forward = vi.spyOn(window.history, "forward").mockImplementation(() => {});
    render(<TitleBar />);

    // Without the Navigation API both buttons stay usable.
    await user.click(screen.getByRole("button", { name: "뒤로" }));
    await user.click(screen.getByRole("button", { name: "앞으로" }));
    expect(back).toHaveBeenCalledOnce();
    expect(forward).toHaveBeenCalledOnce();
  });

  it("disables a direction the history does not have", async () => {
    const navigation = Object.assign(new EventTarget(), { canGoBack: true, canGoForward: false });
    (window as unknown as { navigation: unknown }).navigation = navigation;
    render(<TitleBar />);
    expect(screen.getByRole("button", { name: "뒤로" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "앞으로" })).toHaveProperty("disabled", true);

    await act(async () => {
      navigation.canGoForward = true;
      navigation.dispatchEvent(new Event("currententrychange"));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.getByRole("button", { name: "앞으로" })).toHaveProperty("disabled", false);
  });

  it("names the current section", () => {
    render(<TitleBar />);
    expect(screen.getByText("데이터셋")).toBeTruthy();
  });

  it("draws no window buttons outside the desktop window", () => {
    render(<TitleBar />);
    expect(screen.queryByRole("button", { name: "최소화" })).toBeNull();
    expect(screen.queryByRole("button", { name: "닫기" })).toBeNull();
  });
});

describe("TitleBar in the desktop window", () => {
  function installBridge(maximized = false) {
    let notify: (value: boolean) => void = () => {};
    const bridge = {
      minimize: vi.fn(),
      toggleMaximize: vi.fn(),
      close: vi.fn(),
      isMaximized: vi.fn(() => Promise.resolve(maximized)),
      onMaximizedChange: vi.fn((listener: (value: boolean) => void) => {
        notify = listener;
        return () => {
          notify = () => {};
        };
      }),
    };
    (window as unknown as { datacraftDesktop?: unknown }).datacraftDesktop = bridge;
    return { bridge, notify: (value: boolean) => notify(value) };
  }

  it("minimizes, maximizes and closes the window through the bridge", async () => {
    const user = userEvent.setup();
    const { bridge } = installBridge();
    render(<TitleBar />);

    await user.click(await screen.findByRole("button", { name: "최소화" }));
    await user.click(screen.getByRole("button", { name: "최대화" }));
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect(bridge.minimize).toHaveBeenCalledOnce();
    expect(bridge.toggleMaximize).toHaveBeenCalledOnce();
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it("follows the window's maximized state", async () => {
    const { notify } = installBridge(true);
    render(<TitleBar />);

    expect(await screen.findByRole("button", { name: "이전 크기로" })).toBeTruthy();
    act(() => notify(false));
    expect(screen.getByRole("button", { name: "최대화" })).toBeTruthy();
  });

  it("does not offer installing the app", async () => {
    installBridge();
    render(<TitleBar />);
    await screen.findByRole("button", { name: "최소화" });
    act(() => {
      const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
        prompt: () => Promise.resolve(),
        userChoice: Promise.resolve(),
      });
      window.dispatchEvent(event);
    });
    expect(screen.queryByRole("button", { name: "앱으로 설치" })).toBeNull();
  });
});
