import type { Metadata } from "next";

import { DashboardsScreen } from "@/components/dashboards/dashboards-screen";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "대시보드" };

export default function DashboardsPage() {
  return (
    <>
      <PageHeader
        title="대시보드"
        description="저장한 차트를 배치해 분석 결과를 한 화면에 정리합니다."
      />
      <DashboardsScreen />
    </>
  );
}
