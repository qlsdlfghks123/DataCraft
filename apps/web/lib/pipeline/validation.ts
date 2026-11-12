import type {
  GraphIssue,
  GraphNode,
  GraphValidation,
  PipelineGraph,
  SchemaColumn,
} from "@/lib/types/api";

/**
 * - `ok`: the node fits its input and its columns are known.
 * - `problem`: the node itself has something to fix.
 * - `blocked`: nothing is wrong with the node as far as can be told, but it
 *   could not be checked because a node before it has a problem.
 */
export type NodeCheckStatus = "ok" | "problem" | "blocked";

export type NodeCheck = {
  node: GraphNode;
  /** 1-based position in the execution order; null while the order is unknown. */
  step: number | null;
  status: NodeCheckStatus;
  issues: GraphIssue[];
  /** Columns the node produces, when it could be typed. */
  columns: SchemaColumn[] | null;
};

/** Issues about the graph as a whole (no single node to point at). */
export function graphLevelIssues(validation: GraphValidation): GraphIssue[] {
  return validation.issues.filter((issue) => !issue.node_id);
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
  const checks = graph.nodes.map((node): NodeCheck => {
    const issues = validation.issues.filter((issue) => issue.node_id === node.id);
    const columns = validation.node_schemas[node.id] ?? null;
    return {
      node,
      step: step.get(node.id) ?? null,
      status: issues.length > 0 ? "problem" : columns ? "ok" : "blocked",
      issues,
      columns,
    };
  });
  // Stable sort: nodes without a step keep their document order, after the rest.
  return checks.sort(
    (a, b) =>
      (a.step ?? Number.MAX_SAFE_INTEGER) - (b.step ?? Number.MAX_SAFE_INTEGER),
  );
}
