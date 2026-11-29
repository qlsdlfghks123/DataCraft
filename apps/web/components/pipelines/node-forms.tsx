"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getDataset, listDatasets } from "@/lib/api/datasets";
import { useApiQuery } from "@/lib/api/use-api-query";
import { COLUMN_TYPE_LABELS } from "@/lib/format";
import {
  AGGREGATE_LABELS,
  CAST_TARGETS,
  COMPUTE_LABELS,
  DATE_FORMATS,
  DEFAULT_RIGHT_SUFFIX,
  JOIN_TYPE_LABELS,
  ON_CONVERSION_ERROR_LABELS,
  OPERATOR_LABELS,
  TEXT_CASE_LABELS,
  ORDERED_WINDOW_FUNCTIONS,
  UNION_COLUMN_LABELS,
  WINDOW_LABELS,
  pivotColumnName,
  windowColumnName,
} from "@/lib/pipeline/model";
import {
  formatLiteral,
  literalHint,
  parseLiteral,
  parseLiteralList,
} from "@/lib/pipeline/values";
import type {
  Aggregation,
  CastTarget,
  ColumnType,
  ComputeOperation,
  DateFormat,
  FilterOperator,
  GraphNode,
  JoinKey,
  JoinType,
  NullPlacement,
  OnConversionError,
  PivotValue,
  Rename,
  Scalar,
  SchemaColumn,
  SortKey,
  TextCase,
  SourceVersion,
  WindowCalculation,
  WindowFunction,
} from "@/lib/types/api";
import { NATIVE_SELECT_CLASS } from "@/lib/ui/native-select";

export const SELECT_CLASS = `${NATIVE_SELECT_CLASS} w-full`;

type FormProps<T extends GraphNode> = {
  node: T;
  /** Columns arriving at the node, or null while its input is not typed yet. */
  columns: SchemaColumn[] | null;
  onChange: (params: T["params"]) => void;
};

function NeedsInput() {
  return (
    <p className="text-sm text-muted-foreground">
      입력을 연결하고 앞 단계의 문제를 해결하면 열을 선택할 수 있습니다.
    </p>
  );
}

export function ColumnSelect({
  id,
  value,
  columns,
  onChange,
  allowEmpty = "열 선택",
}: {
  id: string;
  value: string;
  columns: SchemaColumn[];
  onChange: (name: string) => void;
  allowEmpty?: string;
}) {
  const known = columns.some((column) => column.name === value);
  return (
    <select
      id={id}
      value={value}
      className={SELECT_CLASS}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{allowEmpty}</option>
      {!known && value ? <option value={value}>{value} (입력에 없음)</option> : null}
      {columns.map((column) => (
        <option key={column.name} value={column.name}>
          {column.name} · {COLUMN_TYPE_LABELS[column.type]}
        </option>
      ))}
    </select>
  );
}

