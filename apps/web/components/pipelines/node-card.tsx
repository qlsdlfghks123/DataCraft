"use client";

import { createContext, useContext } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { CircleX, TriangleAlert } from "lucide-react";

import type { FlowNode } from "@/components/pipelines/flow";
import { NodeIcon } from "@/lib/pipeline/icons";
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

/** Latest version number per source node that reads an older version (T40). */
export const OutdatedSourcesContext = createContext<ReadonlyMap<string, number>>(new Map());

/** Rows in and out of the selected node, when they are known (`row-counts.ts`). */
export const NodeRowsContext = createContext<{ nodeId: string; text: string } | null>(null);

export function NodeCard({ data, selected }: NodeProps<FlowNode>) {
  const { node } = data;
  const info = nodeTypeInfo(node.type);
  const issues = useContext(NodeIssuesContext).get(node.id) ?? [];
  const sourceNames = useContext(SourceNamesContext);
  const rows = useContext(NodeRowsContext);
  const newerVersion = useContext(OutdatedSourcesContext).get(node.id);
  const errors = issues.filter((issue) => !isIncomplete(issue)).length;
  const incomplete = issues.length - errors;

  return (
    <div
      className={cn(
        "w-52 rounded-lg border bg-card px-3 py-2.5 text-card-foreground",
        // React Flow removes the outline of a focused node; show keyboard focus here.
        // The card is the direct child of the node wrapper, which has `data-id`.
        "[[data-id]:focus-visible>&]:border-ring [[data-id]:focus-visible>&]:ring-3 [[data-id]:focus-visible>&]:ring-ring/60",
        selected
          ? "border-primary ring-3 ring-primary/25"
          : errors > 0
            ? "border-destructive/60"
            : incomplete > 0
              ? "border-warning/50"
              : "border-border",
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
      <p className="flex items-center gap-2 text-sm font-medium">
        <NodeIcon type={node.type} className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{info.label}</span>
        {errors > 0 ? (
          <span className="flex shrink-0 items-center gap-1 text-xs font-normal text-destructive">
            <CircleX aria-hidden="true" className="size-3.5" />
            <span>문제 {errors}개</span>
          </span>
        ) : incomplete > 0 ? (
          <span className="flex shrink-0 items-center gap-1 text-xs font-normal text-warning">
            <TriangleAlert aria-hidden="true" className="size-3.5" />
            <span>설정 필요</span>
          </span>
        ) : null}
      </p>
      <p className="mt-1 truncate text-xs text-muted-foreground">
        {nodeSummary(node, sourceNames)}
      </p>
      {newerVersion !== undefined ? (
        <p className="mt-0.5 truncate text-xs text-warning">새 버전 {newerVersion} 있음</p>
      ) : null}
      {rows !== null && rows.nodeId === node.id ? (
        <p className="mt-0.5 truncate text-xs text-foreground tabular-nums">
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
