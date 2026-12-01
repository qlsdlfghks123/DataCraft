"use client";

import { useSyncExternalStore } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DESKTOP_DATA_DIR, storageKind, subscribeDesktop, type StorageKind } from "@/lib/desktop";

function useStorageKind(): StorageKind {
  return useSyncExternalStore(subscribeDesktop, storageKind, () => "docker");
}

const code = "font-mono text-foreground";

/** Where the data is: the desktop app's storage folder (ADR-036) or the Docker volume. */
export function StorageLocationNote() {
  const kind = useStorageKind();
  if (kind === "local") {
    return (
      <p className="text-sm text-muted-foreground">
        이 PC의 <code className={code}>{DESKTOP_DATA_DIR}\storage</code> 폴더에 카탈로그(metadata.sqlite), 분석
        데이터(analytics.duckdb), 원본 파일(uploads), 내보낸 파일(exports)이 있습니다. 앱을 제거하거나 다시 설치해도
        이 폴더는 그대로 남습니다.
      </p>
    );
  }
  return (
    <p className="text-sm text-muted-foreground">
      Docker 볼륨 <code className={code}>datacraft-studio_datacraft_storage</code>의{" "}
      <code className={code}>/app/storage</code> 폴더에 카탈로그(metadata.sqlite), 분석 데이터(analytics.duckdb), 원본
      파일(uploads), 내보낸 파일(exports)이 있습니다.
    </p>
  );
}

const pre = "overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs";

/** The backup and restore commands for the way the app runs. */
export function BackupCard() {
  const kind = useStorageKind();
  const local = kind === "local";
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>백업과 복원</h2>
        </CardTitle>
        <CardDescription>
          {local
            ? "앱 창을 닫은 뒤 프로젝트 폴더의 PowerShell에서 실행합니다. 앱이 실행 중이면 스크립트가 아무것도 바꾸지 않고 멈춥니다."
            : "프로젝트 폴더의 PowerShell에서 실행합니다. 백업하는 몇 초 동안 분석 서버가 멈췄다가 다시 시작됩니다."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <p>
          백업 만들기(
          {local ? (
            <>
              <code className="font-mono">{DESKTOP_DATA_DIR}\backups</code> 폴더
            </>
          ) : (
            "backups 폴더"
          )}
          에 .tar.gz와 체크섬 파일이 생깁니다):
        </p>
        <pre className={pre}>
          {local
            ? "powershell -ExecutionPolicy Bypass -File scripts/desktop-backup.ps1"
            : "powershell -ExecutionPolicy Bypass -File scripts/backup.ps1"}
        </pre>
        <p>
          복원하기(체크섬과 내용을 먼저 확인합니다. 데이터가 있는 저장 공간은{" "}
          <code className="font-mono">-Replace</code>를 줄 때만 바꾸며, 바꾸기 전에 현재 데이터를 자동으로
          백업합니다):
        </p>
        <pre className={pre}>
          {local
            ? `powershell -ExecutionPolicy Bypass -File scripts/desktop-restore.ps1 -Archive "$env:LOCALAPPDATA\\DataCraftStudio\\backups\\파일이름.tar.gz"`
            : "powershell -ExecutionPolicy Bypass -File scripts/restore.ps1 -Archive backups\\파일이름.tar.gz"}
        </pre>
        <p className="text-muted-foreground">
          {local
            ? "저장 데이터를 초기화하기 전에 만든 백업은 저장 폴더의 backups\\before-reset 폴더에 있습니다. 초기화가 끝나면 이 백업을 복원하는 명령이 나옵니다."
            : "저장 데이터를 초기화하기 전에 만든 백업은 Docker 볼륨의 backups/before-reset 폴더에 있습니다. 초기화가 끝나면 이 백업을 PC로 꺼내 복원하는 명령이 나옵니다."}
        </p>
        {local ? null : (
          <p className="text-muted-foreground">
            <code className="font-mono">docker compose down -v</code>는 저장 공간을 지우므로 쓰지 마세요.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
