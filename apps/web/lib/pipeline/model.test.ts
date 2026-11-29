import { describe, expect, it } from "vitest";

import {
  EMPTY_GRAPH,
  NODE_TYPES,
  addNode,
  applyProposal,
  autoLayout,
  connectableSources,
  createNode,
  inputColumns,
  inputOf,
  nextNodePosition,
  nodeSummary,
  pivotColumnName,
  removeNode,
  semanticKey,
  setNodeInput,
  starterGraph,
  windowColumnName,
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
    expect(inputs.union).toEqual(["first", "second"]);
    const single = NODE_TYPES.filter(
      (info) => info.type !== "source" && info.type !== "join" && info.type !== "union",
    );
    expect(single).toHaveLength(16);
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

describe("applyProposal", () => {
  const at = (x: number, y: number) => ({ x, y });
  const source = (id: string, position?: { x: number; y: number }): GraphNode => ({
    id,
    type: "source",
    params: { dataset_version_id: "v1" },
    ...(position ? { position } : {}),
  });
  const filter = (id: string, value: string, position?: { x: number; y: number }): GraphNode => ({
    id,
    type: "filter",
    params: { column: "역", operator: "eq", value },
    ...(position ? { position } : {}),
  });
  const output = (id: string, position?: { x: number; y: number }): GraphNode => ({
    id,
    type: "output",
    params: { dataset_name: "결과" },
    ...(position ? { position } : {}),
  });

  // source (0,40) -> filter (300,40) -> output (600,40)
  const current: PipelineGraph = {
    schema_version: 1,
    nodes: [source("s", at(0, 40)), filter("f", "서울", at(300, 40)), output("o", at(600, 40))],
    edges: [edge("s", "f"), edge("f", "o")],
    settings: { on_null_comparison: "exclude" },
  };

  it("keeps the place of every node the canvas already has and takes the rest from the proposal", () => {
    // The server sends proposals without positions.
    const proposal: PipelineGraph = {
      schema_version: 1,
      nodes: [source("s"), filter("f", "부산"), output("o")],
      edges: [edge("s", "f"), edge("f", "o")],
      settings: { on_null_comparison: "include" },
    };

    const applied = applyProposal(current, proposal);

    expect(applied.nodes).toEqual([
      source("s", at(0, 40)),
      filter("f", "부산", at(300, 40)),
      output("o", at(600, 40)),
    ]);
    expect(applied.edges).toEqual(proposal.edges);
    expect(applied.settings).toEqual({ on_null_comparison: "include" });
  });

  it("places new nodes like nodes added from the palette", () => {
    const proposal: PipelineGraph = {
      schema_version: 1,
      nodes: [
        source("s"),
        source("s2"),
        filter("f", "서울"),
        { id: "dd", type: "drop_duplicates", params: { subset: null } },
        { id: "sort", type: "sort", params: { keys: [], nulls: "last" } },
        output("o"),
      ],
      edges: [edge("s", "f"), edge("f", "dd"), edge("dd", "sort"), edge("sort", "o")],
      settings: { on_null_comparison: "exclude" },
    };

    const positions = Object.fromEntries(
      applyProposal(current, proposal).nodes.map((node) => [node.id, node.position]),
    );

    expect(positions).toEqual({
      s: at(0, 40),
      // A new source goes under the sources.
      s2: at(0, 170),
      f: at(300, 40),
      // Any other new node goes one column right of the rightmost node.
      dd: at(860, 40),
      sort: at(1120, 40),
      o: at(600, 40),
    });
  });

  it("frees the places of the nodes the proposal removes", () => {
    const withSort: PipelineGraph = {
      ...current,
      nodes: [
        ...current.nodes,
        { id: "old", type: "sort", params: { keys: [], nulls: "last" }, position: at(900, 40) },
      ],
    };
    const proposal: PipelineGraph = {
      schema_version: 1,
      nodes: [
        source("s"),
        filter("f", "서울"),
        output("o"),
        { id: "new", type: "drop_duplicates", params: { subset: null } },
      ],
      edges: [edge("s", "f"), edge("f", "o")],
      settings: { on_null_comparison: "exclude" },
    };

    const applied = applyProposal(withSort, proposal);

    expect(applied.nodes.map((node) => node.id)).toEqual(["s", "f", "o", "new"]);
    expect(applied.nodes[3].position).toEqual(at(860, 40));
  });

  it("keeps a position the proposal gives a new node", () => {
    const proposal: PipelineGraph = {
      ...current,
      nodes: [
        ...current.nodes,
        { id: "dd", type: "drop_duplicates", params: { subset: null }, position: at(5, 500) },
      ],
    };

    expect(applyProposal(current, proposal).nodes[3].position).toEqual(at(5, 500));
  });

  it("keeps the graph settings when the proposal has none", () => {
    const proposal: PipelineGraph = { schema_version: 1, nodes: [source("s")], edges: [] };

    const applied = applyProposal(
      { ...current, settings: { on_null_comparison: "include" } },
      proposal,
    );

    expect(applied.settings).toEqual({ on_null_comparison: "include" });
  });

  it("places the first nodes of an empty canvas from the origin", () => {
    const proposal: PipelineGraph = {
      schema_version: 1,
      nodes: [source("s"), filter("f", "서울"), output("o")],
      edges: [edge("s", "f"), edge("f", "o")],
      settings: { on_null_comparison: "exclude" },
    };

    const positions = applyProposal(EMPTY_GRAPH, proposal).nodes.map((node) => node.position);

    expect(positions).toEqual([at(0, 0), at(260, 0), at(520, 0)]);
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

  it("ignores the order of nodes and edges", () => {
    // Undoing a removal puts the node back at the end of the list.
    const reordered = {
      ...graph,
      nodes: [graph.nodes[1], graph.nodes[0]],
      edges: [...graph.edges].reverse(),
    };

    expect(semanticKey(reordered)).toBe(semanticKey(graph));
  });

  it("ignores the order of object keys but not of lists", () => {
    // The canvas writes params in one order; an AI proposal may use another.
    const sort: PipelineGraph = {
      ...EMPTY_GRAPH,
      nodes: [
        {
          id: "s",
          type: "sort",
          params: {
            keys: [
              { column: "a", descending: false },
              { column: "b", descending: true },
            ],
            nulls: "last",
          },
        },
      ],
      edges: [],
      settings: { on_null_comparison: "exclude" },
    };
    const shuffled: PipelineGraph = {
      settings: { on_null_comparison: "exclude" },
      edges: [],
      nodes: [
        {
          params: {
            nulls: "last",
            keys: [
              { descending: false, column: "a" },
              { descending: true, column: "b" },
            ],
          },
          type: "sort",
          id: "s",
        },
      ],
      schema_version: 1,
    };
    const swappedKeys: PipelineGraph = {
      ...sort,
      nodes: [
        {
          id: "s",
          type: "sort",
          params: {
            keys: [
              { column: "b", descending: true },
              { column: "a", descending: false },
            ],
            nulls: "last",
          },
        },
      ],
    };

    expect(semanticKey(shuffled)).toBe(semanticKey(sort));
    expect(semanticKey(swappedKeys)).not.toBe(semanticKey(sort));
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

describe("starterGraph", () => {
  it("connects a source to a result, both still to be set up", () => {
    const graph = starterGraph();

    expect(graph.nodes.map((node) => [node.id, node.type, node.position])).toEqual([
      ["source_1", "source", { x: 0, y: 0 }],
      ["output_1", "output", { x: 260, y: 0 }],
    ]);
    expect(graph.nodes.map((node) => node.params)).toEqual([
      { dataset_version_id: null },
      { dataset_name: "" },
    ]);
    expect(graph.edges).toEqual([edge("source_1", "output_1")]);
  });
});

describe("addNode", () => {
  const at = (x: number, y: number) => ({ x, y });
  const chain: PipelineGraph = {
    schema_version: 1,
    nodes: [
      { id: "s", type: "source", params: { dataset_version_id: null }, position: at(0, 0) },
      { id: "f", type: "filter", params: { column: "", operator: "eq", value: null }, position: at(260, 0) },
      { id: "o", type: "output", params: { dataset_name: "" }, position: at(520, 0) },
    ],
    edges: [edge("s", "f"), edge("f", "o")],
  };
  const positions = (graph: PipelineGraph) =>
    Object.fromEntries(graph.nodes.map((node) => [node.id, node.position]));

  it("goes right behind the selected node and takes over what it fed", () => {
    const { graph, nodeId } = addNode(chain, "sort", "s");

    expect(nodeId).toBe("sort_1");
    expect(graph.edges).toEqual([edge("sort_1", "f"), edge("f", "o"), edge("s", "sort_1")]);
    expect(positions(graph)).toEqual({
      s: at(0, 0),
      sort_1: at(260, 0),
      f: at(520, 0),
      o: at(780, 0),
    });
  });

  it("takes over every connection of a node whose result fans out", () => {
    const fan: PipelineGraph = {
      ...chain,
      nodes: [
        ...chain.nodes,
        { id: "g", type: "group_by", params: { keys: [], aggregations: [] }, position: at(260, 130) },
      ],
      edges: [...chain.edges, edge("s", "g")],
    };

    const { graph } = addNode(fan, "drop_null", "s");

    expect(graph.edges.filter((item) => item.source === "drop_null_1").map((item) => item.target)).toEqual(
      ["f", "g"],
    );
    expect(graph.edges.filter((item) => item.source === "s")).toEqual([edge("s", "drop_null_1")]);
  });

  it("connects a join by its left input", () => {
    const { graph } = addNode(chain, "join", "f");

    expect(graph.edges).toContainEqual({ source: "f", target: "join_1", target_handle: "left" });
    expect(graph.edges).toContainEqual(edge("join_1", "o"));
  });

  it("adds a result beside the selected node without moving anything", () => {
    const { graph, nodeId } = addNode(chain, "output", "f");

    expect(graph.edges).toEqual([edge("s", "f"), edge("f", "o"), edge("f", nodeId)]);
    // The place right of the filter is the old result's; the new one goes below it.
    expect(positions(graph)[nodeId]).toEqual(at(520, 130));
    expect(positions(graph).o).toEqual(at(520, 0));
  });

  it("only places the node when nothing that can feed it is selected", () => {
    for (const [type, after] of [
      ["filter", null],
      ["filter", "o"],
      ["source", "s"],
    ] as const) {
      const { graph, nodeId } = addNode(chain, type, after);

      expect(graph.edges).toEqual(chain.edges);
      const added = graph.nodes.find((node) => node.id === nodeId);
      expect(added?.position).toEqual(
        nextNodePosition(
          type,
          chain.nodes.map((node) => ({ type: node.type, position: node.position ?? at(0, 0) })),
        ),
      );
    }
  });
});

describe("autoLayout", () => {
  it("lays a chain out from left to right", () => {
    const graph: PipelineGraph = {
      schema_version: 1,
      nodes: [
        { id: "o", type: "output", params: { dataset_name: "" }, position: { x: 5, y: 900 } },
        { id: "s", type: "source", params: { dataset_version_id: null }, position: { x: 400, y: 3 } },
        { id: "f", type: "filter", params: { column: "", operator: "eq" }, position: { x: -70, y: 40 } },
      ],
      edges: [edge("s", "f"), edge("f", "o")],
    };

    const laidOut = autoLayout(graph);

    expect(laidOut.nodes.map((node) => [node.id, node.position])).toEqual([
      ["o", { x: 520, y: 0 }],
      ["s", { x: 0, y: 0 }],
      ["f", { x: 260, y: 0 }],
    ]);
    expect(laidOut.edges).toEqual(graph.edges);
    expect(semanticKey(laidOut)).toBe(semanticKey(graph));
  });

  it("puts a join between its inputs and keeps sources in their order", () => {
    const graph: PipelineGraph = {
      schema_version: 1,
      nodes: [
        { id: "b", type: "source", params: { dataset_version_id: null }, position: { x: 0, y: 500 } },
        { id: "a", type: "source", params: { dataset_version_id: null }, position: { x: 90, y: 10 } },
        { id: "j", type: "join", params: { how: "inner", keys: [], right_suffix: "_r" }, position: { x: 0, y: 0 } },
        { id: "o", type: "output", params: { dataset_name: "" }, position: { x: 0, y: 0 } },
        { id: "loose", type: "sort", params: { keys: [], nulls: "last" }, position: { x: 30, y: 900 } },
      ],
      edges: [
        { source: "a", target: "j", target_handle: "left" },
        { source: "b", target: "j", target_handle: "right" },
        edge("j", "o"),
      ],
    };

    const at = Object.fromEntries(
      autoLayout(graph).nodes.map((node) => [node.id, node.position]),
    );

    // a was above b, so it stays above; the join sits halfway between them.
    expect(at.a).toEqual({ x: 0, y: 0 });
    expect(at.b).toEqual({ x: 0, y: 130 });
    expect(at.j).toEqual({ x: 260, y: 65 });
    expect(at.o).toEqual({ x: 520, y: 65 });
    // A node nothing feeds is a start like a source, in the same top-to-bottom order.
    expect(at.loose).toEqual({ x: 0, y: 260 });
  });

  it("survives a loop", () => {
    const graph: PipelineGraph = {
      schema_version: 1,
      nodes: [
        { id: "x", type: "drop_null", params: {} },
        { id: "y", type: "drop_null", params: {} },
      ],
      edges: [edge("x", "y"), edge("y", "x")],
    };

    const laidOut = autoLayout(graph);

    expect(laidOut.nodes.every((node) => node.position !== null)).toBe(true);
  });
});

describe("nodeSummary of the conversion nodes", () => {
  const at = { x: 0, y: 0 };

  it("says what each node is set up to do", () => {
    const cast = createNode("cast", [], at);
    const clean = createNode("clean_text", [], at);
    const parse = createNode("parse_date", [], at);
    const compute = createNode("compute", [], at);

    expect([cast, clean, parse, compute].map((item) => nodeSummary(item))).toEqual([
      "열을 선택하세요",
      "열을 선택하세요",
      "열을 선택하세요",
      "계산할 열을 선택하세요",
    ]);
    expect(
      nodeSummary({ ...cast, type: "cast", params: { ...cast.params, column: "price", to: "integer" } } as GraphNode),
    ).toBe("price → 정수");
    expect(
      nodeSummary({ ...parse, type: "parse_date", params: { column: "t", format: "YYYYMMDD", new_column: "day", on_error: "null" } } as GraphNode),
    ).toBe("t (YYYYMMDD) → day");
    expect(
      nodeSummary({
        ...compute,
        type: "compute",
        params: { new_column: "total", operation: "multiply", left: "qty", right_column: "", right_value: 1.1, separator: "" },
      } as GraphNode),
    ).toBe("total = qty × 1.1");
  });
});

describe("reporting nodes (T45)", () => {
  it("proposes column names that are valid on the server", () => {
    expect(pivotColumnName("1월", "amount")).toBe("amount_1월");
    expect(pivotColumnName("2026-01-01", "")).toBe("행수_2026_01_01");
    expect(pivotColumnName(true, "qty")).toBe("qty_true");
    expect(pivotColumnName(" -- ", "qty")).toBe("qty");
    expect(pivotColumnName(null, "qty")).toBe("qty");
    expect(windowColumnName("amount", "percent_change")).toBe("amount_증감률");
    expect(windowColumnName("", "rank")).toBe("");
  });

  it("summarises the new nodes", () => {
    const pivot = createNode("pivot", [], { x: 0, y: 0 });
    expect(nodeSummary(pivot)).toBe("펼칠 열을 선택하세요");
    expect(
      nodeSummary({
        ...pivot,
        type: "pivot",
        params: {
          index: ["region"],
          pivot_column: "month",
          values: [{ value: "1월", name: "a" }],
          function: "sum",
          value_column: "amount",
        },
      }),
    ).toBe("month 값 1개를 열로 · amount 합계");
    const window = createNode("window", [], { x: 0, y: 0 });
    expect(nodeSummary(window)).toBe("계산을 추가하세요");
    expect(
      nodeSummary({
        ...window,
        type: "window",
        params: {
          calculations: [{ function: "rank", column: "amount", new_column: "r", descending: true }],
        },
      }),
    ).toBe("amount 순위");
  });
});
