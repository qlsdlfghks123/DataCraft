import type { ColumnType, Scalar } from "@/lib/types/api";

export type ParsedLiteral =
  | { ok: true; value: Scalar }
  | { ok: false; message: string };

const INTEGER_RE = /^[+-]?\d+$/;
const FLOAT_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$/;
const TIME_RE = /^\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$/;

const HINTS: Record<ColumnType, string> = {
  integer: "정수를 입력해 주세요. 예: 100",
  float: "숫자를 입력해 주세요. 예: 12.5",
  boolean: "true 또는 false를 선택해 주세요.",
  string: "",
  date: "날짜를 2026-01-31 형식으로 입력해 주세요.",
  datetime: "날짜와 시간을 2026-01-31 09:30 형식으로 입력해 주세요.",
  time: "시간을 09:30 형식으로 입력해 주세요.",
};

/**
 * Converts form text to the JSON literal the API expects for a column type.
 * Nothing is guessed: text that does not fit the type is an error, and the
 * server checks the value again.
 */
export function parseLiteral(text: string, type: ColumnType): ParsedLiteral {
  const fail: ParsedLiteral = { ok: false, message: HINTS[type] };
  if (type === "string") {
    return { ok: true, value: text };
  }
  const trimmed = text.trim();
  switch (type) {
    case "integer": {
      if (!INTEGER_RE.test(trimmed)) {
        return fail;
      }
      const value = Number(trimmed);
      return Number.isSafeInteger(value) ? { ok: true, value } : fail;
    }
    case "float": {
      const value = Number(trimmed);
      return FLOAT_RE.test(trimmed) && Number.isFinite(value)
        ? { ok: true, value }
        : fail;
    }
    case "boolean":
      if (trimmed === "true" || trimmed === "false") {
        return { ok: true, value: trimmed === "true" };
      }
      return fail;
    case "date":
      return DATE_RE.test(trimmed) ? { ok: true, value: trimmed } : fail;
    case "datetime":
      return DATETIME_RE.test(trimmed)
        ? { ok: true, value: trimmed.replace("T", " ") }
        : fail;
    case "time":
      return TIME_RE.test(trimmed) ? { ok: true, value: trimmed } : fail;
  }
}

/** Parses a comma separated list for the `in` operator. */
export function parseLiteralList(
  text: string,
  type: ColumnType,
): { ok: true; values: Scalar[] } | { ok: false; message: string } {
  const parts = text
    .split(",")
    .map((part) => (type === "string" ? part.trim() : part))
    .filter((part) => part.trim() !== "");
  if (parts.length === 0) {
    return { ok: false, message: "값을 쉼표로 구분해 하나 이상 입력해 주세요." };
  }
  const values: Scalar[] = [];
  for (const part of parts) {
    const parsed = parseLiteral(part, type);
    if (!parsed.ok) {
      return { ok: false, message: parsed.message };
    }
    values.push(parsed.value);
  }
  return { ok: true, values };
}

/** Text shown in a form field for a stored literal. */
export function formatLiteral(
  value: Scalar | Scalar[] | null | undefined,
): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).join(", ");
  }
  return String(value);
}

export function literalHint(type: ColumnType): string {
  return HINTS[type];
}
