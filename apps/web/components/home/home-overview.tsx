"use client";

import Link from "next/link";
import { ArrowUpRight, SquareTerminal, TrendingUp } from "lucide-react";

import { FeatureCard } from "@/components/feature-card";
import { ContinueWork } from "@/components/home/continue-work";
import { listDatasets } from "@/lib/api/datasets";
import { listPipelines, listRecentRuns } from "@/lib/api/pipelines";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatNumber } from "@/lib/format";
import {
  SUMMARY_RUN_LIMIT,
  sparklinePoints,
  successRate,
  summarizeRuns,
  type RunSummary,
} from "@/lib/home/summary";
import { cn } from "@/lib/utils";

/**
 * One large number with its name as a small pill (ADR-040 summary row). The
 * name comes first for screen readers and is drawn after the number.
 */
function Figure({
  label,
  value,
  tone = "plain",
}: {
  label: string;
  value: number | null;
  tone?: "plain" | "highlight" | "alert";
}) {
  return (
    <div className="flex min-w-0 items-start gap-3">
      <dt
        className={cn(
          "order-2 mt-3 inline-flex shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium",
          tone === "highlight" && "bg-highlight text-highlight-foreground",
          tone === "alert" && "bg-destructive-soft text-destructive",
          tone === "plain" && "bg-card text-muted-foreground",
        )}
      >
        {label}
      </dt>
      <dd className="order-1 text-display font-light tabular-nums">
        {value === null ? "–" : formatNumber(value)}
      </dd>
    </div>
  );
}

function WeeklyStrip({ summary }: { summary: RunSummary | null }) {
  const today = summary?.days.at(-1);
  return (
    <div className="flex items-center gap-4 rounded-3xl bg-card py-3.5 pr-5 pl-3.5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted">
        <TrendingUp aria-hidden="true" className="size-4" />
      </span>
      <div className="shrink-0">
        <p className="text-13 font-semibold">이번 주 실행 추이</p>
        <p className="text-xs text-muted-foreground">지난 7일, 하루 단위</p>
      </div>
      <div className="min-w-0 flex-1 px-2">
        {summary ? (
          <svg
            viewBox="0 0 280 40"
            preserveAspectRatio="none"
            role="img"
            aria-label={`지난 7일 실행 수: ${summary.days.map((d) => d.total).join(", ")}`}
            className="h-10 w-full overflow-visible text-primary"
          >
            <polyline
              points={sparklinePoints(summary.days, 280, 40)}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        ) : null}
      </div>
      <div className="shrink-0 text-right text-xs tabular-nums">
        <p className="font-medium text-primary">오늘 {today ? formatNumber(today.total) : "–"}회</p>
        <p className="text-muted-foreground">
          {summary
            ? `성공 ${formatNumber(summary.weekTotal - summary.weekFailed)} · 실패 ${formatNumber(summary.weekFailed)}`
            : "불러오는 중"}
        </p>
      </div>
    </div>
  );
}

function SqlCard() {
  return (
    <FeatureCard gradient="glow" className="flex min-h-44 flex-col">
      {/* Decorative rings around a lime point, after the reference's pulse card. */}
      <span aria-hidden="true" className="pointer-events-none absolute right-[-2.5rem] bottom-[-2.5rem] size-44 rounded-full border border-white/30" />
      <span aria-hidden="true" className="pointer-events-none absolute right-[-0.5rem] bottom-[-0.5rem] size-28 rounded-full border border-white/35" />
      <span aria-hidden="true" className="pointer-events-none absolute right-6 bottom-6 size-3.5 rounded-full bg-highlight shadow-[0_0_0_6px_rgb(255_255_255/0.2)]" />
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">SQL로 바로 확인</p>
          <p className="mt-0.5 text-xs text-white/80">읽기 전용 SELECT로 데이터를 검증합니다</p>
        </div>
        <SquareTerminal aria-hidden="true" className="size-5 shrink-0 text-white/90" />
      </div>
      <Link
        href="/sql"
        className="mt-auto inline-flex w-fit items-center gap-1.5 rounded-full bg-white/20 px-3.5 py-1.5 text-xs font-medium outline-none backdrop-blur-sm transition-colors hover:bg-white/30 focus-visible:ring-3 focus-visible:ring-white/60"
      >
        SQL 열기
        <ArrowUpRight aria-hidden="true" className="size-3.5" />
      </Link>
    </FeatureCard>
  );
}

function SuccessCard({ summary, error }: { summary: RunSummary | null; error: string | null }) {
  const rate = summary ? successRate(summary) : null;
  return (
    <FeatureCard gradient="brand" className="flex flex-col items-center text-center">
      <h2 className="text-sm font-medium text-white/90">실행 성공률</h2>
      <p className="mt-2 text-[4.5rem] leading-none font-light tracking-[-0.04em] tabular-nums">
        {rate === null ? "–" : `${rate}%`}
      </p>
      <p className="mt-2 text-xs text-white/85" role={error ? "alert" : undefined}>
        {error
          ? error
          : summary === null
            ? "불러오는 중입니다…"
            : summary.finished === 0
              ? "아직 끝난 실행이 없습니다"
              : `최근 ${formatNumber(summary.finished)}회 중 ${formatNumber(summary.succeeded)}회 성공`}
      </p>
      {summary && summary.streak.length > 0 ? (
        <div aria-hidden="true" className="mt-auto flex h-10 items-end gap-1.5 pt-6">
          {summary.streak.map((ok, index) => (
            <span
              key={index}
              className={cn("w-1 rounded-full", ok ? "h-8 bg-white/70" : "h-3 bg-white/30")}
            />
          ))}
        </div>
      ) : null}
    </FeatureCard>
  );
}

/**
 * The top of the home screen (ADR-040): totals, this week's runs, the success
 * rate and the work to pick up again. Everything comes from the existing list
 * endpoints; the run list is asked for once and feeds every runs number.
 */
export function HomeOverview() {
  const datasets = useApiQuery("home-datasets-total", (signal) => listDatasets({ limit: 1 }, signal));
  const pipelines = useApiQuery("home-pipelines-total", (signal) => listPipelines(signal));
  const runs = useApiQuery("home-run-summary", (signal) => listRecentRuns(SUMMARY_RUN_LIMIT, signal));
  const summary = runs.data ? summarizeRuns(runs.data) : null;

  return (
    <>
      <section aria-label="요약" className="grid grid-cols-[minmax(0,1fr)_16rem] gap-4">
        <div className="flex flex-col justify-between gap-4">
          <dl className="grid grid-cols-4 gap-2 pl-1">
            <Figure label="데이터셋" value={datasets.data?.total ?? null} tone="highlight" />
            <Figure label="파이프라인" value={pipelines.data?.total ?? null} />
            <Figure label="이번 주 실행" value={summary?.weekTotal ?? null} />
            <Figure
              label="이번 주 실패"
              value={summary?.weekFailed ?? null}
              tone={summary && summary.weekFailed > 0 ? "alert" : "plain"}
            />
          </dl>
          <WeeklyStrip summary={summary} />
        </div>
        <SqlCard />
      </section>
      <div className="grid grid-cols-[18rem_minmax(0,1fr)_17rem] gap-4">
        <SuccessCard summary={summary} error={runs.error ? runs.error.message : null} />
        <ContinueWork />
      </div>
    </>
  );
}
