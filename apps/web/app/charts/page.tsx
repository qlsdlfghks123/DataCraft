import type { Metadata } from "next";

import { ChartsScreen } from "@/components/charts/charts-screen";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "차트" };

export default function ChartsPage() {
  return (
    <>
      <PageHeader
        title="차트"
        description="데이터셋의 열과 집계 방법을 골라 차트를 만들고 저장합니다. 저장한 차트는 대시보드에 배치할 수 있습니다."
      />
      <ChartsScreen />
    </>
  );
}
