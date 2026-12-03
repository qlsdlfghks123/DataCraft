import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppUpdateCard, UpdateBadge } from "@/components/app-update";
import type { AppUpdateState } from "@/lib/desktop";

function installBridge(initial: Partial<AppUpdateState> = {}) {
  let notify: (state: AppUpdateState) => void = () => {};
  const state: AppUpdateState = { supported: true, current: "1.3.0", auto: false, phase: "idle", ...initial };
  const update = {
    getState: vi.fn(() => Promise.resolve(state)),
    onState: vi.fn((listener: (value: AppUpdateState) => void) => {
      notify = listener;
      return () => {
        notify = () => {};
      };
    }),
    check: vi.fn(),
    download: vi.fn(),
    install: vi.fn(),
    setAuto: vi.fn(),
    openNotes: vi.fn(),
  };
  (window as unknown as { datacraftDesktop?: unknown }).datacraftDesktop = {
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    isMaximized: vi.fn(() => Promise.resolve(false)),
    onMaximizedChange: vi.fn(() => () => {}),
    backend: "local",
    update,
  };
  return { update, push: (change: Partial<AppUpdateState>) => act(() => notify({ ...state, ...change })) };
}

afterEach(() => {
  delete (window as unknown as { datacraftDesktop?: unknown }).datacraftDesktop;
});

describe("AppUpdateCard (T55)", () => {
  it("is not shown in a browser tab or by an older desktop window", () => {
    render(<AppUpdateCard />);
    expect(screen.queryByRole("heading", { name: "앱 버전과 업데이트" })).toBeNull();
  });

  it("shows the version with the automatic check off, and checks only when asked", async () => {
    const user = userEvent.setup();
    const { update } = installBridge();
    render(<AppUpdateCard />);

    expect(await screen.findByText("1.3.0")).toBeTruthy();
    const auto = screen.getByRole("checkbox", { name: /새 버전 자동 확인/ }) as HTMLInputElement;
    expect(auto.checked).toBe(false);
    expect(screen.getByText("아직 확인하지 않았습니다.")).toBeTruthy();
    expect(update.check).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "지금 확인" }));
    expect(update.check).toHaveBeenCalledTimes(1);
    await user.click(auto);
    expect(update.setAuto).toHaveBeenCalledWith(true);
  });

  it("walks from a found version through the download to the restart", async () => {
    const user = userEvent.setup();
    const { update, push } = installBridge();
    render(<AppUpdateCard />);
    await screen.findByText("1.3.0");

    push({ phase: "available", latest: "1.4.0" });
    expect(screen.getByText("새 버전 1.4.0이 있습니다.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "1.4.0 내려받기" }));
    expect(update.download).toHaveBeenCalledTimes(1);

    push({ phase: "downloading", latest: "1.4.0", percent: 40 });
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect((screen.getByRole("button", { name: "지금 확인" }) as HTMLButtonElement).disabled).toBe(true);

    push({ phase: "ready", latest: "1.4.0", percent: 100 });
    await user.click(screen.getByRole("button", { name: "다시 시작해서 업데이트" }));
    expect(update.install).toHaveBeenCalledTimes(1);
    expect(update.check).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "변경 기록" }));
    expect(update.openNotes).toHaveBeenCalledTimes(1);
  });

  it("explains a check that found no release", async () => {
    const { push } = installBridge();
    render(<AppUpdateCard />);
    await screen.findByText("1.3.0");
    push({ phase: "error", error: "noRelease" });
    expect(screen.getByText("아직 공개된 릴리스가 없습니다.")).toBeTruthy();
  });

  it("offers nothing to check in a window run from the repository", async () => {
    installBridge({ supported: false });
    render(<AppUpdateCard />);
    await screen.findByText("1.3.0");
    expect(screen.queryByRole("button", { name: "지금 확인" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("UpdateBadge (T55)", () => {
  it("stays hidden until a new version is known, then leads to the settings", async () => {
    const { push } = installBridge({ phase: "latest" });
    render(<UpdateBadge />);
    await act(async () => {});
    expect(screen.queryByRole("link")).toBeNull();

    push({ phase: "available", latest: "1.4.0" });
    const badge = screen.getByRole("link", { name: /새 버전 1\.4\.0/ });
    expect(badge.getAttribute("href")).toBe("/settings#app-update");

    push({ phase: "downloading", latest: "1.4.0", percent: 12 });
    expect(screen.getByRole("link", { name: /내려받는 중 12%/ })).toBeTruthy();

    push({ phase: "ready", latest: "1.4.0" });
    expect(screen.getByRole("link", { name: /업데이트 준비됨/ })).toBeTruthy();
  });

  it("is not shown in a browser tab", () => {
    render(<UpdateBadge />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});
