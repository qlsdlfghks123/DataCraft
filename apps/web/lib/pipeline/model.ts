import type {
  GraphEdge,
  GraphNode,
  GraphNodeType,
  GraphSettings,
  PipelineGraph,
  SchemaColumn,
} from "@/lib/types/api";

export const INPUT_HANDLE = "input";

export type NodeTypeInfo = {
  type: GraphNodeType;
  label: string;
  description: string;
  hasInput: boolean;
  hasOutput: boolean;
};

/** The closed set of node types, in palette order. */
export const NODE_TYPES: readonly NodeTypeInfo[] = [
  {
    type: "source",
    label: "데이터 원본",
    description: "데이터셋의 한 버전을 읽습니다.",
    hasInput: false,
    hasOutput: true,
  },
  {
    type: "select",
    label: "열 선택",
    description: "필요한 열만 남깁니다.",
    hasInput: true,
    hasOutput: true,
  },
  {
    type: "filter",
    label: "행 필터",
    description: "조건에 맞는 행만 남깁니다.",
    hasInput: true,
    hasOutput: true,
  },
  {
    type: "fill_null",
    label: "빈 값 채우기",
    description: "빈 값을 지정한 값으로 바꿉니다.",
    hasInput: true,
    hasOutput: true,
  },
  {
    type: "drop_duplicates",
    label: "중복 제거",
    description: "같은 행은 처음 것만 남깁니다.",
    hasInput: true,
    hasOutput: true,
  },
  {
    type: "group_by",
    label: "묶어서 집계",
    description: "기준 열로 묶어 합계 등을 구합니다.",
    hasInput: true,
    hasOutput: true,
  },
  {
    type: "output",
    label: "결과 저장",
    description: "결과를 새 데이터셋 버전으로 저장합니다.",
    hasInput: true,
    hasOutput: false,
  },
];

const INFO_BY_TYPE = new Map(NODE_TYPES.map((info) => [info.type, info]));

export function nodeTypeInfo(type: GraphNodeType): NodeTypeInfo {
  const info = INFO_BY_TYPE.get(type);
  if (info === undefined) {
    throw new Error(`unknown node type: ${type}`);
  }
  return info;
}

export const OPERATOR_LABELS: Record<string, string> = {
  eq: "같음 (=)",
  ne: "같지 않음 (≠)",
  gt: "보다 큼 (>)",
  gte: "크거나 같음 (≥)",
  lt: "보다 작음 (<)",
  lte: "작거나 같음 (≤)",
  in: "목록에 포함",
  is_null: "빈 값임",
  not_null: "빈 값이 아님",
};

export const AGGREGATE_LABELS: Record<string, string> = {
  sum: "합계",
  mean: "평균",
  min: "최솟값",
  max: "최댓값",
  count: "개수",
};

export const EMPTY_GRAPH: PipelineGraph = {
  schema_version: 1,
  nodes: [],
  edges: [],
  settings: { on_null_comparison: "exclude" },
};

export type Point = { x: number; y: number };

/** A new node with empty (draft) parameters and an id unused in the graph. */
export function createNode(
  type: GraphNodeType,
  existingIds: Iterable<string>,
  position: Point,
): GraphNode {
  const taken = new Set(existingIds);
  let index = 1;
  while (taken.has(`${type}_${index}`)) {
    index += 1;
  }
  const base = { id: `${type}_${index}`, position };
  switch (type) {
    case "source":
      return { ...base, type, params: { dataset_version_id: null } };
    case "select":
      return { ...base, type, params: { columns: [] } };
    case "filter":
      return { ...base, type, params: { column: "", operator: "eq", value: null } };
    case "fill_null":
      return { ...base, type, params: { column: "", value: null } };
    case "drop_duplicates":
      return { ...base, type, params: { subset: null } };
    case "group_by":
      return { ...base, type, params: { keys: [], aggregations: [] } };
    case "output":
      return { ...base, type, params: { dataset_name: "" } };
  }
}

export function edgeId(edge: GraphEdge): string {
  return `${edge.source}->${edge.target}:${edge.target_handle ?? INPUT_HANDLE}`;
}

/** True if adding `source -> target` would close a loop. */
export function wouldCreateCycle(
  edges: readonly GraphEdge[],
  source: string,
  target: string,
): boolean {
  if (source === target) {
    return true;
  }
  const downstream = new Map<string, string[]>();
  for (const edge of edges) {
    downstream.set(edge.source, [...(downstream.get(edge.source) ?? []), edge.target]);
  }
  const stack = [target];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop() as string;
    if (current === source) {
      return true;
    }
    if (seen.has(current)) {
      continue;
    }
    seen.add(current);
    stack.push(...(downstream.get(current) ?? []));
  }
  return false;
}

/**
 * Connects `source` to the input of `target`, replacing whatever was connected
 * there (an input accepts exactly one connection). `null` disconnects it.
 * Returns the edges unchanged when the connection would create a cycle.
 */
