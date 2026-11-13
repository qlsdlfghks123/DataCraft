import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api/client";
import {
  describeDenyReason,
  describeSqlError,
  insertAtSelection,
  newQueryId,
  quoteIdentifier,
  rowLimitChoices,
  starterQuery,
} from "@/lib/sql/model";

describe("quoteIdentifier", () => {
  it("leaves simple lowercase names as they are", () => {
    expect(quoteIdentifier("orders")).toBe("orders");
    expect(quoteIdentifier("order_id2")).toBe("order_id2");
    expect(quoteIdentifier("_tmp")).toBe("_tmp");
  });

  it("quotes names with spaces, hyphens, capitals, digits first or other scripts", () => {
    expect(quoteIdentifier("주문 상세")).toBe('"주문 상세"');
    expect(quoteIdentifier("지역별매출")).toBe('"지역별매출"');
    expect(quoteIdentifier("e2e-sales")).toBe('"e2e-sales"');
    expect(quoteIdentifier("Orders")).toBe('"Orders"');
    expect(quoteIdentifier("2026")).toBe('"2026"');
  });

  it("quotes reserved words and doubles embedded quotes", () => {
    expect(quoteIdentifier("order")).toBe('"order"');
    expect(quoteIdentifier("select")).toBe('"select"');
    expect(quoteIdentifier('a"b')).toBe('"a""b"');
  });
});

describe("insertAtSelection", () => {
  it("inserts at the cursor and moves the cursor behind the text", () => {
    expect(insertAtSelection("SELECT  FROM t", 7, 7, "qty")).toEqual({
      text: "SELECT qty FROM t",
      cursor: 10,
    });
  });

  it("replaces a selection", () => {
    expect(insertAtSelection("FROM old_name", 5, 13, "orders")).toEqual({
      text: "FROM orders",
      cursor: 11,
    });
  });

  it("clamps positions that lie outside the text", () => {
    expect(insertAtSelection("ab", 99, 120, "c")).toEqual({ text: "abc", cursor: 3 });
    expect(insertAtSelection("ab", -5, 1, "c")).toEqual({ text: "cb", cursor: 1 });
  });
});

describe("starterQuery", () => {
  it("writes a bounded select with the name quoted as needed", () => {
    expect(starterQuery("orders")).toBe("SELECT *\nFROM orders\nLIMIT 100");
    expect(starterQuery("주문 상세")).toBe('SELECT *\nFROM "주문 상세"\nLIMIT 100');
  });
});

describe("newQueryId", () => {
  it("returns distinct lowercase UUIDs the API accepts", () => {
    const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const first = newQueryId();
    expect(first).toMatch(pattern);
    expect(newQueryId()).not.toBe(first);
  });
});

describe("rowLimitChoices", () => {
  it("offers steps up to the server maximum, including the default and the maximum", () => {
    expect(rowLimitChoices({ sql_default_rows: 200, sql_max_rows: 1000 })).toEqual([
      50, 100, 200, 500, 1000,
    ]);
  });

  it("never offers more than the maximum", () => {
    expect(rowLimitChoices({ sql_default_rows: 200, sql_max_rows: 120 })).toEqual([
      50, 100, 120,
    ]);
    expect(rowLimitChoices({ sql_default_rows: 2, sql_max_rows: 3 })).toEqual([2, 3]);
  });
});

function apiError(status: number, code: string, details: string[] = []): ApiError {
  return new ApiError({
    status,
    code,
    message: "서버 메시지",
    requestId: "req-1",
    details: details.map((message) => ({ field: null, message })),
  });
}

describe("describeSqlError", () => {
  it("names the reason of a refusal", () => {
    const problem = describeSqlError(apiError(422, "QUERY_DENIED", ["NOT_SELECT"]));

    expect(problem).toMatchObject({
      tone: "error",
      title: "실행할 수 없는 쿼리입니다",
      message: "서버 메시지",
      reason: "SELECT가 아닌 문 (NOT_SELECT)",
      engineMessage: null,
    });
  });

  it("passes on the engine message of a failed query", () => {
    const problem = describeSqlError(
      apiError(400, "QUERY_FAILED", ['Referenced column "nope" not found']),
    );

    expect(problem.title).toBe("쿼리를 실행하지 못했습니다");
    expect(problem.engineMessage).toBe('Referenced column "nope" not found');
    expect(problem.reason).toBeNull();
  });

  it("tells the limits apart by status", () => {
    const title = (status: number) =>
      describeSqlError(apiError(status, "RESOURCE_LIMIT")).title;

    expect(title(408)).toContain("실행 시간");
    expect(title(413)).toContain("메모리");
    expect(title(429)).toContain("더 실행할 수 없습니다");
  });

  it("treats a cancellation as a notice, not a failure", () => {
    const problem = describeSqlError(apiError(409, "CANCELLED"));

    expect(problem.tone).toBe("notice");
    expect(problem.title).toBe("쿼리 실행을 취소했습니다");
  });

  it("falls back to the server message for anything else", () => {
    const problem = describeSqlError(apiError(0, "NETWORK"));

    expect(problem).toMatchObject({ tone: "error", message: "서버 메시지" });
  });
});

describe("describeDenyReason", () => {
  it("shows an unknown code unchanged", () => {
    expect(describeDenyReason("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(describeDenyReason("UNKNOWN_TABLE")).toBe(
      "등록되지 않은 데이터셋 (UNKNOWN_TABLE)",
    );
  });
});
