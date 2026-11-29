"use client";

import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import { getStorageUsage } from "@/lib/api/storage";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format";
import type { StorageKey } from "@/lib/types/api";

export const STORAGE_LABELS: Record<StorageKey, { label: string; detail: string }> = {
  catalog: {
    label: "카탈로그",
    detail: "데이터셋 목록, 파이프라인, 차트, 대시보드, 저장한 쿼리 같은 기록(metadata.sqlite)",
  },
  analytics: { label: "분석 데이터", detail: "데이터셋 버전의 표(analytics.duckdb)" },
  uploads: { label: "원본 파일", detail: "불러온 파일 그대로(uploads)" },
  exports: { label: "내보낸 파일", detail: "데이터셋 내보내기(exports)" },
  catalog_backups: {
    label: "업데이트 전 카탈로그 백업",
    detail: "앱이 새 버전으로 바뀌기 전에 스스로 남긴 카탈로그 복사본(backups)",
  },
  reset_backups: {
    label: "초기화 전 백업",
    detail: "저장 데이터를 초기화하기 전에 만든 백업 파일(backups/before-reset)",
  },
  temporary: {
    label: "임시 파일",
    detail: "계산 중 임시 공간, 쓰다 만 파일, 한 시간 뒤 지워지는 SQL 결과 파일",
  },
  other: { label: "기타", detail: "백업 기록 등" },
};

/**
 * What the storage folder holds, by part, the free disk space and the last
 * backup scripts/backup.ps1 recorded (T33). Measured when the screen opens.
 */
export function StorageOverview() {
  const usage = useApiQuery("storage-usage", getStorageUsage);

  if (usage.error) {
    return (
      <ErrorNotice
        title="저장 공간 정보를 불러오지 못했습니다"
        error={usage.error}
        onRetry={usage.reload}
      />
    );
  }
  if (usage.data === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        저장 공간을 계산하는 중입니다…
      </p>
    );
  }

  const data = usage.data;
  const last = data.last_backup;
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-left">
          <caption className="sr-only">항목별 사용 용량</caption>
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                항목
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                크기
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                파일 수
              </th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.key} className="border-t border-border">
                <th scope="row" className="px-3 py-2 font-normal">
                  <span className="block font-medium">{STORAGE_LABELS[item.key].label}</span>
                  <span className="block text-xs text-muted-foreground">
                    {STORAGE_LABELS[item.key].detail}
                  </span>
                </th>
                <td className="px-3 py-2 text-right tabular-nums">{formatBytes(item.bytes)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{formatNumber(item.files)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border font-medium">
              <th scope="row" className="px-3 py-2">
                합계
              </th>
              <td className="px-3 py-2 text-right tabular-nums">{formatBytes(data.total_bytes)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-muted-foreground">
        디스크 남은 공간: <span className="tabular-nums">{formatBytes(data.free_bytes)}</span>
      </p>
      <div>
        <h3 className="font-medium">마지막 백업</h3>
        {last ? (
          <p>
            {formatDateTime(last.finished_at)} ·{" "}
            <code className="font-mono text-xs">{last.file_name}</code> ·{" "}
            {formatBytes(last.size_bytes)}
            <span className="block text-xs text-muted-foreground">
              백업 파일은 이 PC의 backups 폴더(또는 백업할 때 정한 폴더)에 있습니다. 복원한
              데이터에는 그 백업보다 앞선 기록이 보일 수 있습니다.
            </span>
          </p>
        ) : (
          <p className="text-muted-foreground">
            백업 기록이 없습니다. 아래 &ldquo;백업과 복원&rdquo;의 명령으로 백업을 만들어 두세요.
          </p>
        )}
      </div>
      <div>
        <Button type="button" variant="outline" size="sm" onClick={usage.reload}>
          다시 계산
        </Button>
      </div>
    </div>
  );
}
