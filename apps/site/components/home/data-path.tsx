"use client";

import {
  BarChart3,
  Cloud,
  FileDown,
  FileJson,
  FileSpreadsheet,
  FileText,
  Layers,
  Pause,
  Play,
  Table2,
} from "lucide-react";
import { forwardRef, useRef, useState } from "react";

import { Logo } from "@/components/logo";
import { AnimatedBeam } from "@/components/ui/animated-beam";
import { useMedia } from "@/lib/use-media";
import { cn } from "@/lib/utils";

/**
 * Where files go: in from the left, out on the right, all inside one PC. The
 * beams are Magic UI's Animated Beam (listed on 21st.dev). The AI helper's
 * line to the OpenAI API exists only while its switch is on, the same as in
 * the app, and shows what it sends.
 */
const INPUTS = [
  { label: "CSV", note: "UTF-8 · CP949", icon: FileText },
  { label: "Excel", note: "XLSX", icon: FileSpreadsheet },
  { label: "JSON", note: "JSON · JSONL", icon: FileJson },
  { label: "Parquet", note: "열 기반", icon: Layers },
];

const OUTPUTS = [
  { label: "데이터셋 버전", note: "덮어쓰지 않고 쌓임", icon: Table2 },
  { label: "CSV · Parquet", note: "정리한 결과·쿼리 결과", icon: FileDown },
  { label: "차트 PNG", note: "차트마다", icon: BarChart3 },
  { label: "대시보드 PDF", note: "A4 가로", icon: FileText },
];

const Node = forwardRef<HTMLDivElement, { label: string; note: string; icon: typeof FileText }>(function Node(
  { label, note, icon: Icon },
  ref,
) {
  return (
    <div
      ref={ref}
      className="relative z-10 flex items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5"
    >
      <Icon aria-hidden="true" className="size-5 shrink-0 text-primary" />
      <span className="flex min-w-0 flex-col">
        <span className="text-[15px] font-medium">{label}</span>
        <span className="text-[13px] text-muted-foreground">{note}</span>
      </span>
    </div>
  );
});

