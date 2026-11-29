import { apiFetch } from "@/lib/api/client";
import type {
  Dashboard,
  DashboardList,
  DashboardWidgetInput,
  LatestVersionsResult,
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
  changes: { name?: string; widgets?: DashboardWidgetInput[] },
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
