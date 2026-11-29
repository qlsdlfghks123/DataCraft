import { COLUMN_TYPE_LABELS } from "@/lib/format";
import type {
  CastTarget,
  ColumnType,
  ComputeOperation,
  DateFormat,
  GraphEdge,
  GraphNode,
  GraphNodeType,
  GraphSettings,
  JoinType,
  NullComparisonPolicy,
  OnConversionError,
  PipelineGraph,
  Scalar,
  SchemaColumn,
  TextCase,
  WindowFunction,
} from "@/lib/types/api";

export const INPUT_HANDLE = "input";

export const LEFT_HANDLE = "left";
export const RIGHT_HANDLE = "right";
export const FIRST_HANDLE = "first";
export const SECOND_HANDLE = "second";

/** One input of a node. Each input takes exactly one connection. */
export type InputPort = { handle: string; label: string };

export type NodeTypeInfo = {
  type: GraphNodeType;
  label: string;
  description: string;
  inputs: readonly InputPort[];
  hasOutput: boolean;
};

const SINGLE_INPUT: readonly InputPort[] = [{ handle: INPUT_HANDLE, label: "입력" }];
const JOIN_INPUTS: readonly InputPort[] = [
  { handle: LEFT_HANDLE, label: "왼쪽 입력" },
  { handle: RIGHT_HANDLE, label: "오른쪽 입력" },
];

const UNION_INPUTS: readonly InputPort[] = [
  { handle: FIRST_HANDLE, label: "첫 번째 입력" },
  { handle: SECOND_HANDLE, label: "두 번째 입력" },
];

/** Which columns the union node keeps (T41). */
export const UNION_COLUMN_LABELS: Record<"all" | "common", string> = {
  all: "모든 열(없는 쪽은 빈 값)",
  common: "양쪽에 있는 열만",
};

