"use client";

import { createContext, useContext } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { TriangleAlert } from "lucide-react";

import type { FlowNode } from "@/components/pipelines/flow";
import { INPUT_HANDLE, nodeSummary, nodeTypeInfo } from "@/lib/pipeline/model";
import type { GraphIssue } from "@/lib/types/api";
import { cn } from "@/lib/utils";

/** Validation issues per node id, shared with the cards on the canvas. */
export const NodeIssuesContext = createContext<ReadonlyMap<string, GraphIssue[]>>(
  new Map(),
);

export function NodeCard({ data, selected }: NodeProps<FlowNode>) {
  const { node } = data;
  const info = nodeTypeInfo(node.type);
  const issues = useContext(NodeIssuesContext).get(node.id) ?? [];

  return (
    <div
      className={cn(
        "w-52 rounded-lg border bg-card px-3 py-2 text-card-foreground shadow-sm",
        selected ? "border-ring ring-3 ring-ring/40" : "border-border",
        issues.length > 0 && "border-destructive/60",
      )}
    >
      {info.hasInput ? (
        <Handle
          type="target"
          id={INPUT_HANDLE}
          position={Position.Left}
          aria-label={`${info.label} 입력`}
        />
      ) : null}
      <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{info.label}</span>
        {issues.length > 0 ? (
          <span className="flex items-center gap-1 text-destructive">
            <TriangleAlert aria-hidden="true" className="size-3.5" />
            <span>문제 {issues.length}개</span>
          </span>
        ) : null}
      </p>
      <p className="mt-0.5 truncate text-sm font-medium">{nodeSummary(node)}</p>
      {info.hasOutput ? (
        <Handle
          type="source"
          position={Position.Right}
          aria-label={`${info.label} 출력`}
        />
      ) : null}
    </div>
  );
}
