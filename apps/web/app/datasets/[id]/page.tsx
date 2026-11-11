import { Suspense } from "react";
import type { Metadata } from "next";

import { DatasetDetailScreen } from "@/components/datasets/dataset-detail-screen";

export const metadata: Metadata = { title: "데이터셋 상세" };

export default function DatasetDetailPage() {
  return (
    // The route parameter is only known at request time, so the screen that
    // reads it renders behind a Suspense boundary.
    <Suspense
      fallback={
        <p role="status" className="py-16 text-center text-sm text-muted-foreground">
          데이터셋을 불러오는 중입니다…
        </p>
      }
    >
      <DatasetDetailScreen />
    </Suspense>
  );
}