/** The closed set of node types, in palette order. */
export const NODE_TYPES: readonly NodeTypeInfo[] = [
  {
    type: "source",
    label: "데이터 원본",
    description: "데이터셋의 한 버전을 읽습니다.",
    inputs: [],
    hasOutput: true,
  },
  {
    type: "select",
    label: "열 선택",
    description: "필요한 열만 남깁니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "rename",
    label: "열 이름 바꾸기",
    description: "열의 이름을 바꿉니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "cast",
    label: "형변환",
    description: "열의 자료형을 바꿉니다(예: 글자 → 숫자). 바꿀 수 없는 값은 빈 값이 되거나 실행을 멈춥니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "clean_text",
    label: "문자 정리",
    description: "글자 열의 앞뒤 공백, 연속 공백, 기호, 대소문자를 정리합니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "parse_date",
    label: "날짜 해석",
    description: "정해진 형식으로 쓴 글자를 날짜나 날짜·시간으로 읽습니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "compute",
    label: "계산 열",
    description: "두 열(또는 열과 값)을 더하고 빼고 곱하고 나누거나 이어 붙여 새 열을 만듭니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "filter",
    label: "행 필터",
    description: "조건에 맞는 행만 남깁니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "fill_null",
    label: "빈 값 채우기",
    description: "빈 값을 지정한 값으로 바꿉니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "drop_null",
    label: "빈 값 행 제거",
    description: "빈 값이 있는 행을 지웁니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "drop_duplicates",
    label: "중복 제거",
    description: "같은 행은 처음 것만 남깁니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "sort",
    label: "정렬",
    description: "기준 열의 값 순서대로 행을 늘어놓습니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "group_by",
    label: "묶어서 집계",
    description: "기준 열로 묶어 합계 등을 구합니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "join",
    label: "결합",
    description: "두 입력을 키 열이 같은 행끼리 옆으로 붙입니다.",
    inputs: JOIN_INPUTS,
    hasOutput: true,
  },
  {
    type: "union",
    label: "행 이어 붙이기",
    description: "두 입력의 행을 위아래로 쌓습니다. 열은 이름으로 맞춥니다.",
    inputs: UNION_INPUTS,
    hasOutput: true,
  },
  {
    type: "pivot",
    label: "피벗",
    description: "고른 열의 값을 열로 펼쳐, 기준 열마다 한 행인 표로 만듭니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "window",
    label: "누적·순위 계산",
    description: "누적합, 이전 행 대비 증감, 순위, 비중을 새 열로 더합니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "check",
    label: "규칙 검사",
    description: "빈 값·중복·범위 규칙을 검사하고, 맞지 않으면 멈추거나 경고합니다.",
    inputs: SINGLE_INPUT,
    hasOutput: true,
  },
  {
    type: "output",
    label: "결과 저장",
    description: "결과를 새 데이터셋 버전으로 저장합니다.",
    inputs: SINGLE_INPUT,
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

/** Calculations of the window node (T45), in menu order. */
export const WINDOW_LABELS: Record<WindowFunction, string> = {
  cumulative_sum: "누적합",
  previous: "이전 행 값",
  difference: "이전 행 대비 증감",
  percent_change: "이전 행 대비 증감률(%)",
  rank: "순위",
  percent_of_total: "전체 대비 비중(%)",
};

const WINDOW_SUFFIXES: Record<WindowFunction, string> = {
  cumulative_sum: "누계",
  previous: "이전",
  difference: "증감",
  percent_change: "증감률",
  rank: "순위",
  percent_of_total: "비중",
};

/**
 * Letters, digits and underscores of `text`, other characters as single
 * underscores: the part of a column name proposed from a value.
 */
function namePart(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}_]+/gu, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * The column name proposed for a pivot value (T45): the aggregated column (or
 * "행수") and the value, so it never starts with a digit: `amount_1월`.
 */
export function pivotColumnName(value: Scalar | null | undefined, valueColumn: string): string {
  const base = valueColumn || "행수";
  const part = value === null || value === undefined ? "" : namePart(String(value));
  return part ? `${base}_${part}` : base;
}

/** The column name proposed for a window calculation: `amount_누계`. */
export function windowColumnName(column: string, fn: WindowFunction): string {
  return column ? `${column}_${WINDOW_SUFFIXES[fn]}` : "";
}

/** Calculations that read the row before, so the rows need an order. */
export const ORDERED_WINDOW_FUNCTIONS: ReadonlySet<WindowFunction> = new Set([
  "cumulative_sum",
  "previous",
  "difference",
  "percent_change",
]);

export const JOIN_TYPE_LABELS: Record<JoinType, string> = {
  inner: "양쪽에 모두 있는 행만",
  left: "왼쪽 행은 모두",
  right: "오른쪽 행은 모두",
  full: "양쪽 행 모두",
};

export const JOIN_TYPE_SHORT_LABELS: Record<JoinType, string> = {
  inner: "안쪽 결합",
  left: "왼쪽 결합",
  right: "오른쪽 결합",
  full: "전체 결합",
};

export const DEFAULT_RIGHT_SUFFIX = "_right";

/** What a cast node can turn a column of each type into (same rule as the server). */
export const CAST_TARGETS: Record<ColumnType, readonly CastTarget[]> = {
  string: ["integer", "float", "decimal", "boolean", "date", "datetime"],
  integer: ["float", "decimal", "string"],
  float: ["integer", "decimal", "string"],
  decimal: ["integer", "float", "string"],
  boolean: ["string"],
  date: ["datetime", "string"],
  datetime: ["date", "string"],
  time: ["string"],
};

export const ON_CONVERSION_ERROR_LABELS: Record<OnConversionError, string> = {
  null: "빈 값으로 둠",
  fail: "하나라도 있으면 실행을 멈춤",
};

export const TEXT_CASE_LABELS: Record<TextCase, string> = {
  keep: "그대로",
  lower: "소문자로",
  upper: "대문자로",
};

/** The date formats a parse_date node reads, with an example of each. */
export const DATE_FORMATS: readonly { format: DateFormat; example: string }[] = [
  { format: "YYYY-MM-DD", example: "2026-01-31" },
  { format: "YYYY/MM/DD", example: "2026/01/31" },
  { format: "YYYY.MM.DD", example: "2026.01.31" },
  { format: "YYYYMMDD", example: "20260131" },
  { format: "DD/MM/YYYY", example: "31/01/2026" },
  { format: "MM/DD/YYYY", example: "01/31/2026" },
  { format: "YYYY년 MM월 DD일", example: "2026년 1월 31일" },
  { format: "YYYY-MM-DD HH:mm", example: "2026-01-31 09:30" },
  { format: "YYYY-MM-DD HH:mm:ss", example: "2026-01-31 09:30:05" },
  { format: "YYYY/MM/DD HH:mm:ss", example: "2026/01/31 09:30:05" },
];

export const COMPUTE_LABELS: Record<ComputeOperation, string> = {
  add: "더하기 (+)",
  subtract: "빼기 (−)",
  multiply: "곱하기 (×)",
  divide: "나누기 (÷)",
  concat: "이어 붙이기",
};

/** Names of the graph-level settings (`GraphSettings`), as the editor shows them. */
export const GRAPH_SETTING_LABELS: Record<keyof GraphSettings, string> = {
  on_null_comparison: "빈 값과의 비교",
};

export const NULL_COMPARISON_LABELS: Record<NullComparisonPolicy, string> = {
  exclude: "빈 값인 행은 제외",
  include: "빈 값인 행은 유지",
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
    case "rename":
      return { ...base, type, params: { renames: [] } };
    case "sort":
      return { ...base, type, params: { keys: [], nulls: "last" } };
    case "join":
      return {
        ...base,
        type,
        params: { how: "inner", keys: [], right_suffix: DEFAULT_RIGHT_SUFFIX },
      };
    case "drop_null":
      return { ...base, type, params: { subset: null } };
    case "cast":
      return { ...base, type, params: { column: "", to: null, scale: 2, on_error: "null" } };
    case "clean_text":
      return {
        ...base,
        type,
        params: {
          columns: [],
          remove_characters: "",
          trim: true,
          collapse_spaces: false,
          case: "keep",
          blank_to_null: false,
        },
      };
    case "parse_date":
      return {
        ...base,
        type,
        params: { column: "", format: null, new_column: "", on_error: "null" },
      };
    case "compute":
      return {
        ...base,
        type,
        params: {
          new_column: "",
          operation: "add",
          left: "",
          right_column: "",
          right_value: null,
          separator: "",
        },
      };
    case "union":
      return {
        ...base,
        type,
        params: { columns: "all", source_column: "", first_label: "1", second_label: "2" },
      };
    case "check":
      return { ...base, type, params: { rules: [], on_fail: "stop" } };
    case "pivot":
      return {
        ...base,
        type,
        params: { index: [], pivot_column: "", values: [], function: "sum", value_column: "" },
      };
    case "window":
      return { ...base, type, params: { partition_by: [], order_by: [], calculations: [] } };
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

/** Columns arriving at one input of a node: the output schema of the node feeding it. */
export function inputColumns(
  nodeId: string,
  edges: readonly GraphEdge[],
  nodeSchemas: Record<string, SchemaColumn[]>,
  handle: string = INPUT_HANDLE,
): SchemaColumn[] | null {
  const source = inputOf(edges, nodeId, handle);
  return source === null ? null : (nodeSchemas[source] ?? null);
}

/** Source nodes upstream of `nodeId`, nearest first (each once). */
export function upstreamSources(graph: PipelineGraph, nodeId: string): GraphNode[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>([nodeId]);
  const queue = [nodeId];
  const found: GraphNode[] = [];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const edge of graph.edges) {
      if (edge.target !== current || seen.has(edge.source)) {
        continue;
      }
      seen.add(edge.source);
      const node = byId.get(edge.source);
      if (node?.type === "source") {
        found.push(node);
      } else if (node !== undefined) {
        queue.push(node.id);
      }
    }
  }
  return found;
}

