import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { SqlStudio } from "@/components/sql/sql-studio";

export const metadata: Metadata = { title: "SQL" };

export default function SqlPage() {
  return (
    <>
      <PageHeader
        title="SQL"
        description="등록된 데이터셋을 대상으로 읽기 전용 SELECT 쿼리를 실행합니다. 데이터셋 이름을 테이블 이름으로 씁니다."
      />
      <SqlStudio />
    </>
  );
}
