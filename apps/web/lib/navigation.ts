import {
  ChartColumn,
  Database,
  House,
  LayoutDashboard,
  Settings,
  SquareTerminal,
  Workflow,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
};

/** Primary navigation. Order matches ARCHITECTURE.md section 9. */
export const NAV_ITEMS: readonly NavItem[] = [
  {
    href: "/",
    label: "홈",
    description: "최근 데이터셋, 실행 내역, 대시보드를 한눈에 봅니다.",
    icon: House,
  },
  {
    href: "/datasets",
    label: "데이터셋",
    description: "파일을 불러오고 스키마와 미리보기를 확인합니다.",
    icon: Database,
  },
  {
    href: "/pipelines",
    label: "파이프라인",
    description: "노드를 연결해 반복 가능한 변환 과정을 만듭니다.",
    icon: Workflow,
  },
  {
    href: "/sql",
    label: "SQL",
    description: "읽기 전용 SELECT 쿼리로 데이터를 검증합니다.",
    icon: SquareTerminal,
  },
  {
    href: "/charts",
    label: "차트",
    description: "데이터셋의 열을 골라 차트를 만들고 저장합니다.",
    icon: ChartColumn,
  },
  {
    href: "/dashboards",
    label: "대시보드",
    description: "차트를 배치해 결과를 정리합니다.",
    icon: LayoutDashboard,
  },
  {
    href: "/settings",
    label: "설정",
    description: "사용 제한, 저장 공간, 백업 방법을 확인합니다.",
    icon: Settings,
  },
];

/** Returns true when `pathname` is the item's route or one of its children. */
export function isActivePath(pathname: string, href: string): boolean {
  if (href === "/") {
    return pathname === "/";
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}
