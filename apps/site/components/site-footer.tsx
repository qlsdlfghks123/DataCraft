import Link from "next/link";

import { Logo } from "@/components/logo";
import { DOCS_URL, LICENSE_URL, RELEASES_URL, REPO_URL } from "@/lib/release";
import type { ReleaseInfo } from "@/lib/release-format";

const COLUMNS = [
  {
    title: "앱",
    links: [
      { href: "/download/", label: "다운로드와 SHA-256", internal: true },
      { href: "/changelog/", label: "변경 기록", internal: true },
      { href: RELEASES_URL, label: "모든 버전" },
    ],
  },
  {
    title: "소스",
    links: [
      { href: REPO_URL, label: "GitHub 저장소" },
      { href: DOCS_URL, label: "문서" },
      { href: LICENSE_URL, label: "MIT 라이선스" },
    ],
  },
  {
    title: "정책",
    links: [{ href: "/privacy/", label: "개인정보", internal: true }],
  },
];

/** Link columns and the legal row; on the home page it sits under the close. */
export function SiteFooter({ latest }: { latest: ReleaseInfo | null }) {
  return (
    <div className="flex flex-col gap-10 text-[15px]">
      <div className="grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-12">
        <div className="flex flex-col gap-3 lg:col-span-6">
          <Link href="/" className="flex items-center gap-2.5 self-start text-[17px] font-medium tracking-tight">
            <Logo className="size-6" />
            DataCraft Studio
          </Link>
          <p className="max-w-md text-muted-foreground">
            Windows PC 한 대에서 외부 서비스 없이 동작하는 데이터 분석 앱
          </p>
        </div>
        {COLUMNS.map((column) => (
          <div key={column.title} className="flex flex-col gap-3 lg:col-span-2">
            <h3 className="text-[13px] font-medium text-muted-foreground">{column.title}</h3>
            <ul className="flex flex-col gap-1">
              {column.links.map((link) => (
                <li key={link.label}>
                  {link.internal ? (
                    <Link href={link.href} className="navlink inline-flex min-h-11 items-center text-foreground">
                      {link.label}
                    </Link>
                  ) : (
                    <a href={link.href} className="navlink inline-flex min-h-11 items-center text-foreground">
                      {link.label}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="border-t border-border pt-5 text-[13px] text-muted-foreground">
        © 2026 DataCraft Studio · {latest ? `최신 버전 ${latest.version}` : "첫 공개 버전 준비 중"} · 분석 스크립트,
        쿠키, 외부 요청이 없는 정적 사이트
      </p>
    </div>
  );
}
