import { apiFetch } from "@/lib/api/client";
import type { Chart, ChartConfig, ChartData, ChartList } from "@/lib/types/api";

const JSON_HEADERS = { "Content-Type": "application/json" };

function chartPath(chartId: string): string {
  return `/charts/${encodeURIComponent(chartId)}`;
}

/** Saved charts, most recently changed first. */
export function listCharts(signal?: AbortSignal): Promise<ChartList> {
  return apiFetch<ChartList>("/charts?limit=1000", { signal });
}

export function getChart(chartId: string, signal?: AbortSignal): Promise<Chart> {
  return apiFetch<Chart>(chartPath(chartId), { signal });
}

export function createChart(chart: {
  name: string;
  datasetVersionId: string;
  config: ChartConfig;
}): Promise<Chart> {
  return apiFetch<Chart>("/charts", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      name: chart.name,
      dataset_version_id: chart.datasetVersionId,
      config: chart.config,
    }),
  });
}

/** Changes only the fields that are given. */
export function updateChart(
  chartId: string,
  changes: { name?: string; datasetVersionId?: string; config?: ChartConfig },
): Promise<Chart> {
  return apiFetch<Chart>(chartPath(chartId), {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      name: changes.name,
      dataset_version_id: changes.datasetVersionId,
      config: changes.config,
    }),
  });
}

export function deleteChart(chartId: string): Promise<void> {
  return apiFetch<void>(chartPath(chartId), { method: "DELETE" });
}

/** The data a configuration would draw, without saving it. */
export function previewChart(
  datasetVersionId: string,
  config: ChartConfig,
  signal?: AbortSignal,
): Promise<ChartData> {
  return apiFetch<ChartData>("/charts/preview", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ dataset_version_id: datasetVersionId, config }),
    signal,
  });
}

/** The data of a saved chart. */
export function getChartData(
  chartId: string,
  signal?: AbortSignal,
): Promise<ChartData> {
  return apiFetch<ChartData>(`${chartPath(chartId)}/data`, { signal });
}
