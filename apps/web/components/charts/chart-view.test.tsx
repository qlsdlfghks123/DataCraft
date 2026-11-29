import { useImperativeHandle, type Ref } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChartImageHandle } from "@/components/charts/chart-canvas";
import { ChartView } from "@/components/charts/chart-view";
import type { ChartConfig, ChartData } from "@/lib/types/api";

const mocks = vi.hoisted(() => ({ toPng: vi.fn(), saveFile: vi.fn() }));

vi.mock("@/components/charts/chart-canvas", () => ({
  ChartCanvas: ({ label, ref }: { label: string; ref?: Ref<ChartImageHandle> }) => {
    useImperativeHandle(ref, () => ({ toPng: mocks.toPng }), []);
    return <div role="img" aria-label={label} />;
  },
}));
vi.mock("@/lib/charts/image", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/charts/image")>()),
  saveFile: mocks.saveFile,
}));

const CONFIG: ChartConfig = {
  chart_type: "bar",
  x: "region",
  y: { function: "count" },
  time_bucket: "none",
  sort: "value_desc",
  limit: 20,
};

const DATA: ChartData = {
  kind: "series",
  categories: ["서울"],
  values: [3],
  exact_values: ["3"],
  approximate: false,
  total_groups: 1,
  truncated: false,
  excluded_rows: 0,
  row_count: 3,
};

const EMPTY: ChartData = { ...DATA, categories: [], values: [], exact_values: [], total_groups: 0 };

beforeEach(() => {
  mocks.toPng.mockReset();
  mocks.saveFile.mockReset();
});

describe("ChartView image (T44)", () => {
  it("saves the chart as drawn as a PNG named after the chart", async () => {
    const png = new Blob(["png"], { type: "image/png" });
    mocks.toPng.mockResolvedValue(png);
    render(<ChartView config={CONFIG} data={DATA} imageName="지역별/매출" />);

    fireEvent.click(screen.getByRole("button", { name: "지역별/매출 이미지로 저장" }));

    await waitFor(() => expect(mocks.saveFile).toHaveBeenCalledWith(png, "지역별 매출.png"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why when the image could not be made", async () => {
    mocks.toPng.mockRejectedValue(new Error("차트 그림을 읽지 못했습니다."));
    render(<ChartView config={CONFIG} data={DATA} imageName="지역별 매출" />);

    fireEvent.click(screen.getByRole("button", { name: "지역별 매출 이미지로 저장" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "이미지를 저장하지 못했습니다. 차트 그림을 읽지 못했습니다.",
    );
    expect(mocks.saveFile).not.toHaveBeenCalled();
  });

  it("offers no image without a name or without anything drawn", () => {
    const { rerender } = render(<ChartView config={CONFIG} data={DATA} />);
    expect(screen.queryByRole("button", { name: /이미지로 저장/ })).toBeNull();

    rerender(<ChartView config={CONFIG} data={EMPTY} imageName="지역별 매출" />);
    expect(screen.queryByRole("button", { name: /이미지로 저장/ })).toBeNull();
  });
});
