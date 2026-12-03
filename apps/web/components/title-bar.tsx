"use client";

import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { ArrowLeft, ArrowRight, Copy, Minus, PanelLeft, Square, X } from "lucide-react";

import { AppLogo } from "@/components/app-logo";
import { UpdateBadge } from "@/components/app-update";
import { Button } from "@/components/ui/button";
import { desktopBridge, isDesktopWindow, subscribeDesktop, type DesktopBridge } from "@/lib/desktop";
import { NAV_ITEMS, isActivePath } from "@/lib/navigation";
import { isSidebarCollapsed, setSidebarCollapsed, subscribeSidebar } from "@/lib/sidebar";

/**
 * The app's own title bar (T49). The desktop window (Electron, ADR-035) has no
 * frame: there the bar is the window's title bar, its empty parts drag the
 * window, and it draws the minimize, maximize and close buttons itself. In a
 * browser tab it is the app's top toolbar.
 */
export function TitleBar() {
  return (
    <header
      data-title-bar
      className="title-bar shrink-0 border-b border-sidebar-border bg-sidebar text-sidebar-foreground print:hidden"
    >
      <div className="title-bar-area flex items-center gap-0.5 px-1.5">
        <SidebarToggle />
        <HistoryButtons />
        <div className="ml-2 flex min-w-0 items-center gap-2 text-xs">
          {/* The name stands here only while the side menu, which shows it, is hidden. */}
          <span className="title-bar-brand hidden items-center gap-2 font-semibold">
            <AppLogo className="size-4" />
            DataCraft Studio
            <span aria-hidden="true" className="text-muted-foreground">
              /
            </span>
          </span>
          <Suspense fallback={null}>
            <CurrentSection />
          </Suspense>
        </div>
        <div className="flex-1" />
        <UpdateBadge />
        <WindowControls />
      </div>
    </header>
  );
}

// aria-expanded would otherwise keep the open-menu toggle tinted (ghost variant).
const iconButton =
  "text-muted-foreground hover:text-foreground disabled:opacity-40 aria-expanded:not-hover:bg-transparent";

export function SidebarToggle() {
  const collapsed = useSyncExternalStore(subscribeSidebar, isSidebarCollapsed, () => false);
  const label = collapsed ? "사이드바 보이기" : "사이드바 숨기기";
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={iconButton}
      aria-label={label}
      title={label}
      aria-controls="app-sidebar"
      aria-expanded={!collapsed}
      onClick={() => setSidebarCollapsed(!collapsed)}
    >
      <PanelLeft />
    </Button>
  );
}

/** The parts of the Navigation API used here (Chromium; absent elsewhere). */
type HistoryNavigation = EventTarget & { canGoBack: boolean; canGoForward: boolean };

function historyNavigation(): HistoryNavigation | null {
  const candidate = (window as unknown as { navigation?: HistoryNavigation }).navigation;
  return candidate && typeof candidate.canGoBack === "boolean" ? candidate : null;
}

function subscribeHistory(onChange: () => void): () => void {
  const navigation = historyNavigation();
  // Next.js updates the history inside a React insertion effect, where React
  // must not be told about changes yet; report them right after instead.
  let timer: number | undefined;
  const later = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(onChange, 0);
  };
  navigation?.addEventListener("currententrychange", later);
  window.addEventListener("popstate", later);
  return () => {
    window.clearTimeout(timer);
    navigation?.removeEventListener("currententrychange", later);
    window.removeEventListener("popstate", later);
  };
}

/** "back forward" as two flags; without the Navigation API both stay usable. */
function historySnapshot(): string {
  const navigation = historyNavigation();
  if (!navigation) {
    return "11";
  }
  return `${navigation.canGoBack ? 1 : 0}${navigation.canGoForward ? 1 : 0}`;
}

export function HistoryButtons() {
  const state = useSyncExternalStore(subscribeHistory, historySnapshot, () => "00");
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className={iconButton}
        aria-label="뒤로"
        title="뒤로 (Alt+←)"
        disabled={state[0] !== "1"}
        onClick={() => window.history.back()}
      >
        <ArrowLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className={iconButton}
        aria-label="앞으로"
        title="앞으로 (Alt+→)"
        disabled={state[1] !== "1"}
        onClick={() => window.history.forward()}
      >
        <ArrowRight />
      </Button>
    </>
  );
}

function CurrentSection() {
  const pathname = usePathname();
  const item = NAV_ITEMS.find((entry) => isActivePath(pathname, entry.href));
  if (!item) {
    return null;
  }
  return <span className="truncate text-muted-foreground">{item.label}</span>;
}

// Windows' own caption buttons are 46px wide and as tall as the bar.
const windowButton =
  "flex h-full w-[46px] items-center justify-center text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&_svg]:size-4";

/**
 * Minimize, maximize/restore and close for the desktop window (ADR-035),
 * which has no frame of its own. Nothing is drawn anywhere else.
 */
export function WindowControls() {
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktopWindow, () => false);
  if (!desktop) {
    return null;
  }
  const bridge = desktopBridge();
  return bridge ? <DesktopWindowButtons bridge={bridge} /> : null;
}

function DesktopWindowButtons({ bridge }: { bridge: DesktopBridge }) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    bridge
      .isMaximized()
      .then((value) => {
        if (active) setMaximized(value);
      })
      .catch(() => {});
    const stop = bridge.onMaximizedChange((value) => setMaximized(value));
    return () => {
      active = false;
      stop();
    };
  }, [bridge]);

  const maximizeLabel = maximized ? "이전 크기로" : "최대화";
  return (
    <div data-window-controls className="-mr-1.5 ml-1 flex h-full self-stretch">
      <button type="button" className={windowButton} aria-label="최소화" title="최소화" onClick={() => bridge.minimize()}>
        <Minus strokeWidth={1.25} />
      </button>
      <button
        type="button"
        className={windowButton}
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={() => bridge.toggleMaximize()}
      >
        {maximized ? (
          <Copy strokeWidth={1.25} className="-scale-x-100" />
        ) : (
          <Square strokeWidth={1.25} className="size-3.5!" />
        )}
      </button>
      <button
        type="button"
        className={`${windowButton} hover:bg-destructive hover:text-background focus-visible:bg-destructive focus-visible:text-background`}
        aria-label="닫기"
        title="닫기"
        onClick={() => bridge.close()}
      >
        <X strokeWidth={1.25} />
      </button>
    </div>
  );
}
