"use client";

import { useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronLeft,
  RefreshCw,
  CircleCheck,
  CircleDot,
  GripVertical,
  LayoutDashboard,
  Pencil,
  Plus,
  Printer,
  Save,
  X,
} from "lucide-react";

import { ChartDataTable, ChartView } from "@/components/charts/chart-view";
import { FilterBar, FilterSettings } from "@/components/dashboards/dashboard-filters";
import { EmptyState } from "@/components/empty-state";
import { ErrorNotice } from "@/components/error-notice";
import { PageHeader } from "@/components/page-header";
import { DraftNotice, LeaveGuard } from "@/components/unsaved-changes";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getChartData, listCharts } from "@/lib/api/charts";
import { ApiError, toApiError } from "@/lib/api/client";
import {
  getDashboard,
  getWidgetData,
  moveChartsToLatest,
  updateDashboard,
} from "@/lib/api/dashboards";
import { useApiQuery } from "@/lib/api/use-api-query";
import { draftKey } from "@/lib/drafts";
import { useDraft } from "@/lib/use-draft";
import { CHART_TYPE_LABELS } from "@/lib/charts/model";
import {
  GRID_COLUMNS,
  MAX_WIDGETS,
  changeTile,
  layoutHeight,
  moveTile,
  placeNew,
  resizeTile,
  settle,
  type Tile,
} from "@/lib/dashboard/layout";
import {
  type SelectionDraft,
  describeSelections,
  filterColumns,
  filterName,
  selectionsOf,
} from "@/lib/dashboard/filters";
import type {
  Chart,
  Dashboard,
  DashboardFilter,
  FilterSelection,
  LatestVersionsResult,
  WidgetDisplay,
} from "@/lib/types/api";
import { cn } from "@/lib/utils";
import { NATIVE_SELECT_CLASS } from "@/lib/ui/native-select";

/** Height of one grid row and the gap between tiles, in pixels. */
const ROW_HEIGHT = 72;
const GAP = 12;

const SELECT_CLASS = NATIVE_SELECT_CLASS;

type EditorTile = Tile & { chart: Chart; display?: WidgetDisplay };

/** What an unsaved dashboard draft keeps (`lib/drafts.ts`). */
type DashboardEdits = {
  name: string;
  tiles: EditorTile[];
  filters?: DashboardFilter[];
};

/** The largest number used in the keys of tiles added in the editor ("new-3"). */
function lastNewKey(tiles: readonly EditorTile[]): number {
  return Math.max(0, ...tiles.map((tile) => Number(/^new-(\d+)$/.exec(tile.key)?.[1] ?? 0)));
}

function tilesOf(dashboard: Dashboard): EditorTile[] {
  return dashboard.widgets.map((widget) => ({
    key: widget.id,
    chart: widget.chart,
    x: widget.x,
    y: widget.y,
    w: widget.w,
    h: widget.h,
    display: widget.display,
  }));
}

/** What is saved for a layout: which chart is where, in reading order. */
function signature(tiles: readonly EditorTile[]): string {
  return [...tiles]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(
      (tile) =>
        `${tile.chart.id}@${tile.x},${tile.y},${tile.w},${tile.h}:${tile.display ?? "chart"}`,
    )
    .join("|");
}

/** Back to the list when the dashboard itself could not be shown. */
function BackLink() {
  return (
    <Link
      href="/dashboards"
      className="inline-flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      대시보드 목록
    </Link>
  );
}

/**
 * The chart of one widget: loads its data and draws it to fill the tile, or
 * shows its numbers as a table. With shared filters chosen (T43) the data
 * comes narrowed from the dashboard, with a note for each filter that did not
 * fit this chart.
 */
