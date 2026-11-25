import { readFile } from "node:fs/promises";
import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * PRD section 9, the final demo, end to end in the browser:
 * upload sales and products, find the missing values and duplicates, clean
 * and join them with a visual pipeline, check the result with SQL (and see
 * an UPDATE and a file read refused), chart monthly sales on a dashboard and
 * export the result. scripts/release-check.ps1 then restarts the stack and
 * runs demo-after-restart.spec.ts against the same data.
 *
 * Every request the browser makes must stay on the app's own address: the
 * test fails if anything else is even attempted (no CDN, font or telemetry).
 */

const FIXTURES = path.resolve(__dirname, "../../fixtures");
// 50 orders over January-March 2026: 2 exact duplicates, 2 without amount,
// 1 without region. After removing duplicates and orders without amount and
// joining the 8 products, 46 rows remain. Monthly totals (hand-computed from
// the fixture): 2026-01 603,000; 2026-02 546,800; 2026-03 621,100.
const MONTHLY = [
  ["2026-01", "603,000"],
  ["2026-02", "546,800"],
  ["2026-03", "621,100"],
] as const;
export const DEMO = {
  sales: "sales",
  products: "products",
  pipeline: "월별 매출 정리",
  result: "매출 결합",
  chart: "월별 매출",
  dashboard: "매출 대시보드",
};

const canvas = (page: Page) => page.getByRole("region", { name: "파이프라인 캔버스" });
const settings = (page: Page) => page.getByRole("region", { name: "노드 설정" });
const palette = (page: Page) => page.getByRole("region", { name: "노드 추가" });
/** The node card on the canvas that shows ``text`` (its summary). */
const card = (page: Page, text: string) =>
  canvas(page).locator(".react-flow__node").filter({ hasText: text });

/** Picks the option whose text starts with ``prefix`` (labels carry node summaries). */
async function connect(select: Locator, prefix: string) {
  const option = select.locator("option").filter({ hasText: prefix }).first();
  await select.selectOption({ label: (await option.textContent()) ?? prefix });
}

async function upload(page: Page, file: string) {
  await page.goto("/datasets");
  await page.getByLabel("불러올 파일").setInputFiles(path.join(FIXTURES, file));
  await page.getByRole("button", { name: "불러오기", exact: true }).click();
  await expect(page.getByText(`‘${file.replace(/\.csv$/, "")}’ 버전 1`)).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  const outside: string[] = [];
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      await route.continue();
    } else {
      outside.push(url.href);
      await route.abort();
    }
  });
  test.info().annotations.push({ type: "outside-requests", description: "checked after the test" });
  (page as Page & { outside?: string[] }).outside = outside;
});

test.afterEach(async ({ page }) => {
  expect((page as Page & { outside?: string[] }).outside ?? []).toEqual([]);
});

test("1-2: upload sales and products, then see missing values and duplicates", async ({ page }) => {
  await upload(page, "sales.csv");
  await page.getByRole("link", { name: "데이터셋 열기" }).click();
  await expect(page.getByRole("heading", { name: DEMO.sales })).toBeVisible();
  await expect(page.getByText("50행 · 6열 · 버전 1")).toBeVisible();

  const quality = page.getByRole("region", { name: "품질 진단" });
  await quality.getByRole("button", { name: "진단 실행" }).click();
  const report = quality.getByTestId("quality-report");
  // The summary first; the full sentences are folded away until opened.
  await expect(report.getByRole("table", { name: /진단 요약/ }).getByRole("row").filter({ hasText: "중복 행" })).toContainText("4%");
  await report.getByText("진단 내용 자세히").click();
  await expect(report.getByText("모든 열의 값이 앞의 행과 같은 행이 2개(4%) 있습니다.", { exact: false })).toBeVisible();
  await expect(report.getByText("‘amount’ 열의 값 2개(4%)가 비어 있습니다.")).toBeVisible();
  await expect(report.getByText("‘region’ 열의 값 1개(2%)가 비어 있습니다.")).toBeVisible();

  await upload(page, "products.csv");
});

test("3: a visual pipeline cleans sales and joins the products", async ({ page }) => {
  await page.goto("/pipelines");
  await page.getByLabel("파이프라인 이름").filter({ visible: true }).fill(DEMO.pipeline);
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/pipelines\/[0-9a-f-]{36}$/);

  // The editor opens with a source connected to a result. Steps added while
  // a node is selected go right behind it.
  await card(page, "데이터셋을 선택하세요").click();
  await settings(page).getByLabel("데이터셋").selectOption({ label: DEMO.sales });

  await palette(page).getByRole("button", { name: "중복 제거", exact: true }).click();
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("source_1");

  await palette(page).getByRole("button", { name: "빈 값 행 제거", exact: true }).click();
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("drop_duplicates_1");
  await settings(page).getByLabel("어느 열이든 빈 값이 있으면 그 행을 지웁니다").uncheck();
  await settings(page).getByRole("group", { name: "빈 값을 확인할 열" }).getByLabel("amount").check();
  // 50 orders, 2 duplicates gone, then 2 without an amount.
  await expect(settings(page).getByText("행 수 입력 48행 → 출력 46행 · 2행 줄어듭니다.")).toBeVisible();

  await palette(page).getByRole("button", { name: "데이터 원본", exact: true }).click();
  await settings(page).getByLabel("데이터셋").selectOption({ label: DEMO.products });

  await card(page, "기준 열 1개").click();
  await palette(page).getByRole("button", { name: "결합", exact: true }).click();
  await expect(settings(page).getByLabel("왼쪽 입력 연결")).toHaveValue("drop_null_1");
  await connect(settings(page).getByLabel("오른쪽 입력 연결"), `데이터 원본 · ${DEMO.products}`);
  await settings(page).getByRole("button", { name: "키 추가" }).click();
  await settings(page).getByRole("group", { name: "키 1" }).getByLabel("왼쪽 열").selectOption("product_id");

  await card(page, "이름을 입력하세요").click();
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("join_1");
  await settings(page).getByLabel("결과 데이터셋 이름").fill(DEMO.result);

  await expect(canvas(page).locator(".react-flow__node")).toHaveCount(6);
  await expect(page.getByText("실행 가능")).toBeVisible();
  await page.getByRole("button", { name: "저장 후 실행" }).click();
  await expect(page.getByText("실행을 마쳤습니다")).toBeVisible();
  await expect(page.getByText(/결과 46행/)).toBeVisible();

  // The home screen now lists this run first and the result among the newest datasets.
  await page.goto("/");
  const runs = page.getByRole("heading", { name: "최근 실행" }).locator("xpath=ancestor::*[@data-slot='card'][1]");
  await expect(runs.getByRole("listitem").first()).toContainText(DEMO.pipeline);
  await expect(runs.getByRole("listitem").first()).toContainText("성공");
  await expect(runs.getByRole("listitem").first()).toContainText("46행");
  await expect(page.getByRole("link", { name: DEMO.result, exact: true })).toBeVisible();
});

