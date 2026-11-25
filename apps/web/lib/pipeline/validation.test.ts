import { describe, expect, it } from "vitest";

import {
  graphLevelIssues,
  isIncomplete,
  issueCounts,
  nodeChecks,
} from "@/lib/pipeline/validation";
import type { GraphIssue, GraphValidation, PipelineGraph } from "@/lib/types/api";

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

function issue(overrides: Partial<GraphIssue>): GraphIssue {
  return {
    code: "PIPELINE_INVALID",
    message: "문제",
    node_id: null,
    field: null,
    kind: "error",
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
    const problem = issue({
      message: "‘amount’ 열이 입력 데이터에 없습니다.",
      node_id: "big",
      field: "column",
    });
    const checks = nodeChecks(
      GRAPH,
      validation({
        issues: [problem],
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
    expect(checks[2].issues).toEqual([problem]);
    expect(checks[3].issues).toEqual([]);
    expect(checks[3].columns).toBeNull();
  });

  it("tells a node still being set up from a node with a problem", () => {
    const unset = issue({
      message: "원본 데이터셋을 선택해 주세요.",
      node_id: "src",
      field: "dataset_version_id",
      kind: "incomplete",
    });
    const checks = nodeChecks(
      GRAPH,
      validation({ issues: [unset], execution_order: ["src", "keep", "big", "out"] }),
    );

    // Nothing is wrong yet: the source waits for a dataset, the rest for it.
    expect(checks.map((check) => [check.node.id, check.status])).toEqual([
      ["src", "incomplete"],
      ["keep", "waiting"],
      ["big", "waiting"],
      ["out", "waiting"],
    ]);
  });

  it("calls a node with any real problem a problem, and blocks what follows it", () => {
    const checks = nodeChecks(
      GRAPH,
      validation({
        issues: [
          issue({ node_id: "keep", field: "columns", kind: "incomplete" }),
          issue({ node_id: "keep", field: "columns" }),
        ],
        execution_order: ["src", "keep", "big", "out"],
        node_schemas: { src: [ID] },
      }),
    );

    expect(checks.map((check) => check.status)).toEqual([
      "ok",
      "problem",
      "blocked",
      "blocked",
    ]);
  });

  it("keeps document order and no step numbers while there is a cycle", () => {
    const checks = nodeChecks(
      GRAPH,
      validation({
        issues: [issue({ code: "PIPELINE_CYCLE", message: "순환", node_id: "keep" })],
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
    const whole = issue({ message: "결과 저장 노드가 필요합니다.", kind: "incomplete" });
    const result = validation({
      issues: [whole, issue({ message: "x", node_id: "src" })],
    });

    expect(graphLevelIssues(result)).toEqual([whole]);
  });
});

describe("issueCounts", () => {
  it("counts problems and settings still to make apart", () => {
    const result = validation({
      issues: [
        issue({ kind: "incomplete" }),
        issue({ kind: "incomplete", node_id: "src" }),
        issue({ node_id: "big" }),
      ],
    });

    expect(issueCounts(result)).toEqual({ errors: 1, incomplete: 2 });
    expect(isIncomplete(result.issues[0])).toBe(true);
    expect(isIncomplete(result.issues[2])).toBe(false);
  });
});
