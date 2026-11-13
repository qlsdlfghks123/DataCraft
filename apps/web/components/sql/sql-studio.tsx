"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { CircleCheck, CircleX } from "lucide-react";

import { ErrorNotice } from "@/components/error-notice";
import { ResultPanel, type RunState } from "@/components/sql/result-panel";
import { TableBrowser } from "@/components/sql/table-browser";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, toApiError } from "@/lib/api/client";
import { getLimits } from "@/lib/api/datasets";
import { cancelSql, listSqlTables, runSql, validateSql } from "@/lib/api/sql";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatNumber } from "@/lib/format";
import {
  MAX_SQL_LENGTH,
  describeDenyReason,
  insertAtSelection,
  newQueryId,
  rowLimitChoices,
} from "@/lib/sql/model";
import type { SqlValidation } from "@/lib/types/api";

const SELECT_CLASS =
  "h-8 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

type CheckState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "done"; result: SqlValidation }
  | { status: "failed"; error: ApiError };

function CheckResult({ check }: { check: CheckState }) {
  if (check.status === "idle") {
    return null;
  }
  if (check.status === "checking") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        쿼리를 검사하는 중입니다…
      </p>
    );
  }
  if (check.status === "failed") {
    return <ErrorNotice title="쿼리를 검사하지 못했습니다" error={check.error} />;
  }
  const { result } = check;
  if (result.valid) {
    const tables = result.tables
      .map((table) => `${table.name} v${table.version_number}`)
      .join(", ");
    return (
      <p role="status" className="flex items-start gap-1.5 text-sm">
        <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-emerald-600" />
        <span>
          실행할 수 있는 쿼리입니다. 결과는 최대 {formatNumber(result.row_limit)}
          행까지 표시됩니다.
          {tables ? ` 읽는 데이터셋: ${tables}` : ""}
        </span>
      </p>
    );
  }
  return (
    <p role="status" className="flex items-start gap-1.5 text-sm text-destructive">
      <CircleX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        실행할 수 없는 쿼리입니다. {result.message}
        {result.reason ? ` 거부 사유: ${describeDenyReason(result.reason)}` : ""}
      </span>
    </p>
  );
}

/**
 * SQL Studio: the datasets that can be queried, an editor, and the result.
 * The browser only sends the text; the server decides whether it may run and
 * enforces every limit.
 */
