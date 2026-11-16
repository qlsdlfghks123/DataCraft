import Link from "next/link";
import { Database, LayoutDashboard, Workflow } from "lucide-react";

import { RecentDashboards } from "@/components/dashboards/dashboards-screen";
import { PageHeader } from "@/components/page-header";
import { RecentDatasets } from "@/components/recent-datasets";
import { RecentRuns } from "@/components/recent-runs";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const SECTIONS = [
  {
    title: "최근 데이터셋",
    icon: Database,
    content: RecentDatasets,
    href: "/datasets",
    action: "데이터셋으로 이동",
  },
  {
    title: "최근 실행",
    icon: Workflow,
    content: RecentRuns,
    href: "/pipelines",
    action: "파이프라인으로 이동",
  },
  {
    title: "저장된 대시보드",
    icon: LayoutDashboard,
    content: RecentDashboards,
    href: "/dashboards",
    action: "대시보드로 이동",
  },
] as const;

export default function HomePage() {
  return (
    <>
      <PageHeader
        title="홈"
        description="데이터를 불러오고, 정리하고, 분석한 결과를 이 PC 안에서 관리합니다."
      />
      <div className="grid grid-cols-3 gap-4">
        {SECTIONS.map((section) => {
          const Icon = section.icon;
          const Content = section.content;
          return (
            <Card key={section.href}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Icon aria-hidden="true" className="size-4" />
                  <h2>{section.title}</h2>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <Content />
                <Link
                  href={section.href}
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "w-fit",
                  })}
                >
                  {section.action}
                </Link>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </>
  );
}
