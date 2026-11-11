import type { Metadata } from "next";

import { LimitsList } from "@/components/limits-list";
import { PageHeader } from "@/components/page-header";
import { ServerStatus } from "@/components/server-status";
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
            이 PC에서 실행 중인 분석 서버와 저장 공간의 상태입니다.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ServerStatus />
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
      </Card>
    </>
  );
}
