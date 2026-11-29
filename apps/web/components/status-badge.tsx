import type { ReactNode } from "react";
import { CircleCheck, CircleX, Info, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";

export type StatusTone = "success" | "warning" | "destructive" | "muted" | "running";

const TONES: Record<StatusTone, { variant: "success" | "warning" | "destructive" | "muted"; icon: LucideIcon }> = {
  success: { variant: "success", icon: CircleCheck },
  warning: { variant: "warning", icon: TriangleAlert },
  destructive: { variant: "destructive", icon: CircleX },
  muted: { variant: "muted", icon: Info },
  running: { variant: "muted", icon: LoaderCircle },
};

/**
 * A status as icon plus words on its soft tone, so it never depends on color
 * alone (DESIGN_BRIEF 5, ADR-025). The icon is decorative; the text carries
 * the meaning.
 */
export function StatusBadge({
  tone,
  icon,
  children,
}: {
  tone: StatusTone;
  /** Replaces the tone's default icon. */
  icon?: LucideIcon;
  children: ReactNode;
}) {
  const { variant, icon: DefaultIcon } = TONES[tone];
  const Icon = icon ?? DefaultIcon;
  return (
    <Badge variant={variant} className="rounded-md">
      <Icon aria-hidden="true" data-icon="inline-start" className={tone === "running" ? "animate-spin motion-reduce:animate-none" : undefined} />
      {children}
    </Badge>
  );
}
