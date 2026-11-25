"use client";

import { createContext, useContext } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { CircleDashed, TriangleAlert } from "lucide-react";

import type { FlowNode } from "@/components/pipelines/flow";
import { nodeSummary, nodeTypeInfo, type SourceNames } from "@/lib/pipeline/model";
import { isIncomplete } from "@/lib/pipeline/validation";
import type { GraphIssue } from "@/lib/types/api";
import { cn } from "@/lib/utils";

/** Validation issues per node id, shared with the cards on the canvas. */
export const NodeIssuesContext = createContext<ReadonlyMap<string, GraphIssue[]>>(
  new Map(),
);

/** Dataset names for source nodes, shared with the cards on the canvas. */
export const SourceNamesContext = createContext<SourceNames>(new Map());

/** Rows in and out of the selected node, when they are known (`row-counts.ts`). */
export const NodeRowsContext = createContext<{ nodeId: string; text: string } | null>(null);

export function NodeCard({ data, selected }: NodeProps<FlowNode>) {
  const { node } = data;
  const info = nodeTypeInfo(node.type);
  const issues = useContext(NodeIssuesContext).get(node.id) ?? [];
  const sourceNames = useContext(SourceNamesContext);
  const rows = useContext(NodeRowsContext);
  const errors = issues.filter((issue) => !isIncomplete(issue)).length;
  const incomplete = issues.length - errors;

  return (
    <div
      className={cn(
        "w-52 rounded-lg border bg-card px-3 py-2 text-card-foreground shadow-sm",
        // React Flow removes the outline of a focused node; show keyboard focus here.
        // The card is the direct child of the node wrapper, which has `data-id`.
        "[[data-id]:focus-visible>&]:border-ring [[data-id]:focus-visible>&]:ring-3 [[data-id]:focus-visible>&]:ring-ring/60",
        selected ? "border-ring ring-3 ring-ring/40" : "border-border",
        errors > 0 ? "border-destructive/60" : incomplete > 0 && !selected && "border-dashed",
      )}
    >
      {info.inputs.map((port, index) => (
        <Handle
          key={port.handle}
          type="target"
          id={port.handle}
          position={Position.Left}
          // Several inputs are spread down the left edge, first one on top.
          style={
            info.inputs.length > 1
              ? { top: `${((index + 1) * 100) / (info.inputs.length + 1)}%` }
              : undefined
          }
          aria-label={`${info.label} ${port.label}`}
        />
      ))}
      <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{info.label}</span>
        {errors > 0 ? (
          <span className="flex items-center gap-1 text-destructive">
            <TriangleAlert aria-hidden="true" className="size-3.5" />
            <span>문제 {errors}개</span>
          </span>
        ) : incomplete > 0 ? (
          <span className="flex items-center gap-1">
            <CircleDashed aria-hidden="true" className="size-3.5" />
            <span>설정 필요</span>
          </span>
        ) : null}
      </p>
      <p className="mt-0.5 truncate text-sm font-medium">
        {nodeSummary(node, sourceNames)}
      </p>
      {rows !== null && rows.nodeId === node.id ? (
        <p className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">
          {rows.text}
        </p>
      ) : null}
      {info.inputs.length > 1 ? (
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {info.inputs
            .map((port, index) => `${index === 0 ? "위" : "아래"} 점: ${port.label}`)
            .join(" · ")}
        </p>
      ) : null}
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
