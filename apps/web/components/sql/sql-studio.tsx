"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, Play, ShieldCheck } from "lucide-react";
import { cn } from "cn";

import {
  AssistantPanel,
  type AssistantAnswer,
  type ContextChip,
} from "@/components/assistant/assistant-panel";
import { AssistantToggle, useAssistantOpen } from "@/components/assistant/assistant-toggle";
import { SqlProposalCard } from "@/components/assistant/sql-proposal-card";
import { ErrorNotice } from "@/components/error-notice";
import { PageHeader } from "@/components/page-header";
import { ResultPanel, type RunState } from "@/components/sql/result-panel";
import { SavedQueries } from "@/components/sql/saved-queries";
import { TableBrowser } from "@/components/sql/table-browser";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { askSql, previewSqlContext } from "@/lib/api/assistant";
import { ApiError, toApiError } from "@/lib/api/client";
import { getLimits } from "@/lib/api/datasets";
import { cancelSql, listSqlTables, runSql, validateSql } from "@/lib/api/sql";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatNumber } from "@/lib/format";
import {
  MAX_SQL_LENGTH,
  describeDenyReason,
  describeSqlError,
  insertAtSelection,
  newQueryId,
  rowLimitChoices,
} from "@/lib/sql/model";
import type {
  AssistantTurn,
  SqlAssistantRequest,
  SqlProposal,
  SqlValidation,
} from "@/lib/types/api";

const SELECT_CLASS =
  "h-8 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

/** Longest `last_error` the API accepts (`MAX_LAST_ERROR_LENGTH`). */
const MAX_LAST_ERROR_LENGTH = 1000;

const ASSISTANT_NOTE = "데이터 행과 쿼리 결과는 보내지 않습니다. SQL 안에 쓴 값은 그대로 보냅니다.";

/** The API refuses longer `current_sql`; say so before sending anything. */
const SQL_TOO_LONG_TEXT = `현재 SQL이 ${formatNumber(MAX_SQL_LENGTH)}자를 넘어 보낼 수 없습니다. SQL을 줄이거나 '현재 SQL'을 끄고 다시 보내 주세요.`;

type CheckState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "done"; result: SqlValidation }
  | { status: "failed"; error: ApiError };

/** What may go with a question to the AI assistant; each is a chip in the panel. */
type IncludeId = "columns" | "current_sql" | "last_error";

const CHIP_LABELS: Record<IncludeId, string> = {
  columns: "데이터셋 열 정보",
  current_sql: "현재 SQL",
  last_error: "마지막 오류",
};

function isIncludeId(id: string): id is IncludeId {
  return id === "columns" || id === "current_sql" || id === "last_error";
}

/** At most `MAX_LAST_ERROR_LENGTH` characters, counted as the server does (code points). */
function clipError(text: string): string {
  const characters = Array.from(text);
  return characters.length > MAX_LAST_ERROR_LENGTH
    ? characters.slice(0, MAX_LAST_ERROR_LENGTH).join("")
    : text;
}

