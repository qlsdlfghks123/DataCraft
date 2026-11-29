import { apiFetch } from "@/lib/api/client";
import type {
  Dashboard,
  DashboardFilter,
  DashboardList,
  DashboardWidgetInput,
  FilterSelection,
  FilterValues,
  LatestVersionsResult,
  WidgetData,
} from "@/lib/types/api";

const JSON_HEADERS = { "Content-Type": "application/json" };

function dashboardPath(dashboardId: string): string {
  return `/dashboards/${encodeURIComponent(dashboardId)}`;
}

/** Dashboards, most recently changed first. */
export function listDashboards(
  limit = 1000,
  signal?: AbortSignal,
): Promise<DashboardList> {
  return apiFetch<DashboardList>(`/dashboards?limit=${limit}`, { signal });
}

export function getDashboard(
  dashboardId: string,
  signal?: AbortSignal,
): Promise<Dashboard> {
  return apiFetch<Dashboard>(dashboardPath(dashboardId), { signal });
}

export function createDashboard(name: string): Promise<Dashboard> {
  return apiFetch<Dashboard>("/dashboards", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ name, widgets: [] }),
  });
}

/** Changes only what is given. `widgets` replaces the whole layout. */
export function updateDashboard(
  dashboardId: string,
  changes: { name?: string; widgets?: DashboardWidgetInput[]; filters?: DashboardFilter[] },
): Promise<Dashboard> {
  return apiFetch<Dashboard>(dashboardPath(dashboardId), {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(changes),
  });
}

export function deleteDashboard(dashboardId: string): Promise<void> {
  return apiFetch<void>(dashboardPath(dashboardId), { method: "DELETE" });
}

/**
 * Moves the dashboard's charts to the latest version of their dataset. A
 * chart whose settings do not fit the latest version stays and is listed in
 * `skipped`. Charts are shared, so other dashboards showing them change too.
 */
export function moveChartsToLatest(dashboardId: string): Promise<LatestVersionsResult> {
  return apiFetch<LatestVersionsResult>(`${dashboardPath(dashboardId)}/use-latest-versions`, {
    method: "POST",
  });
}

/**
 * A chart's data on this dashboard, narrowed by the chosen shared filters
 * (T43). The filters themselves are the saved ones; `filters` in the answer
 * says which applied to this chart and why the others did not.
 */
export function getWidgetData(
  dashboardId: string,
  chartId: string,
  selections: readonly FilterSelection[],
  signal?: AbortSignal,
): Promise<WidgetData> {
  return apiFetch<WidgetData>(
    `${dashboardPath(dashboardId)}/charts/${encodeURIComponent(chartId)}/data`,
    {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ selections }),
      signal,
    },
  );
}

/** Values to choose from for a `values` filter, across the dashboard's charts. */
export function getFilterValues(
  dashboardId: string,
  filterId: string,
  signal?: AbortSignal,
): Promise<FilterValues> {
  return apiFetch<FilterValues>(
    `${dashboardPath(dashboardId)}/filters/${encodeURIComponent(filterId)}/values`,
    { signal },
  );
}
