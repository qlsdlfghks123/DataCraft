"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { useState } from "react";

import { MAIN_ACTION } from "@/lib/copy";
import { Logo } from "@/components/logo";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Nav words: one noun each, in the middle of a fixed, opaque bar. */
const NAV = [
  { href: "/#features", label: "기능" },
  { href: "/#privacy", label: "개인정보" },
  { href: "/#install", label: "설치" },
  { href: "/#faq", label: "자주 묻는 질문" },
  { href: "/changelog/", label: "변경 기록" },
];

export function SiteHeader({ downloadHref }: { downloadHref: string }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  return (
    <header className="nav fixed inset-x-0 top-0 z-40 h-(--nav) border-b border-border/70 bg-background/90 backdrop-blur-md">
      <div className="wrap relative flex h-full items-center gap-6">
        <a
          href="#main"
          className="skip-link sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-0 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
        >
          본문으로 건너뛰기
        </a>
        <Link href="/" className="flex items-center gap-2.5 rounded-md text-[17px] font-semibold tracking-tight">
          <Logo className="size-8" />
          <span>DataCraft Studio</span>
        </Link>
        <nav aria-label="사이트 메뉴" className="absolute left-1/2 hidden -translate-x-1/2 items-center gap-8 lg:flex">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={pathname !== "/" && item.href.startsWith(pathname) ? "page" : undefined}
              className="navlink text-[15px] font-medium whitespace-nowrap"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <a href={downloadHref} className={cn(buttonVariants({ variant: "ink", size: "site" }), "max-sm:hidden")}>
            {MAIN_ACTION}
          </a>
          <button
            type="button"
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? "메뉴 닫기" : "메뉴 열기"}
            onClick={() => setOpen((v) => !v)}
            className={cn(buttonVariants({ variant: "quiet", size: "icon" }), "size-11 rounded-full lg:hidden")}
          >
            {open ? <X aria-hidden="true" className="size-5" /> : <Menu aria-hidden="true" className="size-5" />}
          </button>
        </div>
      </div>
      {open && (
        <div
          id="site-menu"
          className="fixed inset-x-0 top-(--nav) bottom-0 bg-background lg:hidden"
          onClick={() => setOpen(false)}
        >
          <nav aria-label="사이트 메뉴" className="wrap flex flex-col pt-2">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="flex h-14 items-center border-b border-border text-lg font-medium"
              >
                {item.label}
              </Link>
            ))}
            <a href={downloadHref} className={cn(buttonVariants({ variant: "ink", size: "site" }), "mt-6 w-full sm:hidden")}>
              {MAIN_ACTION}
            </a>
          </nav>
        </div>
      )}
    </header>
  );
}
