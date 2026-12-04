import type { ComponentType, ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, Plus, Upload } from "lucide-react";

import { RecentDashboards } from "@/components/dashboards/dashboards-screen";
import { FeatureCard } from "@/components/feature-card";
import { HomeOverview } from "@/components/home/home-overview";
import { TodayPill } from "@/components/home/today-pill";
import { PageHeader } from "@/components/page-header";
import { RecentDatasets } from "@/components/recent-datasets";
import { RecentRuns } from "@/components/recent-runs";
import { buttonVariants } from "@/components/ui/button";

/** A titled recent list with a link to its full screen on the right. */
function RecentList({
  id,
  title,
  href,
  content: Content,
  frame = (children) => <div className="flex-1 rounded-3xl bg-card p-5">{children}</div>,
}: {
  id: string;
  title: string;
  href: string;
  content: ComponentType;
  frame?: (children: ReactNode) => ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col">
      {frame(
        <>
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 id={id} className="text-base font-semibold">
              {title}
            </h2>
            <Link
              href={href}
              aria-label={`${title} 전체 보기`}
              className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1 text-xs font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              전체 보기
              <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </Link>
          </div>
          <Content />
        </>,
      )}
    </section>
  );
}

export default function HomePage() {
  return (
    <>
      <PageHeader
        title="홈"
        badge={<TodayPill />}
        actions={
          <>
            <Link href="/pipelines" className={buttonVariants({ variant: "outline" })}>
              새 파이프라인
              <Plus aria-hidden="true" data-icon="inline-end" />
            </Link>
            <Link href="/datasets" className={buttonVariants()}>
              파일 불러오기
              <Upload aria-hidden="true" data-icon="inline-end" />
            </Link>
          </>
        }
      />
      <HomeOverview />
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_17rem] items-stretch gap-4">
        <RecentList id="recent-runs-heading" title="최근 실행" href="/pipelines" content={RecentRuns} />
        <RecentList
          id="recent-datasets-heading"
          title="최근 데이터셋"
          href="/datasets"
          content={RecentDatasets}
        />
        <RecentList
          id="recent-dashboards-heading"
          title="저장된 대시보드"
          href="/dashboards"
          content={RecentDashboards}
          frame={(children) => (
            <FeatureCard gradient="fresh" className="flex-1 p-5">
              {children}
            </FeatureCard>
          )}
        />
      </div>
    </>
  );
}