export function ColumnChecklist({
  legend,
  selected,
  columns,
  onChange,
}: {
  legend: string;
  selected: string[];
  columns: SchemaColumn[];
  onChange: (names: string[]) => void;
}) {
  const chosen = new Set(selected);
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-sm font-medium">{legend}</legend>
      <div className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-lg border border-border p-2">
        {columns.map((column) => (
          <label key={column.name} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={chosen.has(column.name)}
              onChange={(event) => {
                const next = new Set(chosen);
                if (event.target.checked) {
                  next.add(column.name);
                } else {
                  next.delete(column.name);
                }
                // Keep the order of the input columns.
                onChange(
                  columns.map((item) => item.name).filter((name) => next.has(name)),
                );
              }}
            />
            <span className="truncate">{column.name}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {COLUMN_TYPE_LABELS[column.type]}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A value field for one column type. Emits a typed literal, or null while invalid. */
export function LiteralInput({
  id,
  type,
  value,
  list = false,
  onChange,
}: {
  id: string;
  type: ColumnType;
  value: Scalar | Scalar[] | null | undefined;
  list?: boolean;
  onChange: (value: Scalar | Scalar[] | null) => void;
}) {
  const [text, setText] = useState(() =>
    type === "datetime" && typeof value === "string"
      ? value.replace(" ", "T")
      : formatLiteral(value),
  );
  const [error, setError] = useState<string | null>(null);

  function update(next: string) {
    setText(next);
    if (list) {
      const parsed = parseLiteralList(next, type);
      setError(parsed.ok ? null : parsed.message);
      onChange(parsed.ok ? parsed.values : null);
      return;
    }
    const parsed = parseLiteral(next, type);
    setError(parsed.ok ? null : parsed.message);
    onChange(parsed.ok ? parsed.value : null);
  }

  if (type === "boolean" && !list) {
    return (
      <select
        id={id}
        value={text}
        className={SELECT_CLASS}
        onChange={(event) => update(event.target.value)}
      >
        <option value="">값 선택</option>
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  }
  const inputType = list
    ? "text"
    : ({ date: "date", datetime: "datetime-local", time: "time" } as Record<string, string>)[
        type
      ] ?? "text";
  return (
    <>
      <Input
        id={id}
        type={inputType}
        value={text}
        aria-invalid={error !== null}
        aria-describedby={`${id}-hint`}
        placeholder={list ? "쉼표로 구분해 입력" : undefined}
        onChange={(event) => update(event.target.value)}
      />
      <p
        id={`${id}-hint`}
        className={error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
      >
        {error ?? (list ? "예: 1, 2, 3" : literalHint(type))}
      </p>
    </>
  );
}

// --- source -----------------------------------------------------------------

export function SourceForm({
  node,
  sourceVersion = null,
  onChange,
}: FormProps<Extract<GraphNode, { type: "source" }>> & {
  /** The version this source reads and the latest one, when known (T40). */
  sourceVersion?: SourceVersion | null;
}) {
  const datasetSelectId = useId();
  const versionSelectId = useId();
  const versionId = node.params.dataset_version_id ?? "";
  const datasets = useApiQuery("pipeline-source-datasets", (signal) =>
    listDatasets({ limit: 1000 }, signal),
  );
  const items = datasets.data?.items ?? [];
  // The dataset of the chosen version: found by its latest version, or, for
  // an older version, from what the server reported about this source.
  const owner =
    items.find((item) => item.latest_version?.id === versionId) ??
    (sourceVersion?.version_id === versionId
      ? items.find((item) => item.id === sourceVersion.dataset_id)
      : undefined);
  const [pickedDatasetId, setPickedDatasetId] = useState<string | null>(null);
  const datasetId = pickedDatasetId ?? owner?.id ?? "";
  const detail = useApiQuery(`pipeline-source-dataset:${datasetId}`, (signal) =>
    datasetId ? getDataset(datasetId, signal) : Promise.resolve(null),
  );
  const versions = detail.data?.id === datasetId ? detail.data.versions : [];

  if (datasets.error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {datasets.error.message}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={datasetSelectId}>데이터셋</Label>
        <select
          id={datasetSelectId}
          value={datasetId}
          className={SELECT_CLASS}
          disabled={datasets.data === null}
          onChange={(event) => {
            const next = items.find((item) => item.id === event.target.value);
            setPickedDatasetId(event.target.value);
            onChange({ dataset_version_id: next?.latest_version?.id ?? null });
          }}
        >
          <option value="">데이터셋 선택</option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        {datasets.data !== null && items.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            먼저 데이터셋 화면에서 파일을 불러와 주세요.
          </p>
        ) : null}
      </div>
      {datasetId ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={versionSelectId}>버전</Label>
          <select
            id={versionSelectId}
            value={versionId}
            className={SELECT_CLASS}
            disabled={versions.length === 0}
            onChange={(event) =>
              onChange({ dataset_version_id: event.target.value || null })
            }
          >
            {versions.length === 0 ? <option value={versionId}>불러오는 중…</option> : null}
            {versions.map((version) => (
              <option key={version.id} value={version.id}>
                버전 {version.version_number} · {version.row_count.toLocaleString("ko-KR")}행
              </option>
            ))}
          </select>
          {sourceVersion?.state === "outdated" &&
          sourceVersion.version_id === versionId &&
          sourceVersion.latest_version_id !== null ? (
            <p className="flex flex-wrap items-center gap-2 text-xs text-warning">
              <span>더 새로운 버전(버전 {sourceVersion.latest_version_number})이 있습니다.</span>
              <Button
                variant="outline"
                size="xs"
                onClick={() =>
                  onChange({ dataset_version_id: sourceVersion.latest_version_id })
                }
              >
                최신 버전 사용
              </Button>
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            선택한 버전은 바뀌지 않으므로 다시 실행해도 같은 데이터를 읽습니다.
          </p>
        </div>
      ) : versionId ? (
        <p className="text-xs text-muted-foreground">
          이전에 선택한 버전을 사용 중입니다. 바꾸려면 데이터셋을 다시 선택하세요.
        </p>
      ) : null}
    </div>
  );
}

// --- select -----------------------------------------------------------------

export function SelectForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "select" }>>) {
  if (columns === null) {
    return <NeedsInput />;
  }
  return (
    <ColumnChecklist
      legend="남길 열"
      selected={node.params.columns ?? []}
      columns={columns}
      onChange={(names) => onChange({ columns: names })}
    />
  );
}

// --- filter -----------------------------------------------------------------

export function FilterForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "filter" }>>) {
  const columnId = useId();
  const operatorId = useId();
  const valueId = useId();
  if (columns === null) {
    return <NeedsInput />;
  }
  const { column, value } = node.params;
  const operator: FilterOperator = node.params.operator ?? "eq";
  const columnType = columns.find((item) => item.name === column)?.type;
  const needsValue = operator !== "is_null" && operator !== "not_null";

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={columnId}>열</Label>
        <ColumnSelect
          id={columnId}
          value={column}
          columns={columns}
          onChange={(name) => onChange({ column: name, operator, value: null })}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={operatorId}>조건</Label>
        <select
          id={operatorId}
          value={operator}
          className={SELECT_CLASS}
          onChange={(event) =>
            onChange({
              column,
              operator: event.target.value as FilterOperator,
              value: null,
            })
          }
        >
          {Object.entries(OPERATOR_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {needsValue && columnType ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={valueId}>비교 값</Label>
          <LiteralInput
            // Remount when the kind of value changes so stale text is dropped.
            key={`${node.id}:${column}:${operator}`}
            id={valueId}
            type={columnType}
            list={operator === "in"}
            value={value}
            onChange={(next) => onChange({ column, operator, value: next })}
          />
        </div>
      ) : null}
    </div>
  );
}

// --- fill_null --------------------------------------------------------------

export function FillNullForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "fill_null" }>>) {
  const columnId = useId();
  const valueId = useId();
  if (columns === null) {
    return <NeedsInput />;
  }
  const { column, value } = node.params;
  const columnType = columns.find((item) => item.name === column)?.type;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={columnId}>열</Label>
        <ColumnSelect
          id={columnId}
          value={column}
          columns={columns}
          onChange={(name) => onChange({ column: name, value: null })}
        />
      </div>
      {columnType ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={valueId}>빈 값 대신 넣을 값</Label>
          <LiteralInput
            key={`${node.id}:${column}`}
            id={valueId}
            type={columnType}
            value={value}
            onChange={(next) =>
              onChange({ column, value: Array.isArray(next) ? null : next })
            }
          />
        </div>
      ) : null}
    </div>
  );
}

// --- drop_duplicates --------------------------------------------------------

export function DropDuplicatesForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "drop_duplicates" }>>) {
  const allColumns = node.params.subset === null || node.params.subset === undefined;
  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={allColumns}
          onChange={(event) => onChange({ subset: event.target.checked ? null : [] })}
        />
        모든 열이 같은 행을 중복으로 봅니다
      </label>
      {allColumns ? null : columns === null ? (
        <NeedsInput />
      ) : (
        <ColumnChecklist
          legend="중복을 판단할 열"
          selected={node.params.subset ?? []}
          columns={columns}
          onChange={(names) => onChange({ subset: names })}
        />
      )}
      <p className="text-xs text-muted-foreground">
        중복된 행 중 처음 나온 행을 남기고 원래 순서를 유지합니다.
      </p>
    </div>
  );
}

// --- group_by ---------------------------------------------------------------