export function SqlStudio() {
  const editorId = useId();
  const hintId = useId();
  const limitId = useId();
  const editorRef = useRef<HTMLTextAreaElement>(null);
  /** Where to put the cursor once an inserted name has been rendered. */
  const pendingCursor = useRef<number | null>(null);
  /** The run whose answer is still wanted; an older answer is ignored. */
  const activeQuery = useRef<string | null>(null);

  const [sql, setSql] = useState("");
  const [rowLimit, setRowLimit] = useState<number | null>(null);
  const [run, setRun] = useState<RunState>({ status: "idle" });
  const [check, setCheck] = useState<CheckState>({ status: "idle" });

  const tables = useApiQuery("sql-tables", listSqlTables);
  const limits = useApiQuery("limits", getLimits);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (pendingCursor.current !== null && editor !== null) {
      editor.focus();
      editor.setSelectionRange(pendingCursor.current, pendingCursor.current);
      pendingCursor.current = null;
    }
  }, [sql]);

  const isRunning = run.status === "running";
  const tooLong = sql.length > MAX_SQL_LENGTH;
  const canSubmit = sql.trim().length > 0 && !tooLong && !isRunning;

  function changeSql(text: string) {
    setSql(text);
    // A verdict belongs to the text it was given for.
    setCheck({ status: "idle" });
  }

  function insert(text: string) {
    const editor = editorRef.current;
    const start = editor?.selectionStart ?? sql.length;
    const end = editor?.selectionEnd ?? sql.length;
    const edit = insertAtSelection(sql, start, end, text);
    pendingCursor.current = edit.cursor;
    changeSql(edit.text);
  }

  function write(text: string) {
    pendingCursor.current = text.length;
    changeSql(text);
  }

  async function execute() {
    if (!canSubmit) {
      return;
    }
    const queryId = newQueryId();
    activeQuery.current = queryId;
    setRun({ status: "running", queryId, cancelling: false });
    try {
      const result = await runSql({ sql, queryId, maxRows: rowLimit ?? undefined });
      if (activeQuery.current === queryId) {
        setRun({ status: "done", result });
      }
    } catch (error) {
      if (activeQuery.current === queryId) {
        setRun({ status: "failed", error: toApiError(error) });
      }
    }
  }

  async function cancel() {
    if (run.status !== "running" || run.cancelling) {
      return;
    }
    const { queryId } = run;
    setRun({ status: "running", queryId, cancelling: true });
    try {
      // The server stops the query; the run request then ends by itself.
      await cancelSql(queryId);
    } catch (error) {
      if (activeQuery.current === queryId) {
        setRun({ status: "failed", error: toApiError(error) });
        activeQuery.current = null;
      }
    }
  }

  async function validate() {
    if (!canSubmit) {
      return;
    }
    const checked = sql;
    setCheck({ status: "checking" });
    let next: CheckState;
    try {
      next = {
        status: "done",
        result: await validateSql(checked, rowLimit ?? undefined),
      };
    } catch (error) {
      next = { status: "failed", error: toApiError(error) };
    }
    // Keep the verdict only if it is still the one being waited for.
    setCheck((current) => (current.status === "checking" ? next : current));
  }

  const choices = limits.data ? rowLimitChoices(limits.data) : [];

  return (
    <div className="grid grid-cols-[17rem_minmax(0,1fr)] items-start gap-6">
      <TableBrowser
        tables={tables}
        editorEmpty={sql.trim().length === 0}
        onInsert={insert}
        onWrite={write}
      />
      <div className="flex min-w-0 flex-col gap-6">
        <section aria-labelledby="sql-editor-heading" className="flex flex-col gap-3">
          <h2 id="sql-editor-heading" className="sr-only">
            쿼리 편집기
          </h2>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void execute();
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={editorId}>SQL 쿼리</Label>
              <Textarea
                id={editorId}
                ref={editorRef}
                value={sql}
                rows={10}
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                autoCorrect="off"
                aria-describedby={hintId}
                aria-invalid={tooLong || undefined}
                placeholder={'SELECT *\nFROM "데이터셋 이름"\nLIMIT 100'}
                className="resize-y font-mono leading-relaxed"
                onChange={(event) => changeSql(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    void execute();
                  }
                }}
              />
              <p id={hintId} className="text-xs text-muted-foreground">
                SELECT 문 하나만 실행할 수 있습니다. 데이터를 바꾸거나 파일·외부
                주소를 읽는 쿼리는 서버가 거부합니다. Ctrl+Enter로 실행합니다.{" "}
                <span className={tooLong ? "text-destructive" : undefined}>
                  {formatNumber(sql.length)} / {formatNumber(MAX_SQL_LENGTH)}자
                </span>
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <Button type="submit" disabled={!canSubmit}>
                {isRunning ? "실행 중…" : "실행"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!canSubmit || check.status === "checking"}
                onClick={() => void validate()}
              >
                검사만 하기
              </Button>
              <div className="ml-auto flex items-center gap-2">
                <Label htmlFor={limitId} className="text-sm font-normal">
                  최대 행 수
                </Label>
                <select
                  id={limitId}
                  className={SELECT_CLASS}
                  value={rowLimit === null ? "" : String(rowLimit)}
                  disabled={isRunning}
                  onChange={(event) =>
                    setRowLimit(event.target.value ? Number(event.target.value) : null)
                  }
                >
                  <option value="">
                    {limits.data
                      ? `기본 (${formatNumber(limits.data.sql_default_rows)}행)`
                      : "기본"}
                  </option>
                  {choices.map((choice) => (
                    <option key={choice} value={choice}>
                      {formatNumber(choice)}행
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </form>
          <CheckResult check={check} />
          {limits.data ? (
            <p className="text-xs text-muted-foreground">
              한도: 결과 최대 {formatNumber(limits.data.sql_max_rows)}행 · 실행 시간{" "}
              {formatNumber(limits.data.sql_timeout_seconds)}초 · 동시 실행{" "}
              {formatNumber(limits.data.sql_max_concurrent)}개 · 메모리{" "}
              {formatNumber(limits.data.sql_memory_limit_mb)} MiB
            </p>
          ) : null}
        </section>
        <ResultPanel
          run={run}
          timeoutSeconds={limits.data?.sql_timeout_seconds ?? null}
          maxRows={limits.data?.sql_max_rows ?? null}
          onCancel={() => void cancel()}
        />
      </div>
    </div>
  );
}
