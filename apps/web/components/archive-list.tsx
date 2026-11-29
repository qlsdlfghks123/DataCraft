"use client";

import { useState } from "react";

import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import { ApiError, toApiError } from "@/lib/api/client";
import { listArchived, unarchiveDataset, unarchivePipeline } from "@/lib/api/history";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime, formatNumber } from "@/lib/format";

type Item = { kind: "dataset" | "pipeline"; id: string; name: string; archivedAt: string; detail: string };

/**
 * Archived datasets and pipelines. Archiving deleted nothing, so bringing an
 * item back makes it whole again; the server refuses when its name is taken.
 */
export function ArchiveList() {
  const archive = useApiQuery("archive", listArchived);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [restored, setRestored] = useState<string | null>(null);

  async function bringBack(item: Item) {
    setBusyId(item.id);
    setError(null);
    setRestored(null);
    try {
      if (item.kind === "dataset") {
        await unarchiveDataset(item.id);
      } else {
        await unarchivePipeline(item.id);
      }
      setRestored(`‘${item.name}’을(를) 되돌렸습니다.`);
      archive.reload();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setBusyId(null);
    }
  }

  if (archive.error) {
    return <ErrorNotice title="보관한 항목을 불러오지 못했습니다" error={archive.error} onRetry={archive.reload} />;
  }
  if (archive.data === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        보관한 항목을 불러오는 중입니다…
      </p>
    );
  }

  const items: Item[] = [
    ...archive.data.datasets.map((dataset) => ({
      kind: "dataset" as const,
      id: dataset.id,
      name: dataset.name,
      archivedAt: dataset.archived_at,
      detail: `데이터셋 · 버전 ${formatNumber(dataset.version_count)}개`,
    })),
    ...archive.data.pipelines.map((pipeline) => ({
      kind: "pipeline" as const,
      id: pipeline.id,
      name: pipeline.name,
      archivedAt: pipeline.archived_at,
      detail: "파이프라인",
    })),
  ];

  return (
    <div className="flex flex-col gap-3">
      {restored ? (
        <p role="status" className="text-sm">
          {restored}
        </p>
      ) : null}
      {error ? <ErrorNotice title="되돌리지 못했습니다" error={error} /> : null}
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">보관한 데이터셋이나 파이프라인이 없습니다.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
          {items.map((item) => (
            <li key={`${item.kind}-${item.id}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <div className="flex flex-col">
                <span className="font-medium">{item.name}</span>
                <span className="text-xs text-muted-foreground">
                  {item.detail} · 보관 {formatDateTime(item.archivedAt)}
                </span>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={busyId !== null}
                aria-label={`‘${item.name}’ 되돌리기`}
                onClick={() => void bringBack(item)}
              >
                {busyId === item.id ? "되돌리는 중…" : "되돌리기"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
