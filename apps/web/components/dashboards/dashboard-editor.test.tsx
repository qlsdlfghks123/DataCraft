import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DashboardEditor } from "@/components/dashboards/dashboard-editor";
import { DashboardsScreen } from "@/components/dashboards/dashboards-screen";
import { ApiError } from "@/lib/api/client";
import type { Chart, ChartData, Dashboard } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  listCharts: vi.fn(),
  getChartData: vi.fn(),
  getDashboard: vi.fn(),
  updateDashboard: vi.fn(),
  listDashboards: vi.fn(),
  createDashboard: vi.fn(),
  deleteDashboard: vi.fn(),
  moveChartsToLatest: vi.fn(),
  getWidgetData: vi.fn(),
  getFilterValues: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/lib/api/charts", () => ({
  listCharts: api.listCharts,
  getChartData: api.getChartData,
}));
vi.mock("@/lib/api/dashboards", () => ({
  getDashboard: api.getDashboard,
  updateDashboard: api.updateDashboard,
  listDashboards: api.listDashboards,
  createDashboard: api.createDashboard,
  deleteDashboard: api.deleteDashboard,
  moveChartsToLatest: api.moveChartsToLatest,
  getWidgetData: api.getWidgetData,
  getFilterValues: api.getFilterValues,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: api.push, replace: vi.fn() }),
  useParams: () => ({ id: "dash-1" }),
}));
vi.mock("@/components/charts/chart-canvas", () => ({
  ChartCanvas: ({ label }: { label: string }) => (
    <div role="img" aria-label={label} />
  ),
}));

function chart(id: string, name: string): Chart {
  return {
    id,
    name,
    chart_type: "bar",
    config: {
      chart_type: "bar",
      x: "region",
      y: { function: "count" },
      time_bucket: "none",
      sort: "value_desc",
      limit: 20,
    },
    source: {
      dataset_id: "d1",
      dataset_name: "shop",
      version_id: "v1",
      version_number: 1,
      row_count: 6,
      latest_version_id: "v1",
      latest_version_number: 1,
      columns: [
        { name: "region", type: "string" },
        { name: "amount", type: "integer" },
        { name: "sold_on", type: "date" },
      ],
    },
    created_at: "2026-11-14T00:00:00Z",
    updated_at: "2026-11-14T00:00:00Z",
  };
}

const SALES = chart("c1", "지역별 매출");
const TREND = chart("c2", "월별 매출");
const PRICES = chart("c3", "단가 분포");
const DATA: ChartData = {
  kind: "series",
  categories: ["서울"],
  values: [3],
  exact_values: ["3"],
  approximate: false,
  total_groups: 1,
  truncated: false,
  excluded_rows: 0,
  row_count: 6,
};

function dashboard(
  widgets: Dashboard["widgets"],
  filters: Dashboard["filters"] = [],
): Dashboard {
  return {
    id: "dash-1",
    name: "매출 현황",
    grid_columns: 12,
    widgets,
    filters,
    created_at: "2026-11-14T00:00:00Z",
    updated_at: "2026-11-14T00:00:00Z",
  };
}

// 지역별 매출 | 월별 매출
const TWO = dashboard([
  { id: "w1", chart: SALES, x: 0, y: 0, w: 6, h: 4, display: "chart" },
  { id: "w2", chart: TREND, x: 6, y: 0, w: 6, h: 4, display: "chart" },
]);

const tile = (name: string) => screen.getByRole("listitem", { name });
const layout = (name: string) => tile(name).getAttribute("data-layout");
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const saveButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: /^저장/ });

beforeEach(() => {
  for (const mock of Object.values(api)) {
    mock.mockReset();
  }
  api.listCharts.mockResolvedValue({
    items: [SALES, TREND, PRICES],
    total: 3,
    offset: 0,
    limit: 1000,
  });
  api.getChartData.mockResolvedValue(DATA);
});

