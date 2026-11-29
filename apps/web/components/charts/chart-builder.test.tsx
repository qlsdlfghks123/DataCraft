import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ChartBuilder } from "@/components/charts/chart-builder";
import { ChartsScreen } from "@/components/charts/charts-screen";
import { ApiError } from "@/lib/api/client";
import type {
  Chart,
  ChartData,
  DatasetDetail,
  DatasetList,
  DatasetVersion,
} from "@/lib/types/api";

const api = vi.hoisted(() => ({
  listDatasets: vi.fn(),
  getDataset: vi.fn(),
  listCharts: vi.fn(),
  getChart: vi.fn(),
  createChart: vi.fn(),
  updateChart: vi.fn(),
  deleteChart: vi.fn(),
  previewChart: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/lib/api/datasets", () => ({
  listDatasets: api.listDatasets,
  getDataset: api.getDataset,
}));
vi.mock("@/lib/api/charts", () => ({
  listCharts: api.listCharts,
  getChart: api.getChart,
  createChart: api.createChart,
  updateChart: api.updateChart,
  deleteChart: api.deleteChart,
  previewChart: api.previewChart,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: api.replace, push: api.push }),
  useParams: () => ({ id: "chart-1" }),
}));
// The drawing needs a real browser; what is drawn is covered by option.test.ts.
vi.mock("@/components/charts/chart-canvas", () => ({
  ChartCanvas: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));

function version(id: string, number: number): DatasetVersion {
  const names: [string, DatasetVersion["columns"][number]["type"]][] = [
    ["region", "string"],
    ["amount", "integer"],
    ["price", "float"],
    ["sold_on", "date"],
  ];
  return {
    id,
    dataset_id: "d1",
    version_number: number,
    row_count: 6,
    column_count: names.length,
    columns: names.map(([name, type], position) => ({
      name,
      original_name: name,
      position,
      type,
      null_count: 0,
    })),
    warnings: [],
    source: {},
    content_sha256: null,
    source_file: null,
    parent_version_id: null,
    created_at: "2026-11-13T00:00:00Z",
  };
}

const V2 = version("v2", 2);
const V1 = version("v1", 1);
const DATASETS: DatasetList = {
  items: [
    {
      id: "d1",
      name: "shop",
      description: "",
      created_at: "2026-11-13T00:00:00Z",
      version_count: 2,
      latest_version: V2,
    },
  ],
  total: 1,
  offset: 0,
  limit: 1000,
};
const DETAIL: DatasetDetail = {
  id: "d1",
  name: "shop",
  description: "",
  created_at: "2026-11-13T00:00:00Z",
  versions: [V2, V1],
};
const SERIES: ChartData = {
  kind: "series",
  categories: ["서울", "부산"],
  values: [1500, 1250],
  exact_values: ["1500", "1250"],
  approximate: false,
  total_groups: 2,
  truncated: false,
  excluded_rows: 0,
  row_count: 6,
};

function savedChart(overrides: Partial<Chart> = {}): Chart {
  return {
    id: "chart-1",
    name: "지역별 매출",
    chart_type: "bar",
    config: {
      chart_type: "bar",
      x: "region",
      y: { function: "sum", column: "amount" },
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
      latest_version_id: "v2",
      latest_version_number: 2,
      columns: [],
    },
    created_at: "2026-11-13T00:00:00Z",
    updated_at: "2026-11-13T00:00:00Z",
    ...overrides,
  };
}

const form = () => screen.getByRole("form", { name: "차트 설정" });
const field = (label: string) => within(form()).getByLabelText(label);
const saveButton = () => screen.getByRole<HTMLButtonElement>("button", { name: /^저장( 중…)?$/ });

function choose(label: string, value: string) {
  fireEvent.change(field(label), { target: { value } });
}

beforeEach(() => {
  for (const mock of Object.values(api)) {
    mock.mockReset();
  }
  api.listDatasets.mockResolvedValue(DATASETS);
  api.getDataset.mockResolvedValue(DETAIL);
  api.previewChart.mockResolvedValue(SERIES);
});

describe("ChartBuilder (new chart)", () => {
  async function pickDataset() {
    render(<ChartBuilder chart={null} />);
    await screen.findByRole("option", { name: "shop" });
    choose("데이터셋", "d1");
    await screen.findByLabelText("가로축 열");
  }

  it("starts from the newest version of the chosen dataset", async () => {
    await pickDataset();

    expect((field("버전") as HTMLSelectElement).value).toBe("v2");
    expect(screen.getByText("가로축 열을 선택해 주세요.")).toBeTruthy();
    expect(api.previewChart).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(true);
  });

  it("previews a bar chart once its settings are complete", async () => {
    await pickDataset();

    choose("가로축 열", "region");

    expect(
      await screen.findByRole("img", { name: "막대 차트: region별 행 수" }),
    ).toBeTruthy();
    expect(api.previewChart).toHaveBeenLastCalledWith(
      "v2",
      {
        chart_type: "bar",
        x: "region",
        y: { function: "count" },
        time_bucket: "none",
        sort: "value_desc",
        limit: 20,
      },
      expect.anything(),
    );

    choose("값", "sum");
    expect(await screen.findByText("값 열을 선택해 주세요.")).toBeTruthy();
    choose("값 열", "amount");
    await screen.findByRole("img", { name: "막대 차트: region별 amount 합계" });
  });

  it("offers only columns that fit the role", async () => {
    await pickDataset();
    choose("값", "sum");

    const options = (label: string) =>
      within(field(label))
        .getAllByRole("option")
        .map((option) => option.textContent);

    expect(options("가로축 열")).toEqual([
      "열 선택",
      "region · 문자열",
      "amount · 정수",
      "price · 실수",
      "sold_on · 날짜",
    ]);
    expect(options("값 열")).toEqual(["열 선택", "amount · 정수", "price · 실수"]);

    fireEvent.click(screen.getByRole("radio", { name: "선" }));
    expect(options("가로축 열")).toEqual([
      "열 선택",
      "amount · 정수",
      "price · 실수",
      "sold_on · 날짜",
    ]);
  });

  it("enables the time unit only for a date column", async () => {
    await pickDataset();

    choose("가로축 열", "region");
    expect((field("기간 단위") as HTMLSelectElement).disabled).toBe(true);

    choose("가로축 열", "sold_on");
    expect((field("기간 단위") as HTMLSelectElement).disabled).toBe(false);
    choose("기간 단위", "month");

    await waitFor(() =>
      expect(api.previewChart).toHaveBeenLastCalledWith(
        "v2",
        expect.objectContaining({ x: "sold_on", time_bucket: "month" }),
        expect.anything(),
      ),
    );
  });

  it("switches between chart types and keeps what was chosen", async () => {
    await pickDataset();
    choose("가로축 열", "amount");

    fireEvent.click(screen.getByRole("radio", { name: "산점도" }));
    expect((field("가로축 열") as HTMLSelectElement).value).toBe("amount");
    choose("세로축 열", "price");
    await waitFor(() =>
      expect(api.previewChart).toHaveBeenLastCalledWith(
        "v2",
        { chart_type: "scatter", x: "amount", y: "price", max_points: 1000 },
        expect.anything(),
      ),
    );

    fireEvent.click(screen.getByRole("radio", { name: "히스토그램" }));
    choose("분포를 볼 열", "price");
    fireEvent.change(field("구간 수"), { target: { value: "8" } });
    await waitFor(() =>
      expect(api.previewChart).toHaveBeenLastCalledWith(
        "v2",
        { chart_type: "histogram", column: "price", bins: 8 },
        expect.anything(),
      ),
    );

    fireEvent.change(field("구간 수"), { target: { value: "500" } });
    expect(
      await screen.findByText("구간 수는 2 이상 100 이하의 정수여야 합니다."),
    ).toBeTruthy();
  });

  it("saves a named chart and opens it", async () => {
    api.createChart.mockResolvedValue(savedChart({ id: "new-id" }));
    await pickDataset();
    choose("가로축 열", "region");
    await screen.findByRole("img");
    expect(saveButton().disabled).toBe(true);

    fireEvent.change(field("차트 이름"), { target: { value: "  지역별 건수 " } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(api.replace).toHaveBeenCalledWith("/charts/new-id"));
    expect(api.createChart).toHaveBeenCalledWith({
      name: "지역별 건수",
      datasetVersionId: "v2",
      config: expect.objectContaining({ chart_type: "bar", x: "region" }),
    });
  });

  it("shows the server's reason when saving fails", async () => {
    api.createChart.mockRejectedValue(
      new ApiError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "차트 설정이 데이터셋과 맞지 않습니다.",
        details: [{ field: "config.x", message: "‘region’ 열이 데이터셋에 없습니다." }],
      }),
    );
    await pickDataset();
    choose("가로축 열", "region");
    fireEvent.change(field("차트 이름"), { target: { value: "차트" } });
    await screen.findByRole("img");

    fireEvent.click(saveButton());

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("‘region’ 열이 데이터셋에 없습니다.")).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
  });

  it("shows notes about what the chart leaves out, and a table of its values", async () => {
    api.previewChart.mockResolvedValue({
      ...SERIES,
      truncated: true,
      total_groups: 40,
    } satisfies ChartData);
    await pickDataset();

    choose("가로축 열", "region");

    expect(await screen.findByText("그룹 40개 중 2개만 표시했습니다.")).toBeTruthy();
    const table = screen.getByRole("table", { name: "region별 행 수 값 표" });
    expect(within(table).getByText("서울")).toBeTruthy();
    expect(within(table).getByText("1,500")).toBeTruthy();
  });
});

