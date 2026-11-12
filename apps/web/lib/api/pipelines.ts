import { apiFetch } from "@/lib/api/client";
import type {
  GraphValidation,
  Pipeline,
  PipelineGraph,
  PipelineList,
  PipelineRun,
} from "@/lib/types/api";

const JSON_HEADERS = { "Content-Type": "application/json" };

function pipelinePath(pipelineId: string): string {
  return `/pipelines/${encodeURIComponent(pipelineId)}`;
}

export function listPipelines(signal?: AbortSignal): Promise<PipelineList> {
  return apiFetch<PipelineList>("/pipelines", { signal });
}

export function getPipeline(
  pipelineId: string,
  signal?: AbortSignal,
): Promise<Pipeline> {
  return apiFetch<Pipeline>(pipelinePath(pipelineId), { signal });
}

export function createPipeline(
  name: string,
  graph: PipelineGraph,
): Promise<Pipeline> {
  return apiFetch<Pipeline>("/pipelines", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ name, graph }),
  });
}

export function updatePipeline(
  pipelineId: string,
  changes: { name?: string; graph?: PipelineGraph },
): Promise<Pipeline> {
  return apiFetch<Pipeline>(pipelinePath(pipelineId), {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(changes),
  });
}

/** Validates the given (possibly unsaved) graph without running it. */
export function validateGraph(
  pipelineId: string,
  graph: PipelineGraph,
  signal?: AbortSignal,
): Promise<GraphValidation> {
  return apiFetch<GraphValidation>(`${pipelinePath(pipelineId)}/validate`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ graph }),
    signal,
  });
}

/** Runs the saved current revision. */
export function runPipeline(pipelineId: string): Promise<PipelineRun> {
  return apiFetch<PipelineRun>(`${pipelinePath(pipelineId)}/run`, {
    method: "POST",
  });
}

export function listRuns(
  pipelineId: string,
  signal?: AbortSignal,
): Promise<{ items: PipelineRun[] }> {
  return apiFetch<{ items: PipelineRun[] }>(
    `${pipelinePath(pipelineId)}/runs?limit=10`,
    { signal },
  );
}
