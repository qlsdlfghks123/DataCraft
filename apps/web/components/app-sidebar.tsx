import { Suspense } from "react";
import Link from "next/link";

import { ActiveNavList, NavList } from "@/components/nav-list";

export function AppSidebar() {
  return (
    <aside className="flex w-60 shrink-0 print:hidden flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
      <div className="px-5 pt-5 pb-4">
        <Link
          href="/"
          className="rounded-md text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          DataCraft Studio
        </Link>
        <p className="mt-1 text-xs text-muted-foreground">
          로컬 데이터 분석 작업 공간
        </p>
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
    </aside>
  );
}
