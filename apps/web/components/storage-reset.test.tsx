import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StorageReset, restoreCommands } from "@/components/storage-reset";
import { ApiError } from "@/lib/api/client";
import type { StorageResetCounts, StorageResetResult } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  getStorageResetPreview: vi.fn(),
  resetStorage: vi.fn(),
}));

vi.mock("@/lib/api/storage", () => ({
  getStorageResetPreview: api.getStorageResetPreview,
  resetStorage: api.resetStorage,
}));

const COUNTS: StorageResetCounts = {
  datasets: 3,
  dataset_versions: 5,
  uploaded_files: 4,
  pipelines: 2,
  charts: 6,
  dashboards: 1,
  saved_queries: 2,
  exports: 1,
};

const DONE: StorageResetResult = {
  removed: COUNTS,
  backup: {
    file_name: "datacraft-before-reset-20261129-120000.tar.gz",
    size_bytes: 3 * 1024 * 1024,
    sha256: "a".repeat(64),
  },
};

beforeEach(() => {
  api.getStorageResetPreview.mockReset();
  api.resetStorage.mockReset();
  api.getStorageResetPreview.mockResolvedValue({ counts: COUNTS, confirmation: "데이터 초기화" });
});

afterEach(() => {
  delete (window as unknown as { datacraftDesktop?: unknown }).datacraftDesktop;
});

async function openDialog() {
  fireEvent.click(screen.getByRole("button", { name: /저장 데이터 초기화…/ }));
  const dialog = await screen.findByRole("alertdialog");
  await within(dialog).findByText("데이터셋 버전");
  return dialog;
}

describe("StorageReset (ADR-032)", () => {
  it("lists what goes and resets only after the confirmation is typed out", async () => {
    api.resetStorage.mockResolvedValue(DONE);
    const onReset = vi.fn();
    render(<StorageReset onReset={onReset} />);

    const dialog = await openDialog();
    expect(within(dialog).getByText("5개")).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: "백업하고 초기화" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    const input = within(dialog).getByLabelText(/확인하려면/);
    fireEvent.change(input, { target: { value: "초기화" } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(input, { target: { value: "데이터 초기화" } });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);

    await screen.findByText("저장 데이터를 초기화했습니다");
    expect(api.resetStorage).toHaveBeenCalledWith("데이터 초기화", true);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText(DONE.backup!.file_name)).toBeTruthy();
    for (const command of restoreCommands(DONE.backup!.file_name)) {
      expect(screen.getByText(command)).toBeTruthy();
    }
  });

  it("warns and says so on the button when the backup is turned off", async () => {
    api.resetStorage.mockResolvedValue({ ...DONE, backup: null });
    render(<StorageReset />);

    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByLabelText(/초기화 전에 백업 만들기/));
    expect(within(dialog).getByText("백업 없이 지우면 되돌릴 방법이 없습니다.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/확인하려면/), {
      target: { value: "데이터 초기화" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "백업 없이 초기화" }));

    await screen.findByText("백업 없이 초기화했습니다.");
    expect(api.resetStorage).toHaveBeenCalledWith("데이터 초기화", false);
  });

  it("keeps the dialog open with the server's reason when the reset is refused", async () => {
    api.resetStorage.mockRejectedValue(
      new ApiError({
        status: 409,
        code: "CONFLICT",
        message: "실행 중인 파이프라인이 있어 초기화하지 않았습니다.",
      }),
    );
    const onReset = vi.fn();
    render(<StorageReset onReset={onReset} />);

    const dialog = await openDialog();
    fireEvent.change(within(dialog).getByLabelText(/확인하려면/), {
      target: { value: "데이터 초기화" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "백업하고 초기화" }));

    await within(dialog).findByText("실행 중인 파이프라인이 있어 초기화하지 않았습니다.");
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(onReset).not.toHaveBeenCalled();
    expect(screen.queryByText("저장 데이터를 초기화했습니다")).toBeNull();
  });

  it("starts over each time it opens", async () => {
    render(<StorageReset />);

    let dialog = await openDialog();
    fireEvent.change(within(dialog).getByLabelText(/확인하려면/), {
      target: { value: "데이터 초기화" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    dialog = await openDialog();
    expect((within(dialog).getByLabelText(/확인하려면/) as HTMLInputElement).value).toBe("");
    expect(
      (within(dialog).getByRole("button", { name: "백업하고 초기화" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("gives the desktop app's folders and scripts when it runs without Docker", async () => {
    (window as unknown as { datacraftDesktop?: unknown }).datacraftDesktop = {
      minimize: vi.fn(),
      toggleMaximize: vi.fn(),
      close: vi.fn(),
      isMaximized: vi.fn(() => Promise.resolve(false)),
      onMaximizedChange: vi.fn(() => () => {}),
      backend: "local",
    };
    api.resetStorage.mockResolvedValue(DONE);
    render(<StorageReset />);

    const dialog = await openDialog();
    expect(within(dialog).getByText(/저장 폴더\(storage\)의 backups\\before-reset/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/확인하려면/), { target: { value: "데이터 초기화" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "백업하고 초기화" }));

    await screen.findByText("저장 데이터를 초기화했습니다");
    const [copy, restore] = restoreCommands(DONE.backup!.file_name, "local");
    expect(copy).toContain("storage\\backups\\before-reset\\datacraft-before-reset-20261129-120000.tar.gz*");
    expect(restore).toContain("scripts/desktop-restore.ps1");
    expect(restore).not.toContain("docker");
    expect(screen.getByText(copy)).toBeTruthy();
    expect(screen.getByText(restore)).toBeTruthy();
  });
});
