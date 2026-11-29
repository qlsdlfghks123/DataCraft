"use client";

import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { ArrowLeft, ArrowRight, Copy, Download, Minus, PanelLeft, Square, X } from "lucide-react";

import { AppLogo } from "@/components/app-logo";
import { Button } from "@/components/ui/button";
import { desktopBridge, isDesktopWindow, subscribeDesktop, type DesktopBridge } from "@/lib/desktop";
import { NAV_ITEMS, isActivePath } from "@/lib/navigation";
import { isSidebarCollapsed, setSidebarCollapsed, subscribeSidebar } from "@/lib/sidebar";

/**
 * The app's own title bar (ADR-034). In the installed app window with the
 * operating system's title bar hidden (window controls overlay) it takes that
 * bar's place: it fills the area Edge reports through the titlebar-area-*
 * environment variables, the empty parts drag the window, and Edge draws the
 * minimize, maximize and close buttons to its right. In the desktop window
 * (Electron, ADR-035) the window has no frame at all and the bar draws those
 * three buttons itself. Everywhere else (a browser tab, the window before
 * installing) it is the app's top toolbar.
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
        <InstallControl />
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

/** Chromium's install prompt event (not in the DOM typings). */
type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<unknown> };

const HINT_DISMISSED_KEY = "datacraft.titlebar-hint";

/**
 * Before installing: an "install" button (the installed window is the one
 * that can hide the operating system's title bar). Installed but with that
 * bar still showing: a one-line pointer to Edge's "hide title bar" button,
 * which a page cannot press itself.
 */
export function InstallControl() {
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktopWindow, () => false);
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [hint, setHint] = useState(false);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPromptEvent);
      setHint(false);
    };
    const onInstalled = () => setPrompt(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);

    const overlay = (
      navigator as Navigator & { windowControlsOverlay?: EventTarget & { visible: boolean } }
    ).windowControlsOverlay;
    const standalone = window.matchMedia?.("(display-mode: standalone)");
    const update = () => {
      let dismissed = false;
      try {
        dismissed = localStorage.getItem(HINT_DISMISSED_KEY) === "1";
      } catch {
        // Without storage the hint simply shows again next time.
      }
      setHint(Boolean(overlay) && Boolean(standalone?.matches) && !overlay?.visible && !dismissed);
    };
    // The install prompt, when there is one, arrives shortly after loading.
    const timer = window.setTimeout(update, 1500);
    overlay?.addEventListener("geometrychange", update);
    return () => {
      window.clearTimeout(timer);
      overlay?.removeEventListener("geometrychange", update);
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  // The desktop window is the installed app already.
  if (desktop) {
    return null;
  }
  if (prompt) {
    return (
      <Button
        variant="ghost"
        size="xs"
        className="mr-1 text-muted-foreground hover:text-foreground"
        title="설치하면 운영체제 제목 표시줄 대신 이 제목 표시줄만 남길 수 있습니다."
        onClick={async () => {
          await prompt.prompt();
          await prompt.userChoice;
          setPrompt(null);
        }}
      >
        <Download data-icon="inline-start" />
        앱으로 설치
      </Button>
    );
  }
  if (hint) {
    return (
      <p className="mr-1 flex items-center gap-1 text-xs text-muted-foreground">
        위쪽 제목 표시줄의 ˄ 버튼(제목 표시줄 숨기기)을 누르면 이 줄과 합쳐집니다.
        <Button
          variant="ghost"
          size="icon-xs"
          className={iconButton}
          aria-label="안내 닫기"
          onClick={() => {
            try {
              localStorage.setItem(HINT_DISMISSED_KEY, "1");
            } catch {
              // Not remembered; it hides for now.
            }
            setHint(false);
          }}
        >
          <X />
        </Button>
      </p>
    );
  }
  return null;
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
