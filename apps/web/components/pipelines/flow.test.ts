import { describe, expect, it } from "vitest";

import {
  fromFlow,
  toFlowEdges,
  toFlowNodes,
  toGraphEdges,
} from "@/components/pipelines/flow";
import type { PipelineGraph } from "@/lib/types/api";

const GRAPH: PipelineGraph = {
  schema_version: 1,
  nodes: [
    {
      id: "src",
      type: "source",
      position: { x: 0, y: 0 },
      params: { dataset_version_id: "11111111-2222-3333-4444-555555555555" },
    },
    {
      id: "keep",
      type: "filter",
      position: { x: 260, y: 40 },
      params: { column: "amount", operator: "in", value: [1, 2.5] },
    },
    {
      id: "sum",
      type: "group_by",
      position: { x: 520, y: 0 },
      params: {
        keys: ["region"],
        aggregations: [{ function: "sum", column: "amount", alias: "total" }],
      },
    },
    {
      id: "out",
      type: "output",
      position: { x: 780, y: 0 },
      params: { dataset_name: "지역별 매출" },
    },
  ],
  edges: [
    { source: "src", target: "keep", target_handle: "input" },
    { source: "keep", target: "sum", target_handle: "input" },
    { source: "sum", target: "out", target_handle: "input" },
  ],
  settings: { on_null_comparison: "include" },
};

describe("flow conversion", () => {
  it("round-trips a graph without changing it", () => {
    const nodes = toFlowNodes(GRAPH);
    const edges = toFlowEdges(GRAPH.edges);

    expect(fromFlow(nodes, edges, GRAPH.settings)).toEqual(GRAPH);
  });

  it("creates one canvas node and edge per graph node and edge", () => {
    const nodes = toFlowNodes(GRAPH);
    const edges = toFlowEdges(GRAPH.edges);

    expect(nodes.map((node) => node.id)).toEqual(["src", "keep", "sum", "out"]);
    expect(nodes.every((node) => node.type === "pipeline")).toBe(true);
    expect(edges.map((edge) => edge.id)).toEqual([
      "src->keep:input",
      "keep->sum:input",
      "sum->out:input",
    ]);
    expect(toGraphEdges(edges)).toEqual(GRAPH.edges);
  });

  it("stores moved nodes at whole-pixel positions", () => {
    const nodes = toFlowNodes(GRAPH);
    nodes[1] = { ...nodes[1], position: { x: 300.6, y: -12.2 } };

    const saved = fromFlow(nodes, toFlowEdges(GRAPH.edges), GRAPH.settings);

    expect(saved.nodes[1].position).toEqual({ x: 301, y: -12 });
  });

  it("lays out nodes that were saved without positions", () => {
    const unplaced: PipelineGraph = {
      ...GRAPH,
      nodes: GRAPH.nodes.map((node) => ({ ...node, position: null })),
    };

    const xs = toFlowNodes(unplaced).map((node) => node.position.x);

    expect(xs).toEqual([0, 260, 520, 780]);
  });

  it("defaults missing settings", () => {
    const saved = fromFlow([], [], undefined);

    expect(saved).toEqual({
      schema_version: 1,
      nodes: [],
      edges: [],
      settings: { on_null_comparison: "exclude" },
    });
  });
});
