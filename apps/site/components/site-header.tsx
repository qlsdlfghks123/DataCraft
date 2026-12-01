import Link from "next/link";
import { Download } from "lucide-react";

import { Logo } from "@/components/logo";
import { buttonVariants } from "@/components/ui/button";
import { REPO_URL } from "@/lib/release";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/#features", label: "기능" },
  { href: "/#privacy", label: "개인정보" },
  { href: "/download/", label: "설치 안내" },
  { href: "/changelog/", label: "변경 기록" },
];

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5 rounded-md font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <Logo className="size-7" />
          <span>DataCraft Studio</span>
        </Link>
        <nav aria-label="사이트 메뉴" className="ml-auto hidden items-center gap-1 md:flex">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              {item.label}
            </Link>
          ))}
          <a
            href={REPO_URL}
            className="rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            GitHub
          </a>
        </nav>
        <Link
          href="/download/"
          className={cn(buttonVariants({ size: "lg" }), "ml-auto px-3.5 md:ml-0")}
        >
          <Download aria-hidden="true" />
          다운로드
        </Link>
      </div>
    </header>
  );
}
