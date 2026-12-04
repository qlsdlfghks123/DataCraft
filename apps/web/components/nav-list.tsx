"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { NAV_ITEMS, isActivePath } from "@/lib/navigation";
import { cn } from "@/lib/utils";

export function NavList({ pathname }: { pathname: string | null }) {
  return (
    <ul className="flex flex-col gap-1">
      {NAV_ITEMS.map((item) => {
        const active = pathname !== null && isActivePath(pathname, item.href);
        const Icon = item.icon;
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "nav-link relative flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm outline-none transition-colors",
                "focus-visible:ring-3 focus-visible:ring-ring/50",
                active
                  ? // A white pill, bolder words and the brand icon: the current
                    // page is not told by a tint alone.
                    "bg-card font-semibold text-foreground shadow-xs"
                  : "font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              )}
            >
              <Icon
                aria-hidden="true"
                className={cn("size-[1.125rem] shrink-0", active && "text-primary")}
              />
              {/* In the folded rail this name becomes the item's tooltip. */}
              <span className="nav-label">{item.label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function ActiveNavList() {
  const pathname = usePathname();
  return <NavList pathname={pathname} />;
}
