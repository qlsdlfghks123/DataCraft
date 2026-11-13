"use client";

import { CircleCheck, CircleDashed, TriangleAlert } from "lucide-react";

import { ErrorNotice } from "@/components/error-notice";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ApiQuery } from "@/lib/api/use-api-query";
import { COLUMN_TYPE_LABELS } from "@/lib/format";
import { nodeSummary, nodeTypeInfo, type SourceNames } from "@/lib/pipeline/model";
import {
  graphLevelIssues,
  nodeChecks,
  type NodeCheck,
} from "@/lib/pipeline/validation";
import type { GraphValidation, PipelineGraph } from "@/lib/types/api";

const MAX_COLUMNS_SHOWN = 6;

type ValidationPanelProps = {
  graph: PipelineGraph;
  validation: ApiQuery<GraphValidation>;
  /** Dataset names for source nodes (see `nodeSummary`). */
  sourceNames?: SourceNames;
  onSelectNode: (nodeId: string) => void;
};

function StatusCell({ check }: { check: NodeCheck }) {
  if (check.status === "ok") {
    return (
      <span className="flex items-center gap-1.5">
        <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-primary" />
        정상
      </span>
    );
  }
  if (check.status === "blocked") {
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <CircleDashed aria-hidden="true" className="size-4 shrink-0" />
        앞 단계의 문제로 확인하지 못함
      </span>
    );
  }
  return (
    <ul className="flex flex-col gap-1">
      {check.issues.map((issue, index) => (
        <li key={index} className="flex items-start gap-1.5 text-destructive">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{issue.message}</span>
        </li>
      ))}
    </ul>
  );
}

function ColumnsCell({ check }: { check: NodeCheck }) {
  if (check.columns === null) {
    return <span aria-label="알 수 없음">—</span>;
  }
  const shown = check.columns.slice(0, MAX_COLUMNS_SHOWN);
  const hidden = check.columns.length - shown.length;
  return (
    <span>
      <span className="font-medium tabular-nums">{check.columns.length}개</span>
      <span className="ml-2 text-muted-foreground">
        {shown
          .map((column) => `${column.name} (${COLUMN_TYPE_LABELS[column.type]})`)
          .join(", ")}
        {hidden > 0 ? ` 외 ${hidden}개` : ""}
      </span>
    </span>
  );
}

/**
 * The result of checking the graph before it runs: one row per node in
 * execution order, with what is wrong or which columns the node produces.
 */
export function ValidationPanel({
  graph,
  validation,
  sourceNames,
  onSelectNode,
}: ValidationPanelProps) {
  const result = validation.data;
  const checks = result ? nodeChecks(graph, result) : [];
  const wholeGraph = result ? graphLevelIssues(result) : [];

  return (
    <section aria-labelledby="validation-heading" className="flex flex-col gap-3">
      <h2 id="validation-heading" className="flex items-center gap-2 text-sm font-semibold">
        검증 결과
        <span aria-live="polite">
          {validation.error ? (
            <Badge variant="destructive">확인 실패</Badge>
          ) : validation.isLoading || result === null ? (
            <Badge variant="outline">확인 중</Badge>
          ) : result.valid ? (
            <Badge variant="secondary">실행 가능</Badge>
          ) : (
            <Badge variant="destructive">문제 {result.issues.length}개</Badge>
          )}
        </span>
      </h2>
      <p className="text-xs leading-relaxed text-muted-foreground">
        실행하기 전에 연결(순환, 빠진 입력), 노드 설정, 열 이름과 자료형을 확인합니다.
        문제가 하나라도 있으면 실행할 수 없습니다.
      </p>

      {validation.error ? (
        <ErrorNotice
          title="검증하지 못했습니다"
          error={validation.error}
          onRetry={validation.reload}
        />
      ) : null}

      {wholeGraph.length > 0 ? (
        <ul aria-label="파이프라인 전체의 문제" className="flex flex-col gap-1 text-sm">
          {wholeGraph.map((issue, index) => (
            <li key={index} className="flex items-start gap-2 text-destructive">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>{issue.message}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {checks.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <caption className="sr-only">
              노드별 검증 결과. 실행 순서, 노드, 상태, 결과 열을 보여 줍니다.
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className="w-12 text-right">
                  순서
                </TableHead>
                <TableHead scope="col">노드</TableHead>
                <TableHead scope="col">상태</TableHead>
                <TableHead scope="col">결과 열</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {checks.map((check) => (
                <TableRow key={check.node.id}>
                  <TableCell className="text-right text-muted-foreground tabular-nums">
                    {check.step ?? <span aria-label="순서를 정할 수 없음">—</span>}
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      className="rounded-sm text-left underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                      onClick={() => onSelectNode(check.node.id)}
                    >
                      <span className="font-medium">
                        {nodeTypeInfo(check.node.type).label}
                      </span>
                      <span className="ml-2 text-muted-foreground">
                        {nodeSummary(check.node, sourceNames)}
                      </span>
                    </button>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <StatusCell check={check} />
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <ColumnsCell check={check} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : result ? (
        <p className="text-sm text-muted-foreground">
          위의 ‘노드 추가’에서 데이터 원본부터 추가해 보세요.
        </p>
      ) : null}
    </section>
  );
}
