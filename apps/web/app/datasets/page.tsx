import type { Metadata } from "next";

import { DatasetsScreen } from "@/components/datasets/datasets-screen";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "데이터셋" };

export default function DatasetsPage() {
  return (
    <>
      <PageHeader
        title="데이터셋"
        description="CSV, XLSX, JSON, JSONL, Parquet 파일을 불러와 스키마와 미리보기를 확인합니다."
      />
      <DatasetsScreen />
    </>
  );
}
