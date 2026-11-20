import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RunPanel } from "@/components/pipelines/run-panel";
import { ApiError } from "@/lib/api/client";
import type { ApiQuery } from "@/lib/api/use-api-query";
import { makeRun } from "@/lib/pipeline/fixtures";
import type { PipelineRun } from "@/lib/types/api";

function query(items: PipelineRun[] | null): ApiQuery<{ items: PipelineRun[] }> {
  return {
    data: items === null ? null : { items },
    error: null,
    isLoading: false,
    reload: () => {},
  };
}

function renderPanel(
  items: PipelineRun[] | null,
  options: Partial<React.ComponentProps<typeof RunPanel>> = {},
) {
  const onCancel = vi.fn();
  const onRetry = vi.fn();
  render(
    <RunPanel
      runs={query(items)}
      focusRunId={null}
      busy={false}
      actionError={null}
      onCancel={onCancel}
      onRetry={onRetry}
      {...options}
    />,
  );
  return { onCancel, onRetry };
}

const RUNNING = makeRun({
  id: "run-running",
  status: "running",
  ended_at: null,
  progress: { stage: "computing", completed_steps: 2, total_steps: 5, percent: 40 },
});
const SUCCEEDED = makeRun({
  id: "run-ok",
  row_count: 1234,
  reused_existing_version: false,
  output_dataset_id: "dataset-1",
  output_version_id: "version-1",
});
const FAILED = makeRun({
  id: "run-failed",
  status: "failed",
  error_code: "PIPELINE_FAILED",
  error_message: "데이터를 처리하는 중 오류가 발생했습니다.",
  progress: { stage: "computing", completed_steps: 1, total_steps: 3, percent: 33 },
});

