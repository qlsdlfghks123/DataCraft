import { describe, expect, it } from "vitest";

import { FLOW_NODE_TYPE, type FlowEdge, type FlowNode } from "@/components/pipelines/flow";
import {
  describeRemoval,
  describeUndo,
  removalOf,
  undoDiscardsEdits,
  undoEntry,
  undoRemoval,
  type UndoEntry,
} from "@/components/pipelines/undo";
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

describe("undo entries", () => {
  it("undoes a removal entry exactly as a removal", () => {
    const removal = removalOf(NODES, EDGES, ["f"]);
    const after = without(removal);
    const entry: UndoEntry = { kind: "removal", removal };

    const undone = undoEntry(after.nodes, after.edges, entry);

    expect(undone).toEqual(undoRemoval(after.nodes, after.edges, removal));
    expect(undone.settings).toBeUndefined();
    expect(describeUndo(entry, "any")).toBe("‘행 필터’ 노드를 삭제했습니다.");
  });

  it("puts back the whole canvas from before an AI proposal was applied", () => {
    const before = NODES.map((node, index) => ({
      ...node,
      position: { x: index * 260, y: 40 },
      selected: node.id === "f",
    }));
    const entry: UndoEntry = {
      kind: "replace",
      nodes: before,
      edges: EDGES,
      settings: { on_null_comparison: "include" },
      appliedKey: "applied",
    };
    // The proposal replaced the filter with a sort and changed the setting;
    // a node was added by hand after applying it.
    const applied = [flowNode("source", "src"), flowNode("sort", "s"), flowNode("output", "out")];
    const later = [...applied, flowNode("drop_duplicates", "dd")];
    const laterEdges = [flowEdge("src", "s"), flowEdge("s", "out")];

    const undone = undoEntry(later, laterEdges, entry);

    // Exactly the nodes (with their places and selection) and connections of before.
    expect(undone.nodes).toEqual(before);
    expect(undone.edges).toEqual(EDGES);
    expect(undone.settings).toEqual({ on_null_comparison: "include" });
    expect(describeUndo(entry, "applied")).toBe("AI 제안 적용을 되돌릴 수 있습니다");
  });

  it("knows when undoing an applied proposal would also discard later edits", () => {
    const applied: UndoEntry = {
      kind: "replace",
      nodes: NODES,
      edges: EDGES,
      settings: { on_null_comparison: "exclude" },
      appliedKey: "applied",
    };
    const removal: UndoEntry = { kind: "removal", removal: removalOf(NODES, EDGES, ["f"]) };

    expect(undoDiscardsEdits(applied, "applied")).toBe(false);
    expect(undoDiscardsEdits(applied, "edited after applying")).toBe(true);
    // Undoing a removal keeps whatever was edited after it.
    expect(undoDiscardsEdits(removal, "anything")).toBe(false);
    expect(describeUndo(applied, "edited after applying")).toBe(
      "AI 제안 적용 전으로 되돌리면 적용한 뒤의 변경도 사라집니다.",
    );
    expect(describeUndo(removal, "anything")).toBe("‘행 필터’ 노드를 삭제했습니다.");
  });
});

describe("auto layout", () => {
  it("puts back only the places, keeping nodes added since and every connection", () => {
    const entry: UndoEntry = {
      kind: "layout",
      positions: new Map([
        ["src", { x: 40, y: 400 }],
        ["f", { x: -10, y: 5 }],
      ]),
    };
    const laidOut = [
      ...NODES.map((node, index) => ({ ...node, position: { x: index * 260, y: 0 } })),
      { ...flowNode("sort", "later"), position: { x: 900, y: 0 } },
    ];

    const restored = undoEntry(laidOut, EDGES, entry);

    expect(restored.nodes.map((node) => [node.id, node.position])).toEqual([
      ["src", { x: 40, y: 400 }],
      ["f", { x: -10, y: 5 }],
      ["out", { x: 520, y: 0 }],
      ["later", { x: 900, y: 0 }],
    ]);
    expect(restored.edges).toEqual(EDGES);
    expect(restored.settings).toBeUndefined();
    expect(undoDiscardsEdits(entry, "anything")).toBe(false);
    expect(describeUndo(entry, "anything")).toBe("노드를 자동으로 정렬했습니다.");
  });
});