function WidgetChart({
  dashboardId,
  chart,
  display = "chart",
  selections,
  filters,
}: {
  dashboardId: string;
  chart: Chart;
  display?: WidgetDisplay;
  selections: readonly FilterSelection[];
  filters: readonly DashboardFilter[];
}) {
  const filtered = selections.length > 0;
  // Paired with the configuration it was computed for, so a changed chart is
  // never drawn with the previous data under its new settings (T27).
  const data = useApiQuery(
    `chart-data:${chart.id}:${chart.updated_at}:${JSON.stringify(selections)}`,
    (signal) =>
      filtered
        ? getWidgetData(dashboardId, chart.id, selections, signal).then((answer) => ({
            config: chart.config,
            values: answer.data,
            statuses: answer.filters,
          }))
        : getChartData(chart.id, signal).then((values) => ({
            config: chart.config,
            values,
            statuses: [],
          })),
  );
  if (data.error) {
    return (
      <ErrorNotice
        title="차트 데이터를 불러오지 못했습니다"
        error={data.error}
        onRetry={data.reload}
      />
    );
  }
  if (data.data === null) {
    return (
      <p role="status" className="py-6 text-center text-sm text-muted-foreground">
        차트 데이터를 불러오는 중입니다…
      </p>
    );
  }
  const skipped = data.data.statuses.filter(
    (status) => status.state !== "applied" && status.state !== "not_set",
  );
  return (
    <>
      {skipped.length > 0 ? (
        <ul className="mb-1 flex flex-col gap-0.5 text-xs text-warning">
          {skipped.map((status) => {
            const filter = filters.find((item) => item.id === status.filter_id);
            return (
              <li key={status.filter_id}>
                ‘{filter ? filterName(filter) : status.filter_id}’ 필터는 적용하지
                않았습니다. {status.message}
              </li>
            );
          })}
        </ul>
      ) : null}
      {display === "table" ? (
        <ChartDataTable
          config={data.data.config}
          data={data.data.values}
          className="min-h-0 flex-1"
        />
      ) : (
        <ChartView
          config={data.data.config}
          data={data.data.values}
          imageName={chart.name}
          // While the table view is open the chart keeps a readable height and
          // the tile body scrolls to the table, instead of squeezing the chart.
          canvasClassName="min-h-24 w-full flex-1 [:has(>div>details[open])>&]:min-h-48"
        />
      )}
    </>
  );
}

type Drag = {
  key: string;
  mode: "move" | "resize";
  startX: number;
  startY: number;
  /** The layout when the drag began; every step is computed from it. */
  origin: EditorTile[];
};

type ToolbarProps = {
  tile: EditorTile;
  onMove: (dx: number, dy: number) => void;
  onResize: (dw: number, dh: number) => void;
  onToggleDisplay: () => void;
  onRemove: () => void;
};

/** Keyboard path for everything the mouse can do with a tile. */
function TileToolbar({ tile, onMove, onResize, onToggleDisplay, onRemove }: ToolbarProps) {
  const name = tile.chart.name;
  const icon = (label: string, Icon: typeof ArrowUp, action: () => void) => (
    <Button variant="ghost" size="icon-xs" aria-label={`${name} ${label}`} onClick={action}>
      <Icon aria-hidden="true" />
    </Button>
  );
  const text = (label: string, caption: string, action: () => void) => (
    <Button variant="outline" size="xs" aria-label={`${name} ${label}`} onClick={action}>
      {caption}
    </Button>
  );
  return (
    <div
      role="toolbar"
      aria-label={`${name} 배치`}
      // Extra room on the right keeps the buttons clear of the resize corner.
      className="flex flex-wrap items-center gap-1 border-t border-border bg-muted/40 py-1 pr-6 pl-2"
    >
      {icon("왼쪽으로 이동", ArrowLeft, () => onMove(-1, 0))}
      {icon("오른쪽으로 이동", ArrowRight, () => onMove(1, 0))}
      {icon("위로 이동", ArrowUp, () => onMove(0, -1))}
      {icon("아래로 이동", ArrowDown, () => onMove(0, 1))}
      <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      {text("너비 줄이기", "너비 −", () => onResize(-1, 0))}
      {text("너비 늘리기", "너비 +", () => onResize(1, 0))}
      {text("높이 줄이기", "높이 −", () => onResize(0, -1))}
      {text("높이 늘리기", "높이 +", () => onResize(0, 1))}
      <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      <Button
        variant="outline"
        size="xs"
        aria-pressed={tile.display === "table"}
        aria-label={`${name} 표로 보이기`}
        onClick={onToggleDisplay}
      >
        표
      </Button>
      <span className="ml-auto text-xs text-muted-foreground tabular-nums">
        {tile.w}×{tile.h}칸
      </span>
      {icon("대시보드에서 빼기", X, onRemove)}
    </div>
  );
}

/**
 * A dashboard: saved charts on a 12-column grid. In edit mode tiles can be
 * moved and resized with the mouse (drag the grip, drag the corner) or with
 * the buttons under each tile; the layout only changes on the server when
 * "저장" is pressed.
 */
