"use client";

import { useId, useState } from "react";
import Link from "next/link";

import { TypeBadge } from "@/components/datasets/type-badge";
import { ErrorNotice } from "@/components/error-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import { compareVersions, getProvenance } from "@/lib/api/history";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime, formatNumber } from "@/lib/format";
import type {
  DatasetVersion,
  VersionComparison,
} from "@/lib/types/api";

const RUN_STATUS_LABELS: Record<string, string> = {
  queued: "대기",
  running: "실행 중",
  succeeded: "성공",
  failed: "실패",
  cancelled: "취소됨",
  interrupted: "중단됨",
};

export const CHANGE_LABELS: Record<VersionComparison["columns"][number]["change"], string> = {
  same: "같음",
  added: "추가됨",
  removed: "없어짐",
  type_changed: "자료형 바뀜",
};

const linkClass =
  "rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50";

/** Where the shown version came from: an uploaded file, or a pipeline run and its inputs. */
export function ProvenanceCard({ datasetId, versionId }: { datasetId: string; versionId: string }) {
  const found = useApiQuery(`provenance:${versionId}`, (signal) =>
    getProvenance(datasetId, versionId, signal),
  );
  const data = found.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>출처</h2>
        </CardTitle>
        <CardDescription>이 버전을 만든 파일이나 파이프라인 실행입니다.</CardDescription>
      </CardHeader>
      <CardContent>
        {found.error ? (
          <ErrorNotice title="출처를 불러오지 못했습니다" error={found.error} onRetry={found.reload} />
        ) : data === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            출처를 불러오는 중입니다…
          </p>
        ) : data.kind === "upload" && data.file ? (
          <p className="text-sm">
            파일 ‘{data.file.display_name}’을(를) {formatDateTime(data.file.created_at)}에 불러와
            만들었습니다.
          </p>
        ) : data.kind === "pipeline" ? (
          <div className="flex flex-col gap-2 text-sm">
            <p>
              {data.pipeline ? (
                <>
                  파이프라인{" "}
                  {data.pipeline.archived ? (
                    <span>‘{data.pipeline.name}’(보관됨)</span>
                  ) : (
                    <Link href={`/pipelines/${data.pipeline.id}`} className={linkClass}>
                      ‘{data.pipeline.name}’
                    </Link>
                  )}
                </>
              ) : (
                "파이프라인"
              )}
              {data.revision_number !== null ? ` 리비전 ${data.revision_number}` : ""}의 실행 결과입니다.
              {data.run
                ? ` 실행: ${formatDateTime(data.run.started_at)} · ${RUN_STATUS_LABELS[data.run.status] ?? data.run.status}`
                : ""}
            </p>
            {data.inputs.length > 0 ? (
              <div>
                <p className="text-muted-foreground">실행이 읽은 입력 버전</p>
                <ul className="list-disc pl-5">
                  {data.inputs.map((input) => (
                    <li key={`${input.node_id}-${input.dataset_version_id}`}>
                      {input.version ? (
                        input.version.active ? (
                          <Link href={`/datasets/${input.version.dataset_id}`} className={linkClass}>
                            {input.version.dataset_name} 버전 {input.version.version_number}
                          </Link>
                        ) : (
                          <span>
                            {input.version.dataset_name} 버전 {input.version.version_number}(보관됨)
                          </span>
                        )
                      ) : (
                        <span>찾을 수 없는 버전</span>
                      )}
                      {input.version ? ` · ${formatNumber(input.version.row_count)}행` : ""}
                      <span className="ml-1 text-muted-foreground">(노드 {input.node_id})</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">기록된 출처가 없습니다.</p>
        )}
      </CardContent>
    </Card>
  );
}

/** Pick two versions of the dataset and see how the second differs from the first. */
export function VersionCompare({
  datasetId,
  versions,
}: {
  datasetId: string;
  /** Newest first, as the dataset detail returns them. */
  versions: DatasetVersion[];
}) {
  const baseId = useId();
  const targetId = useId();
  const [base, setBase] = useState(versions[1]?.id ?? versions[0]?.id ?? "");
  const [target, setTarget] = useState(versions[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<VersionComparison | null>(null);

  if (versions.length < 2) {
    return null;
  }

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await compareVersions(datasetId, base, target));
    } catch (cause) {
      setResult(null);
      setError(toApiError(cause));
    } finally {
      setBusy(false);
    }
  }

  const selectClass =
    "h-8 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
  const options = versions.map((version) => (
    <option key={version.id} value={version.id}>
      버전 {version.version_number} · {formatNumber(version.row_count)}행
    </option>
  ));

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>버전 비교</h2>
        </CardTitle>
        <CardDescription>
          두 버전의 열(이름·자료형·빈 값 수)과 행을 비교합니다. 행은 두 버전에 같은 이름·같은
          자료형으로 있는 열만으로 비교하며, 같은 행이 여러 번 있으면 그 횟수까지 셉니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={baseId}>기준 버전</Label>
            <select id={baseId} value={base} onChange={(event) => setBase(event.target.value)} className={selectClass}>
              {options}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={targetId}>비교할 버전</Label>
            <select id={targetId} value={target} onChange={(event) => setTarget(event.target.value)} className={selectClass}>
              {options}
            </select>
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? "비교하는 중…" : "비교"}
          </Button>
        </form>
        {error ? <ErrorNotice title="버전을 비교하지 못했습니다" error={error} /> : null}
        {result ? <ComparisonView result={result} /> : null}
      </CardContent>
    </Card>
  );
}