describe("ChartBuilder (saved chart)", () => {
  it("opens with the saved settings and nothing to save", async () => {
    render(<ChartBuilder chart={savedChart()} />);

    await screen.findByRole("img", { name: "막대 차트: region별 amount 합계" });
    expect((field("차트 이름") as HTMLInputElement).value).toBe("지역별 매출");
    expect((field("데이터셋") as HTMLSelectElement).value).toBe("d1");
    expect((field("버전") as HTMLSelectElement).value).toBe("v1");
    expect((field("값 열") as HTMLSelectElement).value).toBe("amount");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "막대" }).checked).toBe(true);
    expect(screen.getByText("저장됨")).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    expect(api.previewChart).toHaveBeenLastCalledWith(
      "v1",
      savedChart().config,
      expect.anything(),
    );
  });

  it("opens a saved row-count chart with nothing to save and nothing to keep", async () => {
    // Regression: the server returns column null for a count and the form
    // leaves it out; that used to read as an unsaved change.
    const counting = savedChart({
      config: {
        chart_type: "bar",
        x: "region",
        y: { function: "count", column: null },
        time_bucket: "none",
        sort: "value_desc",
        limit: 20,
      },
    });
    render(<ChartBuilder chart={counting} />);

    // Also while the dataset is still loading, nothing counts as changed.
    expect(screen.getByText("저장됨")).toBeTruthy();
    await screen.findByRole("img", { name: "막대 차트: region별 행 수" });
    expect(screen.getByText("저장됨")).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(window.localStorage.getItem("datacraft:draft:chart:chart-1")).toBeNull();
  });

  it("stays on its version until the user moves it to the newest one", async () => {
    api.updateChart.mockImplementation((_id: string, changes: { name: string }) =>
      Promise.resolve(
        savedChart({
          name: changes.name,
          source: { ...savedChart().source, version_id: "v2", version_number: 2 },
        }),
      ),
    );
    render(<ChartBuilder chart={savedChart()} />);
    await screen.findByText("더 새로운 버전(버전 2)이 있습니다.");

    fireEvent.click(screen.getByRole("button", { name: "최신 버전 사용" }));

    expect((field("버전") as HTMLSelectElement).value).toBe("v2");
    expect(screen.getByText("저장하지 않은 변경 사항이 있습니다")).toBeTruthy();
    fireEvent.click(saveButton());

    await screen.findByText("저장됨");
    expect(api.updateChart).toHaveBeenCalledWith("chart-1", {
      name: "지역별 매출",
      datasetVersionId: "v2",
      config: savedChart().config,
    });
    expect(api.createChart).not.toHaveBeenCalled();
  });
});