export function DashboardEditor({ dashboard }: { dashboard: Dashboard }) {
  const nameId = useId();
  const chartSelectId = useId();
  const gridRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const nextKey = useRef(0);

  const [saved, setSaved] = useState(dashboard);
  const [name, setName] = useState(dashboard.name);
  const [tiles, setTiles] = useState<EditorTile[]>(() => tilesOf(dashboard));
  const [filters, setFilters] = useState<DashboardFilter[]>(() => dashboard.filters);
  const [choices, setChoices] = useState<Record<string, SelectionDraft>>({});
  const [applied, setApplied] = useState<FilterSelection[]>([]);
  const [editing, setEditing] = useState(dashboard.widgets.length === 0);
  const [pickedChart, setPickedChart] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);

  const charts = useApiQuery("dashboard-charts", listCharts);
  const chartItems = charts.data?.items ?? [];

  const isDirty =
    name.trim() !== saved.name ||
    signature(tiles) !== signature(tilesOf(saved)) ||
    JSON.stringify(filters) !== JSON.stringify(saved.filters);
  const canSave = isDirty && name.trim().length > 0 && !saving;
  const drafts = useDraft<DashboardEdits>({
    storageKey: draftKey("dashboard", dashboard.id),
    payload: { name, tiles, filters },
    dirty: isDirty,
    base: saved.updated_at,
  });

  function restoreDraft() {
    const restored = drafts.takePending();
    if (restored === null) {
      return;
    }
    nextKey.current = Math.max(nextKey.current, lastNewKey(restored.tiles));
    setName(restored.name);
    setTiles(restored.tiles);
    setFilters(restored.filters ?? saved.filters);
    setEditing(true);
  }
  const isFull = tiles.length >= MAX_WIDGETS;

  function addChart() {
    const chart = chartItems.find((item) => item.id === pickedChart);
    if (chart === undefined || isFull) {
      return;
    }
    nextKey.current += 1;
    setTiles((current) =>
      settle([...current, { key: `new-${nextKey.current}`, chart, ...placeNew(current) }]),
    );
  }

  function reset() {
    setName(saved.name);
    setTiles(tilesOf(saved));
    setFilters(saved.filters);
    setSaveError(null);
  }

  /** Saves the dashboard; resolves to false when nothing was saved. */
  async function save(): Promise<boolean> {
    if (!canSave) {
      return false;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await updateDashboard(saved.id, {
        name: name.trim(),
        widgets: tiles.map((tile) => ({
          chart_id: tile.chart.id,
          x: tile.x,
          y: tile.y,
          w: tile.w,
          h: tile.h,
          display: tile.display ?? "chart",
        })),
        filters: filters.map((filter) => ({
          ...filter,
          label: filter.label.trim(),
        })),
      });
      setSaved(updated);
      setName(updated.name);
      setTiles(tilesOf(updated));
      setFilters(updated.filters);
      setSaving(false);
      return true;
    } catch (error) {
      setSaveError(toApiError(error));
      setSaving(false);
      return false;
    }
  }

  function beginDrag(
    event: ReactPointerEvent<HTMLElement>,
    key: string,
    mode: Drag["mode"],
  ) {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      key,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      origin: tiles,
    };
  }

  function continueDrag(event: ReactPointerEvent<HTMLElement>) {
    const current = drag.current;
    const grid = gridRef.current;
    if (current === null || grid === null) {
      return;
    }
    // One column plus its gap; the last column has no gap after it.
    const columnStep = (grid.clientWidth + GAP) / GRID_COLUMNS;
    const dx = Math.round((event.clientX - current.startX) / columnStep);
    const dy = Math.round((event.clientY - current.startY) / (ROW_HEIGHT + GAP));
    const start = current.origin.find((tile) => tile.key === current.key);
    if (start === undefined) {
      return;
    }
    setTiles(
      current.mode === "move"
        ? changeTile(current.origin, current.key, {
            x: start.x + dx,
            y: start.y + dy,
          })
        : resizeTile(current.origin, current.key, dx, dy),
    );
  }

  function endDrag() {
    drag.current = null;
  }

  const rows = layoutHeight(tiles);

  return (
    <>
      <LeaveGuard
        dirty={isDirty}
        canSave={name.trim().length > 0}
        onSave={save}
        onDiscard={() => {
          drafts.discard();
          reset();
        }}
      />
      <PageHeader
        breadcrumb={[{ label: "대시보드 목록", href: "/dashboards" }]}
        title={saved.name}
        description={
          editing
            ? "차트를 추가하고, 손잡이를 끌거나 아래 버튼으로 옮기고 크기를 바꾼 뒤 저장하세요."
            : `차트 ${tiles.length}개`
        }
        actions={
          editing ? (
            <>
              <p
                role="status"
                className="flex items-center gap-1.5 self-center text-sm text-muted-foreground"
              >
                {isDirty ? (
                  <CircleDot aria-hidden="true" className="size-4 text-warning" />
                ) : (
                  <CircleCheck aria-hidden="true" className="size-4 text-success" />
                )}
                <span>{isDirty ? "저장하지 않은 변경 사항이 있습니다" : "저장됨"}</span>
              </p>
              <Button variant="outline" disabled={!isDirty || saving} onClick={reset}>
                변경 취소
              </Button>
              <Button disabled={!canSave} onClick={() => void save()}>
                <Save aria-hidden="true" />
                {saving ? "저장 중…" : "저장"}
              </Button>
              <Button variant="outline" onClick={() => setEditing(false)}>
                편집 마치기
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={tiles.length === 0}
                // The browser's print dialog saves a PDF with "PDF로 저장" (T44).
                onClick={() => window.print()}
              >
                <Printer aria-hidden="true" />
                인쇄 · PDF
              </Button>
              <Button variant="outline" onClick={() => setEditing(true)}>
                <Pencil aria-hidden="true" />
                편집
              </Button>
            </>
          )
        }
      />
      {drafts.pending ? (
        <div className="contents print:hidden">
          <DraftNotice
            savedAt={drafts.pending.savedAt}
            outdated={drafts.pendingIsOutdated}
            onRestore={restoreDraft}
            onDismiss={drafts.dismissPending}
          />
        </div>
      ) : null}
      {saveError ? (
        <ErrorNotice title="대시보드를 저장하지 못했습니다" error={saveError} />
      ) : null}
      {!editing && !isDirty ? (
        <div className="contents print:hidden">
          <NewerVersions
            dashboard={saved}
            onUpdated={(updated) => {
              setSaved(updated);
              setName(updated.name);
              setTiles(tilesOf(updated));
              setFilters(updated.filters);
            }}
          />
        </div>
      ) : null}
      {!editing && saved.filters.length > 0 ? (
        <p className="hidden text-sm print:block">
          {applied.length > 0
            ? `적용한 필터 · ${describeSelections(saved.filters, applied).join(" · ")}`
            : "필터를 적용하지 않은 전체 데이터입니다."}
        </p>
      ) : null}
      {!editing && saved.filters.length > 0 ? (
        <div className="contents print:hidden">
          <FilterBar
            dashboardId={saved.id}
            filters={saved.filters}
            drafts={choices}
            hasApplied={applied.length > 0}
            onChange={(filterId, draft) =>
              setChoices((current) => ({ ...current, [filterId]: draft }))
            }
            onApply={() => setApplied(selectionsOf(saved.filters, choices))}
            onClear={() => {
              setChoices({});
              setApplied([]);
            }}
          />
        </div>
      ) : null}

      {editing ? (
        <section
          aria-label="대시보드 설정"
          className="flex flex-wrap items-end gap-4 rounded-2xl border border-border/60 bg-card px-4 py-3"
        >
          <div className="flex w-64 flex-col gap-1.5">
            <Label htmlFor={nameId}>대시보드 이름</Label>
            <Input
              id={nameId}
              value={name}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={chartSelectId}>추가할 차트</Label>
            <div className="flex items-center gap-2">
              <select
                id={chartSelectId}
                value={pickedChart}
                className={cn(SELECT_CLASS, "w-72")}
                disabled={charts.data === null || chartItems.length === 0}
                onChange={(event) => setPickedChart(event.target.value)}
              >
                <option value="">차트 선택</option>
                {chartItems.map((chart) => (
                  <option key={chart.id} value={chart.id}>
                    {chart.name} · {CHART_TYPE_LABELS[chart.chart_type]}
                  </option>
                ))}
              </select>
              <Button
                variant="outline"
                disabled={!pickedChart || isFull}
                onClick={addChart}
              >
                <Plus aria-hidden="true" />
                차트 추가
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {charts.error
              ? charts.error.message
              : charts.data !== null && chartItems.length === 0
                ? "저장한 차트가 없습니다. 차트 화면에서 먼저 차트를 만들어 주세요."
                : isFull
                  ? `대시보드 하나에 차트를 ${MAX_WIDGETS}개까지 배치할 수 있습니다.`
                  : `격자는 ${GRID_COLUMNS}칸입니다. 차트는 겹치지 않게 자동으로 정렬됩니다.`}
          </p>
          <div className="basis-full border-t border-border pt-3">
            <FilterSettings
              filters={filters}
              columns={filterColumns(tiles.map((tile) => tile.chart))}
              onChange={setFilters}
            />
          </div>
        </section>
      ) : null}

      {tiles.length === 0 ? (
        <EmptyState
          icon={LayoutDashboard}
          title="배치한 차트가 없습니다"
          description="위에서 저장한 차트를 골라 추가하면 이 대시보드에 배치됩니다."
        >
          <Link href="/charts/new" className={buttonVariants({ variant: "outline" })}>
            새 차트 만들기
          </Link>
        </EmptyState>
      ) : (
        <div
          ref={gridRef}
          role="list"
          aria-label="대시보드 차트"
          className="grid grid-cols-12"
          style={{
            gap: GAP,
            gridAutoRows: ROW_HEIGHT,
            // Reserve the rows so the page does not jump while a tile is dragged.
            minHeight: rows * ROW_HEIGHT + Math.max(rows - 1, 0) * GAP,
          }}
        >
          {tiles.map((tile) => (
            <article
              key={tile.key}
              role="listitem"
              aria-label={tile.chart.name}
              data-layout={`${tile.x},${tile.y},${tile.w},${tile.h}`}
              className="relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border/60 bg-card print:break-inside-avoid"
              style={{
                gridColumn: `${tile.x + 1} / span ${tile.w}`,
                gridRow: `${tile.y + 1} / span ${tile.h}`,
              }}
            >
              <header className="flex items-center gap-2 px-3 pt-2.5 pb-1">
                {editing ? (
                  <span
                    aria-hidden="true"
                    title="끌어서 옮기기"
                    className="-ml-1 flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing"
                    onPointerDown={(event) => beginDrag(event, tile.key, "move")}
                    onPointerMove={continueDrag}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                  >
                    <GripVertical className="size-4" />
                  </span>
                ) : null}
                <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
                  {editing ? (
                    tile.chart.name
                  ) : (
                    <Link
                      href={`/charts/${tile.chart.id}`}
                      className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      {tile.chart.name}
                    </Link>
                  )}
                </h2>
                <p className="shrink-0 truncate text-xs text-muted-foreground">
                  {tile.chart.source.dataset_name} v{tile.chart.source.version_number}
                </p>
              </header>
              <div className="flex min-h-0 flex-1 flex-col overflow-auto px-3 pb-2">
                <WidgetChart
                  dashboardId={saved.id}
                  chart={tile.chart}
                  display={tile.display}
                  // While editing, a tile may not be saved on the dashboard yet.
                  selections={editing ? [] : applied}
                  filters={saved.filters}
                />
              </div>
              {editing ? (
                <>
                  <TileToolbar
                    tile={tile}
                    onMove={(dx, dy) =>
                      setTiles((current) => moveTile(current, tile.key, dx, dy))
                    }
                    onResize={(dw, dh) =>
                      setTiles((current) => resizeTile(current, tile.key, dw, dh))
                    }
                    onToggleDisplay={() =>
                      setTiles((current) =>
                        current.map((item) =>
                          item.key === tile.key
                            ? {
                                ...item,
                                display: item.display === "table" ? "chart" : "table",
                              }
                            : item,
                        ),
                      )
                    }
                    onRemove={() =>
                      setTiles((current) =>
                        settle(current.filter((item) => item.key !== tile.key)),
                      )
                    }
                  />
                  <span
                    aria-hidden="true"
                    title="끌어서 크기 바꾸기"
                    className="absolute right-0 bottom-0 size-4 cursor-nwse-resize touch-none rounded-tl-md border-t border-l border-border bg-muted"
                    onPointerDown={(event) => beginDrag(event, tile.key, "resize")}
                    onPointerMove={continueDrag}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                  />
                </>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </>
  );
}

/** Charts of a dashboard that read an older version of their dataset, each once. */
export function outdatedCharts(dashboard: Dashboard): Chart[] {
  const seen = new Set<string>();
  return dashboard.widgets.flatMap(({ chart }) => {
    if (seen.has(chart.id) || chart.source.version_id === chart.source.latest_version_id) {
      return [];
    }
    seen.add(chart.id);
    return [chart];
  });
}

/**
 * "새 버전이 있는 차트" (T40): the charts on this dashboard whose dataset has
 * a newer version, and one button that moves those that fit. A chart that
 * does not fit the new columns stays and says why. Shown while the layout
 * has no unsaved changes, since the answer replaces what is on screen.
 */
function NewerVersions({
  dashboard,
  onUpdated,
}: {
  dashboard: Dashboard;
  onUpdated: (dashboard: Dashboard) => void;
}) {
  const headingId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<LatestVersionsResult | null>(null);
  const outdated = outdatedCharts(dashboard);

  async function move() {
    setBusy(true);
    setError(null);
    try {
      const answer = await moveChartsToLatest(dashboard.id);
      setResult(answer);
      onUpdated(answer.dashboard);
    } catch (caught) {
      setError(toApiError(caught));
    } finally {
      setBusy(false);
    }
  }

  if (outdated.length === 0 && result === null) {
    return null;
  }
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2 rounded-2xl border border-border/60 bg-card px-4 py-3"
    >
      {outdated.length > 0 ? (
        <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
          <div className="flex min-w-64 flex-1 flex-col gap-1">
            <h2 id={headingId} className="text-sm font-medium">
              새 버전이 있는 차트 {outdated.length}개
            </h2>
            <ul className="text-sm text-muted-foreground">
              {outdated.map((chart) => (
                <li key={chart.id}>
                  <span className="text-foreground">{chart.name}</span> ·{" "}
                  {chart.source.dataset_name} 버전 {chart.source.version_number} → 버전{" "}
                  {chart.source.latest_version_number}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              차트 자체가 바뀌므로 같은 차트를 쓰는 다른 대시보드에도 반영됩니다. 새 열과 맞지
              않는 차트는 그대로 둡니다.
            </p>
          </div>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void move()}>
            <RefreshCw aria-hidden="true" />
            {busy ? "바꾸는 중…" : "모두 최신 버전으로"}
          </Button>
        </div>
      ) : (
        <h2 id={headingId} className="sr-only">
          최신 버전으로 바꾼 결과
        </h2>
      )}
      {result !== null ? (
        <div role="status" className="flex flex-col gap-1 text-sm">
          <p>
            {result.updated_chart_ids.length > 0
              ? `차트 ${result.updated_chart_ids.length}개를 최신 버전으로 바꿨습니다.`
              : "바꾼 차트가 없습니다."}
          </p>
          {result.skipped.map((item) => (
            <p key={item.chart_id} className="text-warning">
              ‘{item.chart_name}’은(는) 그대로 두었습니다: {item.message}
              {item.details.length > 0
                ? ` (${item.details.map((detail) => detail.message).join(" ")})`
                : ""}
            </p>
          ))}
        </div>
      ) : null}
      {error !== null ? (
        <ErrorNotice title="차트를 최신 버전으로 바꾸지 못했습니다" error={error} />
      ) : null}
    </section>
  );
}

/** `/dashboards/[id]`: loads the dashboard, then shows it. */
export function DashboardScreen() {
  const { id } = useParams<{ id: string }>();
  const dashboard = useApiQuery(`dashboard:${id}`, (signal) => getDashboard(id, signal));

  if (dashboard.error) {
    return (
      <>
        <BackLink />
        <ErrorNotice
          title={
            dashboard.error.status === 404
              ? "대시보드를 찾을 수 없습니다"
              : "대시보드를 불러오지 못했습니다"
          }
          error={dashboard.error}
          onRetry={dashboard.error.status === 404 ? undefined : dashboard.reload}
        />
      </>
    );
  }
  if (dashboard.data === null) {
    return (
      <p role="status" className="py-16 text-center text-sm text-muted-foreground">
        대시보드를 불러오는 중입니다…
      </p>
    );
  }
  return <DashboardEditor key={dashboard.data.id} dashboard={dashboard.data} />;
}
