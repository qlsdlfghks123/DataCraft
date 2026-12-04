import { Suspense } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import { AppLogo } from "@/components/app-logo";
import { ActiveNavList, NavList } from "@/components/nav-list";
import { buttonVariants } from "@/components/ui/button";

/**
 * The side menu (ADR-040). It sits on the canvas; the current page is a white
 * pill. The title bar's toggle folds it into an icon rail
 * (html[data-sidebar=collapsed], globals.css) where each name shows as a
 * tooltip on hover or keyboard focus.
 */
export function AppSidebar() {
  return (
    <aside
      id="app-sidebar"
      data-app-sidebar
      className="app-sidebar relative z-20 flex w-60 shrink-0 flex-col bg-sidebar text-sidebar-foreground print:hidden"
    >
      <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">
        <Link
          href="/"
          className="sidebar-brand flex items-center gap-2.5 rounded-xl px-2 pt-1 pb-5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <AppLogo className="size-8" />
          <span className="sidebar-label truncate text-lg font-semibold tracking-tight">
            DataCraft <span className="font-normal text-muted-foreground">Studio</span>
          </span>
        </Link>
        <nav aria-label="주요 메뉴" className="flex-1">
          {/* usePathname suspends on routes with unknown dynamic params, so the
            static list is rendered as the prerender fallback. */}
          <Suspense fallback={<NavList pathname={null} />}>
            <ActiveNavList />
          </Suspense>
        </nav>
        <div className="sidebar-storage rounded-2xl bg-card p-4 text-xs shadow-xs">
          <span className="inline-flex rounded-full bg-highlight px-2.5 py-0.5 font-medium text-highlight-foreground">
            이 PC에만 저장
          </span>
          <p className="mt-2.5 leading-relaxed text-muted-foreground">
            모든 데이터는 이 PC에만 저장됩니다.
          </p>
          <Link
            href="/settings"
            className={buttonVariants({ variant: "secondary", size: "sm", className: "mt-3 w-full" })}
          >
            저장 공간 관리
            <ArrowUpRight aria-hidden="true" data-icon="inline-end" />
          </Link>
        </div>
      </div>
    </aside>
  );
}
