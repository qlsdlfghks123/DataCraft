/** API contracts (mirrors the Pydantic models in apps/api/app/schemas). */

export type HealthResponse = {
  status: "ok" | "degraded";
  service: string;
  version: string;
  checks: {
    storage: "ok" | "unavailable";
    database: "ok" | "unavailable";
    analytics: "ok" | "unavailable";
  };
};
