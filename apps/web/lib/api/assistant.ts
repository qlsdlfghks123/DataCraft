import { apiFetch } from "@/lib/api/client";
import type {
  AssistantStatus,
  ContextPreview,
  PipelineAssistantAnswer,
  PipelineAssistantRequest,
  SqlAssistantAnswer,
  SqlAssistantRequest,
} from "@/lib/types/api";

/*
 * The optional AI assistant (ADR-020). The browser only talks to the API; the
 * API builds the context and reaches OpenAI through the `ai-relay` service.
 * Answers are suggestions checked by the server: nothing here runs or saves.
 */

const JSON_HEADERS = { "Content-Type": "application/json" };

/** `off` (no relay), `not_configured` (no key) or `ready` with the model name. */
export function getAssistantStatus(signal?: AbortSignal): Promise<AssistantStatus> {
  return apiFetch<AssistantStatus>("/assistant/status", { signal });
}

/**
 * Asks a SQL Studio question. Aborting the signal only stops waiting: the
 * question may still be answered (and billed) on the server side.
 */
export function askSql(
  body: SqlAssistantRequest,
  signal?: AbortSignal,
): Promise<SqlAssistantAnswer> {
  return apiFetch<SqlAssistantAnswer>("/assistant/sql", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
    signal,
  });
}

/** Exactly what `askSql` would send for this request. Nothing is sent to OpenAI. */
export function previewSqlContext(body: SqlAssistantRequest): Promise<ContextPreview> {
  return apiFetch<ContextPreview>("/assistant/sql/context-preview", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

/** Asks a pipeline question about the (possibly unsaved) graph in the editor. */
export function askPipeline(
  body: PipelineAssistantRequest,
  signal?: AbortSignal,
): Promise<PipelineAssistantAnswer> {
  return apiFetch<PipelineAssistantAnswer>("/assistant/pipeline", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
    signal,
  });
}

/** Exactly what `askPipeline` would send for this request. Nothing is sent to OpenAI. */
export function previewPipelineContext(
  body: PipelineAssistantRequest,
): Promise<ContextPreview> {
  return apiFetch<ContextPreview>("/assistant/pipeline/context-preview", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}
