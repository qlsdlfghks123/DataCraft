"use client";

import { useState } from "react";
import { CircleCheck, CircleX, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  GRAPH_SETTING_LABELS,
  NODE_TYPES,
  NULL_COMPARISON_LABELS,
  normalizeSettings,
  semanticKey,
} from "@/lib/pipeline/model";
import type { GraphSettings, NodeChange, PipelineGraph, PipelineProposal } from "@/lib/types/api";

const CANVAS_CHANGED_TEXT =
  "질문한 뒤 캔버스가 바뀌었습니다. 적용하면 그 뒤의 변경은 사라집니다";

type GraphProposalCardProps = {
  proposal: PipelineProposal;
  /** `semanticKey` of the graph the question was asked about. */
  askedKey: string;
  /** `semanticKey` of the canvas now. */
  currentKey: string;
  /** Puts the proposed graph on the canvas. It never saves or runs it. */
  onApply: (graph: PipelineGraph) => void;
};

/** The Korean name of a node type; a type the editor does not know keeps its name. */
function typeLabel(type: string): string {
  return NODE_TYPES.find((info) => info.type === type)?.label ?? type;
}

/** "행 필터 2개, 정렬": the node types in order of appearance, counted. */
function typeList(nodes: readonly NodeChange[]): string {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const label = typeLabel(node.type);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts, ([label, count]) => (count > 1 ? `${label} ${count}개` : label)).join(
    ", ",
  );
}

/** "빈 값과의 비교 → 빈 값인 행은 유지" for each setting the proposal changes. */
function settingList(names: readonly string[], settings: GraphSettings | undefined): string {
  const values = normalizeSettings(settings);
  return names
    .map((name) => {
      if (name === "on_null_comparison") {
        return `${GRAPH_SETTING_LABELS.on_null_comparison} → ${NULL_COMPARISON_LABELS[values.on_null_comparison]}`;
      }
      return name;
    })
    .join(", ");
}

/**
 * A complete graph the AI proposed, as the server checked it: what it would
 * change on the canvas (removals first, as a warning), whether it passed
 * validation, and "캔버스에 적용". Applying replaces the canvas with the
 * proposal as an unsaved change that one "실행 취소" (Ctrl+Z) takes back; an
 * invalid proposal can be applied too, to be fixed on the canvas.
 */
export function GraphProposalCard({
  proposal,
  askedKey,
  currentKey,
  onApply,
}: GraphProposalCardProps) {
  const [applied, setApplied] = useState(false);
  const { changes, graph, validation } = proposal;
  const settingsChanged = changes.settings_changed ?? [];
  // What the canvas looks like once this proposal is on it (layout aside).
  const proposalKey = semanticKey({ ...graph, settings: normalizeSettings(graph.settings) });
  const onCanvas = currentKey === proposalKey;
  const canvasChanged = currentKey !== askedKey && !onCanvas;

  const summary = [
    changes.added.length > 0
      ? `노드 ${changes.added.length}개 추가: ${typeList(changes.added)}`
      : null,
    changes.changed.length > 0
      ? `노드 ${changes.changed.length}개 변경: ${typeList(changes.changed)}`
      : null,
    changes.edges_added > 0 ? `연결 ${changes.edges_added}개 추가` : null,
    changes.edges_removed > 0 ? `연결 ${changes.edges_removed}개 삭제` : null,
    settingsChanged.length > 0
      ? `그래프 설정 변경: ${settingList(settingsChanged, graph.settings)}`
      : null,
  ].filter((line): line is string => line !== null);
  const typeOfNode = new Map(graph.nodes.map((node) => [node.id, node.type]));

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3 text-xs">
      {changes.removed.length > 0 ? (
        <p className="flex items-start gap-1.5 font-medium text-destructive">
          <TriangleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>
            {`적용하면 노드 ${changes.removed.length}개가 삭제됩니다: ${typeList(changes.removed)}`}
          </span>
        </p>
      ) : null}
      {summary.length > 0 ? (
        <ul aria-label="바뀌는 내용" className="flex list-disc flex-col gap-0.5 pl-4">
          {summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : changes.removed.length === 0 ? (
        <p className="text-muted-foreground">지금 그래프와 달라지는 것이 없습니다.</p>
      ) : null}
      {validation.valid ? (
        <p className="flex items-start gap-1.5">
          <CircleCheck aria-hidden="true" className="mt-px size-3.5 shrink-0 text-emerald-600" />
          <span>검증을 통과했습니다. 실행할 수 있는 그래프입니다.</span>
        </p>
      ) : (
        <div className="flex flex-col gap-1 text-destructive">
          <p className="flex items-start gap-1.5">
            <CircleX aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            <span>
              {`검증 문제 ${validation.issues.length}개. 적용한 뒤 캔버스에서 고칠 수 있습니다.`}
            </span>
          </p>
          {validation.issues.length > 0 ? (
            <ul aria-label="검증 문제" className="flex list-disc flex-col gap-0.5 pl-9">
              {validation.issues.map((issue, index) => {
                const type = issue.node_id ? typeOfNode.get(issue.node_id) : undefined;
                return (
                  <li key={index}>
                    {type ? `${typeLabel(type)}: ${issue.message}` : issue.message}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      )}
      {canvasChanged ? (
        <p className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400">
          <TriangleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>{CANVAS_CHANGED_TEXT}</span>
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {/*
         * Nothing to apply while the canvas holds the proposal (one undo step
         * per apply). Still focusable, so the keyboard stays here after applying.
         */}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={onCanvas}
          focusableWhenDisabled
          title={onCanvas ? "캔버스가 이미 이 제안과 같습니다" : undefined}
          className="data-disabled:opacity-50"
          onClick={() => {
            if (onCanvas) {
              return;
            }
            onApply(graph);
            setApplied(true);
          }}
        >
          캔버스에 적용
        </Button>
        <span role="status" className="text-muted-foreground">
          {applied && onCanvas ? "캔버스에 적용했습니다." : ""}
        </span>
      </div>
    </div>
  );
}

/** Why a proposed graph was dropped: there is nothing to apply. */
export function GraphProposalError({ message }: { message: string }) {
  return (
    <p className="flex items-start gap-1.5 rounded-lg border border-border p-3 text-xs text-destructive">
      <CircleX aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <span>{message}</span>
    </p>
  );
}
