import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { QualityReportPanel } from "@/components/datasets/quality-report";
import { ApiError } from "@/lib/api/client";
import { DEFAULT_RULES } from "@/lib/quality/model";
import type { QualityReport, QualityReportSummary } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  listQualityReports: vi.fn(),
  getQualityReport: vi.fn(),
  runQualityReport: vi.fn(),
  getFindingRows: vi.fn(),
}));

vi.mock("@/lib/api/quality", () => api);

function report(overrides: Partial<QualityReport> = {}): QualityReport {
  return {
    id: "r1",
    dataset_id: "d1",
    dataset_version_id: "v1",
    version_number: 1,
    rules: DEFAULT_RULES,
    algorithm_version: 1,
    warning_count: 1,
    info_count: 1,
    duration_ms: 42,
    created_at: "2026-11-15T08:00:00+00:00",
    row_count: 12,
    column_count: 2,
    duplicates: {
      duplicate_rows: 1,
      duplicate_groups: 1,
      ratio: 1 / 12,
      examples: [{ first_row: 11, count: 2 }],
    },
    columns: [
      {
        name: "amount",
        type: "integer",
        position: 1,
        non_null_count: 10,
        null_count: 2,
        null_ratio: 2 / 12,
        nan_count: 0,
        infinite_count: 0,
        blank_count: 0,
        constant: false,
        minimum: 1,
        maximum: 100,
        numeric: { count: 10, mean: 14.5, std: 28.6, q1: 3.25, median: 5.5, q3: 7.75, iqr: 4.5 },
        outliers: {
          method: "iqr",
          evaluated: true,
          skipped_reason: null,
          lower_bound: -3.5,
          upper_bound: 14.5,
          below: 0,
          above: 1,
          count: 1,
        },
        mixed_type: null,
      },
      {
        name: "<b>memo</b>",
        type: "string",
        position: 2,
        non_null_count: 12,
        null_count: 0,
        null_ratio: 0,
        nan_count: 0,
        infinite_count: 0,
        blank_count: 0,
        constant: true,
        minimum: null,
        maximum: null,
        numeric: null,
        outliers: null,
        mixed_type: null,
      },
    ],
    findings: [
      {
        code: "DUPLICATE_ROWS",
        level: "warning",
        column: null,
        message: "모든 열의 값이 앞의 행과 같은 행이 1개(8.3%) 있습니다.",
        count: 1,
      },
      {
        code: "OUTLIERS",
        level: "info",
        column: "amount",
        message: "‘amount’ 열에서 … 오류라는 뜻은 아닙니다.",
        count: 1,
      },
    ],
    ...overrides,
  };
}

