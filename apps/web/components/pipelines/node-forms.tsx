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
  DEFAULT_RIGHT_SUFFIX,
  JOIN_TYPE_LABELS,
  OPERATOR_LABELS,
} from "@/lib/pipeline/model";
import {
  formatLiteral,
  literalHint,
  parseLiteral,
  parseLiteralList,
} from "@/lib/pipeline/values";
import type {
  Aggregation,
  ColumnType,
  FilterOperator,
  GraphNode,
  JoinKey,
  JoinType,
  NullPlacement,
  Rename,
  Scalar,
  SchemaColumn,
  SortKey,
} from "@/lib/types/api";

const SELECT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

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

function ColumnSelect({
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

function ColumnChecklist({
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
function LiteralInput({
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
  onChange,
}: FormProps<Extract<GraphNode, { type: "source" }>>) {
  const datasetSelectId = useId();
  const versionSelectId = useId();
  const versionId = node.params.dataset_version_id ?? "";
  const datasets = useApiQuery("pipeline-source-datasets", (signal) =>
    listDatasets({ limit: 1000 }, signal),
  );
  const items = datasets.data?.items ?? [];
  const owner = items.find((item) => item.latest_version?.id === versionId);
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
