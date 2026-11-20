/**
 * Undoing removals on the pipeline canvas (T26).
 *
 * A removal remembers the nodes and connections that disappeared. Undoing it
 * puts exactly those back into the canvas as it is now, so edits made after
 * the removal are kept. A connection only comes back when both of its nodes
 * exist and its input is still free (an input takes one connection).
 */
import { INPUT_HANDLE, nodeTypeInfo } from "@/lib/pipeline/model";

import type { FlowEdge, FlowNode } from "@/components/pipelines/flow";

export type Removal = { nodes: FlowNode[]; edges: FlowEdge[] };

/** Removals kept for undo; older ones are forgotten. */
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
