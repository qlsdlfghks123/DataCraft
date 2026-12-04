import type { Metadata, Viewport } from "next";

import { AppSidebar } from "@/components/app-sidebar";
import { TitleBar } from "@/components/title-bar";
import { COLOR_TOKENS } from "@/lib/design/tokens";
import { SIDEBAR_BOOT_SCRIPT } from "@/lib/sidebar";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";

import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "DataCraft Studio",
    template: "%s | DataCraft Studio",
  },
  description:
    "파일 불러오기부터 변환, SQL 분석, 시각화까지 한 곳에서 처리하는 로컬 데이터 분석 도구",
};

// Edge paints the window buttons over the title bar in this color (ADR-034).
export const viewport: Viewport = {
  themeColor: COLOR_TOKENS.sidebar.hex,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // The boot scripts may set data-sidebar and the dark class before React hydrates.
    <html lang="ko" className="h-full antialiased" suppressHydrationWarning>
      <head>
        {/* Applies the saved "side menu hidden" choice before the first paint. */}
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_BOOT_SCRIPT }} />
        {/* Applies the saved light or dark theme (ADR-041) before the first paint. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="flex h-full min-w-[1024px] flex-col print:block print:h-auto print:min-w-0">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
        >
          본문으로 건너뛰기
        </a>
        <TitleBar />
        <div className="flex min-h-0 flex-1 print:block">
          <AppSidebar />
          <main
            id="main-content"
            tabIndex={-1}
            // A size container: a screen that needs more than the page column
            // (the pipeline editor) sizes itself from this element's width.
            // `relative` makes this scroll container the containing block of
            // absolutely positioned content (sr-only captions, popovers). Without
            // it such an element is placed against <body>, sticks out below the
            // window at its in-flow position and gives the whole page a second
            // scrollbar next to this one (the settings page's table caption did).
            className="@container relative flex-1 overflow-y-auto outline-none print:overflow-visible"
          >
            <div className="mx-auto flex max-w-6xl flex-col gap-5 px-8 pt-3 pb-10 print:max-w-none print:gap-4 print:p-0">
              {children}
            </div>
          </main>
        </div>
      </body>
    </html>
  );
}
