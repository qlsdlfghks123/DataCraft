import { Button } from "@/components/ui/button";
import { formatNumber } from "@/lib/format";

type PagerProps = {
  offset: number;
  limit: number;
  total: number;
  /** Counter word, for example "행" or "개". */
  unit: string;
  disabled?: boolean;
  onChange: (offset: number) => void;
};

/** Previous / next paging with a text summary of the visible range. */
export function Pager({
  offset,
  limit,
  total,
  unit,
  disabled = false,
  onChange,
}: PagerProps) {
  const first = total === 0 ? 0 : offset + 1;
  const last = Math.min(offset + limit, total);
  return (
    <nav
      aria-label="페이지 이동"
      className="flex items-center justify-between gap-4 text-sm"
    >
      <p className="text-muted-foreground tabular-nums" aria-live="polite">
        {formatNumber(first)}–{formatNumber(last)} / 총 {formatNumber(total)}
        {unit}
      </p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || offset <= 0}
          onClick={() => onChange(Math.max(0, offset - limit))}
        >
          이전
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || offset + limit >= total}
          onClick={() => onChange(offset + limit)}
        >
          다음
        </Button>
      </div>
    </nav>
  );
}
