import type { Metadata } from "next";
import { Workflow } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "파이프라인" };

export default function PipelinesPage() {
  return (
    <>
      <PageHeader
        title="파이프라인"
        description="노드를 연결해 데이터 변환 과정을 만들고, 저장한 뒤 다시 실행합니다."
      />
      <EmptyState
        icon={Workflow}
        title="파이프라인이 없습니다"
        description="파이프라인 편집 기능이 준비되면 이 화면에서 변환 과정을 만들고 실행 상태를 볼 수 있습니다."
      />
    </>
  );
}
