import type { Metadata } from "next";

import { ChartBuilder } from "@/components/charts/chart-builder";

export const metadata: Metadata = { title: "새 차트" };

export default function NewChartPage() {
  return <ChartBuilder chart={null} />;
}
