import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { PipelinesScreen } from "@/components/pipelines/pipelines-screen";

export const metadata: Metadata = { title: "파이프라인" };

export default function PipelinesPage() {
  return (
    <>
      <PageHeader
        title="파이프라인"
        description="노드를 연결해 데이터 변환 과정을 만들고, 저장한 뒤 다시 실행합니다."
      />
      <PipelinesScreen />
    </>
  );
}
