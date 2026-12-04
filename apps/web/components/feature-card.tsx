import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** A card on one of the gradient tokens, for the screen's one or two feature spots. */
export function FeatureCard({
  gradient,
  className,
  children,
}: {
  gradient: "brand" | "glow" | "fresh";
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-3xl p-6",
        gradient === "brand" && "bg-(image:--gradient-brand) text-white",
        gradient === "glow" && "bg-(image:--gradient-glow) text-white",
        gradient === "fresh" && "bg-(image:--gradient-fresh) text-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}
