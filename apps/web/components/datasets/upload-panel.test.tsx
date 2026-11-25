import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UploadPanel } from "@/components/datasets/upload-panel";
import { ApiError } from "@/lib/api/client";
import type { ImportPreviewOptions, ImportRequest } from "@/lib/api/datasets";
import type { ImportPreview, Limits } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  importDataset: vi.fn(),
  previewImport: vi.fn(),
  cancel: vi.fn(),
  progress: null as ((fraction: number) => void) | null,
}));

vi.mock("@/lib/api/datasets", () => ({
  importDataset: (request: unknown, onProgress: (fraction: number) => void) => {
    api.progress = onProgress;
    return api.importDataset(request);
  },
  previewImport: (file: File, options: unknown, signal: AbortSignal) =>
    api.previewImport(file, options, signal),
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
  sql_export_max_rows: 1_000_000,
};

function previewOf(overrides: Partial<ImportPreview> = {}): ImportPreview {
  return {
    file_name: "sales.csv",
    format: "csv",
    size_bytes: 8,
    encoding: "utf-8",
    encoding_detected: true,
    sheets: [],
    sheet: null,
    row_count: 1,
    column_count: 2,
    columns: [
      { name: "a", original_name: "a", position: 1, type: "integer", null_count: 0 },
      { name: "b", original_name: "b", position: 2, type: "integer", null_count: 0 },
    ],
    warnings: [],
    rows: [[1, 2]],
    ...overrides,
  };
}

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const importButton = () => screen.getByRole("button", { name: "불러오기" }) as HTMLButtonElement;
const lastImport = () => api.importDataset.mock.lastCall?.[0] as ImportRequest;
const previewCall = (index: number) =>
  api.previewImport.mock.calls[index] as [File, ImportPreviewOptions, AbortSignal];

beforeEach(() => {
  api.importDataset.mockReset();
  api.previewImport.mockReset();
  api.cancel.mockReset();
  // An import that is still on its way.
  api.importDataset.mockReturnValue({ promise: new Promise(() => {}), cancel: api.cancel });
  api.previewImport.mockResolvedValue(previewOf());
});

async function chooseFile(file: File) {
  render(<UploadPanel limits={LIMITS} onImported={() => {}} />);
  await userEvent.upload(screen.getByLabelText("불러올 파일"), file);
}

const csvFile = () => new File(["a,b\n1,2\n"], "sales.csv", { type: "text/csv" });
const xlsxFile = () =>
  new File(["PK"], "book.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });

async function startImport() {
  await chooseFile(csvFile());
  await waitFor(() => expect(importButton().disabled).toBe(false));
  fireEvent.click(importButton());
  await screen.findByText(/파일을 보내는 중입니다/);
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

describe("UploadPanel import preview (T32)", () => {
  it("previews a chosen file before anything is stored", async () => {
    api.previewImport.mockResolvedValue(
      previewOf({
        encoding: "cp949",
        row_count: 30,
        columns: [
          { name: "id", original_name: "id", position: 1, type: "integer", null_count: 0 },
          {
            name: "Unit_Price",
            original_name: "Unit Price",
            position: 2,
            type: "float",
            null_count: 3,
          },
        ],
        warnings: [{ code: "COLUMNS_RENAMED", message: "열 이름 1개를 규칙에 맞게 바꿨습니다." }],
        rows: [
          [1, 1.5],
          [2, null],
        ],
      }),
    );

    await chooseFile(csvFile());

    await screen.findByRole("heading", { name: "불러오기 전 미리보기" });
    // The server picked the encoding: none was sent.
    expect(previewCall(0)[1]).toEqual({ encoding: undefined, sheet: undefined });
    expect(previewCall(0)[0].name).toBe("sales.csv");
    expect(
      screen.getByText(/30행 · 2열 · CP949 \(파일 내용으로 고름\)\. 아직 저장하지 않았습니다\./),
    ).toBeTruthy();
    const encoding = screen.getByLabelText("CSV 문자 인코딩") as HTMLSelectElement;
    expect(encoding.value).toBe("cp949");
    expect(screen.getByText("파일 내용으로 고른 인코딩입니다. 글자가 깨져 보이면 바꿔 보세요.")).toBeTruthy();
    expect(screen.getByText("열 이름 1개를 규칙에 맞게 바꿨습니다.")).toBeTruthy();
    // Original name → cleaned name, type and empty values.
    const schema = screen.getByRole("table", { name: "열 목록과 자료형, 결측값 수" });
    const cells = Array.from(schema.querySelectorAll("th, td")).map((cell) => cell.textContent);
    expect(cells).toEqual(
      expect.arrayContaining(["Unit_Price", "Unit Price", "실수", "3(10%)"]),
    );
    const rows = screen.getByRole("table", { name: "불러오기 전 처음 2행" });
    expect(rows.textContent).toContain("1.5");
    expect(screen.getByRole("heading", { name: "처음 2행" })).toBeTruthy();

    fireEvent.click(importButton());
    expect(lastImport().encoding).toBe("cp949");
    expect(lastImport().sheet).toBeUndefined();
  });

  it("previews again with the encoding the user picks and imports with it", async () => {
    api.previewImport
      .mockResolvedValueOnce(previewOf({ encoding: "utf-8", encoding_detected: true }))
      .mockResolvedValueOnce(previewOf({ encoding: "cp949", encoding_detected: false }));

    await chooseFile(csvFile());
    await screen.findByRole("heading", { name: "불러오기 전 미리보기" });
    fireEvent.change(screen.getByLabelText("CSV 문자 인코딩"), { target: { value: "cp949" } });

    await screen.findByText(/1행 · 2열 · CP949\. 아직/);
    expect(previewCall(1)[1]).toEqual({ encoding: "cp949", sheet: undefined });
    expect(screen.queryByText(/파일 내용으로 고른 인코딩입니다/)).toBeNull();
    fireEvent.click(importButton());
    expect(lastImport().encoding).toBe("cp949");
  });

  it("lets the user pick one worksheet of a workbook", async () => {
    const sheets = ["매출", "지점", "비고"];
    api.previewImport
      .mockResolvedValueOnce(
        previewOf({ format: "xlsx", encoding: null, encoding_detected: false, sheets, sheet: "매출" }),
      )
      .mockResolvedValueOnce(
        previewOf({
          format: "xlsx",
          encoding: null,
          encoding_detected: false,
          sheets,
          sheet: "지점",
          row_count: 3,
        }),
      );

    await chooseFile(xlsxFile());
    const select = (await screen.findByLabelText("불러올 시트")) as HTMLSelectElement;
    expect(select.value).toBe("매출");
    expect(Array.from(select.options).map((option) => option.value)).toEqual(sheets);
    expect(screen.getByText("시트 3개 중 하나만 불러옵니다.")).toBeTruthy();
    expect(screen.queryByLabelText("CSV 문자 인코딩")).toBeNull();

    fireEvent.change(select, { target: { value: "지점" } });
    await screen.findByText(/3행 · 2열 · ‘지점’ 시트/);
    expect(previewCall(1)[1]).toEqual({ encoding: undefined, sheet: "지점" });
    expect((screen.getByLabelText("불러올 시트") as HTMLSelectElement).value).toBe("지점");

    fireEvent.click(importButton());
    expect(lastImport().sheet).toBe("지점");
    expect(lastImport().encoding).toBeUndefined();
  });

  it("does not show a sheet choice for a workbook with one sheet", async () => {
    api.previewImport.mockResolvedValue(
      previewOf({ format: "xlsx", encoding: null, sheets: ["Sheet1"], sheet: "Sheet1" }),
    );

    await chooseFile(xlsxFile());
    await screen.findByRole("heading", { name: "불러오기 전 미리보기" });

    expect(screen.queryByLabelText("불러올 시트")).toBeNull();
  });

  it("waits for the preview before importing, since it holds the import slot", async () => {
    const pending = deferred<ImportPreview>();
    api.previewImport.mockReturnValue(pending.promise);

    await chooseFile(csvFile());

    expect(screen.getByText(/파일 내용을 미리 읽는 중입니다/)).toBeTruthy();
    expect(importButton().disabled).toBe(true);
    await act(async () => pending.resolve(previewOf()));
    expect(importButton().disabled).toBe(false);
  });

  it("never shows a late answer to an older request", async () => {
    const first = deferred<ImportPreview>();
    const second = deferred<ImportPreview>();
    api.previewImport.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    await chooseFile(csvFile());
    fireEvent.change(screen.getByLabelText("CSV 문자 인코딩"), { target: { value: "cp949" } });
    expect(previewCall(0)[2].aborted).toBe(true);

    await act(async () => second.resolve(previewOf({ encoding: "cp949", row_count: 7 })));
    await act(async () => first.resolve(previewOf({ encoding: "utf-8", row_count: 99 })));

    expect(screen.getByText(/7행 · 2열 · CP949/)).toBeTruthy();
    expect(screen.queryByText(/99행/)).toBeNull();
    expect((screen.getByLabelText("CSV 문자 인코딩") as HTMLSelectElement).value).toBe("cp949");
  });

  it("drops the previous file's preview and choices when another file is chosen", async () => {
    api.previewImport
      .mockResolvedValueOnce(
        previewOf({ format: "xlsx", encoding: null, sheets: ["a", "b"], sheet: "a" }),
      )
      .mockResolvedValueOnce(previewOf({ format: "xlsx", encoding: null, sheets: ["a", "b"], sheet: "b" }))
      .mockResolvedValueOnce(previewOf({ row_count: 5 }));

    await chooseFile(xlsxFile());
    fireEvent.change(await screen.findByLabelText("불러올 시트"), { target: { value: "b" } });
    await screen.findByText(/‘b’ 시트/);
    await userEvent.upload(screen.getByLabelText("불러올 파일"), csvFile());

    await screen.findByText(/5행 · 2열 · UTF-8/);
    expect(previewCall(2)[1]).toEqual({ encoding: undefined, sheet: undefined });
    expect(screen.queryByLabelText("불러올 시트")).toBeNull();
  });

  it("shows a failed preview and still lets the user import", async () => {
    api.previewImport.mockRejectedValue(
      new ApiError({
        status: 400,
        code: "INVALID_FORMAT",
        message: "UTF-8과 CP949 어느 쪽으로도 읽을 수 없는 파일입니다.",
      }),
    );

    await chooseFile(csvFile());

    await screen.findByText("미리보기를 만들지 못했습니다");
    expect(screen.getByText("UTF-8과 CP949 어느 쪽으로도 읽을 수 없는 파일입니다.")).toBeTruthy();
    expect(importButton().disabled).toBe(false);
  });
});
