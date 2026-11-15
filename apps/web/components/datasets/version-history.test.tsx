import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProvenanceCard, VersionCompare } from "@/components/datasets/version-history";
import type { DatasetVersion, Provenance, VersionComparison } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  getProvenance: vi.fn(),
  compareVersions: vi.fn(),
}));

vi.mock("@/lib/api/history", () => api);

const REF = {
  dataset_id: "d0",
  dataset_name: "원본 매출",
  version_id: "v0",
  version_number: 3,
  row_count: 1200,
  active: true,
};

function provenance(overrides: Partial<Provenance> = {}): Provenance {
  return {
    kind: "pipeline",
    version: { ...REF, dataset_id: "d1", dataset_name: "정리 결과", version_id: "v1", version_number: 1 },
    created_at: "2026-11-15T08:00:00+00:00",
    content_sha256: "a".repeat(64),
    parent_version_id: "v0",
    file: null,
    pipeline: { id: "p1", name: "매출 정리", archived: false },
    revision_number: 4,
    run: {
      id: "r1",
      status: "succeeded",
      started_at: "2026-11-15T08:00:00+00:00",
      ended_at: "2026-11-15T08:00:02+00:00",
    },
    inputs: [{ node_id: "src", dataset_version_id: "v0", version: REF }],
    ...overrides,
  };
}

function version(id: string, number: number, rows: number): DatasetVersion {
  return { id, version_number: number, row_count: rows } as DatasetVersion;
}

const COMPARISON: VersionComparison = {
  base: {
    version_id: "a",
    version_number: 1,
    row_count: 6,
    column_count: 4,
    content_sha256: "a".repeat(64),
    created_at: "2026-11-15T08:00:00+00:00",
  },
  target: {
    version_id: "b",
    version_number: 2,
    row_count: 5,
    column_count: 4,
    content_sha256: "b".repeat(64),
    created_at: "2026-11-15T09:00:00+00:00",
  },
  identical: false,
  row_count_change: -1,
  columns: [
    { name: "id", change: "same", base_type: "integer", target_type: "integer", base_null_count: 1, target_null_count: 2 },
    { name: "amount", change: "type_changed", base_type: "integer", target_type: "float", base_null_count: 2, target_null_count: 2 },
    { name: "note", change: "removed", base_type: "string", target_type: null, base_null_count: 2, target_null_count: null },
    { name: "memo", change: "added", base_type: null, target_type: "string", base_null_count: null, target_null_count: 2 },
  ],
  rows: { compared_columns: ["id"], only_in_base: 3, only_in_target: 2, in_both: 3 },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ProvenanceCard", () => {
  it("names the pipeline, revision, run and the exact inputs", async () => {
    api.getProvenance.mockResolvedValue(provenance());

    render(<ProvenanceCard datasetId="d1" versionId="v1" />);

    expect(await screen.findByRole("link", { name: "‘매출 정리’" })).toBeTruthy();
    expect(screen.getByText(/리비전 4의 실행 결과입니다/)).toBeTruthy();
    expect(screen.getByText(/성공/)).toBeTruthy();
    const input = screen.getByRole("link", { name: "원본 매출 버전 3" });
    expect(input.getAttribute("href")).toBe("/datasets/d0");
    expect(screen.getByText(/1,200행/)).toBeTruthy();
  });

  it("names the uploaded file", async () => {
    api.getProvenance.mockResolvedValue(
      provenance({
        kind: "upload",
        pipeline: null,
        revision_number: null,
        run: null,
        inputs: [],
        file: {
          id: "f1",
          display_name: "sales.csv",
          format: "csv",
          size_bytes: 10,
          sha256: "c".repeat(64),
          created_at: "2026-11-15T08:00:00+00:00",
        },
      }),
    );

    render(<ProvenanceCard datasetId="d1" versionId="v1" />);

    expect(await screen.findByText(/파일 ‘sales.csv’을\(를\)/)).toBeTruthy();
  });

  it("does not link an archived pipeline", async () => {
    api.getProvenance.mockResolvedValue(
      provenance({ pipeline: { id: "p1", name: "매출 정리", archived: true } }),
    );

    render(<ProvenanceCard datasetId="d1" versionId="v1" />);

    expect(await screen.findByText("‘매출 정리’(보관됨)")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "‘매출 정리’" })).toBeNull();
  });
});

describe("VersionCompare", () => {
  it("is not shown for a dataset with one version", () => {
    const { container } = render(<VersionCompare datasetId="d1" versions={[version("a", 1, 6)]} />);
    expect(container.textContent).toBe("");
  });

  it("compares the previous version with the newest by default and shows the result", async () => {
    api.compareVersions.mockResolvedValue(COMPARISON);

    render(
      <VersionCompare datasetId="d1" versions={[version("b", 2, 5), version("a", 1, 6)]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "비교" }));

    const view = await screen.findByTestId("version-comparison");
    expect(api.compareVersions).toHaveBeenCalledWith("d1", "a", "b");
    expect(within(view).getByText(/행 수 -1/)).toBeTruthy();
    expect(within(view).getByText("기준 버전에만 있는 행").nextSibling?.textContent).toBe("3개");
    expect(within(view).getByText("비교할 버전에만 있는 행").nextSibling?.textContent).toBe("2개");
    expect(within(view).getByText("비교한 열: id")).toBeTruthy();
    expect(within(view).getByText("바뀐 열 3개")).toBeTruthy();
    const amount = within(view).getByRole("rowheader", { name: "amount" }).closest("tr") as HTMLElement;
    expect(within(amount).getByText("자료형 바뀜")).toBeTruthy();
    const memo = within(view).getByRole("rowheader", { name: "memo" }).closest("tr") as HTMLElement;
    expect(within(memo).getByText("추가됨")).toBeTruthy();
    expect(memo.textContent).toContain("— → 2");
  });

  it("explains when rows were not compared", async () => {
    api.compareVersions.mockResolvedValue({ ...COMPARISON, rows: null });

    render(
      <VersionCompare datasetId="d1" versions={[version("b", 2, 5), version("a", 1, 6)]} />,
    );
    fireEvent.change(screen.getByLabelText("기준 버전"), { target: { value: "b" } });
    fireEvent.change(screen.getByLabelText("비교할 버전"), { target: { value: "a" } });
    fireEvent.click(screen.getByRole("button", { name: "비교" }));

    expect(
      await screen.findByText("이름과 자료형이 같은 열이 없어 행은 비교하지 않았습니다."),
    ).toBeTruthy();
    expect(api.compareVersions).toHaveBeenCalledWith("d1", "b", "a");
  });
});