function signed(value: number): string {
  return value > 0 ? `+${formatNumber(value)}` : formatNumber(value);
}

export function ComparisonView({ result }: { result: VersionComparison }) {
  const changed = result.columns.filter((column) => column.change !== "same");
  return (
    <div className="flex flex-col gap-3" data-testid="version-comparison">
      <p className="text-sm">
        버전 {result.base.version_number}({formatNumber(result.base.row_count)}행) → 버전{" "}
        {result.target.version_number}({formatNumber(result.target.row_count)}행): 행 수{" "}
        {signed(result.row_count_change)}
        {result.identical ? " · 내용이 완전히 같습니다." : ""}
      </p>
      {result.rows ? (
        <dl className="grid grid-cols-3 gap-3">
          <div className="rounded-lg border border-border p-3">
            <dt className="text-xs text-muted-foreground">기준 버전에만 있는 행</dt>
            <dd className="text-lg font-semibold tabular-nums">{formatNumber(result.rows.only_in_base)}개</dd>
          </div>
          <div className="rounded-lg border border-border p-3">
            <dt className="text-xs text-muted-foreground">비교할 버전에만 있는 행</dt>
            <dd className="text-lg font-semibold tabular-nums">{formatNumber(result.rows.only_in_target)}개</dd>
          </div>
          <div className="rounded-lg border border-border p-3">
            <dt className="text-xs text-muted-foreground">양쪽에 있는 행</dt>
            <dd className="text-lg font-semibold tabular-nums">{formatNumber(result.rows.in_both)}개</dd>
          </div>
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">
          이름과 자료형이 같은 열이 없어 행은 비교하지 않았습니다.
        </p>
      )}
      {result.rows ? (
        <p className="text-xs text-muted-foreground">
          비교한 열: {result.rows.compared_columns.join(", ")}
        </p>
      ) : null}
      <p className="text-sm">
        {changed.length === 0 ? "열 구성은 같습니다." : `바뀐 열 ${formatNumber(changed.length)}개`}
      </p>
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <caption className="sr-only">열별 변화</caption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">열 이름</TableHead>
              <TableHead scope="col">변화</TableHead>
              <TableHead scope="col">기준 자료형</TableHead>
              <TableHead scope="col">비교 자료형</TableHead>
              <TableHead scope="col" className="text-right">
                빈 값(기준 → 비교)
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.columns.map((column) => (
              <TableRow key={column.name}>
                <TableHead scope="row" className="font-medium">
                  {column.name}
                </TableHead>
                <TableCell>
                  <Badge variant={column.change === "same" ? "outline" : "secondary"}>
                    {CHANGE_LABELS[column.change]}
                  </Badge>
                </TableCell>
                <TableCell>{column.base_type ? <TypeBadge type={column.base_type} /> : "—"}</TableCell>
                <TableCell>{column.target_type ? <TypeBadge type={column.target_type} /> : "—"}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {column.base_null_count === null ? "—" : formatNumber(column.base_null_count)} →{" "}
                  {column.target_null_count === null ? "—" : formatNumber(column.target_null_count)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
