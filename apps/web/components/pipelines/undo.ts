/**
 * Undo on the pipeline canvas (T26, T38).
 *
 * A removal remembers the nodes and connections that disappeared. Undoing it
 * puts exactly those back into the canvas as it is now, so edits made after
 * the removal are kept. A connection only comes back when both of its nodes
 * exist and its input is still free (an input takes one connection).
 *
 * Applying an AI proposal replaces the whole graph. Its entry remembers the
 * canvas from before (nodes with their places, connections and the graph
 * settings); undoing it puts that canvas back as it was, in one step. When
 * the canvas was edited after applying, that undo would throw the edits away
 * too (`undoDiscardsEdits`): the editor then only does it from its button,
 * after saying so, never from Ctrl+Z.
 *
 * "자동 정렬" (T30) only moves nodes. Its entry remembers where they were;
 * undoing it puts back those places and nothing else.
 */
import { INPUT_HANDLE, nodeTypeInfo } from "@/lib/pipeline/model";
import type { GraphSettings } from "@/lib/types/api";

import type { FlowEdge, FlowNode } from "@/components/pipelines/flow";

export type Removal = { nodes: FlowNode[]; edges: FlowEdge[] };

/** One step "실행 취소" can take back, newest last. */
export type UndoEntry =
  | { kind: "removal"; removal: Removal }
  /** "자동 정렬" (T30): where each node was before. */
  | { kind: "layout"; positions: ReadonlyMap<string, { x: number; y: number }> }
  | {
      kind: "replace";
      nodes: FlowNode[];
      edges: FlowEdge[];
      settings: GraphSettings;
      /** `semanticKey` of the graph the proposal put on the canvas. */
      appliedKey: string;
      /** What replaced the graph: an AI proposal (default) or newer source versions (T40). */
      reason?: "proposal" | "sources";
    };

/** The canvas after an undo; `settings` only when the graph settings go back too. */
export type UndoResult = { nodes: FlowNode[]; edges: FlowEdge[]; settings?: GraphSettings };

/** Undo steps kept; older ones are forgotten. */
export const MAX_UNDO = 20;

/** What removing `nodeIds` (and their connections) and `edgeIds` takes away. */
export function removalOf(
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
  nodeIds: readonly string[],
  edgeIds: readonly string[] = [],
): Removal {
  const goingNodes = new Set(nodeIds);
  const goingEdges = new Set(edgeIds);
  return {
    nodes: nodes.filter((node) => goingNodes.has(node.id)),
    edges: edges.filter(
      (edge) =>
        goingEdges.has(edge.id) || goingNodes.has(edge.source) || goingNodes.has(edge.target),
    ),
  };
}

function inputOf(edge: FlowEdge): string {
  return `${edge.target}\u0000${edge.targetHandle ?? INPUT_HANDLE}`;
}

/** The canvas with a removal put back. */
export function undoRemoval(
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
  removal: Removal,
): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const present = new Set(nodes.map((node) => node.id));
  const restoredNodes = removal.nodes.filter((node) => !present.has(node.id));
  const nodeIds = new Set([...present, ...restoredNodes.map((node) => node.id)]);
  const takenInputs = new Set(edges.map(inputOf));
  const edgeIds = new Set(edges.map((edge) => edge.id));
  const restoredEdges: FlowEdge[] = [];
  for (const edge of removal.edges) {
    if (
      nodeIds.has(edge.source) &&
      nodeIds.has(edge.target) &&
      !edgeIds.has(edge.id) &&
      !takenInputs.has(inputOf(edge))
    ) {
      restoredEdges.push(edge);
      takenInputs.add(inputOf(edge));
    }
  }
  return {
    // The restored nodes come back selected, so the user sees what returned.
    nodes: [
      ...nodes.map((node) => ({ ...node, selected: false })),
      ...restoredNodes.map((node) => ({ ...node, selected: true })),
    ],
    edges: [...edges, ...restoredEdges],
  };
}

/**
 * The canvas with one undo step taken: a removal is put back into the canvas
 * as it is now; an applied proposal gives way to the canvas from before it,
 * including the edits made after applying.
 */
export function undoEntry(
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
  entry: UndoEntry,
): UndoResult {
  if (entry.kind === "removal") {
    return undoRemoval(nodes, edges, entry.removal);
  }
  if (entry.kind === "layout") {
    // Only the places go back; nodes added since keep theirs.
    return {
      nodes: nodes.map((node) => {
        const position = entry.positions.get(node.id);
        return position ? { ...node, position } : node;
      }),
      edges: [...edges],
    };
  }
  return { nodes: entry.nodes, edges: entry.edges, settings: entry.settings };
}

/** One line for the status message after a removal. */
export function describeRemoval(removal: Removal): string {
  if (removal.nodes.length === 1) {
    const [node] = removal.nodes;
    return `‘${nodeTypeInfo(node.data.node.type).label}’ 노드를 삭제했습니다.`;
  }
  if (removal.nodes.length > 1) {
    return `노드 ${removal.nodes.length}개를 삭제했습니다.`;
  }
  return removal.edges.length === 1
    ? "연결 1개를 삭제했습니다."
    : `연결 ${removal.edges.length}개를 삭제했습니다.`;
}

/**
 * True when undoing `entry` would also throw away edits made after it: an
 * applied proposal whose graph is no longer what the canvas (`currentKey`,
 * its `semanticKey`) holds. Undoing a removal keeps later edits.
 */
export function undoDiscardsEdits(entry: UndoEntry, currentKey: string): boolean {
  return entry.kind === "replace" && entry.appliedKey !== currentKey;
}

/** One line beside "실행 취소" for the step it would take back from the canvas `currentKey`. */
export function describeUndo(entry: UndoEntry, currentKey: string): string {
  if (entry.kind === "removal") {
    return describeRemoval(entry.removal);
  }
  if (entry.kind === "layout") {
    return "노드를 자동으로 정렬했습니다.";
  }
  if (entry.reason === "sources") {
    return undoDiscardsEdits(entry, currentKey)
      ? "원본 버전을 바꾸기 전으로 되돌리면 그 뒤의 변경도 사라집니다."
      : "원본을 최신 버전으로 바꿨습니다.";
  }
  return undoDiscardsEdits(entry, currentKey)
    ? "AI 제안 적용 전으로 되돌리면 적용한 뒤의 변경도 사라집니다."
    : "AI 제안 적용을 되돌릴 수 있습니다";
}