describe("DashboardEditor", () => {
  it("shows every chart in its saved place", async () => {
    render(<DashboardEditor dashboard={TWO} />);

    expect(layout("지역별 매출")).toBe("0,0,6,4");
    expect(layout("월별 매출")).toBe("6,0,6,4");
    expect(tile("월별 매출").style.gridColumn).toBe("7 / span 6");
    expect(tile("월별 매출").style.gridRow).toBe("1 / span 4");
    expect(
      await screen.findAllByRole("img", { name: "막대 차트: region별 행 수" }),
    ).toHaveLength(2);
    expect(api.getChartData).toHaveBeenCalledWith("c1", expect.anything());
    // Not in edit mode: the charts link to their editors and nothing can be moved.
    expect(
      within(tile("지역별 매출"))
        .getByRole("link", { name: "지역별 매출" })
        .getAttribute("href"),
    ).toBe("/charts/c1");
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(screen.getByText("차트 2개")).toBeTruthy();
  });

  it("moves and resizes tiles with the buttons, keeping the layout free of overlaps", async () => {
    render(<DashboardEditor dashboard={TWO} />);
    press("편집");

    press("지역별 매출 너비 늘리기");
    expect(layout("지역별 매출")).toBe("0,0,7,4");
    // The neighbour made room by dropping below.
    expect(layout("월별 매출")).toBe("6,4,6,4");

    press("월별 매출 위로 이동");
    expect(layout("월별 매출")).toBe("6,0,6,4");
    expect(layout("지역별 매출")).toBe("0,4,7,4");

    press("월별 매출 왼쪽으로 이동");
    press("월별 매출 높이 줄이기");
    expect(layout("월별 매출")).toBe("5,0,6,3");
    expect(layout("지역별 매출")).toBe("0,3,7,4");
    expect(within(tile("월별 매출")).getByText("6×3칸")).toBeTruthy();
    expect(screen.getByText("저장하지 않은 변경 사항이 있습니다")).toBeTruthy();
  });

  it("adds a saved chart in the first free place and removes one", async () => {
    render(<DashboardEditor dashboard={TWO} />);
    press("편집");
    await screen.findByRole("option", { name: "단가 분포 · 막대" });

    fireEvent.change(screen.getByLabelText("추가할 차트"), {
      target: { value: "c3" },
    });
    press("차트 추가");

    expect(layout("단가 분포")).toBe("0,4,6,4");

    press("지역별 매출 대시보드에서 빼기");
    expect(screen.queryByRole("listitem", { name: "지역별 매출" })).toBeNull();
    // The chart below moves up into the freed space.
    expect(layout("단가 분포")).toBe("0,0,6,4");
    expect(layout("월별 매출")).toBe("6,0,6,4");
  });

  it("saves the whole layout and then shows it as saved", async () => {
    api.updateDashboard.mockImplementation(
      (_id: string, changes: { name: string; widgets: Dashboard["widgets"] }) =>
        Promise.resolve({
          ...TWO,
          name: changes.name,
          widgets: [
            {
              id: "w9",
              chart: TREND,
              x: 0,
              y: 0,
              w: 12,
              h: 4,
              display: "chart",
            },
            {
              id: "w8",
              chart: SALES,
              x: 0,
              y: 4,
              w: 6,
              h: 4,
              display: "chart",
            },
          ],
        }),
    );
    render(<DashboardEditor dashboard={TWO} />);
    press("편집");
    expect(saveButton().disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("대시보드 이름"), {
      target: { value: " 분기 매출 " },
    });
    for (let step = 0; step < 6; step += 1) {
      press("월별 매출 왼쪽으로 이동");
    }
    for (let step = 0; step < 6; step += 1) {
      press("월별 매출 너비 늘리기");
    }
    fireEvent.click(saveButton());

    await screen.findByText("저장됨");
    expect(api.updateDashboard).toHaveBeenCalledWith("dash-1", {
      name: "분기 매출",
      widgets: [
        { chart_id: "c1", x: 0, y: 4, w: 6, h: 4, display: "chart" },
        { chart_id: "c2", x: 0, y: 0, w: 12, h: 4, display: "chart" },
      ],
      filters: [],
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "분기 매출" }),
    ).toBeTruthy();
    expect(layout("월별 매출")).toBe("0,0,12,4");
    expect(saveButton().disabled).toBe(true);
  });

  it("discards unsaved changes on request", async () => {
    render(<DashboardEditor dashboard={TWO} />);
    press("편집");
    press("지역별 매출 대시보드에서 빼기");
    press("월별 매출 높이 늘리기");

    press("변경 취소");

    expect(layout("지역별 매출")).toBe("0,0,6,4");
    expect(layout("월별 매출")).toBe("6,0,6,4");
    expect(screen.getByText("저장됨")).toBeTruthy();
    expect(api.updateDashboard).not.toHaveBeenCalled();
  });

  it("keeps the edited layout and shows the reason when saving fails", async () => {
    api.updateDashboard.mockRejectedValue(
      new ApiError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "대시보드 배치가 올바르지 않습니다.",
        details: [
          { field: "widgets.1.chart_id", message: "차트를 찾을 수 없습니다." },
        ],
      }),
    );
    render(<DashboardEditor dashboard={TWO} />);
    press("편집");
    press("월별 매출 높이 늘리기");

    fireEvent.click(saveButton());

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("차트를 찾을 수 없습니다.")).toBeTruthy();
    expect(layout("월별 매출")).toBe("6,0,6,5");
    expect(saveButton().disabled).toBe(false);
  });

  it("opens an empty dashboard ready for its first chart", async () => {
    render(<DashboardEditor dashboard={dashboard([])} />);

    expect(screen.getByText("배치한 차트가 없습니다")).toBeTruthy();
    await screen.findByRole("option", { name: "지역별 매출 · 막대" });
    fireEvent.change(screen.getByLabelText("추가할 차트"), {
      target: { value: "c1" },
    });
    press("차트 추가");

    expect(layout("지역별 매출")).toBe("0,0,6,4");
  });

  it("says so when there are no saved charts to add", async () => {
    api.listCharts.mockResolvedValue({
      items: [],
      total: 0,
      offset: 0,
      limit: 1000,
    });
    render(<DashboardEditor dashboard={dashboard([])} />);

    expect(await screen.findByText(/저장한 차트가 없습니다/)).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "차트 추가" })
        .disabled,
    ).toBe(true);
  });
});

