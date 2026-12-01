"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { desktopBridge, subscribeDesktop, type DesktopBridge } from "@/lib/desktop";

function zoomBridge(): DesktopBridge | null {
  const bridge = desktopBridge();
  return bridge &&
    typeof bridge.getZoom === "function" &&
    typeof bridge.setZoom === "function" &&
    Array.isArray(bridge.zoomSteps) &&
    bridge.zoomSteps.length > 0
    ? bridge
    : null;
}

function hasZoom(): boolean {
  return zoomBridge() !== null;
}

function percent(factor: number): string {
  return `${Math.round(factor * 100)}%`;
}

/**
 * The size the desktop window draws the app at (T53). Shown only in the
 * desktop window, which remembers the choice; a browser has its own zoom.
 */
export function DisplayZoomCard() {
  const available = useSyncExternalStore(subscribeDesktop, hasZoom, () => false);
  if (!available) {
    return null;
  }
  return <ZoomCard bridge={zoomBridge()!} />;
}

function ZoomCard({ bridge }: { bridge: DesktopBridge }) {
  const [zoom, setZoom] = useState(() => bridge.getZoom!());
  const steps = bridge.zoomSteps!;
  const fallback = bridge.defaultZoom ?? 1;

  useEffect(() => bridge.onZoomChange?.((value) => setZoom(value)), [bridge]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>화면 크기</h2>
        </CardTitle>
        <CardDescription>
          글자와 여백이 크게 보이면 줄이세요. 고른 크기는 다음에 열 때도 그대로입니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <div role="group" aria-label="화면 크기" className="flex flex-wrap gap-1.5">
          {steps.map((step) => {
            const current = Math.abs(step - zoom) < 0.001;
            return (
              <Button
                key={step}
                type="button"
                size="sm"
                variant={current ? "default" : "outline"}
                aria-pressed={current}
                onClick={() => {
                  setZoom(step);
                  bridge.setZoom!(step);
                }}
              >
                {percent(step)}
                {Math.abs(step - fallback) < 0.001 ? " (기본)" : null}
              </Button>
            );
          })}
        </div>
        <p className="text-muted-foreground">
          Ctrl + 마우스 휠이나 Ctrl + <kbd className="font-mono">+</kbd>/<kbd className="font-mono">-</kbd>로도
          바꿀 수 있고, Ctrl + <kbd className="font-mono">0</kbd>은 기본 크기({percent(fallback)})로 돌아갑니다.
        </p>
      </CardContent>
    </Card>
  );
}