/**
 * Nodes that may be connected to an input of `target`: anything with an
 * output whose connection would not close a loop. The input's current
 * connection is ignored, because choosing another node replaces it.
 */
export function connectableSources(
  graph: PipelineGraph,
  target: string,
  handle: string = INPUT_HANDLE,
): GraphNode[] {
  const others = graph.edges.filter(
    (edge) =>
      !(edge.target === target && (edge.target_handle ?? INPUT_HANDLE) === handle),
  );
  return graph.nodes.filter(
    (candidate) =>
      candidate.id !== target &&
      nodeTypeInfo(candidate.type).hasOutput &&
      !wouldCreateCycle(others, candidate.id, target),
  );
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
 * Where a node added from the palette goes. A source is stacked under the
 * sources already there, so its connection does not run across another
 * source; any other node goes one column to the right of the rightmost node.
 */
export function nextNodePosition(
  type: GraphNodeType,
  placed: readonly { type: GraphNodeType; position: Point }[],
): Point {
  if (placed.length === 0) {
    return { x: 0, y: 0 };
  }
  const sources = placed.filter((node) => node.type === "source");
  if (type === "source" && sources.length > 0) {
    return {
      x: Math.min(...sources.map((node) => node.position.x)),
      y: Math.max(...sources.map((node) => node.position.y)) + ROW_GAP,
    };
  }
  const rightmost = placed.reduce((best, node) =>
    node.position.x > best.position.x ? node : best,
  );
  return { x: rightmost.position.x + COLUMN_GAP, y: rightmost.position.y };
}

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

/**
 * What a new pipeline starts with (T30): a source connected to a result,
 * both still to be set up. Nodes added while the source is selected go
 * between the two (`addNode`).
 */
export function starterGraph(): PipelineGraph {
  const source = createNode("source", [], { x: 0, y: 0 });
  const output = createNode("output", [source.id], { x: COLUMN_GAP, y: 0 });
  return {
    schema_version: 1,
    nodes: [source, output],
    edges: [{ source: source.id, target: output.id, target_handle: INPUT_HANDLE }],
    settings: { on_null_comparison: "exclude" },
  };
}

/** Node ids reachable from `start` along the connections, `start` excluded. */
function downstreamOf(edges: readonly GraphEdge[], start: string): Set<string> {
  const reached = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const edge of edges) {
      if (edge.source === current && !reached.has(edge.target) && edge.target !== start) {
        reached.add(edge.target);
        stack.push(edge.target);
      }
    }
  }
  return reached;
}

