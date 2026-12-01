import { cn } from "@/lib/utils";

/**
 * A plain bar chart drawn with divs: each bar is full height and scaled, so
 * a change of data moves only `transform` (the motion layer's one rule).
 */
export function Bars({
  values,
  labels,
  max,
  highlight,
  className,
  barClassName,
  showLabels = true,
}: {
  values: number[];
  labels?: string[];
  max?: number;
  highlight?: (index: number) => boolean;
  className?: string;
  barClassName?: string;
  showLabels?: boolean;
}) {
  const top = max ?? Math.max(...values);
  return (
    <div className={cn("flex h-full flex-col", className)}>
      <div className="flex min-h-0 flex-1 items-end gap-[6%]">
        {values.map((value, index) => (
          <div key={index} className="relative h-full flex-1">
            <div
              className={cn(
                "absolute inset-0 origin-bottom rounded-t-[3px] bg-primary/80 transition-transform duration-500 ease-[cubic-bezier(.22,1,.36,1)]",
                highlight?.(index) && "bg-destructive/75",
                barClassName,
              )}
              style={{ transform: `scaleY(${Math.max(0.02, value / top)})` }}
            />
          </div>
        ))}
      </div>
      {showLabels && labels && (
        <div className="mt-1.5 flex gap-[6%] font-mono text-[10px] leading-none text-muted-foreground">
          {labels.map((label) => (
            <span key={label} className="flex-1 text-center">
              {label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
