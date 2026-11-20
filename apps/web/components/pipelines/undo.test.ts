import { describe, expect, it } from "vitest";

import { FLOW_NODE_TYPE, type FlowEdge, type FlowNode } from "@/components/pipelines/flow";
import { describeRemoval, removalOf, undoRemoval } from "@/components/pipelines/undo";
import { createNode, edgeId } from "@/lib/pipeline/model";
import type { GraphNodeType } from "@/lib/types/api";

function flowNode(type: GraphNodeType, id: string): FlowNode {
  const node = { ...createNode(type, [], { x: 0, y: 0 }), id };
  return { id, type: FLOW_NODE_TYPE, position: { x: 0, y: 0 }, data: { node } };
}

function flowEdge(source: string, target: string, handle = "input"): FlowEdge {
  const edge = { source, target, target_handle: handle };
  return { id: edgeId(edge), source, target, targetHandle: handle };
}

// source -> filter -> output
const NODES = [flowNode("source", "src"), flowNode("filter", "f"), flowNode("output", "out")];
const EDGES = [flowEdge("src", "f"), flowEdge("f", "out")];

function without(removal: ReturnType<typeof removalOf>) {
  const ids = new Set(removal.nodes.map((node) => node.id));
  const edgeIds = new Set(removal.edges.map((edge) => edge.id));
  return {
    nodes: NODES.filter((node) => !ids.has(node.id)),
    edges: EDGES.filter((edge) => !edgeIds.has(edge.id)),
  };
}

describe("removals", () => {
  it("takes a node together with its connections and puts them back", () => {
    const removal = removalOf(NODES, EDGES, ["f"]);
    expect(removal.nodes.map((node) => node.id)).toEqual(["f"]);
    expect(removal.edges).toHaveLength(2);

    const after = without(removal);
    const undone = undoRemoval(after.nodes, after.edges, removal);

    expect(undone.nodes.map((node) => node.id).sort()).toEqual(["f", "out", "src"]);
    expect(undone.edges.map((edge) => edge.id).sort()).toEqual(EDGES.map((e) => e.id).sort());
    expect(undone.nodes.find((node) => node.id === "f")?.selected).toBe(true);
  });

  it("keeps what was edited after the removal", () => {
    const removal = removalOf(NODES, EDGES, ["f"]);
    const after = without(removal);
    // Later: a new sort node now feeds the output.
    const sort = flowNode("sort", "s");
    const later = {
      nodes: [...after.nodes, sort],
      edges: [...after.edges, flowEdge("src", "s"), flowEdge("s", "out")],
    };

    const undone = undoRemoval(later.nodes, later.edges, removal);

    expect(undone.nodes.map((node) => node.id).sort()).toEqual(["f", "out", "s", "src"]);
    // The output's input is taken by the sort node, so f -> out stays out.
    expect(undone.edges.map((edge) => `${edge.source}>${edge.target}`).sort()).toEqual([
      "s>out",
      "src>f",
      "src>s",
    ]);
  });

  it("brings back a connection only when both of its nodes exist", () => {
    const removal = removalOf(NODES, EDGES, ["f"]);
    const after = without(removal);
    const withoutOutput = after.nodes.filter((node) => node.id !== "out");

    const undone = undoRemoval(withoutOutput, after.edges, removal);

    expect(undone.edges.map((edge) => `${edge.source}>${edge.target}`)).toEqual(["src>f"]);
  });

  it("can take a connection alone", () => {
    const removal = removalOf(NODES, EDGES, [], [EDGES[1].id]);

    expect(removal).toEqual({ nodes: [], edges: [EDGES[1]] });
    expect(describeRemoval(removal)).toBe("연결 1개를 삭제했습니다.");
  });

  it("describes what was removed", () => {
    expect(describeRemoval(removalOf(NODES, EDGES, ["f"]))).toBe("‘행 필터’ 노드를 삭제했습니다.");
    expect(describeRemoval(removalOf(NODES, EDGES, ["f", "out"]))).toBe("노드 2개를 삭제했습니다.");
  });
});
