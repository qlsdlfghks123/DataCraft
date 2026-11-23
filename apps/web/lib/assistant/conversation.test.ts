import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MAX_HISTORY_TURNS,
  clearConversation,
  conversationKey,
  historyForRequest,
  loadConversation,
  saveConversation,
  type ConversationTurn,
} from "@/lib/assistant/conversation";

const SQL_KEY = "datacraft:assistant:sql";

afterEach(() => {
  // Some tests make storage throw: undo that before vitest.setup.ts clears it.
  vi.restoreAllMocks();
});

function exchange(count: number): ConversationTurn[] {
  return Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    text: `turn ${index}`,
  }));
}

describe("conversation storage", () => {
  it("names one key per screen", () => {
    expect(conversationKey("sql")).toBe(SQL_KEY);
    expect(conversationKey("pipeline:p1")).toBe("datacraft:assistant:pipeline:p1");
  });

  it("saves and restores the turns of a screen in sessionStorage", () => {
    const turns: ConversationTurn[] = [
      { role: "user", text: "역별로 월 승객 합계 보여줘" },
      {
        role: "assistant",
        text: "월 단위로 묶어 합계를 냅니다.\n두 번째 줄",
        sql: 'SELECT 1 FROM "승객"',
        usage: { input_tokens: 1200, output_tokens: 45 },
      },
    ];

    saveConversation("sql", turns);

    expect(window.sessionStorage.getItem(SQL_KEY)).toBeTruthy();
    expect(window.localStorage.getItem(SQL_KEY)).toBeNull();
    expect(loadConversation("sql")).toEqual(turns);
  });

  it("keeps the conversations of different screens apart", () => {
    saveConversation("pipeline:p1", [{ role: "user", text: "p1" }]);
    saveConversation("pipeline:p2", [{ role: "user", text: "p2" }]);

    expect(loadConversation("pipeline:p1")).toEqual([{ role: "user", text: "p1" }]);
    expect(loadConversation("pipeline:p2")).toEqual([{ role: "user", text: "p2" }]);
    expect(loadConversation("sql")).toEqual([]);
  });

  it("stores only the text, the SQL and the token counts of a turn", () => {
    const turn = {
      role: "assistant",
      text: "답",
      sql: null,
      usage: { input_tokens: 1, output_tokens: 2 },
      payload: { graph: "not persisted" },
    } as ConversationTurn;

    saveConversation("sql", [turn]);

    const stored: unknown = JSON.parse(window.sessionStorage.getItem(SQL_KEY) ?? "null");
    expect(Array.isArray(stored)).toBe(true);
    expect(Object.keys((stored as object[])[0]).sort()).toEqual(["role", "sql", "text", "usage"]);
    expect(loadConversation("sql")).toEqual([
      { role: "assistant", text: "답", sql: null, usage: { input_tokens: 1, output_tokens: 2 } },
    ]);
  });

  it("ignores corrupt storage", () => {
    window.sessionStorage.setItem(SQL_KEY, "{not json");
    expect(loadConversation("sql")).toEqual([]);

    window.sessionStorage.setItem(SQL_KEY, JSON.stringify({ role: "user", text: "x" }));
    expect(loadConversation("sql")).toEqual([]);

    window.sessionStorage.setItem(
      SQL_KEY,
      JSON.stringify([
        null,
        "text",
        { role: "system", text: "x" },
        { role: "user", text: 3 },
        { role: "assistant", text: "bad sql", sql: 42 },
        { role: "assistant", text: "bad usage", usage: { input_tokens: "1", output_tokens: 2 } },
        { role: "user", text: "남는 턴" },
      ]),
    );
    expect(loadConversation("sql")).toEqual([{ role: "user", text: "남는 턴" }]);
  });

  it("starts empty and never throws when sessionStorage cannot be reached", () => {
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    expect(loadConversation("sql")).toEqual([]);
    expect(() => saveConversation("sql", exchange(2))).not.toThrow();
    expect(() => clearConversation("sql")).not.toThrow();
  });

  it("never throws when storage refuses to read or write", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    expect(loadConversation("sql")).toEqual([]);
    expect(() => saveConversation("sql", exchange(2))).not.toThrow();
    expect(() => saveConversation("sql", [])).not.toThrow();
    expect(() => clearConversation("sql")).not.toThrow();
  });

  it("clears one screen's conversation only", () => {
    saveConversation("sql", exchange(2));
    saveConversation("pipeline:p1", exchange(2));

    clearConversation("sql");

    expect(window.sessionStorage.getItem(SQL_KEY)).toBeNull();
    expect(loadConversation("sql")).toEqual([]);
    expect(loadConversation("pipeline:p1")).toHaveLength(2);
  });

  it("removes the key when an empty conversation is saved", () => {
    saveConversation("sql", exchange(2));

    saveConversation("sql", []);

    expect(window.sessionStorage.getItem(SQL_KEY)).toBeNull();
  });
});

describe("historyForRequest", () => {
  it("sends only the last 10 turns", () => {
    const history = historyForRequest(exchange(14));

    expect(MAX_HISTORY_TURNS).toBe(10);
    expect(history).toHaveLength(10);
    expect(history[0]).toEqual({ role: "user", text: "turn 4" });
    expect(history[9]).toEqual({ role: "assistant", text: "turn 13" });
  });

  it("sends a short conversation whole", () => {
    expect(historyForRequest([])).toEqual([]);
    expect(historyForRequest(exchange(3))).toHaveLength(3);
  });

  it("sends the SQL of an answer back with its text, never the token counts", () => {
    const history = historyForRequest([
      { role: "user", text: "질문" },
      {
        role: "assistant",
        text: "답",
        sql: "SELECT 1",
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      { role: "user", text: "다음", sql: "SELECT 'not an answer'" },
      { role: "assistant", text: "SQL 없는 답", sql: null },
    ]);

    expect(history).toEqual([
      { role: "user", text: "질문" },
      { role: "assistant", text: "답", sql: "SELECT 1" },
      { role: "user", text: "다음" },
      { role: "assistant", text: "SQL 없는 답" },
    ]);
  });

  it("shortens what the API would refuse instead of failing every later question", () => {
    const history = historyForRequest([
      { role: "user", text: "가".repeat(9000) },
      { role: "assistant", text: "답", sql: "S".repeat(20_001) },
    ]);

    expect(history[0].text).toHaveLength(8000);
    expect(history[1]).toEqual({ role: "assistant", text: "답" });
  });
});
