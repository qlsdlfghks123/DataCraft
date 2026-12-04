"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ChevronLeft, CircleCheck, CircleDot, Save } from "lucide-react";

import { ChartView } from "@/components/charts/chart-view";
import { ErrorNotice } from "@/components/error-notice";
import { PageHeader } from "@/components/page-header";
import { DraftNotice, LeaveGuard } from "@/components/unsaved-changes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createChart, getChart, previewChart, updateChart } from "@/lib/api/charts";
import { ApiError, toApiError } from "@/lib/api/client";
import { getDataset, listDatasets } from "@/lib/api/datasets";
import { useApiQuery } from "@/lib/api/use-api-query";
import { draftKey } from "@/lib/drafts";
import { useDraft } from "@/lib/use-draft";
import { ChartTypeIcon } from "@/lib/charts/icons";
import {
  AGGREGATE_LABELS,
  BAR_SORT_LABELS,
  CHART_LIMITS,
  CHART_TYPES,
  CHART_TYPE_HINTS,
  CHART_TYPE_LABELS,
  TIME_BUCKET_LABELS,
  checkDraft,
  configKey as comparableConfig,
  draftFromConfig,
  emptyDraft,
  isNumeric,
  isOrdered,
  isTemporal,
  type ChartColumn,
  type ChartDraft,
} from "@/lib/charts/model";
import { COLUMN_TYPE_LABELS, formatNumber } from "@/lib/format";
import type {
  AggregateFunction,
  BarSort,
  Chart,
  ChartType,
  ColumnType,
  TimeBucket,
} from "@/lib/types/api";
import { cn } from "@/lib/utils";
import { NATIVE_SELECT_CLASS } from "@/lib/ui/native-select";

const SELECT_CLASS = `${NATIVE_SELECT_CLASS} w-full`;

const AGGREGATES = Object.keys(AGGREGATE_LABELS) as AggregateFunction[];
const TIME_BUCKETS = Object.keys(TIME_BUCKET_LABELS) as TimeBucket[];
const BAR_SORTS = Object.keys(BAR_SORT_LABELS) as BarSort[];

/** What an unsaved chart draft keeps (`lib/drafts.ts`). */
type ChartEdits = {
  name: string;
  datasetId: string;
  versionId: string;
  draft: ChartDraft;
};

/** Back to the list when the chart itself could not be shown. */
function BackLink() {
  return (
    <Link
      href="/charts"
      className="inline-flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      차트 목록
    </Link>
  );
}

function ColumnSelect({
  label,
  value,
  columns,
  accepts,
  onChange,
}: {
  label: string;
  value: string;
  columns: readonly ChartColumn[];
  accepts: (type: ColumnType) => boolean;
  onChange: (name: string) => void;
}) {
  const id = useId();
  const options = columns.filter((column) => accepts(column.type));
  const known = options.some((column) => column.name === value);
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        className={SELECT_CLASS}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">열 선택</option>
        {!known && value ? <option value={value}>{value} (사용할 수 없음)</option> : null}
        {options.map((column) => (
          <option key={column.name} value={column.name}>
            {column.name} · {COLUMN_TYPE_LABELS[column.type]}
          </option>
        ))}
      </select>
    </div>
  );
}

function ChoiceSelect<T extends string>({
  label,
  value,
  choices,
  labels,
  disabled = false,
  hint,
  onChange,
}: {
  label: string;
  value: T;
  choices: readonly T[];
  labels: Record<T, string>;
  disabled?: boolean;
  hint?: string;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        className={SELECT_CLASS}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {labels[choice]}
          </option>
        ))}
      </select>
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function LimitInput({
  label,
  type,
  value,
  onChange,
}: {
  label: string;
  type: ChartType;
  value: number;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const { min, max } = CHART_LIMITS[type];
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={Number.isFinite(value) ? value : ""}
        aria-describedby={`${id}-hint`}
        onChange={(event) =>
          onChange(event.target.value === "" ? Number.NaN : Number(event.target.value))
        }
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {formatNumber(min)}–{formatNumber(max)}
      </p>
    </div>
  );
}