describe("DashboardEditor (unsaved edits)", () => {
  const DRAFT_KEY = "datacraft:draft:dashboard:dash-1";

  async function rearrange() {
    press("편집");
    press("지역별 매출 대시보드에서 빼기");
    press("월별 매출 높이 늘리기");
    await waitFor(() =>
      expect(window.localStorage.getItem(DRAFT_KEY)).not.toBeNull(),
    );
  }

  it("restores an unsaved layout after the screen was left, and can still add charts", async () => {
    const first = render(<DashboardEditor dashboard={TWO} />);
    await rearrange();
    first.unmount();

    render(<DashboardEditor dashboard={TWO} />);
    const notice = await screen.findByRole("region", {
      name: "저장하지 않은 편집 내용",
    });
    fireEvent.click(within(notice).getByRole("button", { name: "복구" }));

    expect(screen.queryByRole("listitem", { name: "지역별 매출" })).toBeNull();
    expect(layout("월별 매출")).toBe("6,0,6,5");
    expect(screen.getByText("저장하지 않은 변경 사항이 있습니다")).toBeTruthy();
    // Restored in edit mode; a chart added now gets a key of its own.
    await screen.findByRole("option", { name: "단가 분포 · 막대" });
    fireEvent.change(screen.getByLabelText("추가할 차트"), {
      target: { value: "c3" },
    });
    press("차트 추가");
    expect(tile("단가 분포")).toBeTruthy();
  });

  it("says when the saved dashboard changed after the draft was made", async () => {
    const first = render(<DashboardEditor dashboard={TWO} />);
    await rearrange();
    first.unmount();

    render(
      <DashboardEditor
        dashboard={{ ...TWO, updated_at: "2026-11-20T00:00:00Z" }}
      />,
    );

    expect(
      await screen.findByText(/그 뒤에 저장된 내용이 바뀌었습니다/),
    ).toBeTruthy();
  });

  it("asks before leaving, and discarding forgets the draft", async () => {
    render(<DashboardEditor dashboard={TWO} />);
    await rearrange();

    fireEvent.click(screen.getByRole("link", { name: "대시보드 목록" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "변경 버리고 이동" }),
    );

    expect(api.push).toHaveBeenCalledWith("/dashboards");
    expect(api.updateDashboard).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
    // The screen may be kept for a quick return: it shows the saved layout again.
    expect(layout("지역별 매출")).toBe("0,0,6,4");
    expect(screen.getByText("저장됨")).toBeTruthy();
  });
});

