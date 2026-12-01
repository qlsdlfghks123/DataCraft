import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DisplayZoomCard } from "@/components/display-zoom";
import { BackupCard, StorageLocationNote } from "@/components/storage-guide";

function installBridge(extra: Record<string, unknown> = {}) {
  let notify: (value: number) => void = () => {};
  const bridge = {
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    isMaximized: vi.fn(() => Promise.resolve(false)),
    onMaximizedChange: vi.fn(() => () => {}),
    backend: "local",
    zoomSteps: [0.8, 0.9, 1],
    defaultZoom: 0.9,
    getZoom: vi.fn(() => 0.9),
    setZoom: vi.fn(),
    onZoomChange: vi.fn((listener: (value: number) => void) => {
      notify = listener;
      return () => {
        notify = () => {};
      };
    }),
    ...extra,
  };
  (window as unknown as { datacraftDesktop?: unknown }).datacraftDesktop = bridge;
  return { bridge, notify: (value: number) => notify(value) };
}

afterEach(() => {
  delete (window as unknown as { datacraftDesktop?: unknown }).datacraftDesktop;
});

describe("DisplayZoomCard (T53)", () => {
  it("is not shown in a browser tab", () => {
    render(<DisplayZoomCard />);
    expect(screen.queryByRole("heading", { name: "화면 크기" })).toBeNull();
  });

  it("is not shown by a desktop window without zoom support", () => {
    installBridge({ getZoom: undefined, setZoom: undefined, zoomSteps: undefined });
    render(<DisplayZoomCard />);
    expect(screen.queryByRole("heading", { name: "화면 크기" })).toBeNull();
  });

  it("marks the current size, sets another and follows changes made with the keyboard", async () => {
    const user = userEvent.setup();
    const { bridge, notify } = installBridge();
    render(<DisplayZoomCard />);

    const current = screen.getByRole("button", { name: "90% (기본)" });
    expect(current.getAttribute("aria-pressed")).toBe("true");

    await user.click(screen.getByRole("button", { name: "80%" }));
    expect(bridge.setZoom).toHaveBeenCalledWith(0.8);
    expect(screen.getByRole("button", { name: "80%" }).getAttribute("aria-pressed")).toBe("true");

    act(() => notify(1));
    expect(screen.getByRole("button", { name: "100%" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "80%" }).getAttribute("aria-pressed")).toBe("false");
  });
});

describe("storage guide", () => {
  it("describes the Docker volume and scripts in a browser tab", () => {
    render(
      <>
        <StorageLocationNote />
        <BackupCard />
      </>,
    );
    expect(screen.getByText("datacraft-studio_datacraft_storage")).toBeTruthy();
    expect(screen.getByText("powershell -ExecutionPolicy Bypass -File scripts/backup.ps1")).toBeTruthy();
  });

  it("describes the storage folder and desktop scripts in the desktop app run without Docker", () => {
    installBridge();
    render(
      <>
        <StorageLocationNote />
        <BackupCard />
      </>,
    );
    expect(screen.getByText("%LOCALAPPDATA%\\DataCraftStudio\\storage")).toBeTruthy();
    expect(screen.getByText("powershell -ExecutionPolicy Bypass -File scripts/desktop-backup.ps1")).toBeTruthy();
    expect(screen.queryByText(/docker compose/)).toBeNull();
  });
});
