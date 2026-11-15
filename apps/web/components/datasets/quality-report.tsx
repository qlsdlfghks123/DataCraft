"use client";

import { useId, useState } from "react";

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
  getQualityReport,
  listQualityReports,
  runQualityReport,
} from "@/lib/api/quality";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime, formatNumber, formatPercent } from "@/lib/format";
import {
  DEFAULT_RULES,
  LEVEL_LABELS,
  OUTLIER_METHOD_LABELS,
  RULE_RANGES,
  type DraftField,
  type RulesDraft,
  definitions,
  describeOutliers,
  describeRules,
  draftFromRules,
  formatRangeValue,
  formatStat,
  groupFindings,
  rulesFromDraft,
} from "@/lib/quality/model";
import type {
  OutlierMethod,
  QualityFinding,
  QualityReport,
} from "@/lib/types/api";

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
        <h2 id="quality-heading" className="text-lg font-semibold">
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
        <ReportView report={report} />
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
            <Badge
              variant={finding.level === "warning" ? "destructive" : "secondary"}
              className="mt-0.5"
            >
              {LEVEL_LABELS[finding.level]}
            </Badge>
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
  return (
    <div className="flex flex-col gap-4" data-testid="quality-report">
      <p className="text-xs text-muted-foreground">
        기준: {describeRules(report.rules)} · 계산 {formatDateTime(report.created_at)} ·{" "}
        {formatNumber(report.duration_ms)}ms
      </p>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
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
        <h3 className="text-base font-semibold">진단 결과</h3>
        {report.findings.length === 0 ? (
          <p className="text-sm text-muted-foreground">규칙에 해당하는 항목이 없습니다.</p>
        ) : (
          <>
            <FindingList title="주의" findings={groups.warning} />
            <FindingList title="참고" findings={groups.info} />
          </>
        )}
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

      <div className="flex flex-col gap-3">
        <h3 className="text-base font-semibold">열별 통계</h3>
        <ColumnTable report={report} />
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-base font-semibold">사용한 정의와 기준</h3>
        <ul className="list-disc pl-5 text-sm text-muted-foreground">
          {definitions(report.rules).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">
        {value}
        {note ? <span className="ml-1 text-xs font-normal text-muted-foreground">({note})</span> : null}
      </dd>
    </div>
  );
}

function ColumnTable({ report }: { report: QualityReport }) {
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
            return (
              <TableRow key={column.name}>
                <TableHead scope="row" className="font-medium">
                  {column.name}
                </TableHead>
                <TableCell>
                  <TypeBadge type={column.type} />
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatNumber(column.null_count)}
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
                  {outliers.text}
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
