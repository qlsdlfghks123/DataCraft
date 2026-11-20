import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ArchiveList } from "@/components/archive-list";
import { ApiError } from "@/lib/api/client";

const api = vi.hoisted(() => ({
  listArchived: vi.fn(),
  unarchiveDataset: vi.fn(),
  unarchivePipeline: vi.fn(),
}));

vi.mock("@/lib/api/history", () => api);

const ARCHIVE = {
  datasets: [
    { id: "d1", name: "옛 매출", archived_at: "2026-11-15T08:00:00+00:00", version_count: 3 },
  ],
  pipelines: [{ id: "p1", name: "옛 정리", archived_at: "2026-11-14T08:00:00+00:00" }],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ArchiveList", () => {
  it("says when nothing is archived", async () => {
    api.listArchived.mockResolvedValue({ datasets: [], pipelines: [] });

    render(<ArchiveList />);

    expect(await screen.findByText("보관한 데이터셋이나 파이프라인이 없습니다.")).toBeTruthy();
  });

  it("lists archived items and brings one back", async () => {
    api.listArchived.mockResolvedValueOnce(ARCHIVE);
    api.listArchived.mockResolvedValue({ datasets: [], pipelines: ARCHIVE.pipelines });
    api.unarchiveDataset.mockResolvedValue(undefined);

    render(<ArchiveList />);
    expect(await screen.findByText(/데이터셋 · 버전 3개/)).toBeTruthy();
    expect(screen.getByText("옛 정리")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "‘옛 매출’ 되돌리기" }));

    expect(await screen.findByText("‘옛 매출’을(를) 되돌렸습니다.")).toBeTruthy();
    expect(api.unarchiveDataset).toHaveBeenCalledWith("d1");
    expect(api.unarchivePipeline).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "‘옛 정리’ 되돌리기" })).toBeTruthy();
    // The list reloads after the request; until then it still shows the old answer.
    await waitFor(() => expect(screen.queryByText("옛 매출")).toBeNull());
  });

  it("shows why an item could not be brought back", async () => {
    api.listArchived.mockResolvedValue(ARCHIVE);
    api.unarchivePipeline.mockRejectedValue(
      new ApiError({
        status: 409,
        code: "CONFLICT",
        message: "같은 이름(‘옛 정리’)의 파이프라인이(가) 이미 있어 되돌릴 수 없습니다.",
      }),
    );

    render(<ArchiveList />);
    fireEvent.click(await screen.findByRole("button", { name: "‘옛 정리’ 되돌리기" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("되돌리지 못했습니다");
    expect(alert.textContent).toContain("이미 있어 되돌릴 수 없습니다");
  });
});
