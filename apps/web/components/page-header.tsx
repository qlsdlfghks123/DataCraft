import type { ReactNode } from "react";
import Link from "next/link";

export type Crumb = { label: string; href: string };

type PageHeaderProps = {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** Parent pages, shown above the title as "상위 / 현재". */
  breadcrumb?: Crumb[];
  /** A short status next to the title, such as "저장됨" or "버전 3". */
  badge?: ReactNode;
};

/**
 * The title row every screen starts with: optional breadcrumb, the page
 * title with a status badge, one line of description and the screen's
 * actions on the right (primary action last).
 */
export function PageHeader({ title, description, actions, breadcrumb, badge }: PageHeaderProps) {
  return (
    <header className="flex items-start justify-between gap-6 border-b border-border pb-5">
      <div className="min-w-0">
        {breadcrumb && breadcrumb.length > 0 ? (
          <nav aria-label="현재 위치" className="mb-1">
            <ol className="flex items-center gap-1 text-xs text-muted-foreground">
              {breadcrumb.map((crumb) => (
                <li key={crumb.href} className="flex items-center gap-1">
                  <Link
                    href={crumb.href}
                    className="rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {crumb.label}
                  </Link>
                  <span aria-hidden="true">/</span>
                </li>
              ))}
              <li aria-current="page" className="truncate text-foreground">
                {title}
              </li>
            </ol>
          </nav>
        ) : null}
        <div className="flex items-center gap-3">
          <h1 className="truncate text-2xl font-semibold">{title}</h1>
          {badge}
        </div>
        {description ? (
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-end gap-2 print:hidden">{actions}</div>
      ) : null}
    </header>
  );
}
