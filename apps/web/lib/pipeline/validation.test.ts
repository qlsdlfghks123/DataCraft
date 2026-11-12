import { describe, expect, it } from "vitest";

import { graphLevelIssues, nodeChecks } from "@/lib/pipeline/validation";
import type { GraphValidation, PipelineGraph } from "@/lib/types/api";

const GRAPH: PipelineGraph = {
  schema_version: 1,
  nodes: [
    { id: "out", type: "output", params: { dataset_name: "결과" } },
    { id: "keep", type: "select", params: { columns: ["id"] } },
    { id: "src", type: "source", params: { dataset_version_id: null } },
    { id: "big", type: "filter", params: { column: "amount", operator: "gt", value: 1 } },
  ],
  edges: [
    { source: "src", target: "keep", target_handle: "input" },
    { source: "keep", target: "big", target_handle: "input" },
    { source: "big", target: "out", target_handle: "input" },
  ],
};

const ID = { name: "id", type: "integer" } as const;
const AMOUNT = { name: "amount", type: "integer" } as const;

function validation(overrides: Partial<GraphValidation>): GraphValidation {
  return {
    valid: false,
    issues: [],
    output_columns: [],
    node_schemas: {},
    execution_order: [],
    ...overrides,
  };
}

describe("nodeChecks", () => {
  it("lists nodes in execution order with the columns they produce", () => {
    const checks = nodeChecks(
      GRAPH,
      validation({
        valid: true,
        execution_order: ["src", "keep", "big", "out"],
        node_schemas: { src: [ID, AMOUNT], keep: [ID], big: [ID], out: [ID] },
      }),
    );

    expect(checks.map((check) => [check.step, check.node.id, check.status])).toEqual([
      [1, "src", "ok"],
      [2, "keep", "ok"],
      [3, "big", "ok"],
      [4, "out", "ok"],
    ]);
    expect(checks[0].columns).toEqual([ID, AMOUNT]);
  });

  it("separates the node with the problem from the nodes it blocks", () => {
    const issue = {
      code: "PIPELINE_INVALID",
      message: "‘amount’ 열이 입력 데이터에 없습니다.",
      node_id: "big",
      field: "column",
    };
    const checks = nodeChecks(
      GRAPH,
      validation({
        issues: [issue],
        execution_order: ["src", "keep", "big", "out"],
        node_schemas: { src: [ID, AMOUNT], keep: [ID] },
      }),
    );

    expect(checks.map((check) => [check.node.id, check.status])).toEqual([
      ["src", "ok"],
      ["keep", "ok"],
      ["big", "problem"],
      ["out", "blocked"],
    ]);
    expect(checks[2].issues).toEqual([issue]);
    expect(checks[3].issues).toEqual([]);
    expect(checks[3].columns).toBeNull();
  });

  it("keeps document order and no step numbers while there is a cycle", () => {
    const checks = nodeChecks(
      GRAPH,
      validation({
        issues: [
          { code: "PIPELINE_CYCLE", message: "순환", node_id: "keep", field: null },
        ],
        node_schemas: { src: [ID] },
      }),
    );

    expect(checks.map((check) => [check.step, check.node.id, check.status])).toEqual([
      [null, "out", "blocked"],
      [null, "keep", "problem"],
      [null, "src", "ok"],
      [null, "big", "blocked"],
    ]);
  });

  it("puts nodes the result does not know about last", () => {
    const checks = nodeChecks(
      GRAPH,
      validation({ execution_order: ["src", "out"], node_schemas: { src: [ID] } }),
    );

    expect(checks.map((check) => check.node.id)).toEqual(["src", "out", "keep", "big"]);
  });
});

describe("graphLevelIssues", () => {
  it("returns only issues that point at no node", () => {
    const whole = {
      code: "PIPELINE_INVALID",
      message: "결과 저장 노드가 필요합니다.",
      node_id: null,
      field: null,
    };
    const result = validation({
      issues: [
        whole,
        { code: "PIPELINE_INVALID", message: "x", node_id: "src", field: null },
      ],
    });

    expect(graphLevelIssues(result)).toEqual([whole]);
  });
});
