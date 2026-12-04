import Link from "next/link";

import { Logo } from "@/components/logo";
import { DOCS_URL, LICENSE_URL, RELEASES_URL, REPO_URL } from "@/lib/release";
import type { ReleaseInfo } from "@/lib/release-format";

const LINKS = [
  { href: "/download/", label: "내려받기", internal: true },
  { href: "/changelog/", label: "변경 기록", internal: true },
  { href: "/privacy/", label: "개인정보", internal: true },
  { href: RELEASES_URL, label: "모든 버전" },
  { href: DOCS_URL, label: "사용 설명서" },
  { href: REPO_URL, label: "GitHub" },
];

/** One row of links beside the mark, then the legal line. */
export function SiteFooter({ latest }: { latest: ReleaseInfo | null }) {
  return (
    <footer className="border-t border-border py-14">
      <div className="wrap flex flex-col gap-10 text-[15px]">
        <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
          <Link href="/" className="flex items-center gap-2.5 self-start font-semibold tracking-tight md:self-auto">
            <Logo className="size-7" />
            DataCraft Studio
          </Link>
          <ul className="flex flex-wrap gap-x-7 gap-y-1">
            {LINKS.map((link) => (
              <li key={link.label}>
                {link.internal ? (
                  <Link href={link.href} className="navlink inline-flex min-h-11 items-center font-medium">
                    {link.label}
                  </Link>
                ) : (
                  <a href={link.href} className="navlink inline-flex min-h-11 items-center font-medium">
                    {link.label}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-col gap-2 border-t border-border pt-5 text-[13px] text-muted-foreground sm:flex-row sm:justify-between">
          <p>
            © 2026 DataCraft Studio · {latest ? `최신 버전 ${latest.version}` : "첫 공개 버전 준비 중"} ·{" "}
            <a href={LICENSE_URL} className="link text-muted-foreground">
              MIT 라이선스
            </a>
          </p>
          <p>이 사이트는 분석 스크립트도, 쿠키도, 다른 곳으로 가는 요청도 쓰지 않습니다.</p>
        </div>
      </div>
    </footer>
  );
}
