import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";

describe("PageHeader", () => {
  it("shows the parents as links and marks the current page", () => {
    render(
      <PageHeader
        title="월별 매출 정리"
        breadcrumb={[{ label: "파이프라인", href: "/pipelines" }]}
        badge={<StatusBadge tone="muted">저장됨</StatusBadge>}
      />,
    );
    const trail = screen.getByRole("navigation", { name: "현재 위치" });
    expect(within(trail).getByRole("link", { name: "파이프라인" }).getAttribute("href")).toBe("/pipelines");
    expect(within(trail).getByText("월별 매출 정리").getAttribute("aria-current")).toBe("page");
    screen.getByRole("heading", { level: 1, name: "월별 매출 정리" });
    screen.getByText("저장됨");
  });

  it("has no breadcrumb navigation without parents", () => {
    render(<PageHeader title="홈" description="설명" />);
    expect(screen.queryByRole("navigation")).toBeNull();
    screen.getByText("설명");
  });
});

describe("StatusBadge", () => {
  it("pairs the words with a decorative icon", () => {
    render(<StatusBadge tone="warning">설정 필요 1</StatusBadge>);
    const badge = screen.getByText("설정 필요 1");
    const icon = badge.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });
});
