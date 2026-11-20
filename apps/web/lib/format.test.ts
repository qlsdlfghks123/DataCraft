import { describe, expect, it } from "vitest";

import {
  describeCell,
  formatBytes,
  formatDateTime,
  formatNumber,
  formatPercent,
} from "@/lib/format";

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1023, "1,023 B"],
    [1024, "1 KiB"],
    [1536, "1.5 KiB"],
    [50 * 1024 * 1024, "50 MiB"],
    [100 * 1024 * 1024, "100 MiB"],
    [1024 ** 3 * 2.5, "2.5 GiB"],
  ])("formats %d bytes as %s", (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });
});

describe("formatNumber", () => {
  it("groups thousands", () => {
    expect(formatNumber(5_000_000)).toBe("5,000,000");
  });
});

describe("formatPercent", () => {
  it.each([
    [0, 10, "0%"],
    [1, 4, "25%"],
    [1, 3, "33%"],
    [1, 20, "5%"],
    [1, 40, "2.5%"],
    [1, 100_000, "0.1% 미만"],
    [3, 0, "0%"],
  ])("%d of %d is %s", (part, total, expected) => {
    expect(formatPercent(part, total)).toBe(expected);
  });
});

describe("formatDateTime", () => {
  it("returns the input when it is not a date", () => {
    expect(formatDateTime("not a date")).toBe("not a date");
  });

  it("formats ISO timestamps", () => {
    expect(formatDateTime("2026-11-11T06:30:00Z")).toMatch(/2026/);
  });
});

describe("describeCell", () => {
  it("marks null and empty strings as empty", () => {
    expect(describeCell(null)).toEqual({ text: "null", kind: "empty", numeric: false });
    expect(describeCell("")).toEqual({ text: "빈 문자열", kind: "empty", numeric: false });
  });

  it("keeps the text 'null' distinguishable from a missing value", () => {
    expect(describeCell("null").kind).toBe("value");
  });

  it("describes numbers and booleans", () => {
    expect(describeCell(0)).toEqual({ text: "0", kind: "value", numeric: true });
    expect(describeCell(-1.5).text).toBe("-1.5");
    expect(describeCell(false)).toEqual({ text: "false", kind: "value", numeric: false });
  });

  it("returns text unchanged, including markup and formulas", () => {
    expect(describeCell("<b>x</b>").text).toBe("<b>x</b>");
    expect(describeCell("=1+1").text).toBe("=1+1");
    expect(describeCell("9007199254740993").numeric).toBe(false);
  });

  it("aligns exact numbers sent as text as numbers when the column type says so", () => {
    expect(describeCell("9007199254740993", "integer")).toEqual({
      text: "9007199254740993",
      kind: "value",
      numeric: true,
    });
    expect(describeCell("12345678901234567.89", "decimal").numeric).toBe(true);
    expect(describeCell("12", "string").numeric).toBe(false);
  });
});