/** The settings of the chosen chart type. */
function TypeFields({
  draft,
  columns,
  onChange,
}: {
  draft: ChartDraft;
  columns: readonly ChartColumn[];
  onChange: (changes: Partial<ChartDraft>) => void;
}) {
  const type = draft.chartType;
  const setLimit = (value: number) =>
    onChange({ limits: { ...draft.limits, [type]: value } });

  if (type === "scatter") {
    return (
      <>
        <ColumnSelect
          label="가로축 열"
          value={draft.x}
          columns={columns}
          accepts={isNumeric}
          onChange={(x) => onChange({ x })}
        />
        <ColumnSelect
          label="세로축 열"
          value={draft.y}
          columns={columns}
          accepts={isNumeric}
          onChange={(y) => onChange({ y })}
        />
        <LimitInput
          label="최대 점 수"
          type="scatter"
          value={draft.limits.scatter}
          onChange={setLimit}
        />
      </>
    );
  }
  if (type === "histogram") {
    return (
      <>
        <ColumnSelect
          label="분포를 볼 열"
          value={draft.column}
          columns={columns}
          accepts={isNumeric}
          onChange={(column) => onChange({ column })}
        />
        <LimitInput
          label="구간 수"
          type="histogram"
          value={draft.limits.histogram}
          onChange={setLimit}
        />
      </>
    );
  }

  const xType = columns.find((column) => column.name === draft.x)?.type;
  const temporal = xType !== undefined && isTemporal(xType);
  return (
    <>
      <ColumnSelect
        label="가로축 열"
        value={draft.x}
        columns={columns}
        accepts={type === "line" ? isOrdered : () => true}
        onChange={(x) => onChange({ x })}
      />
      <ChoiceSelect
        label="기간 단위"
        value={temporal ? draft.timeBucket : "none"}
        choices={TIME_BUCKETS}
        labels={TIME_BUCKET_LABELS}
        disabled={!temporal}
        hint={temporal ? undefined : "날짜 열을 가로축으로 고르면 쓸 수 있습니다."}
        onChange={(timeBucket) => onChange({ timeBucket })}
      />
      <ChoiceSelect
        label="값"
        value={draft.aggregate}
        choices={AGGREGATES}
        labels={AGGREGATE_LABELS}
        onChange={(aggregate) => onChange({ aggregate })}
      />
      {draft.aggregate === "count" ? null : (
        <ColumnSelect
          label="값 열"
          value={draft.valueColumn}
          columns={columns}
          accepts={isNumeric}
          onChange={(valueColumn) => onChange({ valueColumn })}
        />
      )}
      {type === "bar" ? (
        <ChoiceSelect
          label="정렬"
          value={draft.sort}
          choices={BAR_SORTS}
          labels={BAR_SORT_LABELS}
          onChange={(sort) => onChange({ sort })}
        />
      ) : null}
      <LimitInput
        label={type === "bar" ? "최대 막대 수" : "최대 점 수"}
        type={type}
        value={draft.limits[type]}
        onChange={setLimit}
      />
    </>
  );
}

/**
 * The chart editor: choose a dataset version and a chart type, fill in its
 * settings, see the result, save it. The server computes the data from the
 * settings and caps how much comes back.
 */
