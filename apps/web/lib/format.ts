import type { Cell, ColumnType } from "@/lib/types/api";

const numberFormat = new Intl.NumberFormat("ko-KR");
const dateTimeFormat = new Intl.DateTimeFormat("ko-KR", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatNumber(value: number): string {
  return numberFormat.format(value);
}

/**
 * Sizes as Windows shows them: KB, MB, GB with 1 KB = 1,024 bytes. The values
 * stay binary, so a limit set as 50 * 1024 * 1024 bytes in .env reads 50 MB.
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${formatNumber(bytes)} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 || Number.isInteger(value) ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function formatDateTime(isoText: string): string {
  const date = new Date(isoText);
  return Number.isNaN(date.getTime()) ? isoText : dateTimeFormat.format(date);
}

export function formatPercent(part: number, total: number): string {
  if (total <= 0) {
    return "0%";
  }
  const percent = (part / total) * 100;
  if (percent > 0 && percent < 0.1) {
    return "0.1% 미만";
  }
  return `${percent.toFixed(percent >= 10 || Number.isInteger(percent) ? 0 : 1)}%`;
}

export const COLUMN_TYPE_LABELS: Record<ColumnType, string> = {
  integer: "정수",
  float: "실수",
  decimal: "정밀 소수",
  boolean: "참/거짓",
  string: "문자열",
  date: "날짜",
  datetime: "날짜·시간",
  time: "시간",
};

export const FORMAT_LABELS: Record<string, string> = {
  csv: "CSV",
  xlsx: "XLSX",
  json: "JSON",
  jsonl: "JSONL",
  parquet: "Parquet",
};

export type CellDisplay = {
  text: string;
  /** `empty` marks nulls and empty strings, which are shown as muted labels. */
  kind: "value" | "empty";
  numeric: boolean;
};

/** Column types whose values are numbers, also when they arrive as exact text. */
const NUMBER_TYPES: readonly ColumnType[] = ["integer", "float", "decimal"];

/**
 * Text shown for one preview cell. Values are never interpreted as markup.
 * Integers beyond what JavaScript holds exactly and decimals arrive as text
 * with every digit; with the column `type` they are still aligned as numbers.
 */
export function describeCell(value: Cell, type?: ColumnType): CellDisplay {
  if (value === null) {
    return { text: "null", kind: "empty", numeric: false };
  }
  if (typeof value === "boolean") {
    return { text: value ? "true" : "false", kind: "value", numeric: false };
  }
  if (typeof value === "number") {
    return { text: String(value), kind: "value", numeric: true };
  }
  if (value === "") {
    return { text: "빈 문자열", kind: "empty", numeric: false };
  }
  return {
    text: value,
    kind: "value",
    numeric: type !== undefined && NUMBER_TYPES.includes(type),
  };
}
