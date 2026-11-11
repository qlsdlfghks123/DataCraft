import { formatBytes } from "@/lib/format";
import type { Limits } from "@/lib/types/api";

export function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot <= 0 ? "" : fileName.slice(dot + 1).toLowerCase();
}

export function isCsvFile(fileName: string): boolean {
  return fileExtension(fileName) === "csv";
}

export function uploadLimitBytes(fileName: string, limits: Limits): number {
  return fileExtension(fileName) === "parquet"
    ? limits.max_parquet_upload_bytes
    : limits.max_upload_bytes;
}

/**
 * Early feedback before uploading. The server repeats and extends these
 * checks; this only saves the user a wasted upload.
 * Returns a Korean message, or null when the file may be sent.
 */
export function validateSelectedFile(
  file: { name: string; size: number },
  limits: Limits,
): string | null {
  const extension = fileExtension(file.name);
  if (!limits.allowed_extensions.includes(extension)) {
    return "지원하지 않는 파일 형식입니다. CSV, XLSX, JSON, JSONL, Parquet 파일만 불러올 수 있습니다.";
  }
  if (file.size === 0) {
    return "빈 파일은 불러올 수 없습니다.";
  }
  const limit = uploadLimitBytes(file.name, limits);
  if (file.size > limit) {
    return `파일이 너무 큽니다. 이 형식은 최대 ${formatBytes(limit)}까지 불러올 수 있습니다.`;
  }
  return null;
}
