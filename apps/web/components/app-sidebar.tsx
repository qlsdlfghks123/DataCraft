import { Suspense } from "react";
import Link from "next/link";

import { AppLogo } from "@/components/app-logo";
import { ActiveNavList, NavList } from "@/components/nav-list";

export function AppSidebar() {
  return (
    // The title bar's toggle hides it (html[data-sidebar=collapsed], globals.css).
    <aside
      id="app-sidebar"
      data-app-sidebar
      className="app-sidebar flex w-60 shrink-0 print:hidden flex-col overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground"
    >
      <div className="flex w-60 flex-1 flex-col">
        <div className="px-5 pt-4 pb-4">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-md text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <AppLogo className="size-6" />
            DataCraft Studio
          </Link>
          <p className="mt-1.5 text-xs text-muted-foreground">로컬 데이터 분석 작업 공간</p>
        </div>
        <nav aria-label="주요 메뉴" className="flex-1 px-3">
          {/* usePathname suspends on routes with unknown dynamic params, so the
            static list is rendered as the prerender fallback. */}
          <Suspense fallback={<NavList pathname={null} />}>
            <ActiveNavList />
          </Suspense>
        </nav>
        <p className="border-t border-sidebar-border px-5 py-4 text-xs leading-relaxed text-muted-foreground">
          모든 데이터는 이 PC에만 저장됩니다.
        </p>
      </div>
    </aside>
  );
}