/**
 * The first place at column `x`, from `y` downwards, that no node of
 * `placed` occupies.
 */
function freeSlot(x: number, y: number, placed: readonly Point[]): Point {
  let candidate = y;
  while (
    placed.some(
      (point) =>
        Math.abs(point.x - x) < COLUMN_GAP / 2 && Math.abs(point.y - candidate) < ROW_GAP / 2,
    )
  ) {
    candidate += ROW_GAP;
  }
  return { x, y: candidate };
}

/** The graph with a node added from the palette, and the id of that node. */
export type NodeAddition = { graph: PipelineGraph; nodeId: string };

/**
 * Adds a node of `type` from the palette.
 *
 * With a node selected (`afterId`) that has an output, a node with an input
 * goes right behind it: the selected node feeds the new node (its first
 * input), and what the selected node fed before now comes from the new node
 * (unless the new node is a result, which feeds nothing). The nodes further
 * down move one column to the right to make room. Otherwise the node is only
 * placed (`nextNodePosition`) and left unconnected.
 */
export function addNode(
  graph: PipelineGraph,
  type: GraphNodeType,
  afterId: string | null,
): NodeAddition {
  const ids = graph.nodes.map((node) => node.id);
  const after = graph.nodes.find((node) => node.id === afterId) ?? null;
  const info = nodeTypeInfo(type);
  const placedOf = (nodes: readonly GraphNode[]) =>
    nodes.map((node) => ({ type: node.type, position: node.position ?? { x: 0, y: 0 } }));

  if (after === null || !nodeTypeInfo(after.type).hasOutput || info.inputs.length === 0) {
    const node = createNode(type, ids, nextNodePosition(type, placedOf(graph.nodes)));
    return { graph: { ...graph, nodes: [...graph.nodes, node] }, nodeId: node.id };
  }

  const origin = after.position ?? { x: 0, y: 0 };
  const takesOver = info.hasOutput;
  const moved = takesOver ? downstreamOf(graph.edges, after.id) : new Set<string>();
  const nodes = graph.nodes.map((node) =>
    moved.has(node.id) && node.position
      ? { ...node, position: { x: node.position.x + COLUMN_GAP, y: node.position.y } }
      : node,
  );
  const position = freeSlot(
    origin.x + COLUMN_GAP,
    origin.y,
    nodes.flatMap((node) => (node.position ? [node.position] : [])),
  );
  const node = createNode(type, ids, position);
  const firstInput = info.inputs[0].handle;
  const edges = graph.edges.map((edge) =>
    takesOver && edge.source === after.id ? { ...edge, source: node.id } : edge,
  );
  return {
    graph: {
      ...graph,
      nodes: [...nodes, node],
      edges: [...edges, { source: after.id, target: node.id, target_handle: firstInput }],
    },
    nodeId: node.id,
  };
}

/**
 * Places every node anew, left to right in the order data flows (T30): a
 * node goes one column to the right of the deepest node it reads from, and
 * within a column nodes sit at the height of the nodes they read from
 * (sources keep their order from top to bottom), never closer than one row.
 * Only positions change.
 */
