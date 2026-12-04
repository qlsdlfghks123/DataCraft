"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronLeft, TriangleAlert, Upload } from "lucide-react";

import { ArchiveDataset } from "@/components/datasets/archive-dataset";
import { DataPreview } from "@/components/datasets/data-preview";
import { ExpectationsPanel } from "@/components/datasets/expectations-panel";
import { ExportPanel } from "@/components/datasets/export-panel";
import { QualityReportPanel } from "@/components/datasets/quality-report";
import { ProvenanceCard, VersionCompare } from "@/components/datasets/version-history";
import { SchemaTable } from "@/components/datasets/schema-table";
import { UploadPanel } from "@/components/datasets/upload-panel";
import { ErrorNotice } from "@/components/error-notice";
import { PageHeader } from "@/components/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { getDataset, getLimits } from "@/lib/api/datasets";
import { useApiQuery } from "@/lib/api/use-api-query";
import {
  FORMAT_LABELS,
  formatBytes,
  formatDateTime,
  formatNumber,
} from "@/lib/format";
import { NATIVE_SELECT_CLASS } from "@/lib/ui/native-select";

const SECTIONS = [
  { id: "schema", label: "열과 미리보기" },
  { id: "quality", label: "품질 진단" },
  { id: "expectations", label: "저장된 규칙" },
  { id: "history", label: "출처와 버전 기록" },
  { id: "export", label: "내보내기" },
] as const;

/**
 * Links to the parts of this long screen, kept in view while it scrolls.
 * Everything stays on the page (no hidden tabs), so find-in-page, the
 * keyboard order and the existing tests see the same content.
 */