describe("RunPanel", () => {
  it("shows progress and a cancel button for the run in focus", () => {
    const { onCancel } = renderPanel([RUNNING], { focusRunId: RUNNING.id });

    const status = screen.getByRole("status");
    expect(within(status).getByText("실행 중입니다")).toBeTruthy();
    expect(within(status).getByText("변환을 계산하는 중 (2/5단계) · 40%")).toBeTruthy();
    expect(
      within(status).getByRole("progressbar", { name: "실행 진행률" }).getAttribute(
        "aria-valuenow",
      ),
    ).toBe("40");

    fireEvent.click(within(status).getByRole("button", { name: "실행 취소" }));
    expect(onCancel).toHaveBeenCalledWith(RUNNING.id);
  });

  it("disables cancelling once it has been asked for", () => {
    renderPanel([{ ...RUNNING, cancel_requested: true }], { focusRunId: RUNNING.id });

    const button = screen.getByRole("button", { name: "취소하는 중…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText(/취소하는 중입니다…/).length).toBeGreaterThan(0);
  });

  it("says a run storing its result can no longer be cancelled", () => {
    const storing = {
      ...RUNNING,
      progress: { stage: "storing" as const, completed_steps: 4, total_steps: 5, percent: 80 },
    };
    renderPanel([storing], { focusRunId: RUNNING.id });

    const status = screen.getByRole("status");
    expect(
      within(status).getByText(
        "결과를 저장하는 중이라 지금은 취소할 수 없습니다. 저장이 끝나면 실행도 끝납니다.",
      ),
    ).toBeTruthy();
    expect(within(status).queryByRole("button", { name: "실행 취소" })).toBeNull();
    // The history row offers no cancel either.
    const historyCancel = screen.getByRole("button", { name: "취소" });
    expect((historyCancel as HTMLButtonElement).disabled).toBe(true);
  });

  it("says a queued run is waiting for its turn", () => {
    const queued = makeRun({
      id: "run-queued",
      status: "queued",
      ended_at: null,
      progress: { stage: "queued", completed_steps: 0, total_steps: 3, percent: 0 },
    });
    renderPanel([queued], { focusRunId: queued.id });

    expect(screen.getByText("실행을 기다리는 중입니다")).toBeTruthy();
    expect(screen.getAllByText(/차례를 기다리는 중/).length).toBeGreaterThan(0);
  });

  it("reports a finished run with its result link and warnings", () => {
    const warning = "결합 노드 ‘join_1’의 결과가 6행으로 늘어났습니다.";
    renderPanel([{ ...SUCCEEDED, warnings: [warning] }], { focusRunId: SUCCEEDED.id });

    const status = screen.getByRole("status");
    expect(within(status).getByText("실행을 마쳤습니다")).toBeTruthy();
    expect(within(status).getByText(/결과 1,234행 · 리비전 1 · 새 버전으로 저장했습니다/)).toBeTruthy();
    expect(within(within(status).getByRole("list", { name: "확인할 점" })).getByText(warning)).toBeTruthy();
    expect(
      within(status).getByRole("link", { name: "결과 데이터셋 열기" }).getAttribute("href"),
    ).toBe("/datasets/dataset-1");
  });

  it("says when the result equalled the previous version", () => {
    renderPanel([{ ...SUCCEEDED, reused_existing_version: true }], {
      focusRunId: SUCCEEDED.id,
    });

    expect(screen.getByText(/이전 결과와 같아 새 버전을 만들지 않았습니다/)).toBeTruthy();
  });

  it("explains a failure and offers a retry", () => {
    const { onRetry } = renderPanel([FAILED], { focusRunId: FAILED.id });

    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("실행에 실패했습니다")).toBeTruthy();
    expect(within(alert).getByText("데이터를 처리하는 중 오류가 발생했습니다.")).toBeTruthy();
    expect(within(alert).getByText(/원본 데이터셋은 그대로입니다/)).toBeTruthy();

    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(onRetry).toHaveBeenCalledWith(FAILED.id);
  });

  it.each([
    ["interrupted", "실행이 중단되었습니다"],
    ["cancelled", "실행을 취소했습니다"],
  ] as const)("titles a run that was %s", (status, title) => {
    const run = makeRun({ id: "run-x", status, error_message: "사유" });
    renderPanel([run], { focusRunId: run.id });

    expect(screen.getByText(title)).toBeTruthy();
  });

  it("lists recent runs with the action that fits each", () => {
    const { onCancel, onRetry } = renderPanel([RUNNING, FAILED, SUCCEEDED]);

    // No run is in focus, so there is no banner - only the history.
    expect(screen.queryByRole("status")).toBeNull();
    const rows = within(screen.getByRole("table", { name: /최근 실행 기록/ }))
      .getAllByRole("row")
      .slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("실행 중")).toBeTruthy();
    expect(within(rows[1]).getByText("실패")).toBeTruthy();
    expect(within(rows[2]).getByText("성공")).toBeTruthy();
    expect(within(rows[2]).getByText("1,234행")).toBeTruthy();
    expect(within(rows[2]).getByText("3초")).toBeTruthy();

    fireEvent.click(within(rows[0]).getByRole("button", { name: "취소" }));
    fireEvent.click(within(rows[1]).getByRole("button", { name: "다시 시도" }));
    expect(onCancel).toHaveBeenCalledWith(RUNNING.id);
    expect(onRetry).toHaveBeenCalledWith(FAILED.id);
    expect(within(rows[2]).getByRole("link", { name: "결과 열기" }).getAttribute("href")).toBe(
      "/datasets/dataset-1",
    );
    expect(within(rows[2]).queryByRole("button")).toBeNull();
  });

  it("blocks the buttons while a request is on its way", () => {
    renderPanel([RUNNING, FAILED], { busy: true });

    for (const button of screen.getAllByRole("button")) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("shows request errors, loading and the empty state", () => {
    const error = new ApiError({
      status: 409,
      code: "CONFLICT",
      message: "이 파이프라인은 이미 실행 중입니다.",
    });
    renderPanel([], { actionError: error });

    expect(screen.getByText("실행 요청을 처리하지 못했습니다")).toBeTruthy();
    expect(screen.getByText("이 파이프라인은 이미 실행 중입니다.")).toBeTruthy();
    expect(screen.getByText("아직 실행한 적이 없습니다.")).toBeTruthy();
  });

  it("does not claim there are no runs before the list has loaded", () => {
    renderPanel(null);

    expect(screen.queryByText("아직 실행한 적이 없습니다.")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