export function DataPath() {
  const container = useRef<HTMLDivElement>(null);
  const hub = useRef<HTMLDivElement>(null);
  const ai = useRef<HTMLDivElement>(null);
  const ins = [
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
  ];
  const outs = [
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
  ];
  const [aiOn, setAiOn] = useState(false);
  const [userPaused, setPaused] = useState<boolean | null>(null);
  const reduce = useMedia("(prefers-reduced-motion: reduce)");
  const wide = useMedia("(min-width: 1024px)");
  const paused = userPaused ?? reduce;

  const pulse = paused ? "transparent" : "oklch(0.82 0.1 190)";
  const pulseEnd = paused ? "transparent" : "oklch(0.92 0.06 180)";

  return (
    <div className="flex flex-col gap-6">
      <div ref={container} data-diagram className="relative grid gap-4 lg:grid-cols-12 lg:gap-6">
        <div className="flex flex-col gap-3 lg:col-span-3 lg:justify-center">
          <p className="t-label text-muted-foreground">불러오는 파일</p>
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 lg:grid-cols-1">
            {INPUTS.map((item, i) => (
              <Node key={item.label} ref={ins[i]} {...item} />
            ))}
          </div>
        </div>

        <div className="flex flex-col items-center justify-center gap-6 lg:col-span-4 lg:col-start-5">
          <div
            ref={hub}
            className="relative z-10 flex w-full max-w-72 flex-col items-center gap-3 rounded-2xl border border-primary/50 bg-card px-6 py-6 text-center"
          >
            <Logo className="size-12" />
            <span className="text-lg font-medium">DataCraft Studio</span>
            <span className="font-mono text-[13px] text-muted-foreground">이 PC · 127.0.0.1</span>
          </div>
          <div
            ref={ai}
            className={cn(
              "relative z-10 flex w-full max-w-72 items-center gap-3 rounded-xl border border-dashed border-border px-4 py-3 transition-opacity duration-300 max-lg:hidden",
              !aiOn && "opacity-75",
            )}
          >
            <Cloud aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
            <span className="flex flex-col text-[13px]">
              <span className="font-medium">OpenAI API</span>
              <span className="text-muted-foreground">{aiOn ? "질문할 때만 연결" : "연결 없음"}</span>
            </span>
          </div>
          {wide && (
            <button
              type="button"
              onClick={() => setPaused(!paused)}
              aria-label={paused ? "흐름 표시 다시 움직이기" : "흐름 표시 멈추기"}
              className="flex size-11 items-center justify-center rounded-full border border-border text-foreground transition-transform duration-150 hover:-translate-y-px"
            >
              {paused ? (
                <Play aria-hidden="true" className="size-4" />
              ) : (
                <Pause aria-hidden="true" className="size-4" />
              )}
            </button>
          )}
        </div>

        <div className="flex flex-col gap-3 lg:col-span-3 lg:col-start-10 lg:justify-center">
          <p className="t-label text-muted-foreground">남는 결과</p>
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 lg:grid-cols-1">
            {OUTPUTS.map((item, i) => (
              <Node key={item.label} ref={outs[i]} {...item} />
            ))}
          </div>
        </div>

        {/* The beams only measure these refs in their own effects. */}
        {wide &&
          // eslint-disable-next-line react-hooks/refs -- refs are handed on, not read during render
          ins.map((from, i) => (
            <AnimatedBeam
              key={`in-${i}`}
              containerRef={container}
              fromRef={from}
              toRef={hub}
              curvature={(i - 1.5) * -18}
              pathColor="oklch(0.97 0.004 200)"
              pathOpacity={0.14}
              pathWidth={1.5}
              gradientStartColor={pulse}
              gradientStopColor={pulseEnd}
              duration={3.2}
              delay={i * 0.35}
            />
          ))}
        {wide &&
          // eslint-disable-next-line react-hooks/refs -- refs are handed on, not read during render
          outs.map((to, i) => (
            <AnimatedBeam
              key={`out-${i}`}
              containerRef={container}
              fromRef={hub}
              toRef={to}
              curvature={(i - 1.5) * 18}
              pathColor="oklch(0.97 0.004 200)"
              pathOpacity={0.14}
              pathWidth={1.5}
              gradientStartColor={pulse}
              gradientStopColor={pulseEnd}
              duration={3.2}
              delay={1.4 + i * 0.35}
            />
          ))}
        {wide && aiOn && (
          <AnimatedBeam
            containerRef={container}
            fromRef={hub}
            toRef={ai}
            pathColor="oklch(0.97 0.004 200)"
            pathOpacity={0.2}
            pathWidth={1.5}
            gradientStartColor={paused ? "transparent" : "oklch(0.85 0.12 80)"}
            gradientStopColor={paused ? "transparent" : "oklch(0.9 0.08 80)"}
            duration={2.6}
          />
        )}
      </div>

      <div className="grid gap-4 pt-4 lg:grid-cols-12 lg:gap-6">
        <div className="flex items-start gap-3 lg:col-span-4">
          <button
            type="button"
            role="switch"
            aria-checked={aiOn}
            onClick={() => setAiOn((v) => !v)}
            className="group flex min-h-11 items-center gap-3 rounded-lg text-left"
          >
            <span
              className={cn("relative h-6 w-10 shrink-0 rounded-full bg-muted transition-colors", aiOn && "bg-primary")}
            >
              <span
                className={cn(
                  "absolute top-1 left-1 size-4 rounded-full bg-foreground transition-transform duration-200",
                  aiOn && "translate-x-4 bg-primary-foreground",
                )}
              />
            </span>
            <span className="text-[15px] font-medium">AI 도우미 {aiOn ? "켬" : "끔"}</span>
          </button>
        </div>
        <p aria-live="polite" className="text-[15px] leading-relaxed text-muted-foreground lg:col-span-8">
          {aiOn
            ? "켜 두면 질문할 때 질문, 데이터셋·열 이름과 자료형, 지금 보는 SQL이나 그래프만 보냅니다. 데이터 행과 쿼리 결과는 보내지 않고, 보내기 전에 '보낼 내용 보기'로 확인합니다."
            : "기본값은 꺼짐입니다. 꺼져 있으면 실행 중에 바깥으로 나가는 요청이 하나도 없습니다. 새 버전 확인도 설정에서 직접 켜기 전에는 하지 않습니다."}
        </p>
      </div>
    </div>
  );
}
