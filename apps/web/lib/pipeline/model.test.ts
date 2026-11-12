import { describe, expect, it } from "vitest";

import {
  EMPTY_GRAPH,
  NODE_TYPES,
  createNode,
  inputColumns,
  inputOf,
  nodeSummary,
  removeNode,
  semanticKey,
  setNodeInput,
  withLayout,
  wouldCreateCycle,
} from "@/lib/pipeline/model";
import type { GraphEdge, GraphNode, PipelineGraph } from "@/lib/types/api";

const edge = (source: string, target: string): GraphEdge => ({
  source,
  target,
  target_handle: "input",
});

const CHAIN: GraphEdge[] = [edge("a", "b"), edge("b", "c")];

describe("createNode", () => {
  it("covers every node type with draft parameters", () => {
    const ids: string[] = [];
    for (const info of NODE_TYPES) {
      const node = createNode(info.type, ids, { x: 0, y: 0 });
      ids.push(node.id);
      expect(node.type).toBe(info.type);
      expect(node.id).toBe(`${info.type}_1`);
    }
    expect(new Set(ids).size).toBe(NODE_TYPES.length);
  });

  it("never reuses an id", () => {
    const node = createNode("filter", ["filter_1", "filter_2", "x"], { x: 1, y: 2 });

    expect(node.id).toBe("filter_3");
    expect(node.position).toEqual({ x: 1, y: 2 });
  });
});

describe("wouldCreateCycle", () => {
  it.each([
    ["a", "a", true],
    ["c", "a", true],
    ["c", "b", true],
    ["b", "a", true],
    ["a", "c", false],
    ["c", "d", false],
    ["d", "a", false],
  ])("%s -> %s is a cycle: %s", (source, target, expected) => {
    expect(wouldCreateCycle(CHAIN, source, target)).toBe(expected);
  });
});

describe("setNodeInput", () => {
  it("replaces the existing connection of an input", () => {
    const result = setNodeInput([...CHAIN, edge("x", "c")].slice(0, 2), "c", "a");

    expect(result).toEqual([edge("a", "b"), edge("a", "c")]);
    expect(inputOf(result, "c")).toBe("a");
  });

  it("disconnects with null", () => {
    expect(setNodeInput(CHAIN, "b", null)).toEqual([edge("b", "c")]);
    expect(inputOf(setNodeInput(CHAIN, "b", null), "b")).toBeNull();
  });

  it("refuses a connection that would create a cycle", () => {
    expect(setNodeInput(CHAIN, "a", "c")).toEqual(CHAIN);
    expect(setNodeInput(CHAIN, "a", "a")).toEqual(CHAIN);
  });
});

describe("inputColumns", () => {
  it("returns the schema of the node feeding the input", () => {
    const schemas = { a: [{ name: "id", type: "integer" as const }] };

    expect(inputColumns("b", CHAIN, schemas)).toEqual(schemas.a);
    expect(inputColumns("c", CHAIN, schemas)).toBeNull();
    expect(inputColumns("a", CHAIN, schemas)).toBeNull();
  });
});

describe("removeNode", () => {
  it("removes the node and its edges", () => {
    const graph: PipelineGraph = {
      ...EMPTY_GRAPH,
      nodes: ["a", "b", "c"].map((id) => ({
        id,
        type: "drop_duplicates" as const,
        params: { subset: null },
      })),
      edges: CHAIN,
    };

    const result = removeNode(graph, "b");

    expect(result.nodes.map((node) => node.id)).toEqual(["a", "c"]);
    expect(result.edges).toEqual([]);
  });
});

describe("withLayout", () => {
  const nodes: GraphNode[] = [
    { id: "s", type: "source", params: { dataset_version_id: null } },
    { id: "f", type: "filter", params: { column: "", operator: "eq", value: null } },
    { id: "o", type: "output", params: { dataset_name: "" } },
    { id: "lonely", type: "drop_duplicates", params: { subset: null } },
  ];
  const graph: PipelineGraph = {
    ...EMPTY_GRAPH,
    nodes,
    edges: [edge("s", "f"), edge("f", "o")],
  };

  it("places nodes left to right by depth without overlap", () => {
    const positions = Object.fromEntries(
      withLayout(graph).nodes.map((node) => [node.id, node.position]),
    );

    expect(positions.s).toEqual({ x: 0, y: 0 });
    expect(positions.f).toEqual({ x: 260, y: 0 });
    expect(positions.o).toEqual({ x: 520, y: 0 });
    expect(positions.lonely).toEqual({ x: 0, y: 130 });
  });

  it("keeps positions that already exist", () => {
    const placed = {
      ...graph,
      nodes: nodes.map((node) => ({ ...node, position: { x: 5, y: 7 } })),
    };

    expect(withLayout(placed)).toBe(placed);
  });

  it("terminates on a cyclic draft", () => {
    const cyclic = { ...graph, edges: [edge("f", "o"), edge("o", "f")] };

    expect(withLayout(cyclic).nodes).toHaveLength(4);
  });
});

describe("semanticKey", () => {
  const graph: PipelineGraph = {
    ...EMPTY_GRAPH,
    nodes: [
      { id: "s", type: "source", params: { dataset_version_id: null }, position: { x: 0, y: 0 } },
      { id: "o", type: "output", params: { dataset_name: "x" }, position: { x: 9, y: 9 } },
    ],
    edges: [edge("s", "o")],
  };

  it("ignores layout", () => {
    const moved = {
      ...graph,
      nodes: graph.nodes.map((node) => ({ ...node, position: { x: 100, y: 200 } })),
    };

    expect(semanticKey(moved)).toBe(semanticKey(graph));
  });

  it("changes with parameters, edges and settings", () => {
    const renamed = {
      ...graph,
      nodes: [graph.nodes[0], { ...graph.nodes[1], params: { dataset_name: "y" } }],
    } as PipelineGraph;

    expect(semanticKey(renamed)).not.toBe(semanticKey(graph));
    expect(semanticKey({ ...graph, edges: [] })).not.toBe(semanticKey(graph));
    expect(
      semanticKey({ ...graph, settings: { on_null_comparison: "include" } }),
    ).not.toBe(semanticKey(graph));
  });
});

describe("nodeSummary", () => {
  it("describes configured and unconfigured nodes", () => {
    expect(nodeSummary(createNode("filter", [], { x: 0, y: 0 }))).toBe("조건을 설정하세요");
    expect(
      nodeSummary({
        id: "f",
        type: "filter",
        params: { column: "amount", operator: "gte", value: 0 },
      }),
    ).toBe("amount 크거나 같음 0");
    expect(
      nodeSummary({
        id: "f",
        type: "filter",
        params: { column: "region", operator: "not_null", value: null },
      }),
    ).toBe("region: 빈 값이 아님");
    expect(
      nodeSummary({
        id: "g",
        type: "group_by",
        params: { keys: ["region"], aggregations: [{ function: "count" }] },
      }),
    ).toBe("region · 집계 1개");
    expect(nodeSummary({ id: "o", type: "output", params: { dataset_name: "결과" } })).toBe(
      "결과",
    );
  });
});
