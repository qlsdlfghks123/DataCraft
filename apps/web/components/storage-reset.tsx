"use client";

import { CircleCheck, TriangleAlert } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";

import { ErrorNotice } from "@/components/error-notice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type ApiError, toApiError } from "@/lib/api/client";
import { getStorageResetPreview, resetStorage } from "@/lib/api/storage";
import { useApiQuery } from "@/lib/api/use-api-query";
import { storageKind, subscribeDesktop, type StorageKind } from "@/lib/desktop";
import { formatBytes, formatNumber } from "@/lib/format";
import type { StorageResetCounts, StorageResetResult } from "@/lib/types/api";

/** Where the API writes the archive, inside the Docker volume. */
const BACKUP_FOLDER = "/app/storage/backups/before-reset";
/** The same folder and the backups folder of the desktop app run without Docker (ADR-036). */
const LOCAL_DATA = "$env:LOCALAPPDATA\\DataCraftStudio";

const COUNT_LABELS: [keyof StorageResetCounts, string, string][] = [
  ["datasets", "데이터셋", "개"],
  ["dataset_versions", "데이터셋 버전", "개"],
  ["uploaded_files", "원본 파일", "개"],
  ["pipelines", "파이프라인", "개"],
  ["charts", "차트", "개"],
  ["dashboards", "대시보드", "개"],
  ["saved_queries", "저장한 쿼리", "개"],
  ["exports", "내보낸 파일", "개"],
];

/**
 * The PowerShell commands that bring a reset's archive back (run in the
 * project folder). The archive is first copied out of the storage it would
 * replace: out of the Docker volume, or out of the desktop app's storage folder.
 */
export function restoreCommands(fileName: string, kind: StorageKind = "docker"): [string, string] {
  if (kind === "local") {
    return [
      `New-Item -ItemType Directory -Force "${LOCAL_DATA}\\backups" | Out-Null; Copy-Item "${LOCAL_DATA}\\storage\\backups\\before-reset\\${fileName}*" "${LOCAL_DATA}\\backups"`,
      `powershell -ExecutionPolicy Bypass -File scripts/desktop-restore.ps1 -Archive "${LOCAL_DATA}\\backups\\${fileName}" -Replace`,
    ];
  }
  return [
    `New-Item -ItemType Directory -Force backups | Out-Null; docker compose cp api:${BACKUP_FOLDER}/. backups`,
    `powershell -ExecutionPolicy Bypass -File scripts/restore.ps1 -Archive backups\\${fileName} -Replace`,
  ];
}

function useStorageKind(): StorageKind {
  return useSyncExternalStore(subscribeDesktop, storageKind, () => "docker");
}

