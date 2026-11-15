import { apiFetch } from "@/lib/api/client";
import type { ArchiveList, Provenance, VersionComparison } from "@/lib/types/api";

function versionPath(datasetId: string, versionId: string): string {
  return `/datasets/${encodeURIComponent(datasetId)}/versions/${encodeURIComponent(versionId)}`;
}

/** Where a version came from: its uploaded file, or the pipeline run and its inputs. */
export function getProvenance(
  datasetId: string,
  versionId: string,
  signal?: AbortSignal,
): Promise<Provenance> {
  return apiFetch<Provenance>(`${versionPath(datasetId, versionId)}/provenance`, { signal });
}

/** Schema changes and rows only in one of two versions of the same dataset. */
export function compareVersions(
  datasetId: string,
  baseId: string,
  targetId: string,
  signal?: AbortSignal,
): Promise<VersionComparison> {
  const search = new URLSearchParams({ base: baseId, target: targetId });
  return apiFetch<VersionComparison>(
    `/datasets/${encodeURIComponent(datasetId)}/compare?${search}`,
    { signal },
  );
}

export function listArchived(signal?: AbortSignal): Promise<ArchiveList> {
  return apiFetch<ArchiveList>("/archive", { signal });
}

export function unarchiveDataset(datasetId: string): Promise<void> {
  return apiFetch<void>(`/datasets/${encodeURIComponent(datasetId)}/unarchive`, {
    method: "POST",
  });
}

export function unarchivePipeline(pipelineId: string): Promise<void> {
  return apiFetch<void>(`/pipelines/${encodeURIComponent(pipelineId)}/unarchive`, {
    method: "POST",
  });
}
