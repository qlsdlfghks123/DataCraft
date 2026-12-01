import type { Metadata, Viewport } from "next";

import { downloadHref } from "@/components/download-cta";
import { SiteHeader } from "@/components/site-header";
import { getLatestRelease } from "@/lib/release";

import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "DataCraft Studio: 인터넷 없이 쓰는 Windows용 데이터 분석 앱",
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
 * CDNs or font services; the fonts are files of this site), the same promise
 * the app makes. Links to GitHub are plain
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
        <SiteHeader downloadHref={downloadHref(latest)} />
        {children}
      </body>
    </html>
  );
}