function CountList({ counts }: { counts: StorageResetCounts }) {
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1 rounded-lg border border-border px-3 py-2">
      {COUNT_LABELS.map(([key, label, unit]) => (
        <div key={key} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right font-medium tabular-nums">
            {formatNumber(counts[key])}
            {unit}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ResetDone({ result }: { result: StorageResetResult }) {
  const kind = useStorageKind();
  const removed = result.removed;
  const backup = result.backup;
  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" className="text-success" />
      <AlertTitle>저장 데이터를 초기화했습니다</AlertTitle>
      <AlertDescription className="flex min-w-0 flex-col gap-2">
        <p>
          데이터셋 {formatNumber(removed.datasets)}개, 원본 파일 {formatNumber(removed.uploaded_files)}개,
          파이프라인 {formatNumber(removed.pipelines)}개, 차트 {formatNumber(removed.charts)}개, 대시보드{" "}
          {formatNumber(removed.dashboards)}개, 저장한 쿼리 {formatNumber(removed.saved_queries)}개, 내보낸
          파일 {formatNumber(removed.exports)}개를 지웠습니다.
        </p>
        {backup ? (
          <>
            <p>
              지우기 전의 데이터는 <code className="font-mono text-xs">{backup.file_name}</code>(
              {formatBytes(backup.size_bytes)})에 백업했습니다.{" "}
              {kind === "local"
                ? "되돌리려면 앱 창을 닫은 뒤 프로젝트 폴더의 PowerShell에서 백업 파일을 저장 폴더 밖으로 복사하고 복원합니다."
                : "되돌리려면 프로젝트 폴더의 PowerShell에서 백업 파일을 PC로 꺼낸 뒤 복원합니다."}
            </p>
            {restoreCommands(backup.file_name, kind).map((command) => (
              <pre
                key={command}
                className="overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs text-foreground"
              >
                {command}
              </pre>
            ))}
          </>
        ) : (
          <p>백업 없이 초기화했습니다.</p>
        )}
      </AlertDescription>
    </Alert>
  );
}

type StorageResetProps = {
  /** Called after a successful reset, so the storage table is measured again. */
  onReset?: () => void;
};

/**
 * Resets the stored data (ADR-032): every original file, the analytics data
 * and everything built on them. Asks in a dialog that lists what goes, offers
 * a backup first (on by default) and needs the confirmation text typed out.
 */
export function StorageReset({ onReset }: StorageResetProps) {
  const kind = useStorageKind();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [backup, setBackup] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<StorageResetResult | null>(null);
  const preview = useApiQuery(open ? "storage-reset-preview" : null, getStorageResetPreview);
  const inputId = useId();
  const backupId = useId();
  const titleId = useId();

  const confirmation = preview.data?.confirmation ?? null;
  const confirmed = confirmation !== null && typed.trim() === confirmation;

  function changeOpen(next: boolean) {
    if (running) {
      return; // The reset finishes first; closing now would hide its outcome.
    }
    if (next) {
      setTyped("");
      setBackup(true);
      setError(null);
    }
    setOpen(next);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || running) {
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const done = await resetStorage(typed.trim(), backup);
      setResult(done);
      setOpen(false);
      onReset?.();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setRunning(false);
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-3 rounded-xl border border-destructive/30 p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id={titleId} className="font-medium">
          저장 데이터 초기화
        </h3>
        <p className="text-muted-foreground">
          원본 파일과 분석 데이터, 그리고 이것으로 만든 데이터셋·파이프라인·차트·대시보드·저장한 쿼리·품질
          진단·내보낸 파일을 모두 지워 처음 설치한 상태로 되돌립니다. backups 폴더의 백업과 .env 설정은 그대로
          둡니다.
        </p>
      </div>
      <div>
        <Button type="button" variant="destructive" size="sm" onClick={() => changeOpen(true)}>
          <TriangleAlert aria-hidden="true" />
          저장 데이터 초기화…
        </Button>
      </div>
      {result ? <ResetDone result={result} /> : null}

      <AlertDialog open={open} onOpenChange={changeOpen}>
        <AlertDialogContent>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <AlertDialogHeader>
              <AlertDialogTitle>저장 데이터를 초기화할까요?</AlertDialogTitle>
              <AlertDialogDescription>
                아래 항목이 모두 지워지며 앱에서는 되돌릴 수 없습니다. 실행 중인 파이프라인이나 쿼리가 있으면
                초기화하지 않습니다.
              </AlertDialogDescription>
            </AlertDialogHeader>

            {preview.error ? (
              <ErrorNotice
                title="지울 항목을 불러오지 못했습니다"
                error={preview.error}
                onRetry={preview.reload}
              />
            ) : preview.data === null ? (
              <p role="status" className="text-muted-foreground">
                지울 항목을 세는 중입니다…
              </p>
            ) : (
              <CountList counts={preview.data.counts} />
            )}

            <div className="flex flex-col gap-1">
              <label htmlFor={backupId} className="flex items-start gap-2">
                <input
                  id={backupId}
                  type="checkbox"
                  className="mt-0.5 size-4 accent-primary"
                  checked={backup}
                  disabled={running}
                  onChange={(event) => setBackup(event.target.checked)}
                />
                <span>
                  <span className="font-medium">초기화 전에 백업 만들기(권장)</span>
                  <span className="block text-xs text-muted-foreground">
                    지울 데이터 전체를{" "}
                    {kind === "local" ? "저장 폴더(storage)의 backups\\before-reset" : "Docker 볼륨의 backups/before-reset"}{" "}
                    폴더에 복원할 수 있는 파일로 남깁니다. 지울 데이터만큼 디스크 공간이 필요합니다.
                  </span>
                </span>
              </label>
              {backup ? null : (
                <p className="flex items-center gap-1.5 text-xs text-destructive">
                  <TriangleAlert aria-hidden="true" className="size-3.5" />
                  백업 없이 지우면 되돌릴 방법이 없습니다.
                </p>
              )}
            </div>

            {confirmation ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={inputId}>
                  확인하려면 <strong className="font-semibold">{confirmation}</strong>를 입력하세요.
                </label>
                <Input
                  id={inputId}
                  value={typed}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={running}
                  onChange={(event) => setTyped(event.target.value)}
                />
              </div>
            ) : null}

            {error ? <ErrorNotice title="초기화하지 못했습니다" error={error} /> : null}

            <AlertDialogFooter>
              <AlertDialogClose
                render={<Button type="button" variant="outline" disabled={running} />}
              >
                취소
              </AlertDialogClose>
              <Button
                type="submit"
                className="bg-destructive text-background hover:bg-destructive/90"
                disabled={!confirmed || running}
              >
                {running ? "초기화하는 중…" : backup ? "백업하고 초기화" : "백업 없이 초기화"}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
