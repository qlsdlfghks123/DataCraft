import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

type EmptyStateProps = {
  icon: LucideIcon;
  title: string;
  description: string;
  children?: ReactNode;
};

/**
 * Shown when a screen has nothing to list yet: a quiet panel with the icon of
 * the thing that is missing, what it is, and how to make the first one.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  children,
}: EmptyStateProps) {
  return (
    <section className="flex flex-col items-center justify-center rounded-xl border border-border bg-muted/50 px-6 py-12 text-center">
      <Icon aria-hidden="true" className="size-6 text-muted-foreground" />
      <h2 className="mt-3 text-base font-medium">{title}</h2>
      <p className="mt-1 max-w-md text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
      {children ? <div className="mt-5 flex gap-2">{children}</div> : null}
    </section>
  );
}
