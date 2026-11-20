import type { PipelineRun, RunProgress, RunStatus } from "@/lib/types/api";

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: "대기 중",
  running: "실행 중",
  succeeded: "성공",
  failed: "실패",
  interrupted: "중단됨",
  cancelled: "취소됨",
};

export const RUN_STAGE_LABELS: Record<RunProgress["stage"], string> = {
  queued: "차례를 기다리는 중",
  reading: "입력 데이터를 읽는 중",
  computing: "변환을 계산하는 중",
  storing: "결과를 저장하는 중",
};

/**
 * The Korean name of a run status for places that receive it as plain text
 * (for example the provenance of a version). An unknown value is shown as is.
 */
export function runStatusLabel(status: string): string {
  return Object.prototype.hasOwnProperty.call(RUN_STATUS_LABELS, status)
    ? RUN_STATUS_LABELS[status as RunStatus]
    : status;
}

/** How often an unfinished run is asked for its progress. */
export const RUN_POLL_INTERVAL_MS = 700;

/** A run that has not ended yet (it is waiting for its turn or running). */
export function isActiveRun(run: Pick<PipelineRun, "status">): boolean {
  return run.status === "queued" || run.status === "running";
}

/**
 * A running run that is storing its result. From here on a cancellation is no
 * longer honoured: the run finishes, so no half-stored version is published.
 */
export function isStoring(run: Pick<PipelineRun, "status" | "progress">): boolean {
  return run.status === "running" && run.progress?.stage === "storing";
}

/** Only a run that ended without a result can be tried again. */
export function isRetryableRun(run: Pick<PipelineRun, "status">): boolean {
  return (
    run.status === "failed" || run.status === "interrupted" || run.status === "cancelled"
  );
}

export function activeRun(runs: readonly PipelineRun[]): PipelineRun | null {
  return runs.find(isActiveRun) ?? null;
}

/** "3초", "1분 5초" - how long a finished run took; null while it is unfinished. */
export function runDuration(run: Pick<PipelineRun, "started_at" | "ended_at">): string | null {
  if (!run.ended_at) {
    return null;
  }
  const milliseconds = new Date(run.ended_at).getTime() - new Date(run.started_at).getTime();
  if (Number.isNaN(milliseconds) || milliseconds < 0) {
    return null;
  }
  if (milliseconds < 1000) {
    return "1초 미만";
  }
  const seconds = Math.round(milliseconds / 1000);
  return seconds < 60
    ? `${seconds}초`
    : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

/** One line saying what the run is doing right now, for an unfinished run. */
export function progressText(run: PipelineRun): string {
  if (run.cancel_requested) {
    return "취소하는 중입니다…";
  }
  const progress = run.progress;
  if (!progress) {
    return RUN_STATUS_LABELS[run.status];
  }
  return `${RUN_STAGE_LABELS[progress.stage]} (${progress.completed_steps}/${progress.total_steps}단계)`;
}
