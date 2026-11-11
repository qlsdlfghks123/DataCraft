import { Badge } from "@/components/ui/badge";
import { COLUMN_TYPE_LABELS } from "@/lib/format";
import type { ColumnType } from "@/lib/types/api";

export function TypeBadge({ type }: { type: ColumnType }) {
  return (
    <Badge variant="outline" className="font-normal">
      {COLUMN_TYPE_LABELS[type]}
    </Badge>
  );
}
