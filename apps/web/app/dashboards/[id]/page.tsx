import { Suspense } from "react";
import type { Metadata } from "next";

import { DashboardScreen } from "@/components/dashboards/dashboard-editor";

export const metadata: Metadata = { title: "대시보드" };

export default function DashboardPage() {
  return (
    // The route parameter is only known at request time, so the screen that
    // reads it renders behind a Suspense boundary.
    <Suspense
      fallback={
        <p role="status" className="py-16 text-center text-sm text-muted-foreground">
          대시보드를 불러오는 중입니다…
        </p>
      }
    >
      <DashboardScreen />
    </Suspense>
  );
}
