import { cn } from "@/lib/utils";

/**
 * The DataCraft Studio mark (copied from apps/web/components/app-logo.tsx): a "D" cut into a stem and three data rows. The
 * same paths as app/icon.svg (the source of the favicon and app icons), drawn
 * here with the color tokens.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      aria-hidden="true"
      focusable="false"
      className={cn("shrink-0", className)}
    >
      <rect width="64" height="64" rx="14" className="fill-primary" />
      <g className="fill-primary-foreground">
        <rect x="15" y="14" width="7" height="36" />
        <path d="M26 14H31A18 18 0 0 1 46.59 23H26Z" />
        <path d="M26 27.5H48.43A18 18 0 0 1 48.43 36.5H26Z" />
        <path d="M26 41H46.59A18 18 0 0 1 31 50H26Z" />
      </g>
    </svg>
  );
}
