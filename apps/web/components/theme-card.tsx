"use client";

import { Check, Monitor, Moon, Sun, type LucideIcon } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { COLOR_TOKENS, DARK_COLOR_TOKENS } from "@/lib/design/tokens";
import { setThemeChoice, type ThemeChoice } from "@/lib/theme";
import { useThemeChoice } from "@/lib/use-theme";
import { cn } from "@/lib/utils";

type Palette = { canvas: string; card: string; ink: string; brand: string };

const LIGHT: Palette = {
  canvas: COLOR_TOKENS.background.hex,
  card: COLOR_TOKENS.card.hex,
  ink: COLOR_TOKENS.ink.hex,
  brand: COLOR_TOKENS.primary.hex,
};
const DARK: Palette = {
  canvas: DARK_COLOR_TOKENS.background.hex,
  card: DARK_COLOR_TOKENS.card.hex,
  ink: DARK_COLOR_TOKENS.ink.hex,
  brand: DARK_COLOR_TOKENS.primary.hex,
};

const CHOICES: { value: ThemeChoice; label: string; note: string; icon: LucideIcon; previews: Palette[] }[] = [
  { value: "light", label: "밝게", note: "밝은 바탕에 흰 카드", icon: Sun, previews: [LIGHT] },
  { value: "dark", label: "어둡게", note: "밤에 눈이 편한 어두운 바탕", icon: Moon, previews: [DARK] },
  {
    value: "system",
    label: "시스템 설정 따르기",
    note: "Windows가 어두운 모드면 어둡게",
    icon: Monitor,
    previews: [LIGHT, DARK],
  },
];

/** A small drawing of a screen in a palette: canvas, one card, a button and a bar. */
function Preview({ palettes }: { palettes: Palette[] }) {
  return (
    <span aria-hidden="true" className="flex h-14 overflow-hidden rounded-xl border border-border">
      {palettes.map((palette) => (
        <span
          key={palette.canvas}
          className="flex flex-1 items-end gap-1 p-2"
          style={{ backgroundColor: palette.canvas }}
        >
          <span className="flex h-full flex-1 flex-col justify-end gap-1 rounded-md p-1.5" style={{ backgroundColor: palette.card }}>
            <span className="h-1 w-3/4 rounded-full" style={{ backgroundColor: palette.brand }} />
            <span className="h-2 w-1/2 rounded-full" style={{ backgroundColor: palette.ink }} />
          </span>
        </span>
      ))}
    </span>
  );
}

/**
 * Light or dark screens (ADR-041). The choice applies at once and is
 * remembered on this PC; the screens and their layout stay the same.
 */
export function ThemeCard() {
  const choice = useThemeChoice();
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>화면 테마</h2>
        </CardTitle>
        <CardDescription>
          밤에는 어둡게 쓰세요. 고른 테마는 바로 적용되고 다음에 열 때도 그대로입니다.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div role="group" aria-label="화면 테마" className="grid grid-cols-3 gap-2">
          {CHOICES.map((option) => {
            const current = option.value === choice;
            const Icon = option.icon;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={current}
                onClick={() => setThemeChoice(option.value)}
                className={cn(
                  "flex flex-col gap-2 rounded-2xl border bg-card p-2.5 text-left text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                  current ? "border-ink" : "border-border hover:bg-muted",
                )}
              >
                <Preview palettes={option.previews} />
                <span className="flex items-center gap-1.5 font-semibold">
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  {option.label}
                  {current ? <Check aria-hidden="true" className="ml-auto size-4 shrink-0" /> : null}
                </span>
                <span className="text-xs text-muted-foreground">{option.note}</span>
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
