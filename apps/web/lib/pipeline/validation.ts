import type {
  GraphEdge,
  GraphIssue,
  GraphNode,
  GraphValidation,
  PipelineGraph,
  SchemaColumn,
} from "@/lib/types/api";

/**
 * - `ok`: the node fits its input and its columns are known.
 * - `problem`: the node has a setting to fix (or is on a loop).
 * - `incomplete`: the node is still being set up: something is not chosen,
 *   typed or connected yet (T30). Nothing is wrong so far.
 * - `blocked`: nothing is wrong with the node as far as can be told, but it
 *   could not be checked because a node before it has a problem.
 * - `waiting`: like `blocked`, but the nodes before it are only still being
 *   set up.
 */
export type NodeCheckStatus = "ok" | "problem" | "incomplete" | "blocked" | "waiting";

export type NodeCheck = {
  node: GraphNode;
  /** 1-based position in the execution order; null while the order is unknown. */
  step: number | null;
  status: NodeCheckStatus;
  issues: GraphIssue[];
  /** Columns the node produces, when it could be typed. */
  columns: SchemaColumn[] | null;
};

/** True for "not set up yet" (설정 필요), false for a real problem (문제). */
export function isIncomplete(issue: GraphIssue): boolean {
  return issue.kind === "incomplete";
}

/** How many issues are real problems and how many are settings still to make. */
export function issueCounts(validation: GraphValidation): {
  errors: number;
  incomplete: number;
} {
  const incomplete = validation.issues.filter(isIncomplete).length;
  return { errors: validation.issues.length - incomplete, incomplete };
}

/** Issues about the graph as a whole (no single node to point at). */
export function graphLevelIssues(validation: GraphValidation): GraphIssue[] {
  return validation.issues.filter((issue) => !issue.node_id);
}

/** Every node a node reads from, directly or through other nodes. */
function ancestors(edges: readonly GraphEdge[], nodeId: string): Set<string> {
  const found = new Set<string>();
  const stack = [nodeId];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const edge of edges) {
      if (edge.target === current && !found.has(edge.source)) {
        found.add(edge.source);
        stack.push(edge.source);
      }
    }
  }
  found.delete(nodeId);
  return found;
}

/**
 * One row per node, in execution order. While the order is unknown (a cycle)
 * the nodes keep the order of the document.
 */
export function nodeChecks(
  graph: PipelineGraph,
  validation: GraphValidation,
): NodeCheck[] {
  const step = new Map(
    validation.execution_order.map((nodeId, index) => [nodeId, index + 1]),
  );
  const withErrors = new Set(
    validation.issues.flatMap((issue) =>
      issue.node_id && !isIncomplete(issue) ? [issue.node_id] : [],
    ),
  );
  const checks = graph.nodes.map((node): NodeCheck => {
    const issues = validation.issues.filter((issue) => issue.node_id === node.id);
    const columns = validation.node_schemas[node.id] ?? null;
    let status: NodeCheckStatus;
    if (issues.some((issue) => !isIncomplete(issue))) {
      status = "problem";
    } else if (issues.length > 0) {
      status = "incomplete";
    } else if (columns) {
      status = "ok";
    } else {
      const before = ancestors(graph.edges, node.id);
      status = [...before].some((id) => withErrors.has(id)) ? "blocked" : "waiting";
    }
    return { node, step: step.get(node.id) ?? null, status, issues, columns };
  });
  // Stable sort: nodes without a step keep their document order, after the rest.
  return checks.sort(
    (a, b) =>
      (a.step ?? Number.MAX_SAFE_INTEGER) - (b.step ?? Number.MAX_SAFE_INTEGER),
  );
}
