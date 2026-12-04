"use client";

/**
 * Shared dashboard filters (T43): the bar a viewer chooses values in, and
 * the settings where an editor names the filters.
 */
import { useId, useState } from "react";
import { ChevronDown, Filter, Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getFilterValues } from "@/lib/api/dashboards";
import { useApiQuery } from "@/lib/api/use-api-query";
import {
  EMPTY_SELECTION,
  FILTER_KIND_LABELS,
  MAX_FILTERS,
  type FilterColumn,
  type SelectionDraft,
  filterName,
  isEmptySelection,
  kindFits,
  kindsForType,
  newFilterId,
} from "@/lib/dashboard/filters";
import { COLUMN_TYPE_LABELS } from "@/lib/format";
import type {
  DashboardFilter,
  DashboardFilterKind,
  Scalar,
} from "@/lib/types/api";
import { NATIVE_SELECT_CLASS } from "@/lib/ui/native-select";
import { cn } from "@/lib/utils";

function ValuesPicker({
  dashboardId,
  filter,
  chosen,
  onChange,
}: {
  dashboardId: string;
  filter: DashboardFilter;
  chosen: Scalar[];
  onChange: (values: Scalar[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const values = useApiQuery(
    `filter-values:${dashboardId}:${filter.id}:${open}`,
    (signal) =>
      open
        ? getFilterValues(dashboardId, filter.id, signal)
        : Promise.resolve(null),
  );
  const picked = new Set(chosen.map((value) => JSON.stringify(value)));
  const name = filterName(filter);

  return (
    <div className="relative">
      <Button
        variant="outline"
        className="w-52 justify-between font-normal"
        aria-expanded={open}
        aria-label={`${name} 값 고르기`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="truncate">
          {chosen.length === 0
            ? "전체"
            : chosen.length === 1
              ? String(chosen[0])
              : `${String(chosen[0])} 외 ${chosen.length - 1}개`}
        </span>
        <ChevronDown aria-hidden="true" />
      </Button>
      {open ? (
        <div
          role="group"
          aria-label={`${name} 값`}
          className="absolute z-30 mt-1 flex max-h-72 w-64 flex-col gap-1 overflow-y-auto rounded-lg border border-border bg-popover p-2 shadow-md"
        >
          {values.error ? (
            <p className="text-xs text-destructive">
              값을 불러오지 못했습니다: {values.error.message}
            </p>
          ) : values.data === null ? (
            <p role="status" className="text-xs text-muted-foreground">
              값을 불러오는 중…
            </p>
          ) : values.data.values.length === 0 ? (
            <p className="text-xs text-muted-foreground">고를 값이 없습니다.</p>
          ) : (
            <>
              {values.data.values.map((value) => {
                const key = JSON.stringify(value);
                return (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={picked.has(key)}
                      onChange={(event) =>
                        onChange(
                          event.target.checked
                            ? [...chosen, value as Scalar]
                            : chosen.filter(
                                (item) => JSON.stringify(item) !== key,
                              ),
                        )
                      }
                    />
                    <span className="truncate">{String(value)}</span>
                  </label>
                );
              })}
              {values.data.truncated ? (
                <p className="text-xs text-muted-foreground">
                  값이 많아 앞의 {values.data.values.length}개만 보입니다.
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The filters a viewer chooses values in. Nothing is asked of the server
 * until "적용" is pressed, so typing a date does not redraw every chart.
 */
export function FilterBar({
  dashboardId,
  filters,
  drafts,
  hasApplied,
  onChange,
  onApply,
  onClear,
}: {
  dashboardId: string;
  filters: readonly DashboardFilter[];
  drafts: Readonly<Record<string, SelectionDraft>>;
  /** True when the charts are drawn with chosen filters. */
  hasApplied: boolean;
  onChange: (filterId: string, draft: SelectionDraft) => void;
  onApply: () => void;
  onClear: () => void;
}) {
  const baseId = useId();
  const anyChosen = filters.some(
    (filter) => !isEmptySelection(drafts[filter.id] ?? EMPTY_SELECTION),
  );

  return (
    <section
      aria-label="공통 필터"
      className="flex flex-wrap items-end gap-x-5 gap-y-3 rounded-2xl border border-border/60 bg-card px-4 py-3"
    >
      <Filter
        aria-hidden="true"
        className="mb-2.5 size-4 text-muted-foreground"
      />
      {filters.map((filter) => {
        const draft = drafts[filter.id] ?? EMPTY_SELECTION;
        const id = `${baseId}-${filter.id}`;
        const name = filterName(filter);
        const update = (changes: Partial<SelectionDraft>) =>
          onChange(filter.id, { ...draft, ...changes });
        if (filter.kind === "values") {
          return (
            <div key={filter.id} className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{name}</span>
              <ValuesPicker
                dashboardId={dashboardId}
                filter={filter}
                chosen={draft.values}
                onChange={(values) => update({ values })}
              />
            </div>
          );
        }
        const type = filter.kind === "date_range" ? "date" : "text";
        return (
          <fieldset key={filter.id} className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">{name}</legend>
            <div className="flex items-center gap-1.5">
              <Input
                id={`${id}-min`}
                type={type}
                inputMode={type === "text" ? "decimal" : undefined}
                aria-label={`${name} 시작`}
                placeholder={type === "text" ? "최솟값" : undefined}
                className="w-36"
                value={draft.min}
                onChange={(event) => update({ min: event.target.value })}
              />
              <span aria-hidden="true" className="text-muted-foreground">
                ~
              </span>
              <Input
                id={`${id}-max`}
                type={type}
                inputMode={type === "text" ? "decimal" : undefined}
                aria-label={`${name} 끝`}
                placeholder={type === "text" ? "최댓값" : undefined}
                className="w-36"
                value={draft.max}
                onChange={(event) => update({ max: event.target.value })}
              />
            </div>
          </fieldset>
        );
      })}
      <div className="flex items-center gap-2">
        <Button onClick={onApply}>적용</Button>
        <Button
          variant="outline"
          disabled={!anyChosen && !hasApplied}
          onClick={onClear}
        >
          초기화
        </Button>
      </div>
    </section>
  );
}

/** One filter's settings: which column, how it is chosen, and its name. */
function FilterRow({
  filter,
  index,
  columns,
  onChange,
  onRemove,
}: {
  filter: DashboardFilter;
  index: number;
  columns: readonly FilterColumn[];
  onChange: (filter: DashboardFilter) => void;
  onRemove: () => void;
}) {
  const columnId = useId();
  const kindId = useId();
  const labelId = useId();
  const column = columns.find((item) => item.name === filter.column);
  const kinds: DashboardFilterKind[] = column
    ? [...new Set(column.types.flatMap(kindsForType))]
    : [filter.kind];
  const fits =
    column?.types.some((type) => kindFits(filter.kind, type)) ?? false;

  return (
    <li className="flex flex-wrap items-end gap-3 rounded-lg border border-border p-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={columnId}>열</Label>
        <select
          id={columnId}
          value={filter.column}
          className={cn(NATIVE_SELECT_CLASS, "w-56")}
          onChange={(event) => {
            const next = columns.find(
              (item) => item.name === event.target.value,
            );
            const kind = next
              ? (next.types.flatMap(kindsForType)[0] ?? filter.kind)
              : filter.kind;
            onChange({ ...filter, column: event.target.value, kind });
          }}
        >
          {column === undefined ? (
            <option value={filter.column}>{filter.column} (차트에 없음)</option>
          ) : null}
          {columns
            .filter((item) =>
              item.types.some((type) => kindsForType(type).length > 0),
            )
            .map((item) => (
              <option key={item.name} value={item.name}>
                {item.name} ·{" "}
                {item.types.map((type) => COLUMN_TYPE_LABELS[type]).join("/")} ·
                차트 {item.charts}개
              </option>
            ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={kindId}>고르는 방식</Label>
        <select
          id={kindId}
          value={filter.kind}
          className={cn(NATIVE_SELECT_CLASS, "w-36")}
          onChange={(event) =>
            onChange({
              ...filter,
              kind: event.target.value as DashboardFilterKind,
            })
          }
        >
          {kinds.map((kind) => (
            <option key={kind} value={kind}>
              {FILTER_KIND_LABELS[kind]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={labelId}>표시 이름 (선택)</Label>
        <Input
          id={labelId}
          value={filter.label}
          maxLength={100}
          placeholder={filter.column}
          className="w-40"
          onChange={(event) =>
            onChange({ ...filter, label: event.target.value })
          }
        />
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`필터 ${index + 1} 삭제`}
        onClick={onRemove}
      >
        <X aria-hidden="true" />
      </Button>
      {column !== undefined && !fits ? (
        <p className="basis-full text-xs text-destructive">
          이 열의 자료형에는 {FILTER_KIND_LABELS[filter.kind]} 필터를 쓸 수
          없습니다.
        </p>
      ) : column !== undefined && column.types.length > 1 ? (
        <p className="basis-full text-xs text-muted-foreground">
          차트마다 자료형이 달라, 맞는 차트에만 적용됩니다.
        </p>
      ) : null}
    </li>
  );
}

/** The editor's list of shared filters. */
export function FilterSettings({
  filters,
  columns,
  onChange,
}: {
  filters: readonly DashboardFilter[];
  columns: readonly FilterColumn[];
  onChange: (filters: DashboardFilter[]) => void;
}) {
  const usable = columns.filter((item) =>
    item.types.some((type) => kindsForType(type).length > 0),
  );
  const full = filters.length >= MAX_FILTERS;

  function add() {
    const unused = usable.find(
      (item) => !filters.some((filter) => filter.column === item.name),
    );
    const column = unused ?? usable[0];
    if (column === undefined) {
      return;
    }
    onChange([
      ...filters,
      {
        id: newFilterId(filters),
        column: column.name,
        kind: column.types.flatMap(kindsForType)[0] ?? "values",
        label: "",
      },
    ]);
  }

  return (
    <section aria-label="공통 필터 설정" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-medium">공통 필터</h2>
        <p className="text-xs text-muted-foreground">
          보는 사람이 값을 고르면, 같은 이름의 열이 있는 모든 차트에 함께
          적용됩니다.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={full || usable.length === 0}
          onClick={add}
        >
          <Plus aria-hidden="true" />
          필터 추가
        </Button>
      </div>
      {filters.length > 0 ? (
        <ol className="flex flex-col gap-2">
          {filters.map((filter, index) => (
            <FilterRow
              key={filter.id}
              filter={filter}
              index={index}
              columns={columns}
              onChange={(next) =>
                onChange(
                  filters.map((item) => (item.id === filter.id ? next : item)),
                )
              }
              onRemove={() =>
                onChange(filters.filter((item) => item.id !== filter.id))
              }
            />
          ))}
        </ol>
      ) : null}
      {usable.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          차트를 먼저 배치하면 그 차트들의 열로 필터를 만들 수 있습니다.
        </p>
      ) : full ? (
        <p className="text-xs text-muted-foreground">
          필터는 {MAX_FILTERS}개까지 둘 수 있습니다.
        </p>
      ) : null}
    </section>
  );
}
