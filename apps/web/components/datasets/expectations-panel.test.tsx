import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ExpectationsPanel } from "@/components/datasets/expectations-panel";
import { ApiError } from "@/lib/api/client";
import type { SchemaColumn } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  getExpectations: vi.fn(),
  saveExpectations: vi.fn(),
  checkExpectations: vi.fn(),
}));
vi.mock("@/lib/api/expectations", () => api);

const COLUMNS: SchemaColumn[] = [
  { name: "order_id", type: "integer" },
  { name: "amount", type: "integer" },
];
const SAVED = {
  dataset_id: "d1",
  rules: [{ kind: "unique", columns: ["order_id"] }],
  updated_at: "2026-11-29T01:00:00+00:00",
};

function panel(isLatest = true) {
  return (
    <ExpectationsPanel
      datasetId="d1"
      versionId="v2"
      versionNumber={2}
      columns={COLUMNS}
      isLatest={isLatest}
    />
  );
}

beforeEach(() => {
  api.getExpectations.mockReset().mockResolvedValue(SAVED);
  api.saveExpectations.mockReset();
  api.checkExpectations.mockReset();
});

describe("ExpectationsPanel", () => {
  it("checks the version shown and lists rows that break each rule", async () => {
    api.checkExpectations.mockResolvedValue({
      dataset_id: "d1",
      dataset_version_id: "v2",
      version_number: 2,
      row_count: 3,
      passed: false,
      results: [
        {
          index: 0,
          description: "‘order_id’ 중복 없음",
          passed: false,
          broken_rows: 1,
          problem: null,
        },
      ],
    });
    render(panel());

    fireEvent.click(await screen.findByRole("button", { name: "버전 2 검사" }));

    expect(await screen.findByText("버전 2에서 규칙 1개가 맞지 않습니다.")).toBeTruthy();
    expect(screen.getByText(/맞지 않는 행 1개/)).toBeTruthy();
    expect(api.checkExpectations).toHaveBeenCalledWith("d1", "v2");
  });

  it("saves an edited list and needs saving before a check", async () => {
    api.saveExpectations.mockResolvedValue({ ...SAVED, rules: [] });
    render(panel());

    fireEvent.click(await screen.findByRole("button", { name: "규칙 1 삭제" }));
    expect(
      (screen.getByRole("button", { name: "버전 2 검사" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "규칙 저장" }));

    await waitFor(() => expect(api.saveExpectations).toHaveBeenCalledWith("d1", []));
  });

  it("shows why the rules were not saved", async () => {
    api.saveExpectations.mockRejectedValue(
      new ApiError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "규칙을 저장하지 못했습니다. ‘x’ 열이 데이터에 없습니다.",
      }),
    );
    render(panel());

    fireEvent.click(await screen.findByRole("button", { name: "빈 값 없음" }));
    fireEvent.click(screen.getByRole("button", { name: "규칙 저장" }));

    expect(await screen.findByText(/‘x’ 열이 데이터에 없습니다/)).toBeTruthy();
  });

  it("only checks an older version, without editing", async () => {
    render(panel(false));

    expect(await screen.findByText(/가장 최신 버전의 열을 기준으로 고칩니다/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "규칙 저장" })).toBeNull();
    expect(screen.queryByRole("button", { name: "규칙 1 삭제" })).toBeNull();
    expect(screen.getByText("‘order_id’ 중복 없음")).toBeTruthy();
  });
});
