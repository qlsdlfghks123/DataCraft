import type { ComponentType } from "react";
import Link from "next/link";

import { RecentDashboards } from "@/components/dashboards/dashboards-screen";
import { ContinueWork } from "@/components/home/continue-work";
import { PageHeader } from "@/components/page-header";
import { RecentDatasets } from "@/components/recent-datasets";
import { RecentRuns } from "@/components/recent-runs";

/** A titled recent list with a link to its full screen on the right. */
function RecentList({
  id,
  title,
  href,
  action,
  content: Content,
}: {
  id: string;
  title: string;
  href: string;
  action: string;
  content: ComponentType;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        <Link
          href={href}
          className="rounded-sm text-sm text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {action}
        </Link>
      </div>
      <Content />
    </section>
  );
}

export default function HomePage() {
  return (
    <>
      <PageHeader
        title="홈"
        description="데이터를 불러오고, 정리하고, 분석한 결과를 이 PC 안에서 관리합니다."
      />
      <ContinueWork />
      <div className="grid grid-cols-2 items-start gap-6">
        <RecentList
          id="recent-runs-heading"
          title="최근 실행"
          href="/pipelines"
          action="파이프라인으로 이동"
          content={RecentRuns}
        />
        <div className="flex flex-col gap-6">
          <RecentList
            id="recent-datasets-heading"
            title="최근 데이터셋"
            href="/datasets"
            action="데이터셋으로 이동"
            content={RecentDatasets}
          />
          <RecentList
            id="recent-dashboards-heading"
            title="저장된 대시보드"
            href="/dashboards"
            action="대시보드로 이동"
            content={RecentDashboards}
          />
        </div>
      </div>
    </>
  );
}
