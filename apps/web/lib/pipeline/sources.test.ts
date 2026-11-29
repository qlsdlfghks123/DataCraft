import { describe, expect, it } from "vitest";

import {
  changesBreakColumns,
  describeColumnChanges,
  outdatedSources,
  sourceNamesOf,
  sourceVersionKey,
  withLatestSources,
} from "@/lib/pipeline/sources";
import type { PipelineGraph, SourceVersion } from "@/lib/types/api";

function status(overrides: Partial<SourceVersion>): SourceVersion {
  return {
    node_id: "src",
    version_id: "v1",
    state: "current",
    dataset_id: "d1",
    dataset_name: "sales",
    version_number: 1,
    latest_version_id: "v1",
    latest_version_number: 1,
    column_changes: [],
    ...overrides,
  };
}

const GRAPH: PipelineGraph = {
  schema_version: 1,
  nodes: [
    { id: "a", type: "source", params: { dataset_version_id: "v1" } },
    { id: "b", type: "source", params: { dataset_version_id: "w1" } },
    { id: "out", type: "output", params: { dataset_name: "결과" } },
  ],
  edges: [],
  settings: { on_null_comparison: "exclude" },
};

describe("sourceVersionKey", () => {
  it("names each source with the version it reads", () => {
    expect(sourceVersionKey(GRAPH)).toBe("a=v1|b=w1");
    expect(
      sourceVersionKey({
        ...GRAPH,
        nodes: [{ id: "a", type: "source", params: { dataset_version_id: null } }],
      }),
    ).toBe("a=");
  });
});

describe("withLatestSources", () => {
  const items = [
    status({ node_id: "a", state: "outdated", latest_version_id: "v3", latest_version_number: 3 }),
    status({ node_id: "b", version_id: "w1", latest_version_id: "w1" }),
  ];

  it("moves only the outdated sources", () => {
    const moved = withLatestSources(GRAPH, items);
    expect(moved.nodes.map((node) => node.params)).toEqual([
      { dataset_version_id: "v3" },
      { dataset_version_id: "w1" },
      { dataset_name: "결과" },
    ]);
    expect(outdatedSources(items).map((item) => item.node_id)).toEqual(["a"]);
  });

  it("leaves a source alone when another version was picked since", () => {
    const picked: PipelineGraph = {
      ...GRAPH,
      nodes: [{ id: "a", type: "source", params: { dataset_version_id: "v2" } }],
    };
    expect(withLatestSources(picked, items)).toEqual(picked);
  });
});

describe("sourceNamesOf", () => {
  it("names old versions too and skips unknown ones", () => {
    const names = sourceNamesOf([
      status({ version_id: "v1", dataset_name: "sales" }),
      status({ node_id: "x", version_id: "gone", state: "unavailable", dataset_name: null }),
      status({ node_id: "y", version_id: null, state: "unset", dataset_name: null }),
    ]);
    expect([...names]).toEqual([["v1", "sales"]]);
  });
});

describe("describeColumnChanges", () => {
  it("says what changes, at most three columns", () => {
    expect(describeColumnChanges([])).toBe("열은 같습니다");
    expect(
      describeColumnChanges([
        { name: "b", change: "removed", before_type: "integer", after_type: null },
        { name: "a", change: "type_changed", before_type: "integer", after_type: "string" },
      ]),
    ).toBe("‘b’ 없어짐, ‘a’ 정수 → 문자열");
    expect(
      describeColumnChanges(
        ["c1", "c2", "c3", "c4", "c5"].map((name) => ({
          name,
          change: "added" as const,
          before_type: null,
          after_type: "float" as const,
        })),
      ),
    ).toBe("‘c1’ 추가(실수), ‘c2’ 추가(실수), ‘c3’ 추가(실수) 외 2개");
  });

  it("treats only added columns as safe", () => {
    expect(
      changesBreakColumns([
        { name: "c", change: "added", before_type: null, after_type: "string" },
      ]),
    ).toBe(false);
    expect(
      changesBreakColumns([
        { name: "c", change: "removed", before_type: "string", after_type: null },
      ]),
    ).toBe(true);
  });
});