export function autoLayout(graph: PipelineGraph): PipelineGraph {
  const ids = new Set(graph.nodes.map((node) => node.id));
  const parents = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (ids.has(edge.source) && ids.has(edge.target)) {
      parents.set(edge.target, [...(parents.get(edge.target) ?? []), edge.source]);
    }
  }
  const depth = new Map<string, number>();
  const resolve = (nodeId: string, trail: Set<string>): number => {
    const known = depth.get(nodeId);
    if (known !== undefined) {
      return known;
    }
    if (trail.has(nodeId)) {
      // A loop (shown as a problem): the node stays where the walk reached it.
      return 0;
    }
    trail.add(nodeId);
    const above = (parents.get(nodeId) ?? []).map((parent) => resolve(parent, trail));
    trail.delete(nodeId);
    const value = above.length === 0 ? 0 : Math.max(...above) + 1;
    depth.set(nodeId, value);
    return value;
  };
  const columns = new Map<number, GraphNode[]>();
  for (const node of graph.nodes) {
    const column = resolve(node.id, new Set());
    columns.set(column, [...(columns.get(column) ?? []), node]);
  }

  const placedY = new Map<string, number>();
  const current = (node: GraphNode) => node.position?.y ?? 0;
  for (const column of [...columns.keys()].sort((a, b) => a - b)) {
    const members = columns.get(column) ?? [];
    const wanted = new Map(
      members.map((node) => {
        const above = (parents.get(node.id) ?? []).flatMap((parent) => {
          const y = placedY.get(parent);
          return y === undefined ? [] : [y];
        });
        return [
          node.id,
          above.length > 0 ? above.reduce((sum, y) => sum + y, 0) / above.length : null,
        ] as const;
      }),
    );
    // Nodes that read from nothing keep their top-to-bottom order.
    const loose = members
      .filter((node) => wanted.get(node.id) === null)
      .sort((a, b) => current(a) - current(b));
    loose.forEach((node, index) => wanted.set(node.id, index * ROW_GAP));
    const ordered = [...members].sort(
      (a, b) =>
        (wanted.get(a.id) ?? 0) - (wanted.get(b.id) ?? 0) ||
        current(a) - current(b) ||
        byId(a, b),
    );
    let floor = Number.NEGATIVE_INFINITY;
    for (const node of ordered) {
      const y = Math.max(wanted.get(node.id) ?? 0, floor);
      placedY.set(node.id, y);
      floor = y + ROW_GAP;
    }
  }
  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      position: {
        x: (depth.get(node.id) ?? 0) * COLUMN_GAP,
        y: Math.round(placedY.get(node.id) ?? 0),
      },
    })),
  };
}

/**
 * The canvas after an AI proposal is applied: the proposal's nodes, edges and
 * graph settings (the current settings if it has none). A node the canvas
 * already has (same id) keeps its place; a new node without a position is
 * placed as if it were added from the palette (`nextNodePosition`). Nodes the
 * proposal leaves out free their places.
 */
export function applyProposal(current: PipelineGraph, proposal: PipelineGraph): PipelineGraph {
  const currentPositions = new Map(
    current.nodes.flatMap((node) => (node.position ? [[node.id, node.position] as const] : [])),
  );
  const nodes = proposal.nodes.map((node) => ({
    ...node,
    position: currentPositions.get(node.id) ?? node.position ?? null,
  }));
  const placed = nodes.flatMap((node) =>
    node.position ? [{ type: node.type, position: node.position }] : [],
  );
  return {
    schema_version: 1,
    nodes: nodes.map((node) => {
      if (node.position) {
        return node;
      }
      const position = nextNodePosition(node.type, placed);
      placed.push({ type: node.type, position });
      return { ...node, position };
    }),
    edges: proposal.edges,
    settings: normalizeSettings(proposal.settings ?? current.settings),
  };
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * `value` as JSON text with the keys of every object in sorted order, so the
 * order in which the keys were written (by the editor, by the AI) does not
 * count. Arrays keep their order: it is part of the content.
 */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : item,
  );
}

/**
 * The content of a graph without its layout or the order of its lists, used
 * to decide whether validation must rerun and whether two canvases hold the
 * same graph (undoing a removal puts the node back at the end of the list; a
 * proposal may write a node's parameters in another order).
 */
export function semanticKey(graph: PipelineGraph): string {
  return stableJson({
    nodes: [...graph.nodes].sort(byId).map(({ id, type, params }) => ({ id, type, params })),
    edges: graph.edges.map((edge) => edgeId(edge)).sort(),
    settings: graph.settings ?? {},
  });
}