export function setNodeInput(
  edges: readonly GraphEdge[],
  target: string,
  source: string | null,
  handle: string = INPUT_HANDLE,
): GraphEdge[] {
  const others = edges.filter(
    (edge) =>
      !(edge.target === target && (edge.target_handle ?? INPUT_HANDLE) === handle),
  );
  if (source === null) {
    return others;
  }
  if (wouldCreateCycle(others, source, target)) {
    return [...edges];
  }
  return [...others, { source, target, target_handle: handle }];
}

export function inputOf(
  edges: readonly GraphEdge[],
  target: string,
  handle: string = INPUT_HANDLE,
): string | null {
  const edge = edges.find(
    (candidate) =>
      candidate.target === target &&
      (candidate.target_handle ?? INPUT_HANDLE) === handle,
  );
  return edge ? edge.source : null;
}

/** Columns arriving at a node: the output schema of the node feeding it. */
export function inputColumns(
  nodeId: string,
  edges: readonly GraphEdge[],
  nodeSchemas: Record<string, SchemaColumn[]>,
): SchemaColumn[] | null {
  const source = inputOf(edges, nodeId);
  return source === null ? null : (nodeSchemas[source] ?? null);
}

/** Removes a node and every edge touching it. */
export function removeNode(graph: PipelineGraph, nodeId: string): PipelineGraph {
  return {
    ...graph,
    nodes: graph.nodes.filter((node) => node.id !== nodeId),
    edges: graph.edges.filter(
      (edge) => edge.source !== nodeId && edge.target !== nodeId,
    ),
  };
}

const COLUMN_GAP = 260;
const ROW_GAP = 130;

/**
 * Positions for nodes that have none: each node is placed one column to the
 * right of the deepest node it reads from. Existing positions are kept.
 */
export function withLayout(graph: PipelineGraph): PipelineGraph {
  if (graph.nodes.every((node) => node.position)) {
    return graph;
  }
  const depth = new Map<string, number>();
  const resolve = (nodeId: string, trail: Set<string>): number => {
    const known = depth.get(nodeId);
    if (known !== undefined) {
      return known;
    }
    if (trail.has(nodeId)) {
      return 0;
    }
    trail.add(nodeId);
    const parents = graph.edges
      .filter((edge) => edge.target === nodeId)
      .map((edge) => resolve(edge.source, trail));
    const value = parents.length === 0 ? 0 : Math.max(...parents) + 1;
    depth.set(nodeId, value);
    return value;
  };
  const rows = new Map<number, number>();
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.position) {
        return node;
      }
      const column = resolve(node.id, new Set());
      const row = rows.get(column) ?? 0;
      rows.set(column, row + 1);
      return { ...node, position: { x: column * COLUMN_GAP, y: row * ROW_GAP } };
    }),
  };
}

/** The graph without layout, used to decide whether validation must rerun. */
export function semanticKey(graph: PipelineGraph): string {
  return JSON.stringify({
    nodes: graph.nodes.map(({ id, type, params }) => ({ id, type, params })),
    edges: graph.edges.map((edge) => edgeId(edge)).sort(),
    settings: graph.settings ?? {},
  });
}

export function normalizeSettings(settings: GraphSettings | undefined): GraphSettings {
  return { on_null_comparison: settings?.on_null_comparison ?? "exclude" };
}

/** One line describing what a node is set up to do, for its card. */
export function nodeSummary(node: GraphNode): string {
  switch (node.type) {
    case "source":
      return node.params.dataset_version_id ? "데이터셋 선택됨" : "데이터셋을 선택하세요";
    case "select": {
      const count = node.params.columns?.length ?? 0;
      return count > 0 ? `열 ${count}개` : "열을 선택하세요";
    }
    case "filter": {
      const { column, operator, value } = node.params;
      if (!column) {
        return "조건을 설정하세요";
      }
      const label = (OPERATOR_LABELS[operator ?? "eq"] ?? "").replace(/ \(.+\)$/, "");
      if (operator === "is_null" || operator === "not_null") {
        return `${column}: ${label}`;
      }
      const shown = Array.isArray(value) ? value.join(", ") : String(value ?? "");
      return `${column} ${label} ${shown}`.trim();
    }
    case "fill_null":
      return node.params.column
        ? `${node.params.column} → ${String(node.params.value ?? "")}`
        : "열을 선택하세요";
    case "drop_duplicates":
      return node.params.subset && node.params.subset.length > 0
        ? `기준 열 ${node.params.subset.length}개`
        : "모든 열 기준";
    case "group_by": {
      const keys = node.params.keys ?? [];
      const aggregations = node.params.aggregations ?? [];
      return keys.length > 0
        ? `${keys.join(", ")} · 집계 ${aggregations.length}개`
        : "기준 열을 선택하세요";
    }
    case "output":
      return node.params.dataset_name || "이름을 입력하세요";
  }
}
