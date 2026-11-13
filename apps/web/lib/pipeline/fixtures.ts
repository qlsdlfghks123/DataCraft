import type { PipelineRun } from "@/lib/types/api";

/** A finished, successful run for tests; override what a test is about. */
export function makeRun(overrides: Partial<PipelineRun> = {}): PipelineRun {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    pipeline_id: "22222222-2222-4222-8222-222222222222",
    revision_id: "33333333-3333-4333-8333-333333333333",
    revision_number: 1,
    status: "succeeded",
    progress: { stage: "storing", completed_steps: 3, total_steps: 3, percent: 100 },
    cancel_requested: false,
    retry_of: null,
    warnings: [],
    inputs: [],
    output_dataset_id: null,
    output_version_id: null,
    reused_existing_version: null,
    row_count: null,
    error_code: null,
    error_message: null,
    started_at: "2026-11-13T01:00:00Z",
    ended_at: "2026-11-13T01:00:03Z",
    ...overrides,
  };
}
