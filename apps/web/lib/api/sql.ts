import { API_BASE_PATH, apiFetch } from "@/lib/api/client";
import type {
  ExportFormat,
  SavedQuery,
  SavedQueryList,
  SqlCancel,
  SqlExport,
  SqlResult,
  SqlTables,
  SqlValidation,
} from "@/lib/types/api";

const JSON_HEADERS = { "Content-Type": "application/json" };

/** Datasets a query may read, by the name to write in FROM. */
export function listSqlTables(signal?: AbortSignal): Promise<SqlTables> {
  return apiFetch<SqlTables>("/sql/tables", { signal });
}

/** Asks whether a query may run. A refusal is a normal answer, not an error. */
export function validateSql(
  sql: string,
  maxRows?: number,
  signal?: AbortSignal,
): Promise<SqlValidation> {
  return apiFetch<SqlValidation>("/sql/validate", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ sql, max_rows: maxRows }),
    signal,
  });
}

/**
 * Runs one query and waits for its rows. `queryId` is chosen by the caller so
 * `cancelSql` can stop the query while this request is still open.
 */
export function runSql(
  request: { sql: string; queryId: string; maxRows?: number },
  signal?: AbortSignal,
): Promise<SqlResult> {
  return apiFetch<SqlResult>("/sql/query", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      sql: request.sql,
      query_id: request.queryId,
      max_rows: request.maxRows,
    }),
    signal,
  });
}

/** Stops a running query. The run request then ends with a CANCELLED error. */
export function cancelSql(queryId: string): Promise<SqlCancel> {
  return apiFetch<SqlCancel>(
    `/sql/queries/${encodeURIComponent(queryId)}/cancel`,
    { method: "POST" },
  );
}

/**
 * Writes the whole result of `sql` to a temporary CSV or Parquet file (T33).
 * It uses a query slot, so `cancelSql(queryId)` stops it like a run.
 */
export function exportSqlResult(
  request: { sql: string; queryId: string; format: ExportFormat },
  signal?: AbortSignal,
): Promise<SqlExport> {
  return apiFetch<SqlExport>("/sql/exports", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      sql: request.sql,
      query_id: request.queryId,
      format: request.format,
    }),
    signal,
  });
}

/** Where the browser downloads a SQL result file (for an hour after it was made). */
export function sqlExportDownloadUrl(exportId: string): string {
  return `${API_BASE_PATH}/sql/exports/${encodeURIComponent(exportId)}`;
}

/** Saved queries, the most recently changed first. */
export function listSavedQueries(signal?: AbortSignal): Promise<SavedQueryList> {
  return apiFetch<SavedQueryList>("/sql/saved-queries", { signal });
}

export function createSavedQuery(body: { name: string; sql: string }): Promise<SavedQuery> {
  return apiFetch<SavedQuery>("/sql/saved-queries", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

export function updateSavedQuery(
  id: string,
  body: { name: string; sql: string },
): Promise<SavedQuery> {
  return apiFetch<SavedQuery>(`/sql/saved-queries/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

export function deleteSavedQuery(id: string): Promise<void> {
  return apiFetch<void>(`/sql/saved-queries/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
