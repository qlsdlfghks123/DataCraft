import { apiFetch } from "@/lib/api/client";
import type {
  FindingCode,
  FindingRows,
  QualityReport,
  QualityReportList,
  QualityRules,
} from "@/lib/types/api";

/** Stored reports of one dataset version, newest first (summaries only). */
export function listQualityReports(
  versionId: string,
  signal?: AbortSignal,
): Promise<QualityReportList> {
  const search = new URLSearchParams({ dataset_version_id: versionId });
  return apiFetch<QualityReportList>(`/quality-reports?${search}`, { signal });
}

export function getQualityReport(
  reportId: string,
  signal?: AbortSignal,
): Promise<QualityReport> {
  return apiFetch<QualityReport>(
    `/quality-reports/${encodeURIComponent(reportId)}`,
    { signal },
  );
}

/**
 * The rows behind one finding of a stored report, in original order: the
 * rows the report counted for it, at most the preview row limit (T31).
 */
export function getFindingRows(
  reportId: string,
  code: FindingCode,
  column: string | null,
  signal?: AbortSignal,
): Promise<FindingRows> {
  const search = new URLSearchParams({ code });
  if (column !== null) {
    search.set("column", column);
  }
  return apiFetch<FindingRows>(
    `/quality-reports/${encodeURIComponent(reportId)}/rows?${search}`,
    { signal },
  );
}

/**
 * The report of a version under the given rules. The server returns a stored
 * report when one exists for the same rules, and otherwise measures every row
 * within its time limit.
 */
export function runQualityReport(
  versionId: string,
  rules: QualityRules,
): Promise<QualityReport> {
  return apiFetch<QualityReport>("/quality-reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dataset_version_id: versionId, rules }),
  });
}