test("4: SQL Studio checks the result and refuses writes and file reads", async ({ page }) => {
  await page.goto("/sql");
  const editor = page.getByLabel("SQL 쿼리");
  const table = page.getByRole("table", { name: "쿼리 결과" });
  await editor.fill(
    `SELECT strftime(sold_on, '%Y-%m') AS month, sum(amount) AS total, count(*) AS orders\n` +
      `FROM "${DEMO.result}" GROUP BY 1 ORDER BY 1`,
  );
  await page.getByRole("button", { name: "실행", exact: true }).click();
  await expect(table.getByRole("row")).toHaveCount(4);
  for (const [index, [month, total]] of MONTHLY.entries()) {
    await expect(table.getByRole("row").nth(index + 1)).toContainText(month);
    await expect(table.getByRole("row").nth(index + 1)).toContainText(total.replace(",", ""));
  }

  const results = page.getByRole("region", { name: "결과" });
  for (const attack of [
    `UPDATE "${DEMO.result}" SET amount = 0`,
    "SELECT * FROM read_csv_auto('/etc/passwd')",
  ]) {
    await editor.fill(attack);
    await page.getByRole("button", { name: "실행", exact: true }).click();
    await expect(results.getByRole("alert")).toContainText("실행할 수 없는 쿼리입니다");
  }

  // Nothing changed: the total is the same.
  await editor.fill(`SELECT sum(amount) AS total FROM "${DEMO.result}"`);
  await page.getByRole("button", { name: "실행", exact: true }).click();
  await expect(table.getByRole("row").nth(1)).toContainText("1770900");
});

test("5: a monthly sales chart is saved on a dashboard", async ({ page }) => {
  await page.goto("/charts/new");
  const form = page.getByRole("form", { name: "차트 설정" }).filter({ visible: true });
  await form.getByLabel("차트 이름").fill(DEMO.chart);
  await form.getByLabel("데이터셋").selectOption({ label: DEMO.result });
  await form.getByLabel("가로축 열").selectOption("sold_on");
  await form.getByLabel("기간 단위").selectOption("month");
  await form.getByLabel("값", { exact: true }).selectOption("sum");
  await form.getByLabel("값 열").selectOption("amount");
  await form.getByLabel("정렬").selectOption("x_asc");
  const preview = page.getByRole("region", { name: "미리보기" }).filter({ visible: true });
  await preview.getByText("표로 보기").click();
  const numbers = preview.getByRole("table");
  for (const [index, [month, total]] of MONTHLY.entries()) {
    await expect(numbers.getByRole("row").nth(index + 1)).toContainText(month);
    await expect(numbers.getByRole("row").nth(index + 1)).toContainText(total);
  }
  await page.getByRole("button", { name: "저장", exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]{36}$/);

  await page.goto("/dashboards");
  await page.getByLabel("대시보드 이름").filter({ visible: true }).fill(DEMO.dashboard);
  await page.getByRole("button", { name: "만들기" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/dashboards\/[0-9a-f-]{36}$/);
  // Options read "<chart name> · <chart type>".
  await connect(page.getByLabel("추가할 차트"), `${DEMO.chart} · `);
  await page.getByRole("button", { name: "차트 추가" }).click();
  await page.getByRole("button", { name: "저장", exact: true }).filter({ visible: true }).click();
  await page.reload();
  await expect(page.getByRole("listitem", { name: DEMO.chart }).filter({ visible: true }).getByRole("img").locator("svg")).toContainText("2026");
});

test("6: the result is exported as CSV", async ({ page }) => {
  await page.goto("/datasets");
  await page.getByRole("link", { name: DEMO.result }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { name: DEMO.result })).toBeVisible();
  await page.getByRole("button", { name: "파일 만들기" }).click();
  const link = page.getByRole("link", { name: `${DEMO.result}_v1.csv 내려받기` });
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  const text = (await readFile(await download.path())).toString("utf-8").replace(/^﻿/, "");
  const lines = text.trim().split("\n");
  expect(lines[0]).toBe("order_id,sold_on,region,product_id,qty,amount,product_name,category,unit_price");
  expect(lines).toHaveLength(47);
});
