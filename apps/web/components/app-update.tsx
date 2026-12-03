"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { subscribeDesktop, updateBridge, type AppUpdateState, type UpdateBridge } from "@/lib/desktop";

/** The settings card's anchor, where the title bar's badge leads. */
export const APP_UPDATE_ANCHOR = "app-update";

function hasUpdate(): boolean {
  return updateBridge() !== null;
}

/** The desktop window's update state, kept current; null until it is known. */
function useUpdateState(bridge: UpdateBridge): AppUpdateState | null {
  const [state, setState] = useState<AppUpdateState | null>(null);
  useEffect(() => {
    let active = true;
    bridge
      .getState()
      .then((value) => {
        if (active && value) setState(value);
      })
      .catch(() => {});
    const stop = bridge.onState((value) => setState(value));
    return () => {
      active = false;
      stop();
    };
  }, [bridge]);
  return state;
}

// --- title bar ---------------------------------------------------------------------

/**
 * A quiet mark in the title bar once a new version is known (T55): it leads
 * to the settings card, where the person decides. Nothing shows otherwise.
 */
export function UpdateBadge() {
  const available = useSyncExternalStore(subscribeDesktop, hasUpdate, () => false);
  if (!available) {
    return null;
  }
  return <Badge bridge={updateBridge()!} />;
}

function Badge({ bridge }: { bridge: UpdateBridge }) {
  const state = useUpdateState(bridge);
  if (!state || !["available", "downloading", "ready"].includes(state.phase)) {
    return null;
  }
  const label =
    state.phase === "ready"
      ? "업데이트 준비됨"
      : state.phase === "downloading"
        ? `내려받는 중 ${state.percent ?? 0}%`
        : `새 버전 ${state.latest ?? ""}`.trim();
  return (
    <Link
      href={`/settings#${APP_UPDATE_ANCHOR}`}
      data-update-badge
      title="설정에서 업데이트하기"
      className="mr-1 inline-flex h-6 items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 text-xs font-medium text-primary outline-none transition-colors hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
      {label}
    </Link>
  );
}

// --- settings ----------------------------------------------------------------------

/**
 * The app's version and new versions (T55, ADR-039). Shown in the desktop
 * window only; a browser tab of the Docker stack is updated with git pull.
 */
export function AppUpdateCard() {
  const available = useSyncExternalStore(subscribeDesktop, hasUpdate, () => false);
  if (!available) {
    return null;
  }
  return <UpdateCard bridge={updateBridge()!} />;
}

function checkedTime(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

const ERROR_TEXT: Record<NonNullable<AppUpdateState["error"]>, string> = {
  offline: "인터넷에 연결할 수 없어 확인하지 못했습니다.",
  noRelease: "아직 공개된 릴리스가 없습니다.",
  failed: "확인하지 못했습니다. 잠시 뒤 다시 시도하세요.",
};

function statusText(state: AppUpdateState): string {
  const checked = checkedTime(state.checkedAt);
  switch (state.phase) {
    case "idle":
      return state.auto ? "곧 확인합니다." : "아직 확인하지 않았습니다.";
    case "checking":
      return "확인하는 중입니다.";
    case "latest":
      return `최신 버전입니다.${checked ? ` (${checked} 확인)` : ""}`;
    case "available":
      return state.error
        ? `새 버전 ${state.latest}을 내려받지 못했습니다. ${state.error === "offline" ? "인터넷 연결을 확인한 뒤 " : ""}다시 시도하세요.`
        : `새 버전 ${state.latest}이 있습니다.`;
    case "downloading":
      return `${state.latest}을 내려받는 중입니다. 앱은 그대로 쓸 수 있습니다.`;
    case "ready":
      return `${state.latest}을 설치할 준비가 됐습니다. 누르면 앱이 닫히고, 설치가 끝나면 새 버전으로 다시 열립니다. 저장한 데이터와 설정은 그대로입니다.`;
    case "error":
      return ERROR_TEXT[state.error ?? "failed"];
  }
}

function UpdateCard({ bridge }: { bridge: UpdateBridge }) {
  const state = useUpdateState(bridge);

  return (
    <Card id={APP_UPDATE_ANCHOR} className="scroll-mt-4">
      <CardHeader>
        <CardTitle>
          <h2>앱 버전과 업데이트</h2>
        </CardTitle>
        <CardDescription>
          새 버전은 GitHub에 공개된 릴리스에서 확인합니다. 확인할 때는 최신 버전 번호만 묻고, 데이터나 사용 기록은
          보내지 않습니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {state ? <UpdateControls bridge={bridge} state={state} /> : null}
      </CardContent>
    </Card>
  );
}

function UpdateControls({ bridge, state }: { bridge: UpdateBridge; state: AppUpdateState }) {
  const busy = state.phase === "checking" || state.phase === "downloading";
  return (
    <>
      <p>
        현재 버전 <span className="font-mono font-medium tabular-nums">{state.current}</span>
      </p>
      {!state.supported ? (
        <p className="text-muted-foreground">
          설치하지 않고 저장소에서 실행한 창이라 업데이트를 확인하지 않습니다.
        </p>
      ) : (
        <>
          <label className="flex items-start gap-2.5">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              checked={state.auto}
              onChange={(event) => bridge.setAuto(event.target.checked)}
            />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">새 버전 자동 확인</span>
              <span className="text-muted-foreground">
                켜면 앱을 열 때와 6시간마다 확인하고, 새 버전이 있으면 제목 표시줄에 알려 줍니다. 꺼 두면 &lsquo;지금
                확인&rsquo;을 누를 때만 확인합니다.
              </span>
            </span>
          </label>
          <div className="flex flex-col gap-2" aria-live="polite">
            <p data-update-status>{statusText(state)}</p>
            {state.phase === "downloading" ? (
              <Progress value={state.percent ?? 0} aria-label="업데이트 내려받기" />
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {state.phase === "available" ? (
              <Button type="button" size="sm" onClick={() => bridge.download()}>
                {state.latest} 내려받기
              </Button>
            ) : null}
            {state.phase === "ready" ? (
              <Button type="button" size="sm" onClick={() => bridge.install()}>
                다시 시작해서 업데이트
              </Button>
            ) : null}
            {state.phase !== "ready" ? (
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => bridge.check()}>
                지금 확인
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="ghost" onClick={() => bridge.openNotes()}>
              변경 기록
              <ExternalLink aria-hidden="true" />
            </Button>
          </div>
        </>
      )}
    </>
  );
}
