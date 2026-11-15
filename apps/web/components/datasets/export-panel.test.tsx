import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ExportPanel, describeCreated } from "@/components/datasets/export-panel";
import { ApiError } from "@/lib/api/client";
import type { ExportFile } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  listExports: vi.fn(),
  createExport: vi.fn(),
  exportDownloadUrl: vi.fn((id: string) => `/backend/exports/${id}`),
}));

vi.mock("@/lib/api/exports", () => api);

function file(overrides: Partial<ExportFile> = {}): ExportFile {
  return {
    id: "e1",
    dataset_id: "d1",
    dataset_version_id: "v1",
    version_number: 2,
    format: "csv",
    file_name: "매출_v2.csv",
    size_bytes: 2048,
    sha256: "a".repeat(64),
    row_count: 1234,
    guarded_cells: 3,
    created_at: "2026-11-15T08:00:00+00:00",
    reused: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("describeCreated", () => {
  it("states what was made and the cells that were guarded", () => {
    expect(describeCreated(file())).toBe(
      "‘매출_v2.csv’ 파일을 만들었습니다. 수식으로 읽힐 수 있는 글자 칸 3개 앞에 작은따옴표(')를 붙였습니다.",
    );
    expect(describeCreated(file({ reused: true, guarded_cells: 0 }))).toBe(
      "이미 만든 ‘매출_v2.csv’ 파일이 있어 그대로 씁니다.",
    );
    expect(describeCreated(file({ format: "parquet", file_name: "x_v1.parquet", guarded_cells: 0 }))).toBe(
      "‘x_v1.parquet’ 파일을 만들었습니다.",
    );
  });
});

describe("ExportPanel", () => {
  it("lists the files of the version with download links", async () => {
    api.listExports.mockResolvedValue({ items: [file()] });

    render(<ExportPanel datasetId="d1" versionId="v1" maxBytes={2 * 1024 ** 3} timeoutSeconds={120} />);

    const link = await screen.findByRole("link", { name: "매출_v2.csv 내려받기" });
    expect(link.getAttribute("href")).toBe("/backend/exports/e1");
    expect(link.getAttribute("download")).toBe("매출_v2.csv");
    expect(screen.getByText(/CSV · 2 KiB · 1,234행/)).toBeTruthy();
    expect(screen.getByText(/작은따옴표를 붙인 칸 3개/)).toBeTruthy();
    expect(screen.getByText(/최대 2 GiB, 120초 안에 만들지 못하면 중단합니다./)).toBeTruthy();
    expect(api.listExports).toHaveBeenCalledWith("v1", expect.anything());
  });

  it("creates a file in the chosen format and shows it", async () => {
    api.listExports.mockResolvedValueOnce({ items: [] });
    const created = file({ id: "e2", format: "parquet", file_name: "매출_v2.parquet", guarded_cells: 0 });
    api.createExport.mockResolvedValue(created);
    api.listExports.mockResolvedValue({ items: [created] });

    render(<ExportPanel datasetId="d1" versionId="v1" />);
    fireEvent.click(screen.getByLabelText("Parquet (자료형 그대로)"));
    fireEvent.click(screen.getByRole("button", { name: "파일 만들기" }));

    expect(await screen.findByText("‘매출_v2.parquet’ 파일을 만들었습니다.")).toBeTruthy();
    expect(api.createExport).toHaveBeenCalledWith("d1", "v1", "parquet");
    expect(await screen.findByRole("link", { name: "매출_v2.parquet 내려받기" })).toBeTruthy();
  });

  it("shows why a file could not be made", async () => {
    api.listExports.mockResolvedValue({ items: [] });
    api.createExport.mockRejectedValue(
      new ApiError({
        status: 413,
        code: "RESOURCE_LIMIT",
        message: "내보낼 파일이 최대 크기(2,048 MiB)를 넘어 중단했습니다. 만들던 파일은 지웠습니다.",
      }),
    );

    render(<ExportPanel datasetId="d1" versionId="v1" />);
    fireEvent.click(screen.getByRole("button", { name: "파일 만들기" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("파일을 만들지 못했습니다");
    expect(alert.textContent).toContain("최대 크기(2,048 MiB)를 넘어 중단했습니다");
    expect(screen.queryByRole("link")).toBeNull();
  });
});
