import { expect, test } from "@playwright/test";

/**
 * PRD section 9, step 7: after `docker compose restart`, everything the demo
 * made is still there and still works. Run by scripts/release-check.ps1
 * after demo.spec.ts and a restart of the stack (DEMO_AFTER_RESTART=1).
 */
const DEMO = {
  sales: "sales",
  products: "products",
  pipeline: "월별 매출 정리",
  result: "매출 결합",
  chart: "월별 매출",
  dashboard: "매출 대시보드",
};

test.skip(!process.env.DEMO_AFTER_RESTART, "runs only after the release check restarted the stack");

test("7: the demo's data and work survive a restart", async ({ page }) => {
  await page.goto("/datasets");
  for (const name of [DEMO.sales, DEMO.products, DEMO.result]) {
    await expect(page.getByRole("link", { name, exact: true }).filter({ visible: true })).toBeVisible();
  }

  // The stored quality report of sales comes back without being computed again.
  await page.getByRole("link", { name: DEMO.sales, exact: true }).filter({ visible: true }).click();
  // The summary first; the full sentences are folded away until opened (ADR-022).
  const report = page.getByTestId("quality-report");
  await expect(
    report.getByRole("table", { name: /진단 요약/ }).getByRole("row").filter({ hasText: "중복 행" }),
  ).toContainText("4%");
  await report.getByText("진단 내용 자세히").click();
  await expect(
    report.getByText("모든 열의 값이 앞의 행과 같은 행이 2개(4%) 있습니다.", { exact: false }),
  ).toBeVisible();

  // The pipeline and its run history.
  await page.goto("/pipelines");
  await page.getByRole("link", { name: DEMO.pipeline, exact: true }).filter({ visible: true }).click();
  const runs = page.getByRole("table", { name: /최근 실행 기록/ });
  await expect(runs.getByRole("row").nth(1)).toContainText("성공");
  await expect(runs.getByRole("row").nth(1)).toContainText("46행");

  // The same SQL answer.
  await page.goto("/sql");
  await page.getByLabel("SQL 쿼리").fill(`SELECT sum(amount) AS total FROM "${DEMO.result}"`);
  await page.getByRole("button", { name: "실행", exact: true }).click();
  await expect(page.getByRole("table", { name: "쿼리 결과" }).getByRole("row").nth(1)).toContainText("1770900");

  // The dashboard draws the saved chart from the stored data.
  await page.goto("/dashboards");
  await page.getByRole("link", { name: DEMO.dashboard, exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole("listitem", { name: DEMO.chart }).filter({ visible: true }).getByRole("img").locator("svg")).toContainText("2026");

  // The exported file is still downloadable.
  await page.goto("/datasets");
  await page.getByRole("link", { name: DEMO.result, exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole("link", { name: `${DEMO.result}_v1.csv 내려받기` })).toBeVisible();
});
