import type { Metadata } from "next";
import { LayoutDashboard } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "대시보드" };

export default function DashboardsPage() {
  return (
    <>
      <PageHeader
        title="대시보드"
        description="저장한 차트를 배치해 분석 결과를 한 화면에 정리합니다."
      />
      <EmptyState
        icon={LayoutDashboard}
        title="대시보드가 없습니다"
        description="차트와 대시보드 기능이 준비되면 이 화면에서 대시보드를 만들고 다시 열 수 있습니다."
      />
    </>
  );
}
