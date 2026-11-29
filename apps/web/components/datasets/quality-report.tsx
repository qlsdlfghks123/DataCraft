"use client";

import { useEffect, useId, useRef, useState } from "react";

import { PreviewTable } from "@/components/datasets/preview-table";
import { TypeBadge } from "@/components/datasets/type-badge";
import { ErrorNotice } from "@/components/error-notice";
import { StatusBadge, type StatusTone } from "@/components/status-badge";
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
import {
  getFindingRows,
  getQualityReport,
  listQualityReports,
  runQualityReport,
} from "@/lib/api/quality";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime, formatNumber, formatPercent } from "@/lib/format";
import {
  DEFAULT_RULES,
  FINDING_LABELS,
  LEVEL_LABELS,
  OUTLIER_METHOD_LABELS,
  RULE_RANGES,
  type DraftField,
  type RulesDraft,
  canListRows,
  definitions,
  describeFindingRows,
  describeOutliers,
  describeRules,
  draftFromRules,
  formatRangeValue,
  formatStat,
  groupFindings,
  rulesFromDraft,
  summaryRows,
} from "@/lib/quality/model";
import type {
  Cell,
  FindingCode,
  OutlierMethod,
  QualityFinding,
  QualityReport,
} from "@/lib/types/api";

/** Impact levels as status tones: icon and words, never color alone. */
const LEVEL_TONES: Record<QualityFinding["level"], StatusTone> = {
  warning: "warning",
  info: "muted",
};

type QualityReportPanelProps = {
  versionId: string;
  /** The server's time limit for one report, shown next to the run button. */
  timeoutSeconds?: number;
};

/**
 * Rule-based quality checks of one dataset version: run with chosen
 * thresholds, then read the findings, the column statistics and the
 * definitions that were used. Stored reports are listed and can be reopened.
 */
export function QualityReportPanel({ versionId, timeoutSeconds }: QualityReportPanelProps) {
  const selectId = useId();
  const [draft, setDraft] = useState<RulesDraft>(() => draftFromRules(DEFAULT_RULES));
  const [errors, setErrors] = useState<Partial<Record<DraftField, string>>>({});
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<ApiError | null>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [fresh, setFresh] = useState<QualityReport | null>(null);

  const reports = useApiQuery(`quality:${versionId}`, (signal) =>
    listQualityReports(versionId, signal),
  );
  const items = reports.data?.items ?? [];
  const reportId = chosenId ?? items[0]?.id ?? null;
  const detail = useApiQuery(`quality-report:${reportId ?? "none"}`, (signal) =>
    reportId === null || fresh?.id === reportId
      ? Promise.resolve(null)
      : getQualityReport(reportId, signal),
  );
  const report = fresh !== null && fresh.id === reportId ? fresh : detail.data;

  async function run() {
    const checked = rulesFromDraft(draft);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    setRunError(null);
    setRunning(true);
    try {
      const result = await runQualityReport(versionId, checked.rules);
      setFresh(result);
      setChosenId(result.id);
      reports.reload();
    } catch (cause) {
      setRunError(toApiError(cause));
    } finally {
      setRunning(false);
    }
  }

  return (
    <section aria-labelledby="quality-heading" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="quality-heading" className="text-base font-semibold">
          품질 진단
        </h2>
        <p className="text-sm text-muted-foreground">
          정해진 규칙과 통계 계산으로 빈 값, 중복 행, 형식이 섞인 열, 이상치를 찾습니다. 표본
          없이 모든 행을 계산하고 결과를 저장합니다. 버전은 바뀌지 않으므로 같은 기준으로 다시
          실행하면 저장된 결과를 보여 줍니다.
        </p>
      </div>

      <RulesForm
        draft={draft}
        errors={errors}
        running={running}
        timeoutSeconds={timeoutSeconds}
        onChange={(next) => setDraft(next)}
        onRun={() => void run()}
        onReset={() => {
          setDraft(draftFromRules(DEFAULT_RULES));
          setErrors({});
        }}
      />

      {running ? (
        <p role="status" className="text-sm text-muted-foreground">
          품질을 진단하는 중입니다…
        </p>
      ) : null}
      {runError ? (
        <ErrorNotice title="품질 진단을 마치지 못했습니다" error={runError} />
      ) : null}
      {reports.error ? (
        <ErrorNotice
          title="저장된 진단 결과를 불러오지 못했습니다"
          error={reports.error}
          onRetry={reports.reload}
        />
      ) : null}

      {items.length > 1 ? (
        <div className="flex max-w-xl flex-col gap-1.5">
          <Label htmlFor={selectId}>저장된 진단 결과</Label>
          <select
            id={selectId}
            value={reportId ?? ""}
            onChange={(event) => setChosenId(event.target.value)}
            className="h-8 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {formatDateTime(item.created_at)} · {describeRules(item.rules)}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {detail.error ? (
        <ErrorNotice
          title="진단 결과를 불러오지 못했습니다"
          error={detail.error}
          onRetry={detail.reload}
        />
      ) : report ? (
        <ReportView key={report.id} report={report} />
      ) : reports.data !== null && items.length === 0 && !running ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
          아직 이 버전의 진단 결과가 없습니다. 기준을 확인하고 ‘진단 실행’을 눌러 주세요.
        </p>
      ) : reportId !== null ? (
        <p role="status" className="text-sm text-muted-foreground">
          진단 결과를 불러오는 중입니다…
        </p>
      ) : null}
    </section>
  );
}

