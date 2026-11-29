import { describe, expect, it } from "vitest";

import {
  describeSelections,
  filterColumns,
  kindsForType,
  newFilterId,
  selectionsOf,
} from "@/lib/dashboard/filters";
import type { Chart, DashboardFilter } from "@/lib/types/api";

function chart(id: string, columns: Chart["source"]["columns"]): Chart {
  return { id, source: { columns } } as unknown as Chart;
}

const FILTERS: DashboardFilter[] = [
  { id: "p", column: "day", kind: "date_range", label: "" },
  { id: "r", column: "region", kind: "values", label: "지역" },
  { id: "a", column: "amount", kind: "number_range", label: "" },
];

describe("dashboard filters", () => {
  it("offers the kinds a column type can use", () => {
    expect(kindsForType("date")).toEqual(["date_range", "values"]);
    expect(kindsForType("datetime")).toEqual(["date_range"]);
    expect(kindsForType("integer")).toEqual(["number_range", "values"]);
    expect(kindsForType("string")).toEqual(["values"]);
    expect(kindsForType("time")).toEqual([]);
  });

  it("lists columns by how many charts share them", () => {
    const columns = filterColumns([
      chart("c1", [
        { name: "day", type: "date" },
        { name: "region", type: "string" },
      ]),
      chart("c2", [{ name: "region", type: "string" }]),
      chart("c1", [{ name: "ignored", type: "string" }]),
    ]);

    expect(columns).toEqual([
      { name: "region", types: ["string"], charts: 2 },
      { name: "day", types: ["date"], charts: 1 },
    ]);
  });

  it("picks an unused id", () => {
    expect(newFilterId([])).toBe("f1");
    expect(newFilterId([{ ...FILTERS[0], id: "f2" }])).toBe("f3");
  });

  it("sends only what was chosen, numbers as numbers", () => {
    expect(
      selectionsOf(FILTERS, {
        p: { min: "2026-01-01", max: "", values: [] },
        r: { min: "", max: "", values: ["A"] },
        a: { min: " 10 ", max: "abc", values: [] },
      }),
    ).toEqual([
      { filter_id: "p", min: "2026-01-01", max: null },
      { filter_id: "r", values: ["A"] },
      { filter_id: "a", min: 10, max: "abc" },
    ]);
    expect(
      selectionsOf(FILTERS, { r: { min: "", max: "", values: [] } }),
    ).toEqual([]);
  });
});

describe("describeSelections", () => {
  it("puts each applied selection in words, in the order applied", () => {
    expect(
      describeSelections(FILTERS, [
        { filter_id: "r", values: ["서울", "부산"] },
        { filter_id: "p", min: "2026-01-01", max: "2026-03-31" },
        { filter_id: "a", min: 10, max: null },
        { filter_id: "gone", values: ["x"] },
      ]),
    ).toEqual(["지역: 서울, 부산", "day: 2026-01-01 ~ 2026-03-31", "amount: 10 이상"]);
    expect(describeSelections(FILTERS, [{ filter_id: "a", min: null, max: 5 }])).toEqual([
      "amount: 5 이하",
    ]);
    expect(describeSelections(FILTERS, [{ filter_id: "r", values: [true] }])).toEqual([
      "지역: 참",
    ]);
  });
});
