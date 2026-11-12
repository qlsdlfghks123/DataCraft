import type { Edge, Node } from "@xyflow/react";

import {
  INPUT_HANDLE,
  edgeId,
  normalizeSettings,
  withLayout,
} from "@/lib/pipeline/model";
import type {
  GraphEdge,
  GraphNode,
  GraphSettings,
  PipelineGraph,
} from "@/lib/types/api";

export const FLOW_NODE_TYPE = "pipeline";

export type FlowNode = Node<{ node: GraphNode }, typeof FLOW_NODE_TYPE>;
export type FlowEdge = Edge;

export function toFlowNodes(graph: PipelineGraph): FlowNode[] {
  return withLayout(graph).nodes.map((node) => ({
    id: node.id,
    type: FLOW_NODE_TYPE,
    position: { x: node.position?.x ?? 0, y: node.position?.y ?? 0 },
    data: { node },
  }));
}

export function toFlowEdges(edges: readonly GraphEdge[]): FlowEdge[] {
  return edges.map((edge) => ({
    id: edgeId(edge),
    source: edge.source,
    target: edge.target,
    targetHandle: edge.target_handle ?? INPUT_HANDLE,
  }));
}

export function toGraphEdges(edges: readonly FlowEdge[]): GraphEdge[] {
  return edges.map((edge) => ({
    source: edge.source,
    target: edge.target,
    target_handle: edge.targetHandle ?? INPUT_HANDLE,
  }));
}

/** The API document for the current canvas. Positions are rounded to whole pixels. */
export function fromFlow(
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
  settings: GraphSettings | undefined,
): PipelineGraph {
  return {
    schema_version: 1,
    nodes: nodes.map((flowNode) => ({
      ...flowNode.data.node,
      position: {
        x: Math.round(flowNode.position.x),
        y: Math.round(flowNode.position.y),
      },
    })),
    edges: toGraphEdges(edges),
    settings: normalizeSettings(settings),
  };
}
