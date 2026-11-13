import { describe, expect, it } from "vitest";

import {
  EMPTY_GRAPH,
  NODE_TYPES,
  connectableSources,
  createNode,
  inputColumns,
  inputOf,
  nextNodePosition,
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

  it("knows the inputs of every node type", () => {
    const inputs = Object.fromEntries(
      NODE_TYPES.map((info) => [info.type, info.inputs.map((port) => port.handle)]),
    );

    expect(inputs.source).toEqual([]);
    expect(inputs.join).toEqual(["left", "right"]);
    const single = NODE_TYPES.filter(
      (info) => info.type !== "source" && info.type !== "join",
    );
    expect(single).toHaveLength(9);
    for (const info of single) {
      expect(inputs[info.type]).toEqual(["input"]);
    }
    // Only the output node ends a pipeline.
    expect(NODE_TYPES.filter((info) => !info.hasOutput).map((info) => info.type)).toEqual([
      "output",
    ]);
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

  it("looks at one input of a node with several", () => {
    const schemas = {
      orders: [{ name: "order_id", type: "integer" as const }],
      products: [{ name: "name", type: "string" as const }],
    };
    const edges: GraphEdge[] = [
      { source: "orders", target: "j", target_handle: "left" },
      { source: "products", target: "j", target_handle: "right" },
    ];

    expect(inputColumns("j", edges, schemas, "left")).toEqual(schemas.orders);
    expect(inputColumns("j", edges, schemas, "right")).toEqual(schemas.products);
    expect(inputColumns("j", edges, schemas)).toBeNull();
  });
});

describe("join inputs", () => {
  const joinEdges: GraphEdge[] = [
    { source: "a", target: "j", target_handle: "left" },
    { source: "b", target: "j", target_handle: "right" },
  ];

  it("connects each side separately", () => {
    const swapped = setNodeInput(joinEdges, "j", "c", "right");

    expect(inputOf(swapped, "j", "left")).toBe("a");
    expect(inputOf(swapped, "j", "right")).toBe("c");
    expect(inputOf(setNodeInput(joinEdges, "j", null, "left"), "j", "left")).toBeNull();
  });

  it("lets one node feed both sides", () => {
    const both = setNodeInput(joinEdges, "j", "a", "right");

    expect(both).toEqual([
      { source: "a", target: "j", target_handle: "left" },
      { source: "a", target: "j", target_handle: "right" },
    ]);
  });
});

describe("connectableSources", () => {
  const node = (id: string, type: GraphNode["type"]): GraphNode =>
    ({ id, type, params: {} }) as GraphNode;
  const graph: PipelineGraph = {
    ...EMPTY_GRAPH,
    nodes: [
      node("s", "source"),
      node("f", "filter"),
      node("j", "join"),
      node("o", "output"),
    ],
    edges: [
      { source: "s", target: "f", target_handle: "input" },
      { source: "f", target: "j", target_handle: "left" },
      { source: "j", target: "o", target_handle: "input" },
    ],
  };
  const ids = (target: string, handle?: string) =>
    connectableSources(graph, target, handle).map((candidate) => candidate.id);

  it("offers every node with an output that would not close a loop", () => {
    // The join may read from the source or the filter, on either side.
    expect(ids("j", "right")).toEqual(["s", "f"]);
    expect(ids("j", "left")).toEqual(["s", "f"]);
    // The filter cannot read from the join it feeds, and never from itself.
    expect(ids("f")).toEqual(["s"]);
    // The output node has no output to offer; nothing reads from it.
    expect(ids("o")).toEqual(["s", "f", "j"]);
  });
});

describe("nextNodePosition", () => {
  const at = (type: GraphNode["type"], x: number, y: number) => ({
    type,
    position: { x, y },
  });

  it("starts at the origin and then moves right", () => {
    expect(nextNodePosition("source", [])).toEqual({ x: 0, y: 0 });
    expect(nextNodePosition("filter", [at("source", 0, 0)])).toEqual({ x: 260, y: 0 });
    expect(
      nextNodePosition("output", [at("source", 0, 0), at("filter", 260, 40)]),
    ).toEqual({ x: 520, y: 40 });
  });

  it("stacks a further source under the existing ones", () => {
    const placed = [at("source", 10, 0), at("filter", 270, 0), at("source", 10, 130)];

    expect(nextNodePosition("source", placed)).toEqual({ x: 10, y: 260 });
    // Other node types still go to the right.
    expect(nextNodePosition("join", placed)).toEqual({ x: 530, y: 0 });
  });
});

describe("nodeSummary for a source", () => {
  const source = (versionId: string | null): GraphNode => ({
    id: "s",
    type: "source",
    params: { dataset_version_id: versionId },
  });

  it("shows the dataset name when the version is known", () => {
    const names = new Map([["v-latest", "주문"]]);

    expect(nodeSummary(source("v-latest"), names)).toBe("주문");
    // An older version, or no list of names at all.
    expect(nodeSummary(source("v-old"), names)).toBe("데이터셋 선택됨");
    expect(nodeSummary(source("v-latest"))).toBe("데이터셋 선택됨");
    expect(nodeSummary(source(null), names)).toBe("데이터셋을 선택하세요");
  });
});

describe("nodeSummary for the later node types", () => {
  it.each<[GraphNode, string]>([
    [{ id: "n", type: "rename", params: { renames: [] } }, "바꿀 열을 추가하세요"],
    [
      {
        id: "n",
        type: "rename",
        params: { renames: [{ column: "qty", new_name: "수량" }] },
      },
      "qty → 수량",
    ],
    [{ id: "n", type: "sort", params: { keys: [], nulls: "last" } }, "정렬 기준을 추가하세요"],
    [
      {
        id: "n",
        type: "sort",
        params: {
          keys: [
            { column: "region", descending: false },
            { column: "amount", descending: true },
          ],
          nulls: "first",
        },
      },
      "region 오름차순, amount 내림차순",
    ],
    [
      { id: "n", type: "join", params: { how: "inner", keys: [], right_suffix: "_right" } },
      "키 열을 추가하세요",
    ],
    [
      {
        id: "n",
        type: "join",
        params: {
          how: "left",
          keys: [
            { left: "product_id", right: "product_id" },
            { left: "day", right: "date" },
          ],
          right_suffix: "_right",
        },
      },
      "왼쪽 결합 · product_id, day = date",
    ],
    [{ id: "n", type: "drop_null", params: { subset: null } }, "모든 열 기준"],
    [{ id: "n", type: "drop_null", params: { subset: ["a", "b"] } }, "기준 열 2개"],
  ])("%j -> %s", (node, expected) => {
    expect(nodeSummary(node)).toBe(expected);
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