function AggregationRow({
  index,
  aggregation,
  columns,
  onChange,
  onRemove,
}: {
  index: number;
  aggregation: Aggregation;
  columns: SchemaColumn[];
  onChange: (next: Aggregation) => void;
  onRemove: () => void;
}) {
  const functionId = useId();
  const columnId = useId();
  const aliasId = useId();
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-2">
      <legend className="px-1 text-xs text-muted-foreground">집계 {index + 1}</legend>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={functionId}>계산</Label>
          <select
            id={functionId}
            value={aggregation.function}
            className={SELECT_CLASS}
            onChange={(event) =>
              onChange({
                ...aggregation,
                function: event.target.value as Aggregation["function"],
              })
            }
          >
            {Object.entries(AGGREGATE_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={columnId}>열</Label>
          <ColumnSelect
            id={columnId}
            value={aggregation.column ?? ""}
            columns={columns}
            allowEmpty={aggregation.function === "count" ? "행 수 세기" : "열 선택"}
            onChange={(name) => onChange({ ...aggregation, column: name || null })}
          />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={aliasId}>결과 열 이름 (선택)</Label>
        <Input
          id={aliasId}
          value={aggregation.alias ?? ""}
          maxLength={128}
          placeholder="비워 두면 자동으로 정합니다"
          onChange={(event) => onChange({ ...aggregation, alias: event.target.value || null })}
        />
      </div>
      <Button type="button" variant="ghost" size="sm" className="self-end" onClick={onRemove}>
        이 집계 삭제
      </Button>
    </fieldset>
  );
}

export function GroupByForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "group_by" }>>) {
  if (columns === null) {
    return <NeedsInput />;
  }
  const keys = node.params.keys ?? [];
  const aggregations = node.params.aggregations ?? [];
  return (
    <div className="flex flex-col gap-3">
      <ColumnChecklist
        legend="묶을 기준 열"
        selected={keys}
        columns={columns}
        onChange={(names) => onChange({ keys: names, aggregations })}
      />
      {aggregations.map((aggregation, index) => (
        <AggregationRow
          key={index}
          index={index}
          aggregation={aggregation}
          columns={columns}
          onChange={(next) =>
            onChange({
              keys,
              aggregations: aggregations.map((item, position) =>
                position === index ? next : item,
              ),
            })
          }
          onRemove={() =>
            onChange({
              keys,
              aggregations: aggregations.filter((_, position) => position !== index),
            })
          }
        />
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          onChange({ keys, aggregations: [...aggregations, { function: "count" }] })
        }
      >
        집계 추가
      </Button>
    </div>
  );
}

// --- rename -----------------------------------------------------------------

export function RenameForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "rename" }>>) {
  if (columns === null) {
    return <NeedsInput />;
  }
  const renames = node.params.renames ?? [];
  const update = (next: Rename[]) => onChange({ renames: next });
  return (
    <div className="flex flex-col gap-3">
      {renames.map((item, index) => (
        <RenameRow
          key={index}
          index={index}
          item={item}
          columns={columns}
          onChange={(next) =>
            update(renames.map((current, position) => (position === index ? next : current)))
          }
          onRemove={() => update(renames.filter((_, position) => position !== index))}
        />
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => update([...renames, { column: "", new_name: "" }])}
      >
        바꿀 열 추가
      </Button>
      <p className="text-xs text-muted-foreground">
        새 이름에는 글자, 숫자, 밑줄만 쓸 수 있고 숫자로 시작할 수 없습니다. 값과
        자료형은 바뀌지 않습니다.
      </p>
    </div>
  );
}

function RenameRow({
  index,
  item,
  columns,
  onChange,
  onRemove,
}: {
  index: number;
  item: Rename;
  columns: SchemaColumn[];
  onChange: (next: Rename) => void;
  onRemove: () => void;
}) {
  const columnId = useId();
  const nameId = useId();
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-2">
      <legend className="px-1 text-xs text-muted-foreground">이름 변경 {index + 1}</legend>
      <div className="flex flex-col gap-1">
        <Label htmlFor={columnId}>지금 이름</Label>
        <ColumnSelect
          id={columnId}
          value={item.column ?? ""}
          columns={columns}
          onChange={(name) => onChange({ ...item, column: name })}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={nameId}>새 이름</Label>
        <Input
          id={nameId}
          value={item.new_name ?? ""}
          maxLength={128}
          onChange={(event) => onChange({ ...item, new_name: event.target.value })}
        />
      </div>
      <Button type="button" variant="ghost" size="sm" className="self-end" onClick={onRemove}>
        이 변경 삭제
      </Button>
    </fieldset>
  );
}

// --- sort -------------------------------------------------------------------

export function SortForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "sort" }>>) {
  const nullsId = useId();
  if (columns === null) {
    return <NeedsInput />;
  }
  const keys = node.params.keys ?? [];
  const nulls: NullPlacement = node.params.nulls ?? "last";
  const update = (next: SortKey[]) => onChange({ keys: next, nulls });
  return (
    <div className="flex flex-col gap-3">
      {keys.map((key, index) => (
        <SortKeyRow
          key={index}
          index={index}
          sortKey={key}
          columns={columns}
          onChange={(next) =>
            update(keys.map((current, position) => (position === index ? next : current)))
          }
          onRemove={() => update(keys.filter((_, position) => position !== index))}
        />
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => update([...keys, { column: "", descending: false }])}
      >
        정렬 기준 추가
      </Button>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={nullsId}>빈 값의 위치</Label>
        <select
          id={nullsId}
          value={nulls}
          className={SELECT_CLASS}
          onChange={(event) =>
            onChange({ keys, nulls: event.target.value as NullPlacement })
          }
        >
          <option value="last">맨 뒤에</option>
          <option value="first">맨 앞에</option>
        </select>
      </div>
      <p className="text-xs text-muted-foreground">
        위에 있는 기준이 먼저 적용됩니다. 기준 값이 모두 같은 행은 원래 순서를
        유지합니다.
      </p>
    </div>
  );
}

function SortKeyRow({
  index,
  sortKey,
  columns,
  onChange,
  onRemove,
}: {
  index: number;
  sortKey: SortKey;
  columns: SchemaColumn[];
  onChange: (next: SortKey) => void;
  onRemove: () => void;
}) {
  const columnId = useId();
  const directionId = useId();
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-2">
      <legend className="px-1 text-xs text-muted-foreground">정렬 기준 {index + 1}</legend>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={columnId}>기준 열</Label>
          <ColumnSelect
            id={columnId}
            value={sortKey.column ?? ""}
            columns={columns}
            onChange={(name) => onChange({ ...sortKey, column: name })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={directionId}>방향</Label>
          <select
            id={directionId}
            value={sortKey.descending ? "desc" : "asc"}
            className={SELECT_CLASS}
            onChange={(event) =>
              onChange({ ...sortKey, descending: event.target.value === "desc" })
            }
          >
            <option value="asc">오름차순 (작은 값부터)</option>
            <option value="desc">내림차순 (큰 값부터)</option>
          </select>
        </div>
      </div>
      <Button type="button" variant="ghost" size="sm" className="self-end" onClick={onRemove}>
        이 기준 삭제
      </Button>
    </fieldset>
  );
}

// --- drop_null --------------------------------------------------------------

export function DropNullForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "drop_null" }>>) {
  const allColumns = node.params.subset === null || node.params.subset === undefined;
  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={allColumns}
          onChange={(event) => onChange({ subset: event.target.checked ? null : [] })}
        />
        어느 열이든 빈 값이 있으면 그 행을 지웁니다
      </label>
      {allColumns ? null : columns === null ? (
        <NeedsInput />
      ) : (
        <ColumnChecklist
          legend="빈 값을 확인할 열"
          selected={node.params.subset ?? []}
          columns={columns}
          onChange={(names) => onChange({ subset: names })}
        />
      )}
      <p className="text-xs text-muted-foreground">
        확인하는 열 중 하나라도 비어 있는 행을 지우고, 남은 행은 원래 순서를
        유지합니다.
      </p>
    </div>
  );
}

