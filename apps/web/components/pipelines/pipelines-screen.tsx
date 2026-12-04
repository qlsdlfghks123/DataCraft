"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Workflow } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { ErrorNotice } from "@/components/error-notice";
import { RunStatusBadge } from "@/components/pipelines/run-panel";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError, toApiError } from "@/lib/api/client";
import { archivePipeline, createPipeline, listPipelines } from "@/lib/api/pipelines";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime } from "@/lib/format";
import { starterGraph } from "@/lib/pipeline/model";
import { RUN_POLL_INTERVAL_MS, isActiveRun } from "@/lib/pipeline/runs";
import type { PipelineRun, PipelineSummary } from "@/lib/types/api";

function RunBadge({ run }: { run: PipelineRun | null }) {
  if (run === null) {
    return <span className="text-muted-foreground">실행 전</span>;
  }
  return <RunStatusBadge run={run} />;
}

export function PipelinesScreen() {
  const router = useRouter();
  const nameId = useId();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<ApiError | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const [archiveError, setArchiveError] = useState<ApiError | null>(null);
  const pipelines = useApiQuery("pipelines", listPipelines);
  const reloadPipelines = pipelines.reload;
  const anyUnfinished =
    pipelines.data?.items.some((item) => item.last_run && isActiveRun(item.last_run)) ??
    false;
  useEffect(() => {
    // Keep the "최근 실행" column current while a run is still going.
    if (!anyUnfinished) {
      return;
    }
    const timer = setTimeout(reloadPipelines, RUN_POLL_INTERVAL_MS * 2);
    return () => clearTimeout(timer);
  }, [pipelines.data, anyUnfinished, reloadPipelines]);

  async function create() {
    if (!name.trim() || creating) {
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      // A source already connected to a result: the user picks a dataset,
      // a name, and adds steps between them (T30).
      const created = await createPipeline(name.trim(), starterGraph());
      router.push(`/pipelines/${created.id}`);
    } catch (error) {
      setCreateError(toApiError(error));
      setCreating(false);
    }
  }

  async function archive(pipeline: PipelineSummary) {
    setArchivingId(pipeline.id);
    setArchiveError(null);
    try {
      await archivePipeline(pipeline.id);
      reloadPipelines();
    } catch (error) {
      setArchiveError(toApiError(error));
    }
    setArchivingId(null);
    setConfirmingId(null);
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>새 파이프라인</h2>
          </CardTitle>
          <CardDescription>
            이름을 정하면 ‘데이터 원본’과 ‘결과 저장’이 연결된 편집 화면이 열립니다.
            원본 데이터셋과 결과 이름을 정하고, 그 사이에 필요한 노드를 넣은 뒤 저장해
            실행하세요.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <div className="flex max-w-md flex-1 flex-col gap-1.5">
              <Label htmlFor={nameId}>파이프라인 이름</Label>
              <Input
                id={nameId}
                value={name}
                maxLength={200}
                disabled={creating}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <Button type="submit" disabled={!name.trim() || creating}>
              {creating ? "만드는 중…" : "만들기"}
            </Button>
          </form>
          {createError ? (
            <div className="mt-3">
              <ErrorNotice title="파이프라인을 만들지 못했습니다" error={createError} />
            </div>
          ) : null}
        </CardContent>
      </Card>

      <section aria-labelledby="pipeline-list-heading" className="flex flex-col gap-3">
        <h2 id="pipeline-list-heading" className="text-base font-semibold">
          파이프라인 목록
        </h2>
        {archiveError ? (
          <ErrorNotice title="파이프라인을 보관하지 못했습니다" error={archiveError} />
        ) : null}
        {pipelines.error ? (
          <ErrorNotice
            title="파이프라인 목록을 불러오지 못했습니다"
            error={pipelines.error}
            onRetry={pipelines.reload}
          />
        ) : pipelines.data === null ? (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            파이프라인 목록을 불러오는 중입니다…
          </p>
        ) : pipelines.data.total === 0 ? (
          <EmptyState
            icon={Workflow}
            title="파이프라인이 없습니다"
            description="위에서 이름을 입력해 첫 파이프라인을 만들어 보세요."
          />
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card">
            <Table>
              <caption className="sr-only">파이프라인 목록</caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">이름</TableHead>
                  <TableHead scope="col" className="text-right">
                    리비전
                  </TableHead>
                  <TableHead scope="col">최근 실행</TableHead>
                  <TableHead scope="col">수정한 날짜</TableHead>
                  <TableHead scope="col" className="text-right">
                    <span className="sr-only">작업</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pipelines.data.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="max-w-96 truncate font-medium">
                      <Link
                        href={`/pipelines/${item.id}`}
                        className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        {item.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {item.revision_number}
                    </TableCell>
                    <TableCell>
                      <RunBadge run={item.last_run} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDateTime(item.updated_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      {confirmingId === item.id ? (
                        <span className="flex items-center justify-end gap-1.5">
                          <span className="text-xs text-muted-foreground">
                            보관할까요? 실행 기록과 결과는 남습니다.
                          </span>
                          <Button
                            variant="destructive"
                            size="sm"
                            aria-label={`${item.name} 보관 확인`}
                            disabled={archivingId !== null}
                            onClick={() => void archive(item)}
                          >
                            보관
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={archivingId !== null}
                            onClick={() => setConfirmingId(null)}
                          >
                            취소
                          </Button>
                        </span>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`${item.name} 보관`}
                          disabled={archivingId !== null}
                          onClick={() => setConfirmingId(item.id)}
                        >
                          보관
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </>
  );
}
