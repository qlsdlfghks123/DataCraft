"use client";

import { useId, useState } from "react";

import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type ApiError, toApiError } from "@/lib/api/client";
import {
  createSavedQuery,
  deleteSavedQuery,
  listSavedQueries,
  updateSavedQuery,
} from "@/lib/api/sql";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime } from "@/lib/format";
import { MAX_SQL_LENGTH } from "@/lib/sql/model";
import type { SavedQuery } from "@/lib/types/api";

/** Longest name the server accepts. */
export const MAX_SAVED_QUERY_NAME = 100;

type SavedQueriesProps = {
  /** The editor's text, which "저장" keeps. */
  sql: string;
  /** Puts a saved query's text into the editor (nothing runs). */
  onLoad: (query: SavedQuery) => void;
};

/** The first line of a query, for the list. */
function firstLine(sql: string): string {
  return sql.trim().split("\n", 1)[0] ?? "";
}

/**
 * SQL text kept under a name (T33). Saving never checks or runs a query; the
 * server's gate decides when it is run.
 */
export function SavedQueries({ sql, onLoad }: SavedQueriesProps) {
  const headingId = useId();
  const nameId = useId();
  const queries = useApiQuery("saved-queries", listSavedQueries);
  const [name, setName] = useState("");
  /** The saved query last put into the editor or saved; "덮어쓰기" changes it. */
  const [current, setCurrent] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<{ title: string; error: ApiError } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const hasSql = sql.trim().length > 0 && sql.length <= MAX_SQL_LENGTH;

  async function act(title: string, action: () => Promise<string>) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      setNotice(await action());
      queries.reload();
    } catch (failure) {
      setError({ title, error: toApiError(failure) });
    } finally {
      setBusy(false);
    }
  }

  function saveNew() {
    const wanted = name.trim();
    if (!wanted || !hasSql || busy) {
      return;
    }
    void act("쿼리를 저장하지 못했습니다", async () => {
      const saved = await createSavedQuery({ name: wanted, sql });
      setCurrent({ id: saved.id, name: saved.name });
      setName("");
      return `‘${saved.name}’(으)로 저장했습니다.`;
    });
  }

  function overwrite() {
    if (current === null || !hasSql || busy) {
      return;
    }
    const target = current;
    void act("쿼리를 저장하지 못했습니다", async () => {
      const saved = await updateSavedQuery(target.id, { name: target.name, sql });
      return `‘${saved.name}’에 현재 쿼리를 덮어썼습니다.`;
    });
  }

  function remove(query: SavedQuery) {
    void act("쿼리를 지우지 못했습니다", async () => {
      await deleteSavedQuery(query.id);
      setConfirming(null);
      if (current?.id === query.id) {
        setCurrent(null);
      }
      return `‘${query.name}’을(를) 지웠습니다.`;
    });
  }

  const items = queries.data?.items ?? [];

  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3">
      <h2 id={headingId} className="text-sm font-semibold">
        저장한 쿼리
      </h2>
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          saveNew();
        }}
      >
        <Label htmlFor={nameId} className="text-xs font-normal text-muted-foreground">
          현재 쿼리를 저장할 이름
        </Label>
        <div className="flex gap-2">
          <Input
            id={nameId}
            value={name}
            maxLength={MAX_SAVED_QUERY_NAME}
            placeholder="예: 월별 매출"
            onChange={(event) => setName(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={!hasSql || !name.trim() || busy}>
            저장
          </Button>
        </div>
        {current !== null ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!hasSql || busy}
            onClick={overwrite}
          >
            ‘{current.name}’에 덮어쓰기
          </Button>
        ) : null}
      </form>
      <div aria-live="polite">
        {notice ? <p className="text-xs text-muted-foreground">{notice}</p> : null}
      </div>
      {error ? <ErrorNotice title={error.title} error={error.error} /> : null}
      {queries.error ? (
        <ErrorNotice
          title="저장한 쿼리를 불러오지 못했습니다"
          error={queries.error}
          onRetry={queries.reload}
        />
      ) : queries.data === null ? (
        <p role="status" className="text-xs text-muted-foreground">
          저장한 쿼리를 불러오는 중입니다…
        </p>
      ) : items.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          아직 저장한 쿼리가 없습니다. 자주 쓰는 쿼리에 이름을 붙여 저장해 두세요.
        </p>
      ) : (
        // A long list scrolls instead of pushing the editor out of view.
        <ul
          aria-label="저장한 쿼리 목록"
          className="flex max-h-80 flex-col divide-y divide-border overflow-y-auto rounded-2xl border border-border/60 bg-card"
        >
          {items.map((query) => (
            <li key={query.id} className="px-3 py-2.5 text-sm">
              <p className="truncate font-medium" title={query.name}>
                {query.name}
              </p>
              <p className="truncate font-mono text-xs text-muted-foreground">
                {firstLine(query.sql)}
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                {formatDateTime(query.updated_at)} 고침
              </p>
              {confirming === query.id ? (
                <div className="mt-1.5 flex flex-col gap-1.5">
                  <p className="text-xs">‘{query.name}’을(를) 지울까요? 되돌릴 수 없습니다.</p>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      size="xs"
                      disabled={busy}
                      onClick={() => remove(query)}
                    >
                      지우기
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => setConfirming(null)}
                    >
                      취소
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="mt-1.5 flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    aria-label={`‘${query.name}’ 편집기에 넣기`}
                    onClick={() => {
                      setCurrent({ id: query.id, name: query.name });
                      setNotice(null);
                      onLoad(query);
                    }}
                  >
                    편집기에 넣기
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label={`‘${query.name}’ 지우기`}
                    onClick={() => setConfirming(query.id)}
                  >
                    지우기
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
