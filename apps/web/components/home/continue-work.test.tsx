import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ContinueWork } from "@/components/home/continue-work";
import { makeRun } from "@/lib/pipeline/fixtures";

const api = vi.hoisted(() => ({ listRecentRuns: vi.fn(), listDatasets: vi.fn() }));

vi.mock("@/lib/api/pipelines", () => ({ listRecentRuns: api.listRecentRuns }));
vi.mock("@/lib/api/datasets", () => ({ listDatasets: api.listDatasets }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ContinueWork", () => {
  it("opens the latest run and the newest dataset from the existing lists", async () => {
    api.listRecentRuns.mockResolvedValue({
      items: [
        {
          pipeline_name: "월별 매출 정리",
          run: makeRun({ id: "r1", pipeline_id: "p1", status: "succeeded", row_count: 46, output_dataset_id: "d9" }),
        },
      ],
    });
    api.listDatasets.mockResolvedValue({
      items: [
        {
          id: "d1",
          name: "sales",
          latest_version: { version_number: 3, row_count: 12408 },
        },
      ],
    });

    render(<ContinueWork />);

    const pipeline = await screen.findByRole("link", { name: "월별 매출 정리 파이프라인 열기" });
    expect(pipeline.getAttribute("href")).toBe("/pipelines/p1");
    expect(screen.getByRole("link", { name: "결과 데이터셋 보기" }).getAttribute("href")).toBe("/datasets/d9");
    expect(screen.getByText("성공")).toBeTruthy();
    const dataset = await screen.findByRole("link", { name: "sales 데이터셋 열기" });
    expect(dataset.getAttribute("href")).toBe("/datasets/d1");
    expect(screen.getByText("버전 3 · 12,408행")).toBeTruthy();
    // Only the newest item of each list is asked for.
    expect(api.listRecentRuns).toHaveBeenCalledWith(1, expect.anything());
    expect(api.listDatasets).toHaveBeenCalledWith({ limit: 1 }, expect.anything());
  });

  it("points to the first step when nothing exists yet", async () => {
    api.listRecentRuns.mockResolvedValue({ items: [] });
    api.listDatasets.mockResolvedValue({ items: [] });

    render(<ContinueWork />);

    expect((await screen.findByRole("link", { name: "파이프라인 만들기" })).getAttribute("href")).toBe("/pipelines");
    expect((await screen.findByRole("link", { name: "파일 불러오기" })).getAttribute("href")).toBe("/datasets");
  });
});
