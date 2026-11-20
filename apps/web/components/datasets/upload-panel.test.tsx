import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UploadPanel } from "@/components/datasets/upload-panel";
import type { Limits } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  importDataset: vi.fn(),
  cancel: vi.fn(),
  progress: null as ((fraction: number) => void) | null,
}));

vi.mock("@/lib/api/datasets", () => ({
  importDataset: (_request: unknown, onProgress: (fraction: number) => void) => {
    api.progress = onProgress;
    return api.importDataset();
  },
}));

const LIMITS: Limits = {
  max_upload_bytes: 50 * 1024 * 1024,
  max_parquet_upload_bytes: 100 * 1024 * 1024,
  allowed_extensions: ["csv", "json", "jsonl", "ndjson", "parquet", "xlsx"],
  csv_encodings: ["utf-8", "cp949"],
  max_import_rows: 5_000_000,
  max_import_columns: 1000,
  import_timeout_seconds: 240,
  import_max_concurrent: 1,
  preview_max_rows: 100,
  default_page_size: 50,
  api_max_rows: 1000,
  pipeline_timeout_seconds: 600,
  pipeline_max_join_rows: 10_000_000,
  sql_default_rows: 200,
  sql_max_rows: 1000,
  sql_timeout_seconds: 15,
  sql_memory_limit_mb: 512,
  sql_max_concurrent: 2,
  quality_timeout_seconds: 60,
  export_timeout_seconds: 120,
  max_export_bytes: 2 * 1024 * 1024 * 1024,
};

beforeEach(() => {
  api.importDataset.mockReset();
  api.cancel.mockReset();
  // An import that is still on its way.
  api.importDataset.mockReturnValue({ promise: new Promise(() => {}), cancel: api.cancel });
});

async function startImport() {
  render(<UploadPanel limits={LIMITS} onImported={() => {}} />);
  await userEvent.upload(
    screen.getByLabelText("불러올 파일"),
    new File(["a,b\n1,2\n"], "sales.csv", { type: "text/csv" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "불러오기" }));
  await screen.findByRole("status");
}

describe("UploadPanel (T28)", () => {
  it("can cancel while the file is being sent", async () => {
    await startImport();
    act(() => api.progress?.(0.4));

    expect(screen.getByText(/파일을 보내는 중입니다 \(40%\). 이 단계는 취소할 수 있습니다./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "보내기 취소" }));
    expect(api.cancel).toHaveBeenCalledTimes(1);
  });

  it("says the server's work cannot be cancelled and how long it may take", async () => {
    await startImport();
    act(() => api.progress?.(1));

    expect(screen.queryByRole("button", { name: "보내기 취소" })).toBeNull();
    expect(
      screen.getByText(
        "서버가 파일을 검사하고 저장하는 중입니다. 이 단계는 취소할 수 없고, 최대 240초 안에 끝나거나 아무것도 저장하지 않고 중단됩니다.",
      ),
    ).toBeTruthy();
  });
});
