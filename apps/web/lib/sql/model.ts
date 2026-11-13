/**
 * SQL Studio helpers that hold no UI: identifiers, the editor text, row limit
 * choices and how a server error is explained. The server decides what may
 * run; nothing here judges a query.
 */
import type { ApiError } from "@/lib/api/client";
import type { Limits, SqlDenyReason } from "@/lib/types/api";

/** Matches the length the server accepts (`MAX_SQL_LENGTH`). */
export const MAX_SQL_LENGTH = 20_000;

const PLAIN_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
/** Words that cannot stand as a bare table or column name. */
const RESERVED = new Set([
  "all", "and", "any", "as", "asc", "between", "by", "case", "cast", "column",
  "create", "cross", "default", "delete", "desc", "distinct", "drop", "else",
  "end", "except", "exists", "false", "from", "full", "group", "having", "in",
  "inner", "insert", "intersect", "into", "is", "join", "left", "like",
  "limit", "not", "null", "offset", "on", "or", "order", "outer", "right",
  "select", "table", "then", "true", "union", "update", "using", "values",
  "when", "where", "window", "with",
]);

/**
 * A dataset or column name as it must be written in a query. Anything that
 * is not a simple lowercase word is wrapped in double quotes.
 */
export function quoteIdentifier(name: string): string {
  if (PLAIN_IDENTIFIER.test(name) && !RESERVED.has(name)) {
    return name;
  }
  return `"${name.replaceAll('"', '""')}"`;
}

export type TextEdit = { text: string; cursor: number };

/** Replaces the selection with `insert` and puts the cursor after it. */
export function insertAtSelection(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  insert: string,
): TextEdit {
  const start = Math.max(0, Math.min(selectionStart, text.length));
  const end = Math.max(start, Math.min(selectionEnd, text.length));
  return {
    text: text.slice(0, start) + insert + text.slice(end),
    cursor: start + insert.length,
  };
}

/** A starting query for a dataset. */
export function starterQuery(tableName: string): string {
  return `SELECT *\nFROM ${quoteIdentifier(tableName)}\nLIMIT 100`;
}

/** A random UUID (version 4) naming one run, so it can be cancelled by id. */
export function newQueryId(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4).join(""),
    hex.slice(4, 6).join(""),
    hex.slice(6, 8).join(""),
    hex.slice(8, 10).join(""),
    hex.slice(10).join(""),
  ].join("-");
}

/** Row limits offered in the editor: the default, the maximum and steps between. */
export function rowLimitChoices(
  limits: Pick<Limits, "sql_default_rows" | "sql_max_rows">,
): number[] {
  const { sql_default_rows: standard, sql_max_rows: largest } = limits;
  const steps = [50, 100, 200, 500, 1000, 5000, 10_000];
  const choices = new Set([Math.min(standard, largest), largest]);
  for (const step of steps) {
    if (step < largest) {
      choices.add(step);
    }
  }
  return [...choices].sort((a, b) => a - b);
}

export const DENY_REASON_LABELS: Record<SqlDenyReason, string> = {
  EMPTY: "빈 쿼리",
  TOO_LONG: "너무 긴 쿼리",
  PARSE_ERROR: "문법 오류",
  MULTIPLE_STATEMENTS: "여러 문장",
  NOT_SELECT: "SELECT가 아닌 문",
  UNSUPPORTED_SYNTAX: "지원하지 않는 구문",
  FUNCTION_NOT_ALLOWED: "허용되지 않은 함수",
  TABLE_NOT_ALLOWED: "허용되지 않은 테이블 참조",
  UNKNOWN_TABLE: "등록되지 않은 데이터셋",
  IDENTIFIER_NOT_ALLOWED: "허용되지 않은 이름",
  TOO_COMPLEX: "너무 복잡한 쿼리",
};

/** "SELECT가 아닌 문 (NOT_SELECT)"; an unknown code is shown as it is. */
export function describeDenyReason(reason: string): string {
  const label = (DENY_REASON_LABELS as Record<string, string | undefined>)[reason];
  return label ? `${label} (${reason})` : reason;
}

export type SqlProblem = {
  /** `notice` is something the user asked for (a cancellation), not a failure. */
  tone: "error" | "notice";
  title: string;
  message: string;
  /** Why the gate refused the query. */
  reason: string | null;
  /** The engine's own one-line message for a query that failed. */
  engineMessage: string | null;
  requestId: string | null;
};

function limitTitle(status: number): string {
  if (status === 408) {
    return "실행 시간 한도를 넘어 중단했습니다";
  }
  if (status === 413) {
    return "메모리 한도를 넘어 중단했습니다";
  }
  if (status === 429) {
    return "지금은 쿼리를 더 실행할 수 없습니다";
  }
  return "사용 한도를 넘었습니다";
}

/** Turns an API error from the SQL endpoints into what the result panel shows. */
export function describeSqlError(error: ApiError): SqlProblem {
  const first = error.details[0]?.message || null;
  const base = {
    tone: "error" as const,
    message: error.message,
    reason: null,
    engineMessage: null,
    requestId: error.requestId,
  };
  switch (error.code) {
    case "QUERY_DENIED":
      return {
        ...base,
        title: "실행할 수 없는 쿼리입니다",
        reason: first ? describeDenyReason(first) : null,
      };
    case "QUERY_FAILED":
      return { ...base, title: "쿼리를 실행하지 못했습니다", engineMessage: first };
    case "RESOURCE_LIMIT":
      return { ...base, title: limitTitle(error.status) };
    case "CANCELLED":
      return {
        ...base,
        tone: "notice",
        title: "쿼리 실행을 취소했습니다",
        message: "취소한 쿼리의 결과는 표시하지 않습니다.",
      };
    case "CONFLICT":
      return { ...base, title: "같은 쿼리가 이미 실행 중입니다" };
    case "VALIDATION_ERROR":
      return { ...base, title: "요청이 올바르지 않습니다" };
    default:
      return { ...base, title: "쿼리를 실행하지 못했습니다" };
  }
}
