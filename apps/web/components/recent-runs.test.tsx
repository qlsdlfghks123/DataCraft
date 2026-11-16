import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RecentRuns } from "@/components/recent-runs";
import { ApiError } from "@/lib/api/client";
import { makeRun } from "@/lib/pipeline/fixtures";

const api = vi.hoisted(() => ({ listRecentRuns: vi.fn() }));

vi.mock("@/lib/api/pipelines", () => ({ listRecentRuns: api.listRecentRuns }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("RecentRuns", () => {
  it("says when nothing has run yet", async () => {
    api.listRecentRuns.mockResolvedValue({ items: [] });

    render(<RecentRuns />);

    expect(await screen.findByText("아직 실행한 파이프라인이 없습니다.")).toBeTruthy();
    expect(api.listRecentRuns).toHaveBeenCalledWith(5, expect.anything());
  });

  it("lists the newest runs with their pipeline, status and rows", async () => {
    api.listRecentRuns.mockResolvedValue({
      items: [
        {
          pipeline_name: "월별 매출 정리",
          run: makeRun({ id: "r1", pipeline_id: "p1", status: "succeeded", row_count: 46 }),
        },
        {
          pipeline_name: "결합",
          run: makeRun({ id: "r2", pipeline_id: "p2", status: "failed", row_count: null }),
        },
      ],
    });

    render(<RecentRuns />);

    const first = await screen.findByRole("link", { name: "월별 매출 정리" });
    expect(first.getAttribute("href")).toBe("/pipelines/p1");
    expect(first.closest("li")?.textContent).toContain("46행");
    expect(first.closest("li")?.textContent).toContain("성공");
    const second = screen.getByRole("link", { name: "결합" });
    expect(second.getAttribute("href")).toBe("/pipelines/p2");
    expect(second.closest("li")?.textContent).toContain("실패");
    expect(second.closest("li")?.textContent).not.toContain("행");
  });

  it("shows the server's message when the list cannot be loaded", async () => {
    api.listRecentRuns.mockRejectedValue(
      new ApiError({ status: 503, code: "INTERNAL_ERROR", message: "서버에 연결할 수 없습니다." }),
    );

    render(<RecentRuns />);

    expect((await screen.findByRole("alert")).textContent).toBe("서버에 연결할 수 없습니다.");
  });
});
