import { API_BASE_PATH, apiFetch } from "@/lib/api/client";
import type { ExportFile, ExportFormat, ExportList } from "@/lib/types/api";

/** Stored exports of one dataset version, newest first. */
export function listExports(
  versionId: string,
  signal?: AbortSignal,
): Promise<ExportList> {
  const search = new URLSearchParams({ dataset_version_id: versionId });
  return apiFetch<ExportList>(`/exports?${search}`, { signal });
}

/**
 * Writes a version to a file on the server (or returns the existing file of
 * the same version and format). The server chooses the name and location.
 */
export function createExport(
  datasetId: string,
  versionId: string,
  format: ExportFormat,
): Promise<ExportFile> {
  return apiFetch<ExportFile>(
    `/datasets/${encodeURIComponent(datasetId)}/versions/${encodeURIComponent(versionId)}/export`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ format }),
    },
  );
}

/** Same-origin download address of an export (a plain link starts the download). */
export function exportDownloadUrl(exportId: string): string {
  return `${API_BASE_PATH}/exports/${encodeURIComponent(exportId)}`;
}
