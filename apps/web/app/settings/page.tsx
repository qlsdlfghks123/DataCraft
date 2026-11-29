import type { Metadata } from "next";

import { ArchiveList } from "@/components/archive-list";
import { AssistantStatus } from "@/components/assistant/assistant-status";
import { LimitsList } from "@/components/limits-list";
import { PageHeader } from "@/components/page-header";
import { ServerStatus } from "@/components/server-status";
import { StoragePanel } from "@/components/storage-panel";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata: Metadata = { title: "설정" };

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="설정"
        description="사용 제한과 저장 위치, 백업 방법을 확인합니다."
      />
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>서비스 상태</h2>
          </CardTitle>
          <CardDescription>
            이 PC에서 실행 중인 분석 서버와 저장 공간, 선택 기능인 AI 도우미의 상태입니다.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ServerStatus>
            <AssistantStatus />
          </ServerStatus>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>사용 제한</h2>
          </CardTitle>
          <CardDescription>
            PC 자원을 보호하기 위해 서버가 실제로 적용하고 있는 값입니다. 환경
            설정 파일(.env)에서 바꿀 수 있습니다.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <LimitsList />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>데이터 저장 위치</h2>
          </CardTitle>
          <CardDescription>
            원본 파일, 분석 데이터, 설정은 모두 이 PC의 로컬 저장 공간에만
            보관됩니다. 외부 서버로 전송하지 않으며 계정이나 인터넷 연결이
            필요하지 않습니다.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            Docker 볼륨 <code className="font-mono text-foreground">datacraft-studio_datacraft_storage</code>의{" "}
            <code className="font-mono text-foreground">/app/storage</code> 폴더에 카탈로그(metadata.sqlite),
            분석 데이터(analytics.duckdb), 원본 파일(uploads), 내보낸 파일(exports)이 있습니다.
          </p>
          <StoragePanel />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>백업과 복원</h2>
          </CardTitle>
          <CardDescription>
            프로젝트 폴더의 PowerShell에서 실행합니다. 백업하는 몇 초 동안 분석 서버가 멈췄다가
            다시 시작됩니다.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          <p>백업 만들기(backups 폴더에 .tar.gz와 체크섬 파일이 생깁니다):</p>
          <pre className="overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs">
            powershell -ExecutionPolicy Bypass -File scripts/backup.ps1
          </pre>
          <p>
            복원하기(체크섬과 내용을 먼저 확인합니다. 데이터가 있는 저장 공간은{" "}
            <code className="font-mono">-Replace</code>를 줄 때만 바꾸며, 바꾸기 전에 현재 데이터를
            자동으로 백업합니다):
          </p>
          <pre className="overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs">
            powershell -ExecutionPolicy Bypass -File scripts/restore.ps1 -Archive backups\파일이름.tar.gz
          </pre>
          <p className="text-muted-foreground">
            저장 데이터를 초기화하기 전에 만든 백업은 Docker 볼륨의 backups/before-reset 폴더에 있습니다.
            초기화가 끝나면 이 백업을 PC로 꺼내 복원하는 명령이 나옵니다.
          </p>
          <p className="text-muted-foreground">
            <code className="font-mono">docker compose down -v</code>는 저장 공간을 지우므로 쓰지 마세요.
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>보관한 항목</h2>
          </CardTitle>
          <CardDescription>
            보관한 데이터셋과 파이프라인입니다. 보관할 때 아무것도 지우지 않았으므로 되돌리면 그대로 다시
            쓸 수 있습니다. 같은 이름의 항목이 이미 있으면 되돌릴 수 없습니다.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ArchiveList />
        </CardContent>
      </Card>
    </>
  );
}
