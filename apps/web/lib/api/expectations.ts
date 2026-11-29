import { apiFetch } from "@/lib/api/client";
import type {
  DatasetExpectations,
  ExpectationCheck,
  ExpectationRule,
} from "@/lib/types/api";

function rulesPath(datasetId: string): string {
  return `/datasets/${encodeURIComponent(datasetId)}/expectations`;
}

/** The rules saved for a dataset (T42); an empty list when none were saved. */
export function getExpectations(
  datasetId: string,
  signal?: AbortSignal,
): Promise<DatasetExpectations> {
  return apiFetch<DatasetExpectations>(rulesPath(datasetId), { signal });
}

/** Replace the dataset's rules. The server checks them against its newest version. */
export function saveExpectations(
  datasetId: string,
  rules: readonly ExpectationRule[],
): Promise<DatasetExpectations> {
  return apiFetch<DatasetExpectations>(rulesPath(datasetId), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rules }),
  });
}

/** How many rows of one version break each saved rule. Nothing is stored. */
export function checkExpectations(
  datasetId: string,
  versionId: string,
  signal?: AbortSignal,
): Promise<ExpectationCheck> {
  return apiFetch<ExpectationCheck>(
    `/datasets/${encodeURIComponent(datasetId)}/versions/${encodeURIComponent(versionId)}/expectations/check`,
    { signal },
  );
}