describe("DashboardsScreen", () => {
  it("creates a dashboard and opens it", async () => {
    api.listDashboards.mockResolvedValue({
      items: [],
      total: 0,
      offset: 0,
      limit: 1000,
    });
    api.createDashboard.mockResolvedValue(dashboard([]));
    render(<DashboardsScreen />);
    expect(await screen.findByText("대시보드가 없습니다")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("대시보드 이름"), {
      target: { value: " 매출 현황 " },
    });
    press("만들기");

    await waitFor(() =>
      expect(api.push).toHaveBeenCalledWith("/dashboards/dash-1"),
    );
    expect(api.createDashboard).toHaveBeenCalledWith("매출 현황");
  });

  it("lists dashboards and deletes one only after a second confirmation", async () => {
    api.listDashboards.mockResolvedValue({
      items: [
        {
          id: "dash-1",
          name: "매출 현황",
          widget_count: 3,
          created_at: "2026-11-14T00:00:00Z",
          updated_at: "2026-11-14T00:00:00Z",
        },
      ],
      total: 1,
      offset: 0,
      limit: 1000,
    });
    api.deleteDashboard.mockResolvedValue(undefined);
    render(<DashboardsScreen />);

    const link = await screen.findByRole("link", { name: "매출 현황" });
    expect(link.getAttribute("href")).toBe("/dashboards/dash-1");

    press("매출 현황 삭제");
    expect(api.deleteDashboard).not.toHaveBeenCalled();
    press("매출 현황 삭제 확인");

    await waitFor(() =>
      expect(api.deleteDashboard).toHaveBeenCalledWith("dash-1"),
    );
    await waitFor(() => expect(api.listDashboards).toHaveBeenCalledTimes(2));
  });
});

describe("DashboardEditor newer versions (T40)", () => {
  const OLD_SALES: Chart = {
    ...SALES,
    source: {
      ...SALES.source,
      latest_version_id: "v2",
      latest_version_number: 2,
    },
  };
  const OLD_TREND: Chart = {
    ...TREND,
    source: {
      ...TREND.source,
      latest_version_id: "v2",
      latest_version_number: 2,
    },
  };
  const OUTDATED = dashboard([
    { id: "w1", chart: OLD_SALES, x: 0, y: 0, w: 6, h: 4, display: "chart" },
    { id: "w2", chart: OLD_TREND, x: 6, y: 0, w: 6, h: 4, display: "chart" },
    { id: "w3", chart: OLD_SALES, x: 0, y: 4, w: 6, h: 4, display: "chart" },
  ]);

  it("lists each chart on an older version once and moves those that fit", async () => {
    const moved: Chart = {
      ...OLD_SALES,
      updated_at: "2026-11-15T00:00:00Z",
      source: { ...OLD_SALES.source, version_id: "v2", version_number: 2 },
    };
    api.moveChartsToLatest.mockResolvedValue({
      updated_chart_ids: ["c1"],
      skipped: [
        {
          chart_id: "c2",
          chart_name: "월별 매출",
          message: "최신 버전의 열이 차트 설정과 맞지 않습니다.",
          details: [{ field: "x", message: "‘sold_on’ 열이 없습니다." }],
        },
      ],
      dashboard: dashboard([
        { id: "w1", chart: moved, x: 0, y: 0, w: 6, h: 4, display: "chart" },
        {
          id: "w2",
          chart: OLD_TREND,
          x: 6,
          y: 0,
          w: 6,
          h: 4,
          display: "chart",
        },
        { id: "w3", chart: moved, x: 0, y: 4, w: 6, h: 4, display: "chart" },
      ]),
    });
    render(<DashboardEditor dashboard={OUTDATED} />);

    const notice = screen.getByRole("region", {
      name: "새 버전이 있는 차트 2개",
    });
    expect(
      within(notice)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "지역별 매출 · shop 버전 1 → 버전 2",
      "월별 매출 · shop 버전 1 → 버전 2",
    ]);

    fireEvent.click(
      within(notice).getByRole("button", { name: "모두 최신 버전으로" }),
    );

    expect(
      await screen.findByText("차트 1개를 최신 버전으로 바꿨습니다."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "‘월별 매출’은(는) 그대로 두었습니다: 최신 버전의 열이 차트 설정과 맞지 않습니다. (‘sold_on’ 열이 없습니다.)",
      ),
    ).toBeTruthy();
    expect(api.moveChartsToLatest).toHaveBeenCalledWith("dash-1");
    expect(
      screen.getByRole("region", { name: "새 버전이 있는 차트 1개" }),
    ).toBeTruthy();
  });

  it("offers nothing while every chart reads its latest version, or while editing", async () => {
    const { unmount } = render(<DashboardEditor dashboard={TWO} />);
    expect(
      screen.queryByRole("region", { name: /새 버전이 있는 차트/ }),
    ).toBeNull();
    unmount();

    render(<DashboardEditor dashboard={OUTDATED} />);
    press("편집");
    expect(
      screen.queryByRole("region", { name: /새 버전이 있는 차트/ }),
    ).toBeNull();
  });
});

