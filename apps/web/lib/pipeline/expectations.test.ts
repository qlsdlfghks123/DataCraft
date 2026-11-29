import { describe, expect, it } from "vitest";

import {
  columnsForKind,
  describeRule,
  newRule,
  ruleColumnProblem,
} from "@/lib/pipeline/expectations";
import { EMPTY_GRAPH, upstreamSources } from "@/lib/pipeline/model";
import type { PipelineGraph, SchemaColumn } from "@/lib/types/api";

const COLUMNS: SchemaColumn[] = [
  { name: "id", type: "integer" },
  { name: "region", type: "string" },
  { name: "score", type: "float" },
  { name: "ok", type: "boolean" },
];

describe("expectation rules", () => {
  it("offers only the columns a rule can be checked on", () => {
    expect(columnsForKind("range", COLUMNS).map((c) => c.name)).toEqual(["id", "score"]);
    expect(columnsForKind("allowed_values", COLUMNS).map((c) => c.name)).toEqual([
      "id",
      "region",
      "ok",
    ]);
    expect(columnsForKind("not_null", COLUMNS)).toHaveLength(4);
  });

  it("describes rules like the server", () => {
    expect(describeRule({ kind: "not_null", column: "id" })).toBe("‘id’ 빈 값 없음");
    expect(describeRule({ kind: "unique", columns: ["id", "region"] })).toBe(
      "‘id’, ‘region’ 중복 없음",
    );
    expect(describeRule({ kind: "range", column: "score", min: 0, max: null })).toBe(
      "‘score’ 0 이상",
    );
    expect(
      describeRule({ kind: "allowed_values", column: "id", values: [1, 2, 3, 4, 5, 6] }),
    ).toBe("‘id’ 값은 1, 2, 3, 4, 5 외 1개 중 하나");
    expect(describeRule(newRule("unique"))).toBe("중복 없음 (열을 고르세요)");
  });

  it("notes a column that is gone or of a type the rule cannot check", () => {
    expect(ruleColumnProblem({ kind: "not_null", column: "gone" }, COLUMNS)).toBe(
      "‘gone’ 열이 데이터에 없습니다.",
    );
    expect(ruleColumnProblem({ kind: "range", column: "region", min: 1 }, COLUMNS)).toBe(
      "문자열 열에는 값의 범위 규칙을 쓸 수 없습니다.",
    );
    expect(ruleColumnProblem({ kind: "range", column: "id", min: 1 }, COLUMNS)).toBeNull();
    expect(ruleColumnProblem({ kind: "not_null", column: "gone" }, null)).toBeNull();
  });
});

describe("upstreamSources", () => {
  it("walks back through every input to the sources", () => {
    const graph: PipelineGraph = {
      ...EMPTY_GRAPH,
      nodes: [
        { id: "a", type: "source", params: { dataset_version_id: "v1" } },
        { id: "b", type: "source", params: { dataset_version_id: "v2" } },
        {
          id: "u",
          type: "union",
          params: { columns: "all", source_column: "", first_label: "1", second_label: "2" },
        },
        { id: "f", type: "filter", params: { column: "", operator: "eq" } },
        { id: "c", type: "check", params: { rules: [], on_fail: "stop" } },
      ],
      edges: [
        { source: "a", target: "u", target_handle: "first" },
        { source: "b", target: "f", target_handle: "input" },
        { source: "f", target: "u", target_handle: "second" },
        { source: "u", target: "c", target_handle: "input" },
      ],
    };

    expect(upstreamSources(graph, "c").map((node) => node.id)).toEqual(["a", "b"]);
    expect(upstreamSources(graph, "a")).toEqual([]);
  });
});
