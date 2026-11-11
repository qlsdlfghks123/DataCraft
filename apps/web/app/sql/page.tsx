import type { Metadata } from "next";
import { SquareTerminal } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "SQL" };

export default function SqlPage() {
  return (
    <>
      <PageHeader
        title="SQL"
        description="등록된 데이터셋을 대상으로 읽기 전용 SELECT 쿼리를 실행합니다."
      />
      <EmptyState
        icon={SquareTerminal}
        title="SQL 실행은 아직 사용할 수 없습니다"
        description="쿼리 안전 검사가 준비되기 전까지 이 기능은 잠겨 있습니다. 데이터를 변경하거나 외부 파일을 읽는 쿼리는 앞으로도 허용하지 않습니다."
      />
    </>
  );
}