type RulesFormProps = {
  draft: RulesDraft;
  errors: Partial<Record<DraftField, string>>;
  running: boolean;
  timeoutSeconds?: number;
  onChange: (draft: RulesDraft) => void;
  onRun: () => void;
  onReset: () => void;
};

function RulesForm({
  draft,
  errors,
  running,
  timeoutSeconds,
  onChange,
  onRun,
  onReset,
}: RulesFormProps) {
  const methodId = useId();
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h3>진단 기준</h3>
        </CardTitle>
        <CardDescription>
          이상치 판정 방법과 ‘주의’로 표시할 기준을 고릅니다. 통계적 이상치는 오류로 판정하지
          않습니다.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            onRun();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={methodId}>이상치 판정 방법</Label>
              <select
                id={methodId}
                value={draft.outlierMethod}
                onChange={(event) =>
                  onChange({ ...draft, outlierMethod: event.target.value as OutlierMethod })
                }
                className="h-8 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {(Object.keys(OUTLIER_METHOD_LABELS) as OutlierMethod[]).map((method) => (
                  <option key={method} value={method}>
                    {OUTLIER_METHOD_LABELS[method]}
                  </option>
                ))}
              </select>
            </div>
            {draft.outlierMethod === "iqr" ? (
              <NumberField
                field="iqrMultiplier"
                step={0.5}
                draft={draft}
                error={errors.iqrMultiplier}
                onChange={onChange}
              />
            ) : (
              <NumberField
                field="zscoreThreshold"
                step={0.5}
                draft={draft}
                error={errors.zscoreThreshold}
                onChange={onChange}
              />
            )}
            <NumberField
              field="missingWarningPercent"
              step={1}
              draft={draft}
              error={errors.missingWarningPercent}
              onChange={onChange}
            />
            <NumberField
              field="mixedTypeMinPercent"
              step={1}
              draft={draft}
              error={errors.mixedTypeMinPercent}
              onChange={onChange}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={running}>
              {running ? "진단하는 중…" : "진단 실행"}
            </Button>
            <Button type="button" variant="outline" disabled={running} onClick={onReset}>
              기본 기준으로
            </Button>
            {timeoutSeconds ? (
              <p className="text-xs text-muted-foreground">
                최대 {formatNumber(timeoutSeconds)}초 동안 계산하며, 넘으면 중단하고 저장하지
                않습니다.
              </p>
            ) : null}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function NumberField({
  field,
  step,
  draft,
  error,
  onChange,
}: {
  field: DraftField;
  step: number;
  draft: RulesDraft;
  error: string | undefined;
  onChange: (draft: RulesDraft) => void;
}) {
  const id = useId();
  const range = RULE_RANGES[field];
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{range.label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        min={range.min}
        max={range.max}
        step={step}
        value={draft[field]}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange({ ...draft, [field]: event.target.value })}
      />
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FindingList({ title, findings }: { title: string; findings: QualityFinding[] }) {
  if (findings.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-sm font-medium">
        {title} {formatNumber(findings.length)}건
      </h4>
      <ul className="flex flex-col gap-1.5">
        {findings.map((finding, index) => (
          <li
            key={`${finding.code}-${finding.column ?? ""}-${index}`}
            className="flex items-start gap-2 text-sm"
          >
            <span className="mt-0.5 shrink-0">
              <StatusBadge tone={LEVEL_TONES[finding.level]}>{LEVEL_LABELS[finding.level]}</StatusBadge>
            </span>
            <span>{finding.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReportView({ report }: { report: QualityReport }) {
  const groups = groupFindings(report.findings);
  const duplicates = report.duplicates;
  const [request, setRequest] = useState<RowsRequest | null>(null);
  return (
    <div className="flex flex-col gap-4" data-testid="quality-report">
      <p className="text-xs text-muted-foreground">
        기준: {describeRules(report.rules)} · 계산 {formatDateTime(report.created_at)} ·{" "}
        {formatNumber(report.duration_ms)}ms
      </p>

      <dl className="grid grid-cols-5 divide-x divide-border rounded-xl border border-border bg-card">
        <Stat label="행" value={`${formatNumber(report.row_count)}`} />
        <Stat label="열" value={`${formatNumber(report.column_count)}`} />
        <Stat
          label="중복 행"
          value={`${formatNumber(duplicates.duplicate_rows)}개`}
          note={formatPercent(duplicates.duplicate_rows, report.row_count)}
        />
        <Stat label="주의" value={`${formatNumber(report.warning_count)}건`} />
        <Stat label="참고" value={`${formatNumber(report.info_count)}건`} />
      </dl>

      <div className="flex flex-col gap-3">
        <h3 className="text-base font-semibold">진단 요약</h3>
        <FindingSummary report={report} onShowRows={setRequest} />
        {request !== null ? (
          <FindingRowsView report={report} request={request} onClose={() => setRequest(null)} />
        ) : null}
      </div>

      <div className="flex flex-col gap-3">
        <h3 className="text-base font-semibold">열별 통계</h3>
        <ColumnTable report={report} onShowRows={setRequest} />
      </div>

      {report.findings.length > 0 ? (
        <details className="group rounded-lg border border-border px-3 py-2">
          <summary className="cursor-pointer text-sm font-semibold">진단 내용 자세히</summary>
          <div className="mt-3 flex flex-col gap-3">
            <FindingList title="주의" findings={groups.warning} />
            <FindingList title="참고" findings={groups.info} />
            {duplicates.examples.length > 0 ? (
              <p className="text-sm text-muted-foreground">
                중복 행 예:{" "}
                {duplicates.examples
                  .map(
                    (example) =>
                      `${formatNumber(example.first_row)}행과 같은 행 ${formatNumber(example.count - 1)}개`,
                  )
                  .join(", ")}
                {duplicates.duplicate_groups > duplicates.examples.length
                  ? ` 외 ${formatNumber(duplicates.duplicate_groups - duplicates.examples.length)}묶음`
                  : ""}
              </p>
            ) : null}
          </div>
        </details>
      ) : null}

      <details className="rounded-lg border border-border px-3 py-2">
        <summary className="cursor-pointer text-sm font-semibold">사용한 정의와 기준</summary>
        <ul className="mt-3 list-disc pl-5 text-sm text-muted-foreground">
          {definitions(report.rules).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

/** What one "행 보기" asks for: a finding of the report on screen. */
type RowsRequest = { code: FindingCode; column: string | null };

function FindingSummary({
  report,
  onShowRows,
}: {
  report: QualityReport;
  onShowRows: (request: RowsRequest) => void;
}) {
  const rows = summaryRows(report);
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">규칙에 해당하는 항목이 없습니다.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <caption className="sr-only">
          진단 요약. 열, 항목, 영향 행 수, 비율, 권장 확인을 보여 줍니다.
        </caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">열</TableHead>
            <TableHead scope="col">항목</TableHead>
            <TableHead scope="col" className="text-right">
              영향 행 수
            </TableHead>
            <TableHead scope="col" className="text-right">
              비율
            </TableHead>
            <TableHead scope="col">권장 확인</TableHead>
            <TableHead scope="col">
              <span className="sr-only">해당 행</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => (
            <TableRow key={`${row.finding.code}-${row.finding.column ?? ""}-${index}`}>
              <TableHead scope="row" className="font-medium">
                {row.columnLabel}
              </TableHead>
              <TableCell>
                <span className="flex items-center gap-1.5">
                  <StatusBadge tone={LEVEL_TONES[row.finding.level]}>
                    {LEVEL_LABELS[row.finding.level]}
                  </StatusBadge>
                  {row.label}
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {row.rows === null ? "—" : formatNumber(row.rows)}
              </TableCell>
              <TableCell className="text-right tabular-nums">{row.share ?? "—"}</TableCell>
              <TableCell className="min-w-64 whitespace-normal text-sm text-muted-foreground">
                {row.advice}
              </TableCell>
              <TableCell>
                {canListRows(row.finding.code) ? (
                  <Button
                    variant="outline"
                    size="xs"
                    aria-label={`${row.columnLabel} ${row.label} 행 보기`}
                    onClick={() =>
                      onShowRows({ code: row.finding.code, column: row.finding.column })
                    }
                  >
                    행 보기
                  </Button>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * The rows one finding is about (T31), for the report on screen. The answer
 * is kept with the request it answers, so the rows of another finding are
 * never shown under this one's heading (T27).
 */
function FindingRowsView({
  report,
  request,
  onClose,
}: {
  report: QualityReport;
  request: RowsRequest;
  onClose: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const key = `quality-rows:${report.id}:${request.code}:${request.column ?? ""}`;
  const rows = useApiQuery(key, async (signal) => ({
    key,
    result: await getFindingRows(report.id, request.code, request.column, signal),
  }));
  const current = rows.data !== null && rows.data.key === key ? rows.data.result : null;
  const title = `${request.column === null ? "모든 열" : `‘${request.column}’ 열`} · ${FINDING_LABELS[request.code]}`;

  useEffect(() => {
    // Opened from further down the page: bring it into view and say where the keyboard is.
    headingRef.current?.focus();
  }, [key]);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2 rounded-lg border border-border p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="rounded-sm text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          해당 행: {title}
        </h4>
        <Button variant="outline" size="xs" onClick={onClose}>
          닫기
        </Button>
      </div>
      {rows.error ? (
        <ErrorNotice
          title="해당 행을 불러오지 못했습니다"
          error={rows.error}
          onRetry={rows.reload}
        />
      ) : current === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          해당 행을 찾는 중입니다…
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {describeFindingRows(current)}
          </p>
          {current.rows.length > 0 ? (
            <PreviewTable
              columns={current.columns}
              rows={current.rows as Cell[][]}
              offset={0}
              rowNumbers={current.row_numbers}
              highlightColumn={current.column}
              caption={`${title}에 해당하는 행. 원래 행 번호와 모든 열을 보여 줍니다.`}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">
        {value}
        {note ? <span className="ml-1 text-xs font-normal text-muted-foreground">({note})</span> : null}
      </dd>
    </div>
  );
}

function ColumnTable({
  report,
  onShowRows,
}: {
  report: QualityReport;
  onShowRows: (request: RowsRequest) => void;
}) {
  // A count links to its rows when the report has the finding behind it.
  const findingOf = (code: FindingCode, column: string) =>
    report.findings.find((item) => item.code === code && item.column === column) ?? null;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <caption className="sr-only">
          열별 빈 값, 범위, 사분위수, 평균, 표준편차와 이상치 수
        </caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">열 이름</TableHead>
            <TableHead scope="col">자료형</TableHead>
            <TableHead scope="col" className="text-right">
              빈 값
            </TableHead>
            <TableHead scope="col" className="text-right">
              최솟값
            </TableHead>
            <TableHead scope="col" className="text-right">
              최댓값
            </TableHead>
            <TableHead scope="col" className="text-right">
              Q1
            </TableHead>
            <TableHead scope="col" className="text-right">
              중앙값
            </TableHead>
            <TableHead scope="col" className="text-right">
              Q3
            </TableHead>
            <TableHead scope="col" className="text-right">
              평균
            </TableHead>
            <TableHead scope="col" className="text-right">
              표준편차
            </TableHead>
            <TableHead scope="col">이상치</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {report.columns.map((column) => {
            const outliers = describeOutliers(column);
            const missing =
              findingOf("MISSING_VALUES", column.name) ?? findingOf("ALL_MISSING", column.name);
            const outlierFinding = findingOf("OUTLIERS", column.name);
            return (
              <TableRow key={column.name}>
                <TableHead scope="row" className="font-medium">
                  {column.name}
                </TableHead>
                <TableCell>
                  <TypeBadge type={column.type} />
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {missing !== null ? (
                    <button
                      type="button"
                      className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                      aria-label={`${column.name} 빈 값 ${formatNumber(column.null_count)}개 행 보기`}
                      onClick={() => onShowRows({ code: missing.code, column: column.name })}
                    >
                      {formatNumber(column.null_count)}
                    </button>
                  ) : (
                    formatNumber(column.null_count)
                  )}
                  <span className="ml-1 text-muted-foreground">
                    ({formatPercent(column.null_count, report.row_count)})
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatRangeValue(column.minimum)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatRangeValue(column.maximum)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatStat(column.numeric?.q1)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatStat(column.numeric?.median)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatStat(column.numeric?.q3)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatStat(column.numeric?.mean)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatStat(column.numeric?.std)}
                </TableCell>
                <TableCell>
                  {outlierFinding !== null ? (
                    <button
                      type="button"
                      className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                      aria-label={`${column.name} 이상치 ${outliers.text} 행 보기`}
                      onClick={() => onShowRows({ code: "OUTLIERS", column: column.name })}
                    >
                      {outliers.text}
                    </button>
                  ) : (
                    outliers.text
                  )}
                  {outliers.detail ? (
                    <span className="block text-xs text-muted-foreground">
                      {outliers.detail}
                    </span>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
