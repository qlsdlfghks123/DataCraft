import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { StorageOverview } from "@/components/storage-overview";
import { ApiError } from "@/lib/api/client";
import type { StorageUsage } from "@/lib/types/api";

const api = vi.hoisted(() => ({ getStorageUsage: vi.fn() }));

vi.mock("@/lib/api/storage", () => ({ getStorageUsage: api.getStorageUsage }));

function usage(overrides: Partial<StorageUsage> = {}): StorageUsage {
  return {
    items: [
      { key: "catalog", bytes: 200 * 1024, files: 1 },
      { key: "analytics", bytes: 3 * 1024 * 1024, files: 1 },
      { key: "uploads", bytes: 1536, files: 2 },
      { key: "exports", bytes: 0, files: 0 },
      { key: "catalog_backups", bytes: 100, files: 1 },
      { key: "temporary", bytes: 0, files: 0 },
      { key: "other", bytes: 90, files: 1 },
    ],
    total_bytes: 200 * 1024 + 3 * 1024 * 1024 + 1536 + 100 + 90,
    free_bytes: 50 * 1024 * 1024 * 1024,
    last_backup: null,
    ...overrides,
  };
}

const cells = () =>
  Array.from(screen.getByRole("table", { name: "항목별 사용 용량" }).querySelectorAll("th, td")).map(
    (cell) => cell.textContent,
  );

beforeEach(() => {
  api.getStorageUsage.mockReset();
});

describe("StorageOverview (T33)", () => {
  it("lists what each part of the storage takes and the free disk space", async () => {
    api.getStorageUsage.mockResolvedValue(usage());

    render(<StorageOverview />);

    await screen.findByRole("table", { name: "항목별 사용 용량" });
    const text = cells();
    expect(text).toEqual(
      expect.arrayContaining(["200 KiB", "3 MiB", "1.5 KiB", "2", "100 B", "0 B"]),
    );
    expect(text.some((cell) => cell?.startsWith("분석 데이터"))).toBe(true);
    expect(text.some((cell) => cell?.startsWith("업데이트 전 카탈로그 백업"))).toBe(true);
    expect(text).toContain("합계");
    expect(screen.getByText("50 GiB")).toBeTruthy();
    expect(screen.getByText(/백업 기록이 없습니다/)).toBeTruthy();
  });

  it("shows the last backup the backup script recorded", async () => {
    api.getStorageUsage.mockResolvedValue(
      usage({
        last_backup: {
          finished_at: "2026-11-25T12:05:00Z",
          file_name: "datacraft-datacraft-studio-20261125-210500.tar.gz",
          size_bytes: 12 * 1024 * 1024,
        },
      }),
    );

    render(<StorageOverview />);

    expect(await screen.findByText("datacraft-datacraft-studio-20261125-210500.tar.gz")).toBeTruthy();
    expect(screen.getByText(/12 MiB/)).toBeTruthy();
    expect(screen.queryByText(/백업 기록이 없습니다/)).toBeNull();
  });

  it("measures again on request and shows a failure", async () => {
    api.getStorageUsage
      .mockResolvedValue(usage())
      .mockRejectedValueOnce(
        new ApiError({ status: 0, code: "NETWORK", message: "서버에 연결할 수 없습니다." }),
      )
      .mockResolvedValueOnce(usage());

    render(<StorageOverview />);

    await screen.findByText("저장 공간 정보를 불러오지 못했습니다");
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByRole("table", { name: "항목별 사용 용량" });
    fireEvent.click(screen.getByRole("button", { name: "다시 계산" }));
    await waitFor(() => expect(api.getStorageUsage).toHaveBeenCalledTimes(3));
  });
});