function SectionNav() {
  return (
    <nav
      aria-label="이 화면의 구역"
      className="sticky top-0 z-20 -mx-8 -mt-2 bg-background px-8 py-2"
    >
      <ul className="inline-flex gap-1 rounded-full bg-card p-1 text-sm shadow-xs">
        {SECTIONS.map((section) => (
          <li key={section.id}>
            <a
              href={`#${section.id}`}
              className="inline-flex h-8 items-center rounded-full px-4 text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {section.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function DatasetDetailScreen() {
  const { id } = useParams<{ id: string }>();
  const versionSelectId = useId();
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [showUpload, setShowUpload] = useState(false);

  const dataset = useApiQuery(`dataset:${id}`, (signal) => getDataset(id, signal));
  const limits = useApiQuery("limits", getLimits);

  const backLink = (
    <Link
      href="/datasets"
      className="inline-flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      데이터셋 목록
    </Link>
  );

  if (dataset.error) {
    return (
      <>
        {backLink}
        <ErrorNotice
          title={
            dataset.error.status === 404
              ? "데이터셋을 찾을 수 없습니다"
              : "데이터셋을 불러오지 못했습니다"
          }
          error={dataset.error}
          onRetry={dataset.error.status === 404 ? undefined : dataset.reload}
        />
      </>
    );
  }
  if (dataset.data === null) {
    return (
      <p role="status" className="py-16 text-center text-sm text-muted-foreground">
        데이터셋을 불러오는 중입니다…
      </p>
    );
  }

  const { name, versions } = dataset.data;
  const version =
    versions.find((candidate) => candidate.id === selectedVersionId) ??
    versions[0];
  if (version === undefined) {
    return backLink;
  }
  const pageSize = limits.data?.default_page_size ?? 50;

  return (
    <>
      <PageHeader
        title={name}
        breadcrumb={[{ label: "데이터셋 목록", href: "/datasets" }]}
        badge={<Badge variant="muted">버전 {version.version_number}</Badge>}
        description={`${formatNumber(version.row_count)}행 · ${formatNumber(version.column_count)}열 · 버전 ${version.version_number}`}
        actions={
          <>
            <div className="flex flex-col gap-1">
              <Label htmlFor={versionSelectId} className="text-xs text-muted-foreground">
                표시할 버전
              </Label>
              <select
                id={versionSelectId}
                value={version.id}
                onChange={(event) => setSelectedVersionId(event.target.value)}
                className={`${NATIVE_SELECT_CLASS} max-w-80`}
              >
                {versions.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    버전 {candidate.version_number} ·{" "}
                    {formatDateTime(candidate.created_at)} ·{" "}
                    {formatNumber(candidate.row_count)}행
                  </option>
                ))}
              </select>
            </div>
            <Button
              variant="outline"
              className="self-end"
              aria-expanded={showUpload}
              onClick={() => setShowUpload((value) => !value)}
            >
              <Upload aria-hidden="true" data-icon="inline-start" />
              {showUpload ? "새 버전 추가 닫기" : "새 버전 추가"}
            </Button>
          </>
        }
      />

      <SectionNav />

      {showUpload ? (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>새 버전 추가</h2>
            </CardTitle>
            <CardDescription>
              새 파일은 다음 버전으로 저장됩니다. 기존 버전은 바뀌지 않습니다.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {limits.data ? (
              <UploadPanel
                limits={limits.data}
                datasetId={id}
                onImported={(result) => {
                  setSelectedVersionId(result.version.id);
                  dataset.reload();
                }}
              />
            ) : limits.error ? (
              <ErrorNotice
                title="불러오기 설정을 확인하지 못했습니다"
                error={limits.error}
                onRetry={limits.reload}
              />
            ) : (
              <p role="status" className="text-sm text-muted-foreground">
                불러오기 설정을 확인하는 중입니다…
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {version.warnings.length > 0 ? (
        <Alert variant="warning">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>불러오면서 조정한 내용</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-5">
              {version.warnings.map((warning) => (
                <li key={warning.code}>{warning.message}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <div id="schema" className="flex scroll-mt-14 flex-col gap-6">
        <section aria-labelledby="schema-heading" className="flex flex-col gap-3">
          <h2 id="schema-heading" className="text-base font-semibold">
            스키마
          </h2>
          <SchemaTable columns={version.columns} rowCount={version.row_count} />
        </section>

        <section aria-labelledby="preview-heading" className="flex flex-col gap-3">
          <h2 id="preview-heading" className="text-base font-semibold">
            미리보기
          </h2>
          <DataPreview
            key={version.id}
            datasetId={id}
            versionId={version.id}
            pageSize={pageSize}
          />
        </section>
      </div>

      <div id="quality" className="scroll-mt-14">
        <QualityReportPanel
          key={`quality-${version.id}`}
          versionId={version.id}
          timeoutSeconds={limits.data?.quality_timeout_seconds}
        />
      </div>

      <div id="expectations" className="scroll-mt-14">
        <ExpectationsPanel
          key={`expectations-${version.id}`}
          datasetId={id}
          versionId={version.id}
          versionNumber={version.version_number}
          columns={version.columns.map((column) => ({ name: column.name, type: column.type }))}
          isLatest={
            version.version_number ===
            Math.max(...versions.map((candidate) => candidate.version_number))
          }
          timeoutSeconds={limits.data?.quality_timeout_seconds}
        />
      </div>

      <div id="history" className="flex scroll-mt-14 flex-col gap-6">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>버전 {version.version_number} 정보</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-8 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">만든 날짜</dt>
              <dd className="tabular-nums">{formatDateTime(version.created_at)}</dd>
              {version.source_file ? (
                <>
                  <dt className="text-muted-foreground">원본 파일</dt>
                  <dd className="truncate">
                    {version.source_file.display_name}
                    <span className="ml-2 text-muted-foreground">
                      {FORMAT_LABELS[version.source_file.format] ??
                        version.source_file.format}{" "}
                      · {formatBytes(version.source_file.size_bytes)}
                    </span>
                  </dd>
                </>
              ) : null}
              {version.content_sha256 ? (
                <>
                  <dt className="text-muted-foreground">내용 지문 (SHA-256)</dt>
                  <dd className="truncate font-mono text-xs leading-5">
                    {version.content_sha256}
                  </dd>
                </>
              ) : null}
            </dl>
          </CardContent>
        </Card>

        <ProvenanceCard key={`provenance-${version.id}`} datasetId={id} versionId={version.id} />

        <VersionCompare key={`compare-${versions.map((item) => item.id).join(",")}`} datasetId={id} versions={versions} />
      </div>

      <div id="export" className="scroll-mt-14">
        <ExportPanel
          key={`export-${version.id}`}
          datasetId={id}
          versionId={version.id}
          maxBytes={limits.data?.max_export_bytes}
          timeoutSeconds={limits.data?.export_timeout_seconds}
        />
      </div>

      <ArchiveDataset datasetId={id} name={name} />
    </>
  );
}
