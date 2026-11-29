import { apiFetch } from "@/lib/api/client";
import type {
  GraphValidation,
  NodeRowCounts,
  Pipeline,
  PipelineGraph,
  PipelineList,
  PipelineRun,
  RecentRunList,
  SourceVersionList,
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

/** Takes a pipeline out of use. Its runs and the datasets it produced are kept. */
export function archivePipeline(pipelineId: string): Promise<void> {
  return apiFetch<void>(`${pipelinePath(pipelineId)}/archive`, { method: "POST" });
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

/**
 * Rows reaching each input of `nodeId` and rows it produces, computed from
 * the given (possibly unsaved) graph. Nothing is stored.
 */
export function countNodeRows(
  pipelineId: string,
  graph: PipelineGraph,
  nodeId: string,
  signal?: AbortSignal,
): Promise<NodeRowCounts> {
  return apiFetch<NodeRowCounts>(`${pipelinePath(pipelineId)}/row-counts`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ graph, node_id: nodeId }),
    signal,
  });
}

/**
 * The version every source node of the given (possibly unsaved) graph reads,
 * and the latest published version of its dataset. Nothing is changed.
 */
export function getSourceVersions(
  pipelineId: string,
  graph: PipelineGraph,
  signal?: AbortSignal,
): Promise<SourceVersionList> {
  return apiFetch<SourceVersionList>(`${pipelinePath(pipelineId)}/source-versions`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ graph }),
    signal,
  });
}

/**
 * Queues a run of the saved current revision. The answer is the queued run;
 * its progress and outcome come from `getRun` / `listRuns`.
 */
export function runPipeline(pipelineId: string): Promise<PipelineRun> {
  return apiFetch<PipelineRun>(`${pipelinePath(pipelineId)}/run`, {
    method: "POST",
  });
}

function runPath(runId: string): string {
  return `/pipeline-runs/${encodeURIComponent(runId)}`;
}

export function getRun(runId: string, signal?: AbortSignal): Promise<PipelineRun> {
  return apiFetch<PipelineRun>(runPath(runId), { signal });
}

/** Asks a queued or running run to stop. Returns the run as it is now. */
export function cancelRun(runId: string): Promise<PipelineRun> {
  return apiFetch<PipelineRun>(`${runPath(runId)}/cancel`, { method: "POST" });
}

/** Queues a new run of the same revision for a run that ended without a result. */
export function retryRun(runId: string): Promise<PipelineRun> {
  return apiFetch<PipelineRun>(`${runPath(runId)}/retry`, { method: "POST" });
}

/** The newest runs of every pipeline that is not archived, with the pipeline's name. */
export function listRecentRuns(limit: number, signal?: AbortSignal): Promise<RecentRunList> {
  return apiFetch<RecentRunList>(`/pipeline-runs?limit=${limit}`, { signal });
}

/** The most recent runs of a pipeline, newest first. */
export function listRuns(
  pipelineId: string,
  signal?: AbortSignal,
): Promise<{ items: PipelineRun[] }> {
  return apiFetch<{ items: PipelineRun[] }>(
    `${pipelinePath(pipelineId)}/runs?limit=10`,
    { signal },
  );
}
