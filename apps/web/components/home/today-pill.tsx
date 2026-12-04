"use client";

import { useSyncExternalStore } from "react";

const FORMAT = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "long" });

function subscribe(): () => void {
  return () => {};
}

/**
 * Today's date beside the home title. The home page is prerendered, so the
 * date is read in the browser only and nothing shows until then.
 */
export function TodayPill() {
  const today = useSyncExternalStore(subscribe, () => FORMAT.format(new Date()), () => null);
  if (today === null) {
    return null;
  }
  return (
    <span className="rounded-full bg-card px-3 py-1 text-xs text-muted-foreground">
      {today} · 로컬 작업 공간
    </span>
  );
}
