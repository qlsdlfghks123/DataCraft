import type { Metadata } from "next";
import { Database } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "데이터셋" };

export default function DatasetsPage() {
  return (
    <>
      <PageHeader
        title="데이터셋"
        description="CSV, XLSX, JSON, JSONL, Parquet 파일을 불러와 스키마와 미리보기를 확인합니다."
      />
      <EmptyState
        icon={Database}
        title="데이터셋이 없습니다"
        description="파일 불러오기 기능이 준비되면 이 화면에서 데이터셋을 추가하고 목록을 볼 수 있습니다."
      />
    </>
  );
}
