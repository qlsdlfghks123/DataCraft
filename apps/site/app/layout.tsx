import type { Metadata, Viewport } from "next";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { getLatestRelease } from "@/lib/release";

import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "DataCraft Studio · 내 PC 안에서 끝나는 데이터 분석",
    template: "%s · DataCraft Studio",
  },
  description:
    "CSV·Excel 파일을 불러와 검증하고, 파이프라인으로 정리하고, SQL과 차트로 확인하는 Windows용 로컬 데이터 분석 앱. 인터넷과 계정 없이 동작합니다.",
};

export const viewport: Viewport = {
  themeColor: "#00666b",
};

/*
 * GitHub Pages cannot send headers, so the policy rides in a meta tag. It
 * keeps the page from loading anything from another origin (no analytics,
 * fonts or CDNs), the same promise the app makes. Links to GitHub are plain
 * navigations and are not affected.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const latest = await getLatestRelease();
  return (
    <html lang="ko">
      <head>
        <meta httpEquiv="Content-Security-Policy" content={CSP} />
        <meta name="referrer" content="no-referrer" />
      </head>
      <body className="min-h-screen">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
        >
          본문으로 건너뛰기
        </a>
        <SiteHeader />
        <main id="main">{children}</main>
        <SiteFooter latest={latest} />
      </body>
    </html>
  );
}
