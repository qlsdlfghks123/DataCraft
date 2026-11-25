import { describe, expect, it } from "vitest";

import type { Limits } from "@/lib/types/api";
import {
  fileExtension,
  isCsvFile,
  uploadLimitBytes,
  validateSelectedFile,
} from "@/lib/upload-validation";

const LIMITS: Limits = {
  max_upload_bytes: 1000,
  max_parquet_upload_bytes: 5000,
  allowed_extensions: ["csv", "json", "jsonl", "ndjson", "parquet", "xlsx"],
  csv_encodings: ["utf-8", "cp949"],
  max_import_rows: 100,
  pipeline_timeout_seconds: 600,
  pipeline_max_join_rows: 10_000_000,
  max_import_columns: 10,
  import_timeout_seconds: 240,
  import_max_concurrent: 1,
  preview_max_rows: 100,
  default_page_size: 50,
  api_max_rows: 1000,
  sql_default_rows: 200,
  sql_max_rows: 1000,
  sql_timeout_seconds: 15,
  sql_memory_limit_mb: 512,
  sql_max_concurrent: 2,
  quality_timeout_seconds: 60,
  export_timeout_seconds: 120,
  max_export_bytes: 2048 * 1024 * 1024,
  sql_export_max_rows: 1_000_000,
};

describe("fileExtension", () => {
  it.each([
    ["sales.csv", "csv"],
    ["SALES.CSV", "csv"],
    ["a.b.parquet", "parquet"],
    ["noextension", ""],
    [".csv", ""],
    ["trailing.", ""],
  ])("%s -> %s", (name, expected) => {
    expect(fileExtension(name)).toBe(expected);
  });

  it("detects CSV files", () => {
    expect(isCsvFile("매출.CSV")).toBe(true);
    expect(isCsvFile("매출.xlsx")).toBe(false);
  });
});

describe("validateSelectedFile", () => {
  it("accepts a supported file within the limit", () => {
    expect(validateSelectedFile({ name: "sales.csv", size: 1000 }, LIMITS)).toBeNull();
  });

  it.each(["tool.exe", "macro.xlsm", "sales.csv.exe", "noextension", "legacy.xls"])(
    "rejects unsupported file %s",
    (name) => {
      expect(validateSelectedFile({ name, size: 10 }, LIMITS)).toContain(
        "지원하지 않는 파일 형식",
      );
    },
  );

  it("rejects empty files", () => {
    expect(validateSelectedFile({ name: "sales.csv", size: 0 }, LIMITS)).toContain(
      "빈 파일",
    );
  });

  it("applies the limit of the file's format", () => {
    expect(uploadLimitBytes("a.parquet", LIMITS)).toBe(5000);
    expect(uploadLimitBytes("a.csv", LIMITS)).toBe(1000);
    expect(validateSelectedFile({ name: "a.csv", size: 1001 }, LIMITS)).toContain(
      "너무 큽니다",
    );
    expect(validateSelectedFile({ name: "a.parquet", size: 1001 }, LIMITS)).toBeNull();
    expect(validateSelectedFile({ name: "a.parquet", size: 5001 }, LIMITS)).toContain(
      "너무 큽니다",
    );
  });
});
