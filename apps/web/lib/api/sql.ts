import { apiFetch } from "@/lib/api/client";
import type {
  SqlCancel,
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