// --- join -------------------------------------------------------------------

type JoinNode = Extract<GraphNode, { type: "join" }>;

export function JoinForm({
  node,
  leftColumns,
  rightColumns,
  onChange,
}: {
  node: JoinNode;
  /** Columns of each input, or null while that input is not typed yet. */
  leftColumns: SchemaColumn[] | null;
  rightColumns: SchemaColumn[] | null;
  onChange: (params: JoinNode["params"]) => void;
}) {
  const howId = useId();
  const suffixId = useId();
  const how: JoinType = node.params.how ?? "inner";
  const keys = node.params.keys ?? [];
  const suffix = node.params.right_suffix ?? DEFAULT_RIGHT_SUFFIX;
  const update = (changes: Partial<JoinNode["params"]>) =>
    onChange({ how, keys, right_suffix: suffix, ...changes });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={howId}>남길 행</Label>
        <select
          id={howId}
          value={how}
          className={SELECT_CLASS}
          onChange={(event) => update({ how: event.target.value as JoinType })}
        >
          {Object.entries(JOIN_TYPE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {leftColumns === null || rightColumns === null ? (
        <p className="text-sm text-muted-foreground">
          왼쪽과 오른쪽 입력을 모두 연결하고 앞 단계의 문제를 해결하면 키 열을 선택할
          수 있습니다.
        </p>
      ) : (
        <>
          {keys.map((key, index) => (
            <JoinKeyRow
              key={index}
              index={index}
              joinKey={key}
              leftColumns={leftColumns}
              rightColumns={rightColumns}
              onChange={(next) =>
                update({
                  keys: keys.map((current, position) =>
                    position === index ? next : current,
                  ),
                })
              }
              onRemove={() =>
                update({ keys: keys.filter((_, position) => position !== index) })
              }
            />
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => update({ keys: [...keys, { left: "", right: "" }] })}
          >
            키 추가
          </Button>
        </>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={suffixId}>이름이 겹치는 오른쪽 열에 붙일 말</Label>
        <Input
          id={suffixId}
          value={suffix}
          maxLength={32}
          onChange={(event) => update({ right_suffix: event.target.value })}
        />
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        키 열의 값이 같은 행끼리 붙입니다. 두 키의 자료형이 같아야 하고, 빈 값인
        키는 어떤 행과도 맞지 않습니다. 결과에는 왼쪽 열 전부와 키가 아닌 오른쪽
        열이 들어갑니다. 같은 키 값이 양쪽에 여러 번 있으면 행이 늘어납니다.
      </p>
    </div>
  );
}

function JoinKeyRow({
  index,
  joinKey,
  leftColumns,
  rightColumns,
  onChange,
  onRemove,
}: {
  index: number;
  joinKey: JoinKey;
  leftColumns: SchemaColumn[];
  rightColumns: SchemaColumn[];
  onChange: (next: JoinKey) => void;
  onRemove: () => void;
}) {
  const leftId = useId();
  const rightId = useId();
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-2">
      <legend className="px-1 text-xs text-muted-foreground">키 {index + 1}</legend>
      <div className="flex flex-col gap-1">
        <Label htmlFor={leftId}>왼쪽 열</Label>
        <ColumnSelect
          id={leftId}
          value={joinKey.left ?? ""}
          columns={leftColumns}
          onChange={(name) => {
            // The usual case: the key has the same name on both sides.
            const sameName =
              !joinKey.right && rightColumns.some((column) => column.name === name);
            onChange({ left: name, right: sameName ? name : (joinKey.right ?? "") });
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={rightId}>오른쪽 열</Label>
        <ColumnSelect
          id={rightId}
          value={joinKey.right ?? ""}
          columns={rightColumns}
          onChange={(name) => onChange({ left: joinKey.left ?? "", right: name })}
        />
      </div>
      <Button type="button" variant="ghost" size="sm" className="self-end" onClick={onRemove}>
        이 키 삭제
      </Button>
    </fieldset>
  );
}

// --- conversion nodes (T32) -------------------------------------------------

function OnErrorSelect({
  value,
  onChange,
}: {
  value: OnConversionError;
  onChange: (value: OnConversionError) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>바꿀 수 없는 값</Label>
      <select
        id={id}
        value={value}
        className={SELECT_CLASS}
        onChange={(event) => onChange(event.target.value as OnConversionError)}
      >
        {Object.entries(ON_CONVERSION_ERROR_LABELS).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
      <p className="text-xs text-muted-foreground">
        ‘실행을 멈춤’을 고르면 실행할 때 모든 값을 확인하고, 바꿀 수 없는 값의 개수와 예를
        알려 줍니다.
      </p>
    </div>
  );
}

/** What a cast from `from` to `to` does with values, in one line. */
function castHint(from: ColumnType, to: CastTarget | null): string {
  if (to === null) {
    return "";
  }
  if (from === "string") {
    return "앞뒤 공백을 지운 뒤 불러오기와 같은 규칙으로 읽습니다. 날짜는 2026-01-31, 날짜·시간은 2026-01-31 09:30 형식이어야 합니다(다른 형식은 ‘날짜 해석’ 노드).";
  }
  if (to === "integer") {
    return "소수 부분이 있는 값은 잘라 내지 않고 바꿀 수 없는 값으로 봅니다.";
  }
  if (to === "float") {
    return "실수는 유효숫자 약 15자리까지 정확합니다. 더 긴 숫자는 끝자리가 달라질 수 있습니다.";
  }
  if (to === "decimal") {
    return "정한 자릿수보다 긴 소수는 반올림합니다(0.5는 가까운 짝수 쪽으로).";
  }
  return "";
}

export function CastForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "cast" }>>) {
  const columnId = useId();
  const targetId = useId();
  const scaleId = useId();
  if (columns === null) {
    return <NeedsInput />;
  }
  const params = {
    column: node.params.column ?? "",
    to: node.params.to ?? null,
    scale: node.params.scale ?? 2,
    on_error: node.params.on_error ?? "null",
  };
  const columnType = columns.find((item) => item.name === params.column)?.type;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={columnId}>열</Label>
        <ColumnSelect
          id={columnId}
          value={params.column}
          columns={columns}
          onChange={(name) => onChange({ ...params, column: name, to: null })}
        />
      </div>
      {columnType ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={targetId}>바꿀 자료형</Label>
          <select
            id={targetId}
            value={params.to ?? ""}
            className={SELECT_CLASS}
            onChange={(event) =>
              onChange({ ...params, to: (event.target.value || null) as CastTarget | null })
            }
          >
            <option value="">자료형 선택</option>
            {CAST_TARGETS[columnType].map((target) => (
              <option key={target} value={target}>
                {COLUMN_TYPE_LABELS[target]}
              </option>
            ))}
          </select>
          {params.to ? (
            <p className="text-xs text-muted-foreground">{castHint(columnType, params.to)}</p>
          ) : null}
        </div>
      ) : null}
      {params.to === "decimal" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={scaleId}>소수점 아래 자릿수</Label>
          <Input
            id={scaleId}
            type="number"
            min={0}
            max={18}
            value={params.scale}
            onChange={(event) => {
              const scale = Number(event.target.value);
              if (Number.isInteger(scale) && scale >= 0 && scale <= 18) {
                onChange({ ...params, scale });
              }
            }}
          />
        </div>
      ) : null}
      <OnErrorSelect
        value={params.on_error}
        onChange={(on_error) => onChange({ ...params, on_error })}
      />
    </div>
  );
}

export function CleanTextForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "clean_text" }>>) {
  const charsId = useId();
  const caseId = useId();
  if (columns === null) {
    return <NeedsInput />;
  }
  const params = {
    columns: node.params.columns ?? [],
    remove_characters: node.params.remove_characters ?? "",
    trim: node.params.trim ?? true,
    collapse_spaces: node.params.collapse_spaces ?? false,
    case: node.params.case ?? "keep",
    blank_to_null: node.params.blank_to_null ?? false,
  };
  const textColumns = columns.filter((column) => column.type === "string");
  const toggle = (key: "trim" | "collapse_spaces" | "blank_to_null", label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={params[key]}
        onChange={(event) => onChange({ ...params, [key]: event.target.checked })}
      />
      {label}
    </label>
  );
  return (
    <div className="flex flex-col gap-3">
      {textColumns.length > 0 ? (
        <ColumnChecklist
          legend="정리할 문자열 열"
          selected={params.columns}
          columns={textColumns}
          onChange={(names) => onChange({ ...params, columns: names })}
        />
      ) : (
        <p className="text-sm text-muted-foreground">입력에 문자열 열이 없습니다.</p>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={charsId}>지울 글자</Label>
        <Input
          id={charsId}
          value={params.remove_characters}
          maxLength={50}
          placeholder="예: ,원$%"
          onChange={(event) => onChange({ ...params, remove_characters: event.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          적은 글자 하나하나를 모든 값에서 지웁니다. 패턴이 아니라 글자 그대로입니다.
        </p>
      </div>
      {toggle("trim", "앞뒤 공백 지우기")}
      {toggle("collapse_spaces", "연속된 공백을 한 칸으로")}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={caseId}>영문 대소문자</Label>
        <select
          id={caseId}
          value={params.case}
          className={SELECT_CLASS}
          onChange={(event) => onChange({ ...params, case: event.target.value as TextCase })}
        >
          {Object.entries(TEXT_CASE_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {toggle("blank_to_null", "정리한 뒤 빈 글자는 빈 값으로")}
      <p className="text-xs text-muted-foreground">
        순서: 글자 지우기 → 앞뒤 공백 → 연속 공백 → 대소문자 → 빈 값.
      </p>
    </div>
  );
}

export function ParseDateForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "parse_date" }>>) {
  const columnId = useId();
  const formatId = useId();
  const targetId = useId();
  if (columns === null) {
    return <NeedsInput />;
  }
  const params = {
    column: node.params.column ?? "",
    format: node.params.format ?? null,
    new_column: node.params.new_column ?? "",
    on_error: node.params.on_error ?? "null",
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={columnId}>문자열 열</Label>
        <ColumnSelect
          id={columnId}
          value={params.column}
          columns={columns.filter((column) => column.type === "string")}
          onChange={(name) => onChange({ ...params, column: name })}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={formatId}>날짜 형식</Label>
        <select
          id={formatId}
          value={params.format ?? ""}
          className={SELECT_CLASS}
          onChange={(event) =>
            onChange({ ...params, format: (event.target.value || null) as DateFormat | null })
          }
        >
          <option value="">형식 선택</option>
          {DATE_FORMATS.map((item) => (
            <option key={item.format} value={item.format}>
              {item.format} · 예: {item.example}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">
          월·일·시는 한 자리여도 됩니다. 없는 날짜(2월 30일 등)와 다른 형식의 값은 바꿀 수
          없는 값입니다.
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={targetId}>결과를 넣을 새 열 (선택)</Label>
        <Input
          id={targetId}
          value={params.new_column}
          maxLength={128}
          placeholder="비워 두면 원래 열을 바꿉니다"
          onChange={(event) => onChange({ ...params, new_column: event.target.value })}
        />
      </div>
      <OnErrorSelect
        value={params.on_error}
        onChange={(on_error) => onChange({ ...params, on_error })}
      />
    </div>
  );
}

const NUMERIC_TYPES: readonly ColumnType[] = ["integer", "float", "decimal"];

export function ComputeForm({
  node,
  columns,
  onChange,
}: FormProps<Extract<GraphNode, { type: "compute" }>>) {
  const operationId = useId();
  const leftId = useId();
  const rightKindId = useId();
  const rightColumnId = useId();
  const rightValueId = useId();
  const separatorId = useId();
  const targetId = useId();
  const [useValue, setUseValue] = useState(
    () => !node.params.right_column && node.params.right_value !== null && node.params.right_value !== undefined,
  );
  if (columns === null) {
    return <NeedsInput />;
  }
  const params = {
    new_column: node.params.new_column ?? "",
    operation: node.params.operation ?? "add",
    left: node.params.left ?? "",
    right_column: node.params.right_column ?? "",
    right_value: node.params.right_value ?? null,
    separator: node.params.separator ?? "",
  };
  const concat = params.operation === "concat";
  const operands = concat
    ? columns
    : columns.filter((column) => NUMERIC_TYPES.includes(column.type));
  const leftType = columns.find((item) => item.name === params.left)?.type;
  // The value field follows the left column: a decimal keeps every digit as text.
  const valueType: ColumnType = concat ? "string" : leftType === "decimal" ? "decimal" : "float";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={operationId}>계산</Label>
        <select
          id={operationId}
          value={params.operation}
          className={SELECT_CLASS}
          onChange={(event) =>
            onChange({
              ...params,
              operation: event.target.value as ComputeOperation,
              right_value: null,
            })
          }
        >
          {Object.entries(COMPUTE_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={leftId}>왼쪽 열</Label>
        <ColumnSelect
          id={leftId}
          value={params.left}
          columns={operands}
          onChange={(name) => onChange({ ...params, left: name })}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={rightKindId}>오른쪽</Label>
        <select
          id={rightKindId}
          value={useValue ? "value" : "column"}
          className={SELECT_CLASS}
          onChange={(event) => {
            const next = event.target.value === "value";
            setUseValue(next);
            onChange({ ...params, right_column: "", right_value: null });
          }}
        >
          <option value="column">열</option>
          <option value="value">값</option>
        </select>
      </div>
      {useValue ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={rightValueId}>{concat ? "이어 붙일 글자" : "값"}</Label>
          <LiteralInput
            key={`${node.id}:${valueType}`}
            id={rightValueId}
            type={valueType}
            value={params.right_value}
            onChange={(next) =>
              onChange({ ...params, right_value: Array.isArray(next) ? null : next })
            }
          />
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={rightColumnId}>오른쪽 열</Label>
          <ColumnSelect
            id={rightColumnId}
            value={params.right_column}
            columns={operands}
            onChange={(name) => onChange({ ...params, right_column: name })}
          />
        </div>
      )}
      {concat ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={separatorId}>사이에 넣을 글자 (선택)</Label>
          <Input
            id={separatorId}
            value={params.separator}
            maxLength={20}
            onChange={(event) => onChange({ ...params, separator: event.target.value })}
          />
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={targetId}>새 열 이름</Label>
        <Input
          id={targetId}
          value={params.new_column}
          maxLength={128}
          onChange={(event) => onChange({ ...params, new_column: event.target.value })}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {concat
          ? "두 값을 글자로 바꿔 이어 붙입니다. 어느 한쪽이 빈 값이면 결과도 빈 값입니다."
          : "정수끼리는 정수, 정밀 소수가 있으면 정밀 소수(정확한 값), 실수가 있거나 나누기면 실수입니다. 0으로 나누면 빈 값입니다."}
      </p>
    </div>
  );
}
// --- output -----------------------------------------------------------------

export function OutputForm({
  node,
  onChange,
}: FormProps<Extract<GraphNode, { type: "output" }>>) {
  const nameId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={nameId}>결과 데이터셋 이름</Label>
      <Input
        id={nameId}
        value={node.params.dataset_name ?? ""}
        maxLength={200}
        onChange={(event) => onChange({ dataset_name: event.target.value })}
      />
      <p className="text-xs text-muted-foreground">
        같은 이름의 데이터셋이 있으면 새 버전으로 추가하고, 없으면 새로 만듭니다.
        기존 버전은 바뀌지 않습니다.
      </p>
    </div>
  );
}

// --- union (T41) ------------------------------------------------------------

type UnionNode = Extract<GraphNode, { type: "union" }>;

/** Column names only one of the two inputs has, to show before running. */
export function unionDifference(
  first: readonly SchemaColumn[],
  second: readonly SchemaColumn[],
): { onlyFirst: string[]; onlySecond: string[]; typeConflicts: string[] } {
  const firstTypes = new Map(first.map((column) => [column.name, column.type]));
  const secondTypes = new Map(second.map((column) => [column.name, column.type]));
  return {
    onlyFirst: first.filter((column) => !secondTypes.has(column.name)).map((c) => c.name),
    onlySecond: second.filter((column) => !firstTypes.has(column.name)).map((c) => c.name),
    typeConflicts: first
      .filter((column) => {
        const other = secondTypes.get(column.name);
        return other !== undefined && other !== column.type;
      })
      .map((column) => column.name),
  };
}

export function UnionForm({
  node,
  firstColumns,
  secondColumns,
  onChange,
}: {
  node: UnionNode;
  /** Columns of each input, or null while that input is not typed yet. */
  firstColumns: SchemaColumn[] | null;
  secondColumns: SchemaColumn[] | null;
  onChange: (params: UnionNode["params"]) => void;
}) {
  const columnsId = useId();
  const markerId = useId();
  const firstLabelId = useId();
  const secondLabelId = useId();
  const params = {
    columns: node.params.columns ?? "all",
    source_column: node.params.source_column ?? "",
    first_label: node.params.first_label ?? "1",
    second_label: node.params.second_label ?? "2",
  };
  const update = (changes: Partial<UnionNode["params"]>) => onChange({ ...params, ...changes });
  const difference =
    firstColumns !== null && secondColumns !== null
      ? unionDifference(firstColumns, secondColumns)
      : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={columnsId}>남길 열</Label>
        <select
          id={columnsId}
          value={params.columns}
          className={SELECT_CLASS}
          onChange={(event) => update({ columns: event.target.value as "all" | "common" })}
        >
          {Object.entries(UNION_COLUMN_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">
          첫 번째 입력의 행 다음에 두 번째 입력의 행이 옵니다. 열은 이름이 같은 것끼리 맞추며,
          자료형이 다르면 형변환 노드로 먼저 맞춰야 합니다.
        </p>
      </div>
      {difference === null ? (
        <p className="text-sm text-muted-foreground">
          두 입력을 모두 연결하면 어느 열이 한쪽에만 있는지 보여 줍니다.
        </p>
      ) : (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          <li>
            첫 번째에만 있는 열:{" "}
            {difference.onlyFirst.length > 0 ? difference.onlyFirst.join(", ") : "없음"}
          </li>
          <li>
            두 번째에만 있는 열:{" "}
            {difference.onlySecond.length > 0 ? difference.onlySecond.join(", ") : "없음"}
          </li>
          {difference.typeConflicts.length > 0 ? (
            <li className="text-destructive">
              자료형이 다른 열: {difference.typeConflicts.join(", ")}
            </li>
          ) : null}
        </ul>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={markerId}>출처 열 이름 (선택)</Label>
        <Input
          id={markerId}
          value={params.source_column}
          maxLength={128}
          placeholder="예: 월"
          onChange={(event) => update({ source_column: event.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          비워 두면 만들지 않습니다. 이름을 적으면 각 행이 어느 입력에서 왔는지 적힌 문자열 열이
          끝에 붙습니다.
        </p>
      </div>
      {params.source_column ? (
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={firstLabelId}>첫 번째 입력의 값</Label>
            <Input
              id={firstLabelId}
              value={params.first_label}
              maxLength={100}
              onChange={(event) => update({ first_label: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={secondLabelId}>두 번째 입력의 값</Label>
            <Input
              id={secondLabelId}
              value={params.second_label}
              maxLength={100}
              onChange={(event) => update({ second_label: event.target.value })}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

// --- pivot (T45) ------------------------------------------------------------

type PivotNode = Extract<GraphNode, { type: "pivot" }>;

/** Column types whose values can become columns (the server's PIVOT_TYPES). */
const PIVOT_TYPES: readonly ColumnType[] = ["string", "integer", "boolean", "date"];

export function PivotForm({ node, columns, onChange }: FormProps<PivotNode>) {
  const pivotId = useId();
  const functionId = useId();
  const valueColumnId = useId();
  const bulkId = useId();
  const [bulk, setBulk] = useState("");
  const [bulkError, setBulkError] = useState<string | null>(null);
  if (columns === null) {
    return <NeedsInput />;
  }
  const params = {
    index: node.params.index ?? [],
    pivot_column: node.params.pivot_column ?? "",
    values: node.params.values ?? [],
    function: node.params.function ?? "sum",
    value_column: node.params.value_column ?? "",
  };
  const update = (changes: Partial<typeof params>) => onChange({ ...params, ...changes });
  const pivotType = columns.find((column) => column.name === params.pivot_column)?.type;
  const pivotColumns = columns.filter((column) => PIVOT_TYPES.includes(column.type));
  const valueColumns =
    params.function === "sum" || params.function === "mean"
      ? columns.filter((column) => NUMERIC_TYPES.includes(column.type))
      : params.function === "count"
        ? columns
        : columns.filter((column) => column.type !== "boolean");

  function renameAll(valueColumn: string): PivotValue[] {
    // Proposed names follow the value column; names typed by hand stay.
    return params.values.map((item) =>
      item.name === pivotColumnName(item.value, params.value_column)
        ? { ...item, name: pivotColumnName(item.value, valueColumn) }
        : item,
    );
  }

  function addBulk() {
    if (pivotType === undefined) {
      return;
    }
    const parsed = parseLiteralList(bulk, pivotType);
    if (!parsed.ok) {
      setBulkError(parsed.message);
      return;
    }
    // Each value once, also when typed twice in the same list.
    const known = new Set(params.values.map((item) => JSON.stringify(item.value)));
    const added: PivotValue[] = [];
    for (const value of parsed.values) {
      const key = JSON.stringify(value);
      if (!known.has(key)) {
        known.add(key);
        added.push({ value, name: pivotColumnName(value, params.value_column) });
      }
    }
    update({ values: [...params.values, ...added] });
    setBulk("");
    setBulkError(null);
  }

  return (
    <div className="flex flex-col gap-3">
      <ColumnChecklist
        legend="행으로 남길 기준 열"
        selected={params.index}
        columns={columns.filter((column) => column.name !== params.pivot_column)}
        onChange={(names) => update({ index: names })}
      />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={pivotId}>열로 펼칠 열</Label>
        <ColumnSelect
          id={pivotId}
          value={params.pivot_column}
          columns={pivotColumns.filter((column) => !params.index.includes(column.name))}
          onChange={(name) => update({ pivot_column: name, values: [] })}
        />
        <p className="text-xs text-muted-foreground">
          문자열·정수·참/거짓·날짜 열의 값만 열로 펼칠 수 있습니다.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={functionId}>칸에 넣을 계산</Label>
          <select
            id={functionId}
            value={params.function}
            className={SELECT_CLASS}
            onChange={(event) =>
              update({ function: event.target.value as Aggregation["function"] })
            }
          >
            {Object.entries(AGGREGATE_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={valueColumnId}>값 열</Label>
          <ColumnSelect
            id={valueColumnId}
            value={params.value_column}
            columns={valueColumns}
            allowEmpty={params.function === "count" ? "행 수 세기" : "열 선택"}
            onChange={(name) =>
              update({ value_column: name, values: renameAll(name) })
            }
          />
        </div>
      </div>
      {pivotType === undefined ? (
        <p className="text-sm text-muted-foreground">
          열로 펼칠 열을 고르면 펼칠 값을 추가할 수 있습니다.
        </p>
      ) : (
        <>
          {params.values.map((item, index) => (
            <PivotValueRow
              key={`${index}-${pivotType}`}
              index={index}
              item={item}
              type={pivotType}
              valueColumn={params.value_column}
              onChange={(next) =>
                update({
                  values: params.values.map((current, position) =>
                    position === index ? next : current,
                  ),
                })
              }
              onRemove={() =>
                update({ values: params.values.filter((_, position) => position !== index) })
              }
            />
          ))}
          <div className="flex flex-col gap-1">
            <Label htmlFor={bulkId}>펼칠 값 추가</Label>
            <div className="flex gap-2">
              <Input
                id={bulkId}
                value={bulk}
                placeholder="쉼표로 구분해 입력 (예: 1월, 2월, 3월)"
                aria-invalid={bulkError !== null}
                aria-describedby={`${bulkId}-hint`}
                onChange={(event) => setBulk(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addBulk();
                  }
                }}
              />
              <Button type="button" variant="outline" size="sm" onClick={addBulk}>
                추가
              </Button>
            </div>
            <p
              id={`${bulkId}-hint`}
              className={bulkError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
            >
              {bulkError ??
                "값마다 새 열이 하나씩 생깁니다. 목록에 없는 값의 행은 결과에 들어가지 않습니다."}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

function PivotValueRow({
  index,
  item,
  type,
  valueColumn,
  onChange,
  onRemove,
}: {
  index: number;
  item: PivotValue;
  type: ColumnType;
  valueColumn: string;
  onChange: (next: PivotValue) => void;
  onRemove: () => void;
}) {
  const valueId = useId();
  const nameId = useId();
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-2">
      <legend className="px-1 text-xs text-muted-foreground">펼칠 값 {index + 1}</legend>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={valueId}>값</Label>
          <LiteralInput
            id={valueId}
            type={type}
            value={item.value}
            onChange={(value) => {
              const next = value as Scalar | null;
              // A proposed name follows the value; a name typed by hand stays.
              const proposed = item.name === pivotColumnName(item.value, valueColumn);
              onChange({
                value: next,
                name: proposed || !item.name ? pivotColumnName(next, valueColumn) : item.name,
              });
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={nameId}>새 열 이름</Label>
          <Input
            id={nameId}
            value={item.name ?? ""}
            maxLength={128}
            onChange={(event) => onChange({ ...item, name: event.target.value })}
          />
        </div>
      </div>
      <Button type="button" variant="ghost" size="sm" className="self-end" onClick={onRemove}>
        이 값 삭제
      </Button>
    </fieldset>
  );
}

// --- window (T45) -----------------------------------------------------------

type WindowNode = Extract<GraphNode, { type: "window" }>;

/** Columns a window calculation can read. */
function windowColumns(fn: WindowFunction, columns: SchemaColumn[]): SchemaColumn[] {
  if (fn === "previous") {
    return columns;
  }
  if (fn === "rank") {
    return columns.filter((column) => column.type !== "boolean");
  }
  return columns.filter((column) => NUMERIC_TYPES.includes(column.type));
}

export function WindowForm({ node, columns, onChange }: FormProps<WindowNode>) {
  if (columns === null) {
    return <NeedsInput />;
  }
  const params = {
    partition_by: node.params.partition_by ?? [],
    order_by: node.params.order_by ?? [],
    calculations: node.params.calculations ?? [],
  };
  const update = (changes: Partial<typeof params>) => onChange({ ...params, ...changes });
  const needsOrder = params.calculations.some((item) =>
    ORDERED_WINDOW_FUNCTIONS.has(item.function ?? "cumulative_sum"),
  );
  return (
    <div className="flex flex-col gap-3">
      <ColumnChecklist
        legend="그룹 기준 열 (선택)"
        selected={params.partition_by}
        columns={columns}
        onChange={(names) => update({ partition_by: names })}
      />
      <p className="-mt-1 text-xs text-muted-foreground">
        고르면 그룹마다 따로 계산합니다(예: 지역별 누적합). 비워 두면 전체 행을 한 그룹으로
        계산합니다.
      </p>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">행 순서</legend>
        {params.order_by.map((key, index) => (
          <SortKeyRow
            key={index}
            index={index}
            sortKey={key}
            columns={columns}
            onChange={(next) =>
              update({
                order_by: params.order_by.map((current, position) =>
                  position === index ? next : current,
                ),
              })
            }
            onRemove={() =>
              update({ order_by: params.order_by.filter((_, position) => position !== index) })
            }
          />
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            update({ order_by: [...params.order_by, { column: "", descending: false }] })
          }
        >
          순서 기준 추가
        </Button>
        <p
          className={
            needsOrder && params.order_by.length === 0
              ? "text-xs text-warning"
              : "text-xs text-muted-foreground"
          }
        >
          누적합과 이전 행 계산은 이 순서로 앞의 행을 읽습니다(예: 월 오름차순). 결과의 행
          순서는 바뀌지 않습니다.
        </p>
      </fieldset>
      {params.calculations.map((item, index) => (
        <WindowCalculationRow
          key={index}
          index={index}
          item={item}
          columns={columns}
          onChange={(next) =>
            update({
              calculations: params.calculations.map((current, position) =>
                position === index ? next : current,
              ),
            })
          }
          onRemove={() =>
            update({
              calculations: params.calculations.filter((_, position) => position !== index),
            })
          }
        />
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          update({
            calculations: [
              ...params.calculations,
              { function: "cumulative_sum", column: "", new_column: "", descending: true },
            ],
          })
        }
      >
        계산 추가
      </Button>
    </div>
  );
}

function WindowCalculationRow({
  index,
  item,
  columns,
  onChange,
  onRemove,
}: {
  index: number;
  item: WindowCalculation;
  columns: SchemaColumn[];
  onChange: (next: WindowCalculation) => void;
  onRemove: () => void;
}) {
  const functionId = useId();
  const columnId = useId();
  const nameId = useId();
  const directionId = useId();
  const fn: WindowFunction = item.function ?? "cumulative_sum";
  const column = item.column ?? "";
  const name = item.new_column ?? "";
  // A proposed name follows the column and calculation; a name typed by hand stays.
  const proposed = name === "" || name === windowColumnName(column, fn);
  const change = (nextFn: WindowFunction, nextColumn: string) =>
    onChange({
      ...item,
      function: nextFn,
      column: nextColumn,
      new_column: proposed ? windowColumnName(nextColumn, nextFn) : name,
    });
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-2">
      <legend className="px-1 text-xs text-muted-foreground">계산 {index + 1}</legend>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={functionId}>계산</Label>
          <select
            id={functionId}
            value={fn}
            className={SELECT_CLASS}
            onChange={(event) => change(event.target.value as WindowFunction, column)}
          >
            {Object.entries(WINDOW_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={columnId}>열</Label>
          <ColumnSelect
            id={columnId}
            value={column}
            columns={windowColumns(fn, columns)}
            onChange={(next) => change(fn, next)}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={nameId}>새 열 이름</Label>
          <Input
            id={nameId}
            value={name}
            maxLength={128}
            onChange={(event) => onChange({ ...item, new_column: event.target.value })}
          />
        </div>
        {fn === "rank" ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor={directionId}>1위</Label>
            <select
              id={directionId}
              value={item.descending === false ? "asc" : "desc"}
              className={SELECT_CLASS}
              onChange={(event) =>
                onChange({ ...item, descending: event.target.value === "desc" })
              }
            >
              <option value="desc">가장 큰 값</option>
              <option value="asc">가장 작은 값</option>
            </select>
          </div>
        ) : null}
      </div>
      <Button type="button" variant="ghost" size="sm" className="self-end" onClick={onRemove}>
        이 계산 삭제
      </Button>
    </fieldset>
  );
}
