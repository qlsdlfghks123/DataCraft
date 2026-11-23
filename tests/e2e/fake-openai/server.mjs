// A fake OpenAI Responses API for the AI assistant end-to-end check.
//
// Runs as the service `fake-openai` of tests/e2e/ai.compose.yaml, on the
// relay's outbound network only. The test stack's ai-relay posts to it
// (DATACRAFT_AI_BASE_URL) instead of api.openai.com, so no request leaves the
// machine and no real key is ever used.
//
// It answers by the screen named on the first line of the instructions (the
// context wire format of apps/api/app/services/assistant_context.py):
//
//   [DataCraft SQL Studio]       {"reply": "테스트 답", "sql": "SELECT 1 AS one"}
//   [DataCraft pipeline editor]  the graph of CURRENT_GRAPH_JSON plus one
//                                unconnected drop_duplicates node "ai_dedupe"
//
// Before answering it checks what the relay must send: the test key, a
// Responses API body with store false and a strict JSON schema whose name
// matches the screen. Anything else is refused, so a wrong relay request
// fails the test. It logs one line per request, never the content.

import { createServer } from "node:http";

const PORT = 8200;
const KEY = "test-key-not-secret";
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const SQL_MARKER = "[DataCraft SQL Studio]";
const PIPELINE_MARKER = "[DataCraft pipeline editor]";

let served = 0;

function send(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  response.end(text);
}

function refuse(response, status, reason) {
  console.log(`fake-openai: ${status} ${reason}`);
  send(response, status, { error: { message: reason, type: "fake_openai_error" } });
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/** The JSON value on the line after `LABEL:` in the last user message, or undefined. */
function section(input, label) {
  const last = [...input]
    .reverse()
    .find((message) => message?.role === "user" && typeof message.content === "string");
  if (last === undefined) {
    return undefined;
  }
  const lines = last.content.split("\n");
  const at = lines.indexOf(`${label}:`);
  return at >= 0 && at + 1 < lines.length ? JSON.parse(lines[at + 1]) : undefined;
}

/** The answer for a checked request: [schema name, answer object], or null. */
function answerFor(body) {
  const format = body.text?.format;
  if (
    typeof body.model !== "string" ||
    body.store !== false ||
    !Array.isArray(body.input) ||
    format?.type !== "json_schema" ||
    format.strict !== true ||
    typeof format.schema !== "object"
  ) {
    return null;
  }
  const marker = String(body.instructions ?? "").split("\n")[0];
  if (marker === SQL_MARKER && format.name === "sql_answer") {
    return ["sql_answer", { reply: "테스트 답", sql: "SELECT 1 AS one" }];
  }
  if (marker === PIPELINE_MARKER && format.name === "pipeline_answer") {
    const graph = section(body.input, "CURRENT_GRAPH_JSON");
    if (graph === null || typeof graph !== "object" || !Array.isArray(graph.nodes)) {
      return null;
    }
    const proposed = {
      ...graph,
      nodes: [
        ...graph.nodes,
        { id: "ai_dedupe", type: "drop_duplicates", params: { subset: null } },
      ],
    };
    return [
      "pipeline_answer",
      { reply: "테스트 답: 중복 제거 노드를 추가합니다.", graph_json: JSON.stringify(proposed) },
    ];
  }
  return null;
}

async function handle(request, response) {
  const path = new URL(request.url ?? "/", "http://fake-openai").pathname;
  if (request.method === "GET" && path === "/healthz") {
    send(response, 200, { ok: true });
    return;
  }
  if (request.method !== "POST" || path !== "/v1/responses") {
    refuse(response, 404, `no route ${request.method} ${path}`);
    return;
  }
  if (request.headers.authorization !== `Bearer ${KEY}`) {
    refuse(response, 401, "not the test key");
    return;
  }
  let body;
  try {
    body = JSON.parse(await readBody(request));
  } catch {
    refuse(response, 400, "unreadable body");
    return;
  }
  let answer = null;
  try {
    answer = answerFor(body);
  } catch {
    answer = null;
  }
  if (answer === null) {
    refuse(response, 400, "not a request this server knows");
    return;
  }
  const [kind, value] = answer;
  const text = JSON.stringify(value);
  served += 1;
  const inputTokens = Math.ceil(JSON.stringify(body.input).length / 4);
  const outputTokens = Math.ceil(text.length / 4);
  console.log(`fake-openai: 200 ${kind}`);
  send(response, 200, {
    id: `resp_fake_${served}`,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status: "completed",
    model: body.model,
    output: [
      {
        type: "message",
        id: `msg_fake_${served}`,
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
    },
  });
}

const server = createServer((request, response) => {
  handle(request, response).catch(() => {
    if (!response.headersSent) {
      refuse(response, 500, "fake server error");
    }
  });
});

server.listen(PORT, "0.0.0.0", () => console.log(`fake-openai: listening on ${PORT}`));

// Node runs as PID 1 in the container, which ignores signals without a
// handler: stop at once on `docker compose stop` / `down`.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => process.exit(0));
}
