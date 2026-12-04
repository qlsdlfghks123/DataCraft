import type { Metadata } from "next";

import { AppUpdateCard } from "@/components/app-update";
import { ArchiveList } from "@/components/archive-list";
import { AssistantStatus } from "@/components/assistant/assistant-status";
import { DisplayZoomCard } from "@/components/display-zoom";
import { LimitsList } from "@/components/limits-list";
import { PageHeader } from "@/components/page-header";
import { ServerStatus } from "@/components/server-status";
import { StorageLocationNote, BackupCard } from "@/components/storage-guide";
import { StoragePanel } from "@/components/storage-panel";
import { ThemeCard } from "@/components/theme-card";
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
        description="화면 테마와 사용 제한, 저장 위치, 백업 방법을 확인합니다."
      />
      {/* Status and display on the left, the limits beside them (ADR-040). */}
      <div className="grid grid-cols-1 items-start gap-5 @4xl:grid-cols-2">
        <div className="flex flex-col gap-5">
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
          <ThemeCard />
          <DisplayZoomCard />
          <AppUpdateCard />
        </div>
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
      </div>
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
          <StorageLocationNote />
          <StoragePanel />
        </CardContent>
      </Card>
      <BackupCard />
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