describe("shared filters and table widgets (T43)", () => {
  const FILTERED = dashboard(
    [
      { id: "w1", chart: SALES, x: 0, y: 0, w: 6, h: 4, display: "table" },
      { id: "w2", chart: TREND, x: 6, y: 0, w: 6, h: 4, display: "chart" },
    ],
    [
      { id: "p", column: "sold_on", kind: "date_range", label: "기간" },
      { id: "r", column: "region", kind: "values", label: "" },
    ],
  );

  it("shows a table widget as a table", async () => {
    render(<DashboardEditor dashboard={FILTERED} />);

    expect(await within(tile("지역별 매출")).findByRole("table")).toBeTruthy();
    expect(within(tile("지역별 매출")).queryByRole("img")).toBeNull();
    expect(await within(tile("월별 매출")).findByRole("img")).toBeTruthy();
  });

  it("applies chosen filters to every chart and says which did not fit", async () => {
    api.getWidgetData.mockResolvedValue({
      data: DATA,
      filters: [
        {
          filter_id: "p",
          state: "no_column",
          message: "이 차트의 데이터에는 ‘sold_on’ 열이 없습니다.",
        },
        { filter_id: "r", state: "applied", message: null },
      ],
    });
    api.getFilterValues.mockResolvedValue({
      filter_id: "r",
      values: ["서울", "부산"],
      truncated: false,
    });
    render(<DashboardEditor dashboard={FILTERED} />);

    fireEvent.change(screen.getByLabelText("기간 시작"), {
      target: { value: "2026-01-01" },
    });
    press("region 값 고르기");
    fireEvent.click(await screen.findByRole("checkbox", { name: "부산" }));
    expect(api.getWidgetData).not.toHaveBeenCalled();
    press("적용");

    await waitFor(() =>
      expect(api.getWidgetData).toHaveBeenCalledWith(
        "dash-1",
        "c1",
        [
          { filter_id: "p", min: "2026-01-01", max: null },
          { filter_id: "r", values: ["부산"] },
        ],
        expect.anything(),
      ),
    );
    expect(
      await screen.findAllByText(
        /‘기간’ 필터는 적용하지 않았습니다\. 이 차트의 데이터에는/,
      ),
    ).toHaveLength(2);

    // The printed page says which filters narrowed it (T44).
    expect(
      screen.getByText("적용한 필터 · 기간: 2026-01-01 이상 · region: 부산"),
    ).toBeTruthy();

    press("초기화");
    await waitFor(() =>
      expect(screen.queryByText(/필터는 적용하지 않았습니다/)).toBeNull(),
    );
    expect(
      screen.getByText("필터를 적용하지 않은 전체 데이터입니다."),
    ).toBeTruthy();
  });

  it("prints the dashboard and offers each chart as an image (T44)", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<DashboardEditor dashboard={TWO} />);

    expect(
      await screen.findByRole("button", { name: "지역별 매출 이미지로 저장" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "월별 매출 이미지로 저장" }),
    ).toBeTruthy();
    press("인쇄 · PDF");
    expect(print).toHaveBeenCalledTimes(1);

    // Nothing to print while editing.
    press("편집");
    expect(screen.queryByRole("button", { name: "인쇄 · PDF" })).toBeNull();
    print.mockRestore();
  });

  it("saves filters and table display from the editor", async () => {
    api.updateDashboard.mockImplementation(
      async (_id: string, changes: Partial<Dashboard>) => ({
        ...TWO,
        widgets: TWO.widgets.map((widget, index) => ({
          ...widget,
          display: changes.widgets?.[index]?.display ?? "chart",
        })),
        filters: changes.filters ?? [],
      }),
    );
    render(<DashboardEditor dashboard={TWO} />);
    press("편집");

    press("필터 추가");
    press("월별 매출 표로 보이기");
    fireEvent.click(saveButton());

    await screen.findByText("저장됨");
    expect(api.updateDashboard).toHaveBeenCalledWith("dash-1", {
      name: "매출 현황",
      widgets: [
        { chart_id: "c1", x: 0, y: 0, w: 6, h: 4, display: "chart" },
        { chart_id: "c2", x: 6, y: 0, w: 6, h: 4, display: "table" },
      ],
      filters: [{ id: "f1", column: "region", kind: "values", label: "" }],
    });
  });
});
