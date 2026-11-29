import {
  ArrowDownUp,
  ListPlus,
  Table2,
  TrendingUp,
  ShieldCheck,
  Calendar,
  Calculator,
  Columns3,
  Database,
  Eraser,
  Filter,
  Merge,
  PaintBucket,
  Pencil,
  Repeat,
  Save,
  Sigma,
  TextCursorInput,
  ListX,
  CopyX,
  type LucideIcon,
} from "lucide-react";

import type { GraphNodeType } from "@/lib/types/api";

/**
 * One icon per node type. Node kinds are told apart by icon and name, never
 * by color (DESIGN_BRIEF 8, P1).
 */
export const NODE_ICONS: Record<GraphNodeType, LucideIcon> = {
  source: Database,
  select: Columns3,
  rename: Pencil,
  cast: Repeat,
  clean_text: Eraser,
  parse_date: Calendar,
  compute: Calculator,
  filter: Filter,
  fill_null: PaintBucket,
  drop_null: ListX,
  drop_duplicates: CopyX,
  sort: ArrowDownUp,
  group_by: Sigma,
  pivot: Table2,
  window: TrendingUp,
  join: Merge,
  union: ListPlus,
  check: ShieldCheck,
  output: Save,
};

/** The icon of a node type; decorative, the type name is always next to it. */
export function NodeIcon({ type, className }: { type: GraphNodeType; className?: string }) {
  const Icon = NODE_ICONS[type] ?? TextCursorInput;
  return <Icon aria-hidden="true" data-icon="inline-start" className={className} />;
}
