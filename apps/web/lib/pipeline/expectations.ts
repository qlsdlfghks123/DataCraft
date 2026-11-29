/**
 * Expectations (T42): rules a table should meet. The same rules are saved
 * per dataset and carried by the pipeline's check node; the server checks
 * them (`app/domain/expectations.py`). Only the four kinds below exist.
 */
import { COLUMN_TYPE_LABELS } from "@/lib/format";
import type { ColumnType, ExpectationKind, ExpectationRule, SchemaColumn } from "@/lib/types/api";

/** Most rules one list holds (MAX_EXPECTATIONS on the server). */
export const MAX_RULES = 20;

export const RULE_KIND_LABELS: Record<ExpectationKind, string> = {
  not_null: "빈 값 없음",
  unique: "중복 없음",
  range: "값의 범위",
  allowed_values: "허용 값 목록",
};

export const RULE_KINDS = Object.keys(RULE_KIND_LABELS) as ExpectationKind[];

/** Column types a range can be checked on (ordered, not text). */
const RANGE_TYPES: ReadonlySet<ColumnType> = new Set([
  "integer",
  "float",
  "decimal",
  "date",
  "datetime",
  "time",
]);
/** Column types a list of allowed values can be checked on (exact values). */
const ALLOWED_VALUE_TYPES: ReadonlySet<ColumnType> = new Set([
  "integer",
  "decimal",
  "boolean",
  "string",
  "date",
]);

/** Columns a rule of `kind` can be checked on. */
export function columnsForKind(
  kind: ExpectationKind,
  columns: readonly SchemaColumn[],
): SchemaColumn[] {
  if (kind === "range") {
    return columns.filter((column) => RANGE_TYPES.has(column.type));
  }
  if (kind === "allowed_values") {
    return columns.filter((column) => ALLOWED_VALUE_TYPES.has(column.type));
  }
  return [...columns];
}

/** A new rule of `kind`, its settings still to be made. */
export function newRule(kind: ExpectationKind): ExpectationRule {
  switch (kind) {
    case "not_null":
      return { kind, column: "" };
    case "unique":
      return { kind, columns: [] };
    case "range":
      return { kind, column: "", min: null, max: null };
    case "allowed_values":
      return { kind, column: "", values: [] };
  }
}

/** The rule in one short phrase, like the server's description. */
export function describeRule(rule: ExpectationRule): string {
  switch (rule.kind) {
    case "not_null":
      return rule.column ? `‘${rule.column}’ 빈 값 없음` : "빈 값 없음 (열을 고르세요)";
    case "unique": {
      const columns = rule.columns ?? [];
      return columns.length > 0
        ? `${columns.map((name) => `‘${name}’`).join(", ")} 중복 없음`
        : "중복 없음 (열을 고르세요)";
    }
    case "range": {
      const bounds = [
        rule.min !== null && rule.min !== undefined ? `${rule.min} 이상` : null,
        rule.max !== null && rule.max !== undefined ? `${rule.max} 이하` : null,
      ].filter((part) => part !== null);
      return `‘${rule.column || "?"}’ ${bounds.length > 0 ? bounds.join(" ") : "범위를 정하세요"}`;
    }
    case "allowed_values": {
      const values = rule.values ?? [];
      const shown = values.slice(0, 5).map(String).join(", ");
      const more = values.length > 5 ? ` 외 ${values.length - 5}개` : "";
      return values.length > 0
        ? `‘${rule.column || "?"}’ 값은 ${shown}${more} 중 하나`
        : `‘${rule.column || "?"}’ 허용 값을 입력하세요`;
    }
  }
}

/** Column names a rule reads. */
export function ruleColumns(rule: ExpectationRule): string[] {
  return rule.kind === "unique" ? [...(rule.columns ?? [])] : rule.column ? [rule.column] : [];
}

/** A note when a rule reads a column the input does not have, or of a type it cannot check. */
export function ruleColumnProblem(
  rule: ExpectationRule,
  columns: readonly SchemaColumn[] | null,
): string | null {
  if (columns === null) {
    return null;
  }
  const types = new Map(columns.map((column) => [column.name, column.type]));
  for (const name of ruleColumns(rule)) {
    const type = types.get(name);
    if (type === undefined) {
      return `‘${name}’ 열이 데이터에 없습니다.`;
    }
    if (
      (rule.kind === "range" && !RANGE_TYPES.has(type)) ||
      (rule.kind === "allowed_values" && !ALLOWED_VALUE_TYPES.has(type))
    ) {
      return `${COLUMN_TYPE_LABELS[type]} 열에는 ${RULE_KIND_LABELS[rule.kind]} 규칙을 쓸 수 없습니다.`;
    }
  }
  return null;
}
