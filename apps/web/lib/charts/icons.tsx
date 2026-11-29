import { ChartColumn, ChartColumnBig, ChartLine, ChartScatter, type LucideIcon } from "lucide-react";

import type { ChartType } from "@/lib/types/api";

/** One icon per chart type, shown beside its name (never instead of it). */
export const CHART_TYPE_ICONS: Record<ChartType, LucideIcon> = {
  bar: ChartColumn,
  line: ChartLine,
  scatter: ChartScatter,
  histogram: ChartColumnBig,
};

export function ChartTypeIcon({ type, className }: { type: ChartType; className?: string }) {
  const Icon = CHART_TYPE_ICONS[type];
  return <Icon aria-hidden="true" className={className} />;
}
