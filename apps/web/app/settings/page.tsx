import type { Metadata } from "next";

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

/** Product defaults from PRD.md section 5. Live values arrive with the API. */
const DEFAULT_LIMITS = [
  { label: "CSV · JSON · JSONL · XLSX 최대 파일 크기", value: "50 MiB" },
  { label: "Parquet 최대 파일 크기", value: "100 MiB" },
  { label: "미리보기 최대 행 수", value: "100행" },
  { label: "SQL 결과 행 수", value: "기본 200행, 최대 1,000행" },
  { label: "SQL 최대 실행 시간", value: "15초" },
  { label: "SQL 메모리 한도", value: "512 MiB" },
] as const;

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
            <h2>기본 사용 제한</h2>
          </CardTitle>
          <CardDescription>
            PC 자원을 보호하기 위한 기본값입니다. 환경 설정 파일에서 바꿀 수
            있습니다.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-8 gap-y-2 text-sm">
            {DEFAULT_LIMITS.map((limit) => (
              <div key={limit.label} className="contents">
                <dt className="text-muted-foreground">{limit.label}</dt>
                <dd className="font-medium tabular-nums">{limit.value}</dd>
              </div>
            ))}
          </dl>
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