function summary(full: QualityReport): QualityReportSummary {
  return {
    id: full.id,
    dataset_id: full.dataset_id,
    dataset_version_id: full.dataset_version_id,
    version_number: full.version_number,
    rules: full.rules,
    algorithm_version: full.algorithm_version,
    warning_count: full.warning_count,
    info_count: full.info_count,
    duration_ms: full.duration_ms,
    created_at: full.created_at,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("QualityReportPanel", () => {
  it("invites a first run when the version has no report", async () => {
    api.listQualityReports.mockResolvedValue({ items: [] });

    render(<QualityReportPanel versionId="v1" timeoutSeconds={60} />);

    expect(
      await screen.findByText(/아직 이 버전의 진단 결과가 없습니다/),
    ).toBeTruthy();
    expect(screen.getByText(/최대 60초 동안 계산하며/)).toBeTruthy();
    expect(api.getQualityReport).not.toHaveBeenCalled();
  });

  it("shows the newest stored report with its numbers and definitions", async () => {
    const stored = report();
    api.listQualityReports.mockResolvedValue({ items: [summary(stored)] });
    api.getQualityReport.mockResolvedValue(stored);

    render(<QualityReportPanel versionId="v1" />);

    const view = await screen.findByTestId("quality-report");
    expect(api.getQualityReport).toHaveBeenCalledWith("r1", expect.anything());
    const stats = view.querySelector("dl") as HTMLElement;
    expect(within(stats).getByText("중복 행").nextSibling?.textContent).toBe("1개(8.3%)");
    expect(within(view).getByText("주의 1건")).toBeTruthy();
    expect(within(view).getByText(/같은 행이 1개\(8.3%\) 있습니다/)).toBeTruthy();
    expect(within(view).getByText("11행과 같은 행 1개", { exact: false })).toBeTruthy();
    const columnTable = within(view).getByRole("table", { name: /열별 빈 값/ });
    const row = within(columnTable).getByRole("rowheader", { name: "amount" }).closest("tr");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText("3.25")).toBeTruthy();
    expect(within(row as HTMLElement).getByText("7.75")).toBeTruthy();
    expect(within(row as HTMLElement).getByText("1개")).toBeTruthy();
    expect(
      within(row as HTMLElement).getByText("범위 -3.5 ~ 14.5 밖 · 아래 0개, 위 1개"),
    ).toBeTruthy();
    // Column names are text, never markup.
    expect(within(columnTable).getByRole("rowheader", { name: "<b>memo</b>" })).toBeTruthy();
    expect(within(view).getByText("사용한 정의와 기준")).toBeTruthy();
    expect(within(view).getByText("표본을 쓰지 않고 모든 행을 계산합니다.")).toBeTruthy();
  });

  it("runs with the chosen rules and shows the result", async () => {
    api.listQualityReports.mockResolvedValueOnce({ items: [] });
    const result = report({
      id: "r2",
      rules: { ...DEFAULT_RULES, outlier_method: "zscore", zscore_threshold: 2 },
    });
    api.runQualityReport.mockResolvedValue(result);
    api.listQualityReports.mockResolvedValue({ items: [summary(result)] });

    render(<QualityReportPanel versionId="v1" />);
    await screen.findByText(/아직 이 버전의 진단 결과가 없습니다/);

    fireEvent.change(screen.getByLabelText("이상치 판정 방법"), {
      target: { value: "zscore" },
    });
    fireEvent.change(screen.getByLabelText("Z-점수 기준"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "진단 실행" }));

    expect(await screen.findByTestId("quality-report")).toBeTruthy();
    expect(api.runQualityReport).toHaveBeenCalledWith("v1", {
      ...DEFAULT_RULES,
      outlier_method: "zscore",
      zscore_threshold: 2,
    });
    expect(screen.getByText(/기준: 이상치 Z-점수 2/)).toBeTruthy();
    // The fresh result is shown without fetching it again.
    expect(api.getQualityReport).not.toHaveBeenCalled();
  });

  it("checks the form before asking the server", async () => {
    api.listQualityReports.mockResolvedValue({ items: [] });

    render(<QualityReportPanel versionId="v1" />);
    await screen.findByText(/아직 이 버전의 진단 결과가 없습니다/);
    fireEvent.change(screen.getByLabelText("빈 값 주의 기준(%)"), { target: { value: "150" } });
    fireEvent.click(screen.getByRole("button", { name: "진단 실행" }));

    expect(
      await screen.findByText("빈 값 주의 기준(%)은(는) 0 이상 100 이하의 숫자여야 합니다."),
    ).toBeTruthy();
    expect(screen.getByLabelText("빈 값 주의 기준(%)").getAttribute("aria-invalid")).toBe("true");
    expect(api.runQualityReport).not.toHaveBeenCalled();
  });

  it("shows why a run was stopped", async () => {
    api.listQualityReports.mockResolvedValue({ items: [] });
    api.runQualityReport.mockRejectedValue(
      new ApiError({
        status: 408,
        code: "RESOURCE_LIMIT",
        message: "품질 진단을 60초 안에 끝내지 못해 중단했습니다. 결과는 저장하지 않았습니다.",
      }),
    );

    render(<QualityReportPanel versionId="v1" />);
    await screen.findByText(/아직 이 버전의 진단 결과가 없습니다/);
    fireEvent.click(screen.getByRole("button", { name: "진단 실행" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("품질 진단을 마치지 못했습니다");
    expect(alert.textContent).toContain("60초 안에 끝내지 못해 중단했습니다");
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "진단 실행" }) as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it("lets an older stored report be reopened", async () => {
    const newer = report({ id: "r2", created_at: "2026-11-15T09:00:00+00:00" });
    const older = report({
      id: "r1",
      rules: { ...DEFAULT_RULES, iqr_multiplier: 3 },
      warning_count: 0,
    });
    api.listQualityReports.mockResolvedValue({ items: [summary(newer), summary(older)] });
    api.getQualityReport.mockImplementation((id: string) =>
      Promise.resolve(id === "r1" ? older : newer),
    );

    render(<QualityReportPanel versionId="v1" />);
    const select = await screen.findByLabelText("저장된 진단 결과");
    await screen.findByTestId("quality-report");
    fireEvent.change(select, { target: { value: "r1" } });

    expect(await screen.findByText(/기준: 이상치 IQR 3배/)).toBeTruthy();
    expect(api.getQualityReport).toHaveBeenLastCalledWith("r1", expect.anything());
  });

  it("summarizes the findings first and shows the rows behind one", async () => {
    const stored = report();
    api.listQualityReports.mockResolvedValue({ items: [summary(stored)] });
    api.getQualityReport.mockResolvedValue(stored);
    api.getFindingRows.mockResolvedValue({
      report_id: "r1",
      code: "OUTLIERS",
      column: "amount",
      total: 1,
      limit: 100,
      columns: [
        { name: "amount", type: "integer" },
        { name: "<b>memo</b>", type: "string" },
      ],
      row_numbers: [10],
      rows: [[100, "a"]],
    });

    render(<QualityReportPanel versionId="v1" />);

    const table = await screen.findByRole("table", { name: /진단 요약/ });
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
    expect(rows[0].slice(0, 4)).toEqual(["모든 열", "주의중복 행", "1", "8.3%"]);
    expect(rows[1].slice(0, 4)).toEqual(["amount", "참고이상치", "1", "8.3%"]);
    expect(rows[0][4]).toContain("‘중복 제거’");

    fireEvent.click(within(table).getByRole("button", { name: "amount 이상치 행 보기" }));

    const found = await screen.findByRole("region", { name: /해당 행: ‘amount’ 열 · 이상치/ });
    expect(api.getFindingRows).toHaveBeenCalledWith("r1", "OUTLIERS", "amount", expect.anything());
    expect(within(found).getByText("1행 모두 보여 줍니다.")).toBeTruthy();
    const cells = within(within(found).getByRole("table")).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual(["10", "100", "a"]);

    fireEvent.click(within(found).getByRole("button", { name: "닫기" }));
    expect(screen.queryByRole("region", { name: /해당 행/ })).toBeNull();
  });

  it("opens the rows of a column's empty values from the column statistics", async () => {
    const stored = report({
      findings: [
        ...report().findings,
        {
          code: "MISSING_VALUES",
          level: "info",
          column: "amount",
          message: "‘amount’ 열의 값 2개(17%)가 비어 있습니다.",
          count: 2,
        },
      ],
    });
    api.listQualityReports.mockResolvedValue({ items: [summary(stored)] });
    api.getQualityReport.mockResolvedValue(stored);
    api.getFindingRows.mockResolvedValue({
      report_id: "r1",
      code: "MISSING_VALUES",
      column: "amount",
      total: 250,
      limit: 100,
      columns: [{ name: "amount", type: "integer" }],
      row_numbers: [11, 12],
      rows: [[null], [null]],
    });

    render(<QualityReportPanel versionId="v1" />);
    const columnTable = await screen.findByRole("table", { name: /열별 빈 값/ });
    fireEvent.click(within(columnTable).getByRole("button", { name: "amount 빈 값 2개 행 보기" }));

    const found = await screen.findByRole("region", { name: /해당 행: ‘amount’ 열 · 빈 값/ });
    expect(api.getFindingRows).toHaveBeenCalledWith(
      "r1",
      "MISSING_VALUES",
      "amount",
      expect.anything(),
    );
    expect(
      within(found).getByText(/250행 중 처음 2행을 보여 줍니다/),
    ).toBeTruthy();
    // The heading takes the keyboard, so the panel opened further up is in view.
    expect(document.activeElement?.textContent).toBe("해당 행: ‘amount’ 열 · 빈 값");
    // No "행 보기" for a column whose values are all the same.
    expect(within(columnTable).queryByRole("button", { name: /memo/ })).toBeNull();
  });

  it("keeps the definitions and the long sentences folded away", async () => {
    const stored = report();
    api.listQualityReports.mockResolvedValue({ items: [summary(stored)] });
    api.getQualityReport.mockResolvedValue(stored);

    render(<QualityReportPanel versionId="v1" />);
    const view = await screen.findByTestId("quality-report");

    const folded = view.querySelectorAll("details");
    expect([...folded].map((item) => item.querySelector("summary")?.textContent)).toEqual([
      "진단 내용 자세히",
      "사용한 정의와 기준",
    ]);
    expect([...folded].every((item) => !item.open)).toBe(true);
  });});