export function ChartBuilder({ chart }: { chart: Chart | null }) {
  const router = useRouter();
  const nameId = useId();
  const datasetId = useId();
  const versionId = useId();

  const [saved, setSaved] = useState<Chart | null>(chart);
  const [name, setName] = useState(chart?.name ?? "");
  const [pickedDataset, setPickedDataset] = useState(chart?.source.dataset_id ?? "");
  const [pickedVersion, setPickedVersion] = useState(chart?.source.version_id ?? "");
  const [draft, setDraft] = useState<ChartDraft>(() =>
    chart ? draftFromConfig(chart.config) : emptyDraft(),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);

  const datasets = useApiQuery("chart-datasets", (signal) =>
    listDatasets({ limit: 1000 }, signal),
  );
  const detail = useApiQuery(`chart-dataset:${pickedDataset}`, (signal) =>
    pickedDataset ? getDataset(pickedDataset, signal) : Promise.resolve(null),
  );
  const versions = detail.data?.id === pickedDataset ? detail.data.versions : [];
  const version = versions.find((candidate) => candidate.id === pickedVersion);
  const latest = versions[0];
  const columns: ChartColumn[] =
    version?.columns.map((column) => ({ name: column.name, type: column.type })) ?? [];

  const check = version ? checkDraft(draft, columns) : { config: null, problems: [] };
  const config = check.config;
  const configKey = config ? JSON.stringify(config) : "";
  // The data travels together with the version and settings it was computed
  // for: while newer settings are being computed, the previous result is
  // still drawn with its own settings, never with the new ones (T27).
  const preview = useApiQuery(`chart-preview:${pickedVersion}:${configKey}`, (signal) =>
    config && version
      ? previewChart(version.id, config, signal).then((data) => ({
          versionId: version.id,
          configKey,
          config,
          data,
        }))
      : Promise.resolve(null),
  );
  const shown = preview.data;
  const showsOlderSettings =
    shown !== null && (shown.versionId !== pickedVersion || shown.configKey !== configKey);

  // Without a complete configuration (also while the dataset is still loading)
  // the form itself is compared with the saved settings.
  const settingsChanged =
    saved !== null &&
    (config === null
      ? JSON.stringify(draft) !== JSON.stringify(draftFromConfig(saved.config))
      : comparableConfig(config) !== comparableConfig(saved.config));
  const isDirty =
    saved === null ||
    name.trim() !== saved.name ||
    pickedVersion !== saved.source.version_id ||
    settingsChanged;
  const canSave = config !== null && name.trim().length > 0 && !saving && isDirty;
  // A new chart counts as edited once something was entered.
  const hasEdits = saved === null ? name.trim() !== "" || pickedDataset !== "" : isDirty;
  const drafts = useDraft<ChartEdits>({
    storageKey: draftKey("chart", chart?.id ?? null),
    payload: { name, datasetId: pickedDataset, versionId: pickedVersion, draft },
    dirty: hasEdits,
    base: saved?.updated_at ?? null,
  });

  function restoreDraft() {
    const restored = drafts.takePending();
    if (restored === null) {
      return;
    }
    setName(restored.name);
    setPickedDataset(restored.datasetId);
    setPickedVersion(restored.versionId);
    setDraft(restored.draft);
  }

  function change(changes: Partial<ChartDraft>) {
    setDraft((current) => ({ ...current, ...changes }));
  }

  /** Leaves without saving: forgets the draft and shows the saved chart again. */
  function discardEdits() {
    drafts.discard();
    setName(saved?.name ?? "");
    setPickedDataset(saved?.source.dataset_id ?? "");
    setPickedVersion(saved?.source.version_id ?? "");
    setDraft(saved ? draftFromConfig(saved.config) : emptyDraft());
  }

  /** Saves the chart; resolves to false when nothing was saved. */
  async function save(): Promise<boolean> {
    if (!canSave || config === null) {
      return false;
    }
    setSaving(true);
    setSaveError(null);
    try {
      if (saved === null) {
        const created = await createChart({
          name: name.trim(),
          datasetVersionId: pickedVersion,
          config,
        });
        // The edits now live on the server; the "new chart" draft is done.
        drafts.discard();
        router.replace(`/charts/${created.id}`);
        return true;
      }
      const updated = await updateChart(saved.id, {
        name: name.trim(),
        datasetVersionId: pickedVersion,
        config,
      });
      setSaved(updated);
      setName(updated.name);
      setSaving(false);
      return true;
    } catch (error) {
      setSaveError(toApiError(error));
      setSaving(false);
      return false;
    }
  }

  return (
    <>
      <LeaveGuard
        dirty={hasEdits}
        canSave={config !== null && name.trim().length > 0}
        onSave={save}
        onDiscard={discardEdits}
      />
      <PageHeader
        breadcrumb={[{ label: "차트 목록", href: "/charts" }]}
        title={saved ? saved.name : "새 차트"}
        description="데이터셋의 열과 집계 방법을 고르면 서버가 값을 계산해 차트로 그립니다."
        actions={
          <>
            <p
              role="status"
              className="flex items-center gap-1.5 self-center text-sm text-muted-foreground"
            >
              {saved === null ? null : isDirty ? (
                <CircleDot aria-hidden="true" className="size-4 text-warning" />
              ) : (
                <CircleCheck aria-hidden="true" className="size-4 text-success" />
              )}
              <span>
                {saved === null
                  ? "저장 전"
                  : isDirty
                    ? "저장하지 않은 변경 사항이 있습니다"
                    : "저장됨"}
              </span>
            </p>
            <Button disabled={!canSave} onClick={() => void save()}>
              <Save aria-hidden="true" />
              {saving ? "저장 중…" : "저장"}
            </Button>
          </>
        }
      />
      {drafts.pending ? (
        <DraftNotice
          savedAt={drafts.pending.savedAt}
          outdated={drafts.pendingIsOutdated}
          onRestore={restoreDraft}
          onDismiss={drafts.dismissPending}
        />
      ) : null}
      {saveError ? (
        <ErrorNotice title="차트를 저장하지 못했습니다" error={saveError} />
      ) : null}

      <div className="grid grid-cols-[20rem_minmax(0,1fr)] items-start gap-6">
        <form
          aria-label="차트 설정"
          className="flex flex-col gap-4 rounded-2xl border border-border/60 bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={nameId}>차트 이름</Label>
            <Input
              id={nameId}
              value={name}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={datasetId}>데이터셋</Label>
            <select
              id={datasetId}
              value={pickedDataset}
              className={SELECT_CLASS}
              disabled={datasets.data === null}
              onChange={(event) => {
                const next = datasets.data?.items.find(
                  (item) => item.id === event.target.value,
                );
                setPickedDataset(event.target.value);
                setPickedVersion(next?.latest_version?.id ?? "");
              }}
            >
              <option value="">데이터셋 선택</option>
              {datasets.data?.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {datasets.error ? (
              <p role="alert" className="text-xs text-destructive">
                {datasets.error.message}
              </p>
            ) : datasets.data?.items.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                먼저 데이터셋 화면에서 파일을 불러와 주세요.
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={versionId}>버전</Label>
            <select
              id={versionId}
              value={pickedVersion}
              className={SELECT_CLASS}
              disabled={versions.length === 0}
              onChange={(event) => setPickedVersion(event.target.value)}
            >
              {versions.length === 0 ? <option value="">버전 선택</option> : null}
              {versions.map((item) => (
                <option key={item.id} value={item.id}>
                  버전 {item.version_number} · {formatNumber(item.row_count)}행
                </option>
              ))}
            </select>
            {version && latest && latest.id !== version.id ? (
              <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                더 새로운 버전(버전 {latest.version_number})이 있습니다.
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => setPickedVersion(latest.id)}
                >
                  최신 버전 사용
                </Button>
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                차트는 고른 버전에 고정됩니다. 새 버전이 생겨도 자동으로 바뀌지
                않습니다.
              </p>
            )}
          </div>

          <div className="border-t border-border pt-4">
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-sm font-medium">차트 종류</legend>
              <div className="grid grid-cols-2 gap-1.5">
                {CHART_TYPES.map((type) => (
                  <label
                    key={type}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-sm hover:bg-muted",
                      "has-[:checked]:border-primary has-[:checked]:bg-accent has-[:checked]:text-accent-foreground has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50",
                    )}
                  >
                    <input
                      type="radio"
                      name="chart-type"
                      value={type}
                      checked={draft.chartType === type}
                      className="accent-primary outline-none"
                      onChange={() => change({ chartType: type })}
                    />
                    <ChartTypeIcon type={type} className="size-4 text-muted-foreground" />
                    {CHART_TYPE_LABELS[type]}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {CHART_TYPE_HINTS[draft.chartType]}
              </p>
            </fieldset>
          </div>

          {version ? (
            <div className="flex flex-col gap-4 border-t border-border pt-4">
              <TypeFields draft={draft} columns={columns} onChange={change} />
            </div>
          ) : null}
        </form>

        <section
          aria-labelledby="chart-preview-heading"
          className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border/60 bg-card p-4"
        >
          <h2 id="chart-preview-heading" className="text-base font-semibold">
            미리보기
          </h2>
          {!version ? (
            <p className="rounded-lg bg-muted/50 px-4 py-16 text-center text-sm text-muted-foreground">
              {detail.error
                ? detail.error.message
                : pickedDataset
                  ? "데이터셋을 불러오는 중입니다…"
                  : "데이터셋을 고르면 차트를 만들 수 있습니다."}
            </p>
          ) : config === null ? (
            <div className="rounded-lg bg-muted/50 px-4 py-10 text-sm text-muted-foreground">
              <p>차트를 그리려면 다음을 정해 주세요.</p>
              <ul className="mt-2 list-disc pl-5">
                {check.problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </div>
          ) : preview.error ? (
            <ErrorNotice
              title="차트 데이터를 계산하지 못했습니다"
              error={preview.error}
              onRetry={preview.reload}
            />
          ) : shown === null ? (
            <p role="status" className="py-16 text-center text-sm text-muted-foreground">
              차트 데이터를 계산하는 중입니다…
            </p>
          ) : (
            <div aria-busy={preview.isLoading} className="flex flex-col gap-2">
              {preview.isLoading ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {showsOlderSettings
                    ? "바뀐 설정으로 다시 계산하는 중입니다. 아래는 이전 설정으로 그린 결과입니다."
                    : "다시 계산하는 중입니다…"}
                </p>
              ) : null}
              {/* Drawn with the settings it was computed for, never with newer ones. */}
              <div
                data-older-settings={showsOlderSettings || undefined}
                className={cn("flex flex-col", showsOlderSettings && "opacity-50")}
              >
                <ChartView
                  config={shown.config}
                  data={shown.data}
                  imageName={name.trim() || "새 차트"}
                />
              </div>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

/** `/charts/[id]`: loads the saved chart, then opens the editor on it. */
export function SavedChartScreen() {
  const { id } = useParams<{ id: string }>();
  const chart = useApiQuery(`chart:${id}`, (signal) => getChart(id, signal));

  if (chart.error) {
    return (
      <>
        <BackLink />
        <ErrorNotice
          title={
            chart.error.status === 404
              ? "차트를 찾을 수 없습니다"
              : "차트를 불러오지 못했습니다"
          }
          error={chart.error}
          onRetry={chart.error.status === 404 ? undefined : chart.reload}
        />
      </>
    );
  }
  if (chart.data === null) {
    return (
      <p role="status" className="py-16 text-center text-sm text-muted-foreground">
        차트를 불러오는 중입니다…
      </p>
    );
  }
  // Keyed by id so a different chart starts from its own saved state.
  return <ChartBuilder key={chart.data.id} chart={chart.data} />;
}
