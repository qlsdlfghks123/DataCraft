"use client";

import { useEffect, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { ApiError, apiFetch } from "@/lib/api/client";
import type { HealthResponse } from "@/lib/types/api";

type Status =
  | { kind: "loading" }
  | { kind: "ready"; health: HealthResponse }
  | { kind: "error"; message: string };

/**
 * Shows whether the local API service and its storage are reachable.
 * `children` are more rows (`dt` + `dd`) of the same list.
 */
export function ServerStatus({ children }: { children?: ReactNode }) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<HealthResponse>("/health", { signal: controller.signal })
      .then((health) => setStatus({ kind: "ready", health }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setStatus({
          kind: "error",
          message:
            error instanceof ApiError
              ? error.message
              : "서버 상태를 확인할 수 없습니다.",
        });
      });
    return () => controller.abort();
  }, []);

  return (
    <dl
      aria-live="polite"
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-8 gap-y-2 text-sm"
    >
      <dt className="text-muted-foreground">분석 서버</dt>
      <dd>
        {status.kind === "loading" ? (
          <Badge variant="outline">확인 중</Badge>
        ) : status.kind === "error" ? (
          <Badge variant="destructive">연결 안 됨</Badge>
        ) : (
          <Badge variant="secondary">정상 · v{status.health.version}</Badge>
        )}
      </dd>
      <dt className="text-muted-foreground">로컬 저장 공간</dt>
      <dd>
        {status.kind !== "ready" ? (
          <Badge variant="outline">알 수 없음</Badge>
        ) : status.health.checks.storage === "ok" ? (
          <Badge variant="secondary">사용 가능</Badge>
        ) : (
          <Badge variant="destructive">사용할 수 없음</Badge>
        )}
      </dd>
      <dt className="text-muted-foreground">카탈로그 데이터베이스</dt>
      <dd>
        {status.kind !== "ready" ? (
          <Badge variant="outline">알 수 없음</Badge>
        ) : status.health.checks.database === "ok" ? (
          <Badge variant="secondary">사용 가능</Badge>
        ) : (
          <Badge variant="destructive">사용할 수 없음</Badge>
        )}
      </dd>
      <dt className="text-muted-foreground">분석 데이터 저장소</dt>
      <dd>
        {status.kind !== "ready" ? (
          <Badge variant="outline">알 수 없음</Badge>
        ) : status.health.checks.analytics === "ok" ? (
          <Badge variant="secondary">사용 가능</Badge>
        ) : (
          <Badge variant="destructive">사용할 수 없음</Badge>
        )}
      </dd>
      <dt className="text-muted-foreground">저장 데이터 일관성</dt>
      <dd>
        {status.kind !== "ready" ? (
          <Badge variant="outline">알 수 없음</Badge>
        ) : status.health.checks.consistency === "ok" ? (
          <Badge variant="secondary">정상</Badge>
        ) : (
          <Badge variant="destructive">확인 필요</Badge>
        )}
      </dd>
      {children}
      {status.kind === "ready" &&
      status.health.checks.consistency !== "ok" ? (
        <p role="alert" className="col-span-2 text-sm text-destructive">
          카탈로그와 분석 데이터가 서로 맞지 않습니다. 데이터를 삭제하지 말고
          백업에서 복원할 수 있는지 먼저 확인해 주세요.
        </p>
      ) : null}
      {status.kind === "error" ? (
        <p role="alert" className="col-span-2 text-sm text-destructive">
          {status.message}
        </p>
      ) : null}
    </dl>
  );
}
