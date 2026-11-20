import { describe, expect, it } from "vitest";

import { formatLiteral, parseLiteral, parseLiteralList } from "@/lib/pipeline/values";

describe("parseLiteral", () => {
  it.each([
    ["integer", "42", 42],
    ["integer", " -7 ", -7],
    ["float", "1.5", 1.5],
    ["float", "3", 3],
    ["float", "1e3", 1000],
    // Decimals travel as text so that no digit is rounded.
    ["decimal", "12345678901234567.89", "12345678901234567.89"],
    ["decimal", " -0.5 ", "-0.5"],
    ["decimal", ".25", ".25"],
    ["decimal", "1".repeat(38), "1".repeat(38)],
    ["decimal", "0." + "1".repeat(38), "0." + "1".repeat(38)],
    ["boolean", "true", true],
    ["boolean", "false", false],
    ["string", " keep spaces ", " keep spaces "],
    ["string", "", ""],
    ["date", "2026-01-31", "2026-01-31"],
    ["datetime", "2026-01-31T09:30", "2026-01-31 09:30"],
    ["datetime", "2026-01-31 09:30:15", "2026-01-31 09:30:15"],
    ["time", "09:30", "09:30"],
  ] as const)("%s %j -> %j", (type, text, expected) => {
    expect(parseLiteral(text, type)).toEqual({ ok: true, value: expected });
  });

  it.each([
    ["integer", "1.5"],
    ["integer", "abc"],
    ["integer", ""],
    ["integer", "9007199254740993"],
    ["integer", "1e3"],
    ["float", "abc"],
    ["float", "1e999"],
    ["float", ""],
    ["decimal", "1e5"],
    ["decimal", "abc"],
    ["decimal", ""],
    ["decimal", "1".repeat(39)],
    ["decimal", "1".repeat(20) + "." + "1".repeat(19)],
    ["boolean", "yes"],
    ["boolean", "1"],
    ["date", "2026/01/31"],
    ["date", "01-31-2026"],
    ["datetime", "2026-01-31"],
    ["time", "9am"],
  ] as const)("rejects %s %j", (type, text) => {
    expect(parseLiteral(text, type).ok).toBe(false);
  });

  it("does not turn numeric text into a number for string columns", () => {
    expect(parseLiteral("007", "string")).toEqual({ ok: true, value: "007" });
  });
});

describe("parseLiteralList", () => {
  it("parses comma separated values of the column type", () => {
    expect(parseLiteralList("1, 2,3", "integer")).toEqual({ ok: true, values: [1, 2, 3] });
    expect(parseLiteralList("kim, lee", "string")).toEqual({
      ok: true,
      values: ["kim", "lee"],
    });
  });

  it("rejects an empty list and wrong items", () => {
    expect(parseLiteralList(" , ", "integer").ok).toBe(false);
    expect(parseLiteralList("1, x", "integer").ok).toBe(false);
  });
});

describe("formatLiteral", () => {
  it("formats stored values for a form field", () => {
    expect(formatLiteral(null)).toBe("");
    expect(formatLiteral(undefined)).toBe("");
    expect(formatLiteral(0)).toBe("0");
    expect(formatLiteral(false)).toBe("false");
    expect(formatLiteral([1, 2])).toBe("1, 2");
  });
});
