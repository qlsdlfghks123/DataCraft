"use client";

/**
 * A dataset's saved rules (T42): edit and save them, and check the version
 * on screen. The rules belong to the dataset, so every version is checked
 * by the same list; a check node in a pipeline can bring them in.
 */
import { useState } from "react";
import { CircleCheck, CircleX, TriangleAlert } from "lucide-react";

import { ErrorNotice } from "@/components/error-notice";
import { ExpectationRulesEditor } from "@/components/pipelines/expectation-rules";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { type ApiError, toApiError } from "@/lib/api/client";
import {
  checkExpectations,
  getExpectations,
  saveExpectations,
} from "@/lib/api/expectations";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime, formatNumber } from "@/lib/format";
import type {
  ExpectationCheck,
  ExpectationRule,
  SchemaColumn,
} from "@/lib/types/api";

type ExpectationsPanelProps = {
  datasetId: string;
  versionId: string;
  versionNumber: number;
  /** Columns of the version shown; rules are saved against the newest one. */
  columns: SchemaColumn[];
  isLatest: boolean;
  timeoutSeconds?: number;
};

export function ExpectationsPanel({
  datasetId,
  versionId,
  versionNumber,
  columns,
  isLatest,
  timeoutSeconds,
}: ExpectationsPanelProps) {
  const saved = useApiQuery(`expectations:${datasetId}`, (signal) =>
    getExpectations(datasetId, signal),
  );
  const [draft, setDraft] = useState<ExpectationRule[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<ExpectationCheck | null>(null);

  const stored = saved.data?.rules ?? [];
  const rules = draft ?? stored;
  const dirty =
    draft !== null && JSON.stringify(draft) !== JSON.stringify(stored);

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      await saveExpectations(datasetId, rules);
      setDraft(null);
      setResult(null);
      saved.reload();
    } catch (cause) {
      setSaveError(toApiError(cause));
    } finally {
      setSaving(false);
    }
  }

  async function check() {
    setChecking(true);
    setCheckError(null);
    try {
      setResult(await checkExpectations(datasetId, versionId));
    } catch (cause) {
      setCheckError(toApiError(cause));
    } finally {
      setChecking(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 id="expectations-heading">저장된 규칙</h2>
        </CardTitle>
        <CardDescription>
          이 데이터셋이 늘 지켜야 할 규칙입니다. 새 버전을 올릴 때마다 같은
          규칙으로 검사할 수 있고, 파이프라인의 ‘규칙 검사’ 노드에서 가져다 쓸
          수 있습니다. 결과에는 맞지 않는 행 수만 나옵니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {saved.error ? (
          <ErrorNotice
            title="저장된 규칙을 불러오지 못했습니다"
            error={saved.error}
            onRetry={saved.reload}
          />
        ) : saved.data === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            저장된 규칙을 불러오는 중입니다…
          </p>
        ) : (
          <>
            {isLatest ? (
              <ExpectationRulesEditor
                rules={rules}
                columns={columns}
                onChange={(next) => setDraft(next)}
              />
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  규칙은 가장 최신 버전의 열을 기준으로 고칩니다. 이 버전에서는
                  저장된 규칙으로 검사만 할 수 있습니다.
                </p>
                <ExpectationRulesEditor
                  rules={stored}
                  columns={null}
                  readOnly
                  onChange={() => {}}
                />
              </>
            )}
            {saveError ? (
              <ErrorNotice
                title="규칙을 저장하지 못했습니다"
                error={saveError}
              />
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {isLatest ? (
                <>
                  <Button
                    disabled={!dirty || saving}
                    onClick={() => void save()}
                  >
                    {saving ? "저장하는 중…" : "규칙 저장"}
                  </Button>
                  {dirty ? (
                    <Button
                      variant="ghost"
                      disabled={saving}
                      onClick={() => setDraft(null)}
                    >
                      되돌리기
                    </Button>
                  ) : null}
                </>
              ) : null}
              <Button
                variant="outline"
                disabled={checking || dirty || stored.length === 0}
                onClick={() => void check()}
              >
                {checking ? "검사하는 중…" : `버전 ${versionNumber} 검사`}
              </Button>
              <span className="text-xs text-muted-foreground">
                {dirty
                  ? "바꾼 규칙을 저장한 뒤 검사할 수 있습니다."
                  : saved.data.updated_at
                    ? `마지막 저장 ${formatDateTime(saved.data.updated_at)}`
                    : "아직 저장한 규칙이 없습니다."}
                {timeoutSeconds ? ` · 검사는 최대 ${timeoutSeconds}초` : ""}
              </span>
            </div>
          </>
        )}
        {checkError ? (
          <ErrorNotice title="검사를 마치지 못했습니다" error={checkError} />
        ) : null}
        {result !== null && result.dataset_version_id === versionId ? (
          <CheckResult result={result} />
        ) : null}
      </CardContent>
    </Card>
  );
}

function CheckResult({ result }: { result: ExpectationCheck }) {
  const failed = result.results.filter((item) => !item.passed).length;
  return (
    <section
      aria-label="검사 결과"
      className="flex flex-col gap-2"
      aria-live="polite"
    >
      <p className="flex items-center gap-1.5 text-sm font-medium">
        {result.passed ? (
          <CircleCheck aria-hidden="true" className="size-4 text-success" />
        ) : (
          <TriangleAlert aria-hidden="true" className="size-4 text-warning" />
        )}
        {result.passed
          ? `버전 ${result.version_number}의 ${formatNumber(result.row_count)}행이 모든 규칙을 지킵니다.`
          : `버전 ${result.version_number}에서 규칙 ${failed}개가 맞지 않습니다.`}
      </p>
      <ul className="flex flex-col gap-1 text-sm">
        {result.results.map((item) => (
          <li key={item.index} className="flex items-start gap-1.5">
            {item.passed ? (
              <CircleCheck
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-success"
              />
            ) : (
              <CircleX
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-destructive"
              />
            )}
            <span>
              {item.description}
              <span className="text-muted-foreground">
                {" · "}
                {item.problem !== null
                  ? item.problem
                  : item.passed
                    ? "통과"
                    : `맞지 않는 행 ${formatNumber(item.broken_rows ?? 0)}개`}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