describe("ChartBuilder (preview while recomputing)", () => {
  // Review case (2026-11-16): a slow answer for new settings used to leave the
  // previous numbers drawn under the new settings (sum 1,000 shown as "평균").
  function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function series(values: number[]): ChartData {
    return {
      ...SERIES,
      categories: ["서울"],
      values,
      exact_values: values.map(() => null),
      total_groups: 1,
    } as ChartData;
  }

  const table = (name: string) => screen.queryByRole("table", { name });
  const waiting = () => screen.queryByText(/바뀐 설정으로 다시 계산하는 중입니다/);

  it("keeps drawing the previous result with its own settings until the new one arrives", async () => {
    api.previewChart.mockResolvedValueOnce(series([1000]));
    render(<ChartBuilder chart={savedChart()} />);
    const sumTable = await screen.findByRole("table", { name: "region별 amount 합계 값 표" });
    expect(within(sumTable).getByText("1,000")).toBeTruthy();

    const slow = deferred<ChartData>();
    api.previewChart.mockReturnValueOnce(slow.promise);
    choose("값", "mean");

    // New settings, old answer: the old answer keeps its old label.
    expect(await screen.findByText(/바뀐 설정으로 다시 계산하는 중입니다/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "막대 차트: region별 amount 합계" })).toBeTruthy();
    expect(table("region별 amount 평균 값 표")).toBeNull();
    expect(within(table("region별 amount 합계 값 표") as HTMLElement).getByText("1,000")).toBeTruthy();

    slow.resolve(series([5]));

    const meanTable = await screen.findByRole("table", { name: "region별 amount 평균 값 표" });
    expect(within(meanTable).getByText("5")).toBeTruthy();
    expect(screen.queryByRole("img", { name: "막대 차트: region별 amount 합계" })).toBeNull();
    expect(waiting()).toBeNull();
  });

  it("never pairs another version's data with the new version", async () => {
    api.previewChart.mockResolvedValueOnce(series([1000]));
    render(<ChartBuilder chart={savedChart()} />);
    await screen.findByRole("table", { name: "region별 amount 합계 값 표" });

    const slow = deferred<ChartData>();
    api.previewChart.mockReturnValueOnce(slow.promise);
    fireEvent.click(await screen.findByRole("button", { name: "최신 버전 사용" }));

    expect(await screen.findByText(/바뀐 설정으로 다시 계산하는 중입니다/)).toBeTruthy();
    slow.resolve(series([7]));
    await waitFor(() => expect(waiting()).toBeNull());
    expect(api.previewChart).toHaveBeenLastCalledWith("v2", savedChart().config, expect.anything());
    const latest = screen.getByRole("table", { name: "region별 amount 합계 값 표" });
    expect(within(latest).getByText("7")).toBeTruthy();
  });

  it("does not draw bar data as a scatter plot while the scatter data loads", async () => {
    api.previewChart.mockResolvedValueOnce(series([1000]));
    render(<ChartBuilder chart={savedChart()} />);
    await screen.findByRole("img", { name: "막대 차트: region별 amount 합계" });

    const slow = deferred<ChartData>();
    api.previewChart.mockReturnValue(slow.promise);
    fireEvent.click(screen.getByRole("radio", { name: "산점도" }));
    choose("가로축 열", "amount");
    choose("세로축 열", "price");

    expect(await screen.findByText(/바뀐 설정으로 다시 계산하는 중입니다/)).toBeTruthy();
    expect(screen.queryByRole("img", { name: /산점도/ })).toBeNull();

    slow.resolve({
      kind: "points",
      points: [[1200, 1.5]],
      exact_points: [["1200", null]],
      approximate: false,
      valid_rows: 1,
      sampled: false,
      row_count: 6,
    });
    expect(await screen.findByRole("img", { name: /산점도 차트/ })).toBeTruthy();
    expect(screen.queryByRole("img", { name: /막대 차트/ })).toBeNull();
  });
});

