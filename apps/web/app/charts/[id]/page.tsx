import { Suspense } from "react";
import type { Metadata } from "next";

import { SavedChartScreen } from "@/components/charts/chart-builder";

export const metadata: Metadata = { title: "차트 편집" };

export default function ChartPage() {
  return (
    // The route parameter is only known at request time, so the editor that
    // reads it renders behind a Suspense boundary.
    <Suspense
      fallback={
        <p role="status" className="py-16 text-center text-sm text-muted-foreground">
          차트를 불러오는 중입니다…
        </p>
      }
    >
      <SavedChartScreen />
    </Suspense>
  );
}
