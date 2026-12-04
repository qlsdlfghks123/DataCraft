import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HomeOverview } from "@/components/home/home-overview";
import { makeRun } from "@/lib/pipeline/fixtures";

const api = vi.hoisted(() => ({ listRecentRuns: vi.fn(), listDatasets: vi.fn(), listPipelines: vi.fn() }));

vi.mock("@/lib/api/pipelines", () => ({ listRecentRuns: api.listRecentRuns, listPipelines: api.listPipelines }));
vi.mock("@/lib/api/datasets", () => ({ listDatasets: api.listDatasets }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("HomeOverview", () => {
  it("shows the totals, this week's runs and the success rate", async () => {
    const now = new Date();
    const run = (status: "succeeded" | "failed", id: string) => ({
      pipeline_name: "월별 매출 정리",
      run: makeRun({ id, status, started_at: now.toISOString() }),
    });
    api.listRecentRuns.mockResolvedValue({
      items: [run("succeeded", "r3"), run("failed", "r2"), run("succeeded", "r1"), run("succeeded", "r0")],
    });
    api.listDatasets.mockResolvedValue({ items: [], total: 12, offset: 0, limit: 1 });
    api.listPipelines.mockResolvedValue({ items: [], total: 5, offset: 0, limit: 50 });

    render(<HomeOverview />);

    const summary = screen.getByRole("region", { name: "요약" });
    expect(await within(summary).findByText("12")).toBeTruthy();
    expect(within(summary).getByText("5")).toBeTruthy();
    expect(within(summary).getByText("4")).toBeTruthy();
    expect(within(summary).getByText("오늘 4회")).toBeTruthy();
    expect(within(summary).getByText("성공 3 · 실패 1")).toBeTruthy();
    expect(screen.getByText("75%")).toBeTruthy();
    expect(screen.getByText("최근 4회 중 3회 성공")).toBeTruthy();
    expect(within(summary).getByRole("link", { name: /SQL 열기/ }).getAttribute("href")).toBe("/sql");
  });
});
