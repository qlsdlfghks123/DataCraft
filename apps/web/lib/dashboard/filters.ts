/**
 * Shared dashboard filters (T43). A filter names a column; when the
 * dashboard is viewed, the chosen values narrow every chart whose data has
 * that column with a fitting type. The server builds the query; these
 * helpers only prepare the choices.
 */
import type {
  Chart,
  ColumnType,
  DashboardFilter,
  DashboardFilterKind,
  FilterSelection,
  Scalar,
} from "@/lib/types/api";

/** Filters one dashboard keeps (MAX_FILTERS on the server). */
export const MAX_FILTERS = 6;

export const FILTER_KIND_LABELS: Record<DashboardFilterKind, string> = {
  date_range: "기간",
  number_range: "숫자 범위",
  values: "값 선택",
};

const KIND_TYPES: Record<DashboardFilterKind, ReadonlySet<ColumnType>> = {
  date_range: new Set(["date", "datetime"]),
  number_range: new Set(["integer", "float", "decimal"]),
  values: new Set(["string", "integer", "boolean", "date"]),
};

/** Filter kinds that can narrow a column of `type`, the most natural first. */
export function kindsForType(type: ColumnType): DashboardFilterKind[] {
  const order: DashboardFilterKind[] =
    type === "integer"
      ? ["number_range", "values"]
      : ["date_range", "number_range", "values"];
  return order.filter((kind) => KIND_TYPES[kind].has(type));
}

export function kindFits(kind: DashboardFilterKind, type: ColumnType): boolean {
  return KIND_TYPES[kind].has(type);
}

/** A column offered for a filter: its type in each chart, and how many charts have it. */
export type FilterColumn = {
  name: string;
  types: ColumnType[];
  charts: number;
};

/** Columns of the given charts (each chart once), by how many charts share them. */
export function filterColumns(charts: readonly Chart[]): FilterColumn[] {
  const seen = new Set<string>();
  const byName = new Map<
    string,
    { types: Set<ColumnType>; charts: number; order: number }
  >();
  for (const chart of charts) {
    if (seen.has(chart.id)) {
      continue;
    }
    seen.add(chart.id);
    for (const column of chart.source.columns) {
      const entry = byName.get(column.name) ?? {
        types: new Set<ColumnType>(),
        charts: 0,
        order: byName.size,
      };
      entry.types.add(column.type);
      entry.charts += 1;
      byName.set(column.name, entry);
    }
  }
  return [...byName.entries()]
    .sort(([, a], [, b]) => b.charts - a.charts || a.order - b.order)
    .map(([name, entry]) => ({
      name,
      types: [...entry.types],
      charts: entry.charts,
    }));
}

/** A new filter id that the dashboard does not use yet ("f1", "f2", …). */
export function newFilterId(filters: readonly DashboardFilter[]): string {
  const used = new Set(filters.map((filter) => filter.id));
  let number = filters.length + 1;
  while (used.has(`f${number}`)) {
    number += 1;
  }
  return `f${number}`;
}

/** What a viewer has typed or picked for one filter, before it is sent. */
export type SelectionDraft = { min: string; max: string; values: Scalar[] };

export const EMPTY_SELECTION: SelectionDraft = { min: "", max: "", values: [] };

export function isEmptySelection(draft: SelectionDraft): boolean {
  return draft.min.trim() === "" && draft.max.trim() === "" && draft.values.length === 0;
}

function bound(kind: DashboardFilterKind, text: string): Scalar | null {
  const trimmed = text.trim();
  if (trimmed === "") {
    return null;
  }
  if (kind === "number_range") {
    // Sent as text when it is not a plain number, so the server can say why.
    const number = Number(trimmed);
    return Number.isFinite(number) && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed)
      ? number
      : trimmed;
  }
  return trimmed;
}

/** The selections to send: one per filter with something chosen. */
export function selectionsOf(
  filters: readonly DashboardFilter[],
  drafts: Readonly<Record<string, SelectionDraft>>,
): FilterSelection[] {
  return filters.flatMap((filter): FilterSelection[] => {
    const draft = drafts[filter.id];
    if (draft === undefined || isEmptySelection(draft)) {
      return [];
    }
    if (filter.kind === "values") {
      return draft.values.length > 0
        ? [{ filter_id: filter.id, values: [...draft.values] }]
        : [];
    }
    return [
      {
        filter_id: filter.id,
        min: bound(filter.kind, draft.min),
        max: bound(filter.kind, draft.max),
      },
    ];
  });
}

/** The filter's name on screen: its label, or the column name. */
export function filterName(filter: DashboardFilter): string {
  return filter.label.trim() || filter.column;
}

function shown(value: Scalar | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "boolean") {
    return value ? "참" : "거짓";
  }
  return String(value);
}

/**
 * The applied selections in words, one line per filter, for the printed page
 * (T44): "주문일: 2024-01-01 ~ 2024-03-31", "지역: 서울, 부산".
 */
export function describeSelections(
  filters: readonly DashboardFilter[],
  selections: readonly FilterSelection[],
): string[] {
  return selections.flatMap((selection) => {
    const filter = filters.find((item) => item.id === selection.filter_id);
    if (filter === undefined) {
      return [];
    }
    const name = filterName(filter);
    if (filter.kind === "values") {
      return [`${name}: ${(selection.values ?? []).map(shown).join(", ")}`];
    }
    const low = shown(selection.min);
    const high = shown(selection.max);
    if (low !== "" && high !== "") {
      return [`${name}: ${low} ~ ${high}`];
    }
    return [low !== "" ? `${name}: ${low} 이상` : `${name}: ${high} 이하`];
  });
}