/** A check's refusal as the screen shows it, for the assistant's "마지막 오류". */
function refusalText(result: SqlValidation): string {
  return clipError(
    [
      "검사 결과: 실행할 수 없는 쿼리입니다.",
      result.message,
      result.reason ? `거부 사유: ${describeDenyReason(result.reason)}` : null,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

/**
 * A failed run for the assistant: the error code, the app's own message and
 * the refusal reason. Never the engine's message, which the result panel
 * shows: it can quote a cell value. A cancellation is not an error.
 */
function runErrorText(error: ApiError): string | null {
  const problem = describeSqlError(error);
  if (problem.tone !== "error") {
    return null;
  }
  return clipError(
    [
      `실행 오류(${error.code}): ${problem.message}`,
      problem.reason ? `거부 사유: ${problem.reason}` : null,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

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
        <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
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
 *
 * The optional AI assistant (ADR-020) sits beside it. A proposal only ever
 * replaces the editor text ("편집기에 넣기"); checking and running stay the
 * user's own actions.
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
  /** The check whose verdict is still wanted; editing the text drops it. */
  const activeCheck = useRef<object | null>(null);

  const [sql, setSql] = useState("");
  const [rowLimit, setRowLimit] = useState<number | null>(null);
  const [run, setRun] = useState<RunState>({ status: "idle" });
  const [check, setCheck] = useState<CheckState>({ status: "idle" });
  /**
   * The last check refusal or run error the screen showed, with the SQL it
   * was about, for the assistant; a check or run that went through clears it.
   */
  const [lastError, setLastError] = useState<{ sql: string; text: string } | null>(null);
  /**
   * The editor text before the last "편집기에 넣기" (an AI proposal or a saved
   * query) and what was put in, until the next edit.
   */
  const [undo, setUndo] = useState<{ previous: string; note: string } | null>(null);
  const [assistantOpen, setAssistantOpen] = useAssistantOpen();
  const [include, setInclude] = useState<Record<IncludeId, boolean>>({
    columns: true,
    current_sql: true,
    last_error: true,
  });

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
    activeCheck.current = null;
    setCheck({ status: "idle" });
    // Any edit ends the chance to undo an inserted proposal.
    setUndo(null);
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
    const ran = sql;
    const queryId = newQueryId();
    activeQuery.current = queryId;
    setRun({ status: "running", queryId, cancelling: false });
    try {
      const result = await runSql({ sql: ran, queryId, maxRows: rowLimit ?? undefined });
      if (activeQuery.current === queryId) {
        setRun({ status: "done", result, sql: ran, queryId });
        setLastError(null);
      }
    } catch (error) {
      if (activeQuery.current === queryId) {
        const failure = toApiError(error);
        setRun({ status: "failed", error: failure });
        const text = runErrorText(failure);
        setLastError(text === null ? null : { sql: ran, text });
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
    const request = {};
    activeCheck.current = request;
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
    if (activeCheck.current !== request) {
      return;
    }
    activeCheck.current = null;
    setCheck(next);
    if (next.status === "done") {
      setLastError(
        next.result.valid ? null : { sql: checked, text: refusalText(next.result) },
      );
    }
  }

  /** "편집기에 넣기": replaces the text and nothing else (no check, no run). */
  function insertProposal(text: string, note = "AI가 제안한 SQL을 넣었습니다.") {
    const previous = sql;
    changeSql(text);
    setUndo({ previous, note });
  }

  function undoProposal() {
    if (undo === null) {
      return;
    }
    if (undo.previous !== sql) {
      pendingCursor.current = undo.previous.length;
    }
    changeSql(undo.previous);
    // "되돌리기" disappears; the keyboard continues in the editor.
    editorRef.current?.focus();
  }

  /**
   * The body of a question (and of its preview). Throws, before anything is
   * sent, when the editor holds more SQL than the API accepts.
   */
  function assistantRequest(question: string, history: AssistantTurn[]): SqlAssistantRequest {
    if (include.current_sql && tooLong) {
      throw new ApiError({ status: 0, code: "CURRENT_SQL_TOO_LONG", message: SQL_TOO_LONG_TEXT });
    }
    // A context that is switched off is not sent at all; an error goes only
    // with the SQL it was about.
    const error = lastError !== null && lastError.sql === sql ? lastError.text : null;
    return {
      question,
      history,
      current_sql: include.current_sql ? sql : "",
      include_current_sql: include.current_sql,
      include_columns: include.columns,
      include_last_error: include.last_error,
      last_error: include.last_error ? error : null,
    };
  }

  async function askAssistant(
    question: string,
    history: AssistantTurn[],
    signal: AbortSignal,
  ): Promise<AssistantAnswer> {
    const answer = await askSql(assistantRequest(question, history), signal);
    return {
      reply: answer.reply,
      usage: answer.usage,
      sql: answer.proposal?.sql ?? null,
      payload: answer.proposal,
    };
  }

  function renderProposal(answer: AssistantAnswer) {
    const proposal = answer.payload as SqlProposal | null;
    return proposal ? <SqlProposalCard proposal={proposal} onInsert={insertProposal} /> : null;
  }

  const chips: ContextChip[] = (Object.keys(CHIP_LABELS) as IncludeId[]).map((id) => ({
    id,
    label: CHIP_LABELS[id],
    on: include[id],
  }));

  const choices = limits.data ? rowLimitChoices(limits.data) : [];

  return (
    <div
      data-sql-layout=""
      className={cn(
        "grid grid-cols-[17rem_minmax(0,1fr)] items-start gap-6",
        // The panel docks as a column from 1280px; below, it is a sheet and
        // nothing moves. Docked, the screen is wider than the page column, as
        // the pipeline editor is (see layout.tsx). Below 1536px the datasets
        // then go above the editor, so the editor keeps a usable width; from
        // 1536px they are beside it again. The panel's height goes to the
        // last row, so the rows above stay as tall as their content.
        assistantOpen &&
          "xl:w-[calc(100cqw-4rem)] xl:max-w-[104rem] xl:grid-cols-[minmax(0,1fr)_24rem] xl:grid-rows-[auto_auto_1fr] xl:self-center 2xl:grid-cols-[15rem_minmax(0,1fr)_24rem] 2xl:grid-rows-[auto_1fr]",
      )}
    >
      {/* Beside the docked panel, so the panel can start at the top of the window. */}
      <div className={cn("col-span-2", assistantOpen && "xl:col-span-1 2xl:col-span-2")}>
        <PageHeader
          title="SQL"
          description="등록된 데이터셋을 대상으로 읽기 전용 SELECT 쿼리를 실행합니다. 데이터셋 이름을 테이블 이름으로 씁니다."
          actions={<AssistantToggle open={assistantOpen} onOpenChange={setAssistantOpen} />}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-6">
        <TableBrowser
          tables={tables}
          editorEmpty={sql.trim().length === 0}
          onInsert={insert}
          onWrite={write}
          // Above the editor, a long list must not push the editor out of view.
          listClassName={
            assistantOpen
              ? "xl:max-h-60 xl:overflow-y-auto xl:p-1 2xl:max-h-none 2xl:overflow-visible 2xl:p-0"
              : undefined
          }
        />
        <SavedQueries
          sql={sql}
          onLoad={(query) => insertProposal(query.sql, `저장한 쿼리 ‘${query.name}’을(를) 넣었습니다.`)}
        />
      </div>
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
              {/* One editor panel: the label above, the text, the actions below. */}
              <div className="overflow-hidden rounded-xl border border-border bg-card has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-3 has-[textarea:focus-visible]:ring-ring/50 has-[textarea[aria-invalid=true]]:border-destructive">
                <div className="border-b border-border bg-muted/40 px-3 py-2">
                  <Label htmlFor={editorId}>SQL 쿼리</Label>
                </div>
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
                  className="min-h-56 resize-y rounded-none border-0 bg-transparent px-3 py-2.5 font-mono leading-relaxed shadow-none focus-visible:ring-0 aria-invalid:ring-0 dark:bg-transparent"
                  onChange={(event) => changeSql(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                      event.preventDefault();
                      void execute();
                    }
                  }}
                />
                <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
                  <Button type="submit" disabled={!canSubmit}>
                    <Play aria-hidden="true" />
                    {isRunning ? "실행 중…" : "실행"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!canSubmit || check.status === "checking"}
                    onClick={() => void validate()}
                  >
                    <ShieldCheck aria-hidden="true" />
                    검사만 하기
                  </Button>
                  <div className="ml-auto flex items-center gap-2">
                    <Label htmlFor={limitId} className="text-sm font-normal text-muted-foreground">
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
              </div>
              <p id={hintId} className="text-xs text-muted-foreground">
                SELECT 문 하나만 실행할 수 있습니다. 데이터를 바꾸거나 파일·외부
                주소를 읽는 쿼리는 서버가 거부합니다. Ctrl+Enter로 실행합니다.{" "}
                <span className={cn("whitespace-nowrap tabular-nums", tooLong && "text-destructive")}>
                  {formatNumber(sql.length)} / {formatNumber(MAX_SQL_LENGTH)}자
                </span>
              </p>
              {undo !== null ? (
                <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {undo.note}
                  <Button type="button" size="xs" variant="outline" onClick={undoProposal}>
                    되돌리기
                  </Button>
                </p>
              ) : null}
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
          exportLimits={
            limits.data
              ? {
                  maxRows: limits.data.sql_export_max_rows,
                  timeoutSeconds: limits.data.export_timeout_seconds,
                }
              : null
          }
          onCancel={() => void cancel()}
        />
      </div>
      {/* Always mounted: a waiting question and the proposals survive closing. */}
      <AssistantPanel
        open={assistantOpen}
        scope="sql"
        chips={chips}
        onToggleChip={(id) => {
          if (isIncludeId(id)) {
            setInclude((current) => ({ ...current, [id]: !current[id] }));
          }
        }}
        ask={askAssistant}
        preview={async (question, history) =>
          previewSqlContext(assistantRequest(question, history))
        }
        renderProposal={renderProposal}
        note={ASSISTANT_NOTE}
        onClose={() => setAssistantOpen(false)}
        // Docked: the whole right column, from the header row down, so the
        // window-high panel fits without scrolling the page first. (A row
        // span sets the row start too, so each width names the start again.)
        className="xl:col-start-2 xl:row-span-3 xl:row-start-1 2xl:col-start-3 2xl:row-span-2 2xl:row-start-1"
      />
    </div>
  );
}