describe("ChartBuilder (unsaved edits)", () => {
  const DRAFT_KEY = "datacraft:draft:chart:chart-1";
  const notice = () => screen.findByRole("region", { name: "저장하지 않은 편집 내용" });

  async function editName(value: string) {
    await screen.findByRole("img", { name: "막대 차트: region별 amount 합계" });
    fireEvent.change(field("차트 이름"), { target: { value } });
    await waitFor(() => expect(window.localStorage.getItem(DRAFT_KEY)).toContain(value));
  }

  it("keeps unsaved edits in this browser and restores them on the next visit", async () => {
    const first = render(<ChartBuilder chart={savedChart()} />);
    await editName("고친 이름");
    first.unmount();

    render(<ChartBuilder chart={savedChart()} />);
    fireEvent.click(within(await notice()).getByRole("button", { name: "복구" }));

    expect((field("차트 이름") as HTMLInputElement).value).toBe("고친 이름");
    expect(screen.getByText("저장하지 않은 변경 사항이 있습니다")).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
  });

  it("throws a kept draft away on request", async () => {
    const first = render(<ChartBuilder chart={savedChart()} />);
    await editName("버릴 이름");
    first.unmount();

    render(<ChartBuilder chart={savedChart()} />);
    fireEvent.click(within(await notice()).getByRole("button", { name: "버리기" }));

    expect(screen.queryByRole("region", { name: "저장하지 않은 편집 내용" })).toBeNull();
    expect((field("차트 이름") as HTMLInputElement).value).toBe("지역별 매출");
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it("forgets the draft once the chart is saved", async () => {
    api.updateChart.mockImplementation((_id: string, changes: { name: string }) =>
      Promise.resolve(savedChart({ name: changes.name, updated_at: "2026-11-20T00:00:00Z" })),
    );
    render(<ChartBuilder chart={savedChart()} />);
    await editName("저장할 이름");

    fireEvent.click(saveButton());

    await screen.findByText("저장됨");
    await waitFor(() => expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull());
  });

  it("asks before leaving with unsaved edits, then saves and goes", async () => {
    api.updateChart.mockImplementation((_id: string, changes: { name: string }) =>
      Promise.resolve(savedChart({ name: changes.name })),
    );
    render(<ChartBuilder chart={savedChart()} />);
    await editName("떠나기 전 이름");

    fireEvent.click(screen.getByRole("link", { name: "차트 목록" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "저장하고 이동" }));

    await waitFor(() => expect(api.push).toHaveBeenCalledWith("/charts"));
    expect(api.updateChart).toHaveBeenCalledWith("chart-1", {
      name: "떠나기 전 이름",
      datasetVersionId: "v1",
      config: savedChart().config,
    });
  });

  it("does not ask when a new chart has nothing in it yet", async () => {
    render(<ChartBuilder chart={null} />);
    await screen.findByRole("option", { name: "shop" });

    const link = screen.getByRole("link", { name: "차트 목록" });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    // Stop the click before the link's own router handling, which needs a real app.
    link.addEventListener("click", (event) => event.preventDefault(), { once: true });
    link.dispatchEvent(click);

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(window.localStorage.getItem("datacraft:draft:chart:new")).toBeNull();
  });
});

describe("ChartsScreen", () => {
  it("invites the user to make a first chart", async () => {
    api.listCharts.mockResolvedValue({ items: [], total: 0, offset: 0, limit: 1000 });
    render(<ChartsScreen />);

    expect(await screen.findByText("저장한 차트가 없습니다")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "새 차트 만들기" }).getAttribute("href"),
    ).toBe("/charts/new");
  });

  it("lists charts and deletes one only after a second confirmation", async () => {
    api.listCharts.mockResolvedValue({
      items: [savedChart()],
      total: 1,
      offset: 0,
      limit: 1000,
    });
    api.deleteChart.mockResolvedValue(undefined);
    render(<ChartsScreen />);

    const row = (await screen.findByRole("link", { name: "지역별 매출" })).closest("tr");
    expect(row).not.toBeNull();
    const cells = within(row as HTMLElement);
    expect(cells.getByText("막대")).toBeTruthy();
    expect(cells.getByText("region별 amount 합계")).toBeTruthy();
    expect(cells.getByText("shop v1")).toBeTruthy();
    expect(cells.getByText("새 버전 있음")).toBeTruthy();

    fireEvent.click(cells.getByRole("button", { name: "지역별 매출 삭제" }));
    expect(api.deleteChart).not.toHaveBeenCalled();
    fireEvent.click(cells.getByRole("button", { name: "취소" }));
    expect(cells.queryByText("삭제할까요?")).toBeNull();

    fireEvent.click(cells.getByRole("button", { name: "지역별 매출 삭제" }));
    fireEvent.click(cells.getByRole("button", { name: "지역별 매출 삭제 확인" }));

    await waitFor(() => expect(api.deleteChart).toHaveBeenCalledWith("chart-1"));
    await waitFor(() => expect(api.listCharts).toHaveBeenCalledTimes(2));
  });
});
