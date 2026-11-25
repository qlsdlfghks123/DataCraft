import { describe, expect, it } from "vitest";

import { rowCountChange, rowCountLine } from "@/lib/pipeline/row-counts";
import type { NodeRowCounts } from "@/lib/types/api";

function counts(overrides: Partial<NodeRowCounts>): NodeRowCounts {
  return { node_id: "n", inputs: [], output_rows: null, ...overrides };
}

const input = (rows: number | null, handle = "input") => ({ handle, node_id: "a", rows });

describe("rowCountLine", () => {
  it("says what a source reads", () => {
    expect(rowCountLine("source", counts({ output_rows: 12345 }))).toBe("읽는 행 12,345행");
  });

  it("shows rows in and out of a single-input node", () => {
    expect(rowCountLine("filter", counts({ inputs: [input(1200)], output_rows: 1034 }))).toBe(
      "입력 1,200행 → 출력 1,034행",
    );
  });

  it("marks a count that is not known yet", () => {
    expect(rowCountLine("filter", counts({ inputs: [input(1200)] }))).toBe(
      "입력 1,200행 → 출력 ?행",
    );
    expect(rowCountLine("sort", counts({}))).toBe("입력 ?행 → 출력 ?행");
  });

  it("names both inputs of a join and what a result stores", () => {
    expect(
      rowCountLine(
        "join",
        counts({ inputs: [input(10, "left"), input(null, "right")], output_rows: null }),
      ),
    ).toBe("왼쪽 10행 · 오른쪽 ?행 → 출력 ?행");
    expect(rowCountLine("output", counts({ inputs: [input(7)], output_rows: 7 }))).toBe(
      "입력 7행 → 저장 7행",
    );
  });
});

describe("rowCountChange", () => {
  it("says how the count changes through a node", () => {
    expect(rowCountChange("filter", counts({ inputs: [input(10)], output_rows: 4 }))).toBe(
      "6행 줄어듭니다.",
    );
    expect(rowCountChange("sort", counts({ inputs: [input(10)], output_rows: 10 }))).toBe(
      "행 수가 그대로입니다.",
    );
    expect(rowCountChange("fill_null", counts({ inputs: [input(1)], output_rows: 1001 }))).toBe(
      "1,000행 늘어납니다.",
    );
  });

  it("says nothing when it cannot be told", () => {
    expect(rowCountChange("filter", counts({ inputs: [input(10)] }))).toBeNull();
    expect(rowCountChange("filter", counts({ inputs: [input(null)], output_rows: 3 }))).toBeNull();
    expect(rowCountChange("source", counts({ output_rows: 3 }))).toBeNull();
    expect(
      rowCountChange("join", counts({ inputs: [input(1, "left"), input(2, "right")], output_rows: 2 })),
    ).toBeNull();
  });
});