export function normalizeSettings(settings: GraphSettings | undefined): GraphSettings {
  return { on_null_comparison: settings?.on_null_comparison ?? "exclude" };
}

/** Dataset name by dataset version id, for the versions the editor knows. */
export type SourceNames = ReadonlyMap<string, string>;

const NO_SOURCE_NAMES: SourceNames = new Map();

/**
 * One line describing what a node is set up to do, for its card. A source
 * shows the name of its dataset when `sourceNames` knows the chosen version.
 */
export function nodeSummary(
  node: GraphNode,
  sourceNames: SourceNames = NO_SOURCE_NAMES,
): string {
  switch (node.type) {
    case "source": {
      const versionId = node.params.dataset_version_id;
      if (!versionId) {
        return "데이터셋을 선택하세요";
      }
      return sourceNames.get(versionId) ?? "데이터셋 선택됨";
    }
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
    case "rename": {
      const renames = node.params.renames ?? [];
      return renames.length > 0
        ? renames.map((item) => `${item.column} → ${item.new_name}`).join(", ")
        : "바꿀 열을 추가하세요";
    }
    case "sort": {
      const keys = node.params.keys ?? [];
      return keys.length > 0
        ? keys
            .map((key) => `${key.column} ${key.descending ? "내림차순" : "오름차순"}`)
            .join(", ")
        : "정렬 기준을 추가하세요";
    }
    case "join": {
      const keys = node.params.keys ?? [];
      if (keys.length === 0) {
        return "키 열을 추가하세요";
      }
      const pairs = keys.map((key) =>
        key.left === key.right ? key.left : `${key.left} = ${key.right}`,
      );
      return `${JOIN_TYPE_SHORT_LABELS[node.params.how ?? "inner"]} · ${pairs.join(", ")}`;
    }
    case "drop_null":
      return node.params.subset && node.params.subset.length > 0
        ? `기준 열 ${node.params.subset.length}개`
        : "모든 열 기준";
    case "cast": {
      const { column, to } = node.params;
      if (!column) {
        return "열을 선택하세요";
      }
      return to ? `${column} → ${COLUMN_TYPE_LABELS[to]}` : `${column} → 자료형을 선택하세요`;
    }
    case "clean_text": {
      const count = node.params.columns?.length ?? 0;
      return count > 0 ? `열 ${count}개 정리` : "열을 선택하세요";
    }
    case "parse_date": {
      const { column, format, new_column: target } = node.params;
      if (!column) {
        return "열을 선택하세요";
      }
      if (!format) {
        return `${column} · 형식을 선택하세요`;
      }
      return target ? `${column} (${format}) → ${target}` : `${column} (${format})`;
    }
    case "compute": {
      const { new_column: target, left, operation } = node.params;
      if (!left) {
        return "계산할 열을 선택하세요";
      }
      const right = node.params.right_column || formatSummaryValue(node.params.right_value);
      const symbol = { add: "+", subtract: "−", multiply: "×", divide: "÷", concat: "&" }[
        operation ?? "add"
      ];
      return `${target || "새 열"} = ${left} ${symbol} ${right || "?"}`;
    }
    case "union": {
      const columns = node.params.columns === "common" ? "공통 열만" : "모든 열";
      return node.params.source_column
        ? `${columns} · 출처 열 ${node.params.source_column}`
        : columns;
    }
    case "check": {
      const count = node.params.rules?.length ?? 0;
      if (count === 0) {
        return "규칙을 추가하세요";
      }
      return `규칙 ${count}개 · ${node.params.on_fail === "warn" ? "경고만" : "맞지 않으면 멈춤"}`;
    }
    case "pivot": {
      const column = node.params.pivot_column;
      if (!column) {
        return "펼칠 열을 선택하세요";
      }
      const count = node.params.values?.length ?? 0;
      const cell = node.params.value_column
        ? `${node.params.value_column} ${AGGREGATE_LABELS[node.params.function ?? "sum"]}`
        : "행 수";
      return `${column} 값 ${count}개를 열로 · ${cell}`;
    }
    case "window": {
      const calculations = node.params.calculations ?? [];
      return calculations.length > 0
        ? calculations
            .map(
              (item) =>
                `${item.column || "?"} ${WINDOW_LABELS[item.function ?? "cumulative_sum"]}`,
            )
            .join(", ")
        : "계산을 추가하세요";
    }
    case "output":
      return node.params.dataset_name || "이름을 입력하세요";
  }
}

function formatSummaryValue(value: Scalar | null | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}
