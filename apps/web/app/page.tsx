import Link from "next/link";
import { Database, LayoutDashboard, Workflow } from "lucide-react";

import { RecentDashboards } from "@/components/dashboards/dashboards-screen";
import { PageHeader } from "@/components/page-header";
import { RecentDatasets } from "@/components/recent-datasets";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const UPCOMING_SECTIONS = [
  {
    title: "최근 실행",
    empty: "아직 실행한 파이프라인이 없습니다.",
    href: "/pipelines",
    action: "파이프라인으로 이동",
    icon: Workflow,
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
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Database aria-hidden="true" className="size-4" />
              <h2>최근 데이터셋</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <RecentDatasets />
            <Link
              href="/datasets"
              className={buttonVariants({
                variant: "outline",
                size: "sm",
                className: "w-fit",
              })}
            >
              데이터셋으로 이동
            </Link>
          </CardContent>
        </Card>
        {UPCOMING_SECTIONS.map((section) => {
          const Icon = section.icon;
          return (
            <Card key={section.href}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Icon aria-hidden="true" className="size-4" />
                  <h2>{section.title}</h2>
                </CardTitle>
                <CardDescription>{section.empty}</CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={section.href}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  {section.action}
                </Link>
              </CardContent>
            </Card>
          );
        })}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <LayoutDashboard aria-hidden="true" className="size-4" />
              <h2>저장된 대시보드</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <RecentDashboards />
            <Link
              href="/dashboards"
              className={buttonVariants({
                variant: "outline",
                size: "sm",
                className: "w-fit",
              })}
            >
              대시보드로 이동
            </Link>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
