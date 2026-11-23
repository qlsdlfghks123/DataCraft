import { afterEach, describe, expect, it, vi } from "vitest";

import {
  askPipeline,
  askSql,
  getAssistantStatus,
  previewPipelineContext,
  previewSqlContext,
} from "@/lib/api/assistant";
import type { PipelineAssistantRequest, SqlAssistantRequest } from "@/lib/types/api";

const SQL_BODY: SqlAssistantRequest = {
  question: "역별 합계",
  history: [{ role: "user", text: "앞 질문" }],
  current_sql: "SELECT 1",
  last_error: null,
  include_current_sql: true,
  include_last_error: false,
  include_columns: true,
};

const PIPELINE_BODY: PipelineAssistantRequest = {
  question: "중복 제거",
  history: [],
  graph: { schema_version: 1, nodes: [], edges: [] },
  selected_node_id: null,
  include_columns: false,
};

function stubFetch(body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function call(fetchMock: ReturnType<typeof vi.fn>) {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("assistant API", () => {
  it("reads the status", async () => {
    const fetchMock = stubFetch({ state: "off", model: null });
    const controller = new AbortController();

    expect(await getAssistantStatus(controller.signal)).toEqual({ state: "off", model: null });

    const { url, init } = call(fetchMock);
    expect(url).toBe("/backend/assistant/status");
    expect(init.method ?? "GET").toBe("GET");
    expect(init.signal).toBe(controller.signal);
  });

  it.each([
    ["askSql", "/backend/assistant/sql"],
    ["previewSqlContext", "/backend/assistant/sql/context-preview"],
  ] as const)("%s posts the SQL request", async (name, path) => {
    const fetchMock = stubFetch({});
    const controller = new AbortController();

    if (name === "askSql") {
      await askSql(SQL_BODY, controller.signal);
    } else {
      await previewSqlContext(SQL_BODY);
    }

    const { url, init } = call(fetchMock);
    expect(url).toBe(path);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual(SQL_BODY);
    expect(init.signal ?? undefined).toBe(name === "askSql" ? controller.signal : undefined);
  });

  it.each([
    ["askPipeline", "/backend/assistant/pipeline"],
    ["previewPipelineContext", "/backend/assistant/pipeline/context-preview"],
  ] as const)("%s posts the pipeline request", async (name, path) => {
    const fetchMock = stubFetch({});
    const controller = new AbortController();

    if (name === "askPipeline") {
      await askPipeline(PIPELINE_BODY, controller.signal);
    } else {
      await previewPipelineContext(PIPELINE_BODY);
    }

    const { url, init } = call(fetchMock);
    expect(url).toBe(path);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(PIPELINE_BODY);
    expect(init.signal ?? undefined).toBe(name === "askPipeline" ? controller.signal : undefined);
  });
});
