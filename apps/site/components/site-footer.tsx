import Link from "next/link";

import { Logo } from "@/components/logo";
import { LICENSE_URL, RELEASES_URL, REPO_URL } from "@/lib/release";
import type { ReleaseInfo } from "@/lib/release-format";

export function SiteFooter({ latest }: { latest: ReleaseInfo | null }) {
  return (
    <footer className="mt-24 border-t border-border bg-accent/50">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 text-sm text-muted-foreground sm:px-6 md:flex-row md:items-start md:justify-between">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 font-semibold text-foreground">
            <Logo className="size-5" />
            DataCraft Studio
          </div>
          <p>Windows PC 한 대에서 외부 서비스 없이 동작하는 로컬 데이터 분석 앱</p>
          <p>{latest ? `최신 버전 ${latest.version}` : "첫 공개 버전 준비 중"} · MIT 라이선스</p>
        </div>
        <nav aria-label="바닥글 메뉴" className="flex flex-wrap gap-x-5 gap-y-2">
          <Link className="hover:text-foreground" href="/download/">다운로드·SHA-256</Link>
          <Link className="hover:text-foreground" href="/changelog/">변경 기록</Link>
          <Link className="hover:text-foreground" href="/privacy/">개인정보</Link>
          <a className="hover:text-foreground" href={RELEASES_URL}>모든 버전</a>
          <a className="hover:text-foreground" href={REPO_URL}>GitHub</a>
          <a className="hover:text-foreground" href={LICENSE_URL}>라이선스</a>
        </nav>
      </div>
    </footer>
  );
}
