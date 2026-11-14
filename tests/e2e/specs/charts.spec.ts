import { expect, test, type Page } from "@playwright/test";

import { importCsv, suffix } from "../support";

const datasetName = `e2e-chart-sales-${suffix}`;
const barName = `E2E 지역별 매출 ${suffix}`;
const lineName = `E2E 월별 매출 ${suffix}`;

// The last row differs per run: identical files are refused as duplicates.
const SALES_CSV = [
  "order_id,region,amount,price,sold_on",
  "1,서울,1200,1.5,2026-01-03",
  "2,부산,800,2.5,2026-01-20",
  "3,,,,2026-02-01",
  "4,서울,300,4.0,",
  "5,대구,-50,3.0,2027-03-09",
  `6,부산,450,${(Date.now() % 900) / 100 + 1},2026-02-11`,
  "",
].join("\n");

/** The settings form of the chart that is on screen (an earlier screen may stay mounted). */
const form = (page: Page) => page.getByRole("form", { name: "차트 설정" }).filter({ visible: true });
const preview = (page: Page) => page.getByRole("region", { name: "미리보기" }).filter({ visible: true });
const drawing = (page: Page, name: string | RegExp) => preview(page).getByRole("img", { name });
const saveButton = (page: Page) =>
  page.getByRole("button", { name: "저장", exact: true }).filter({ visible: true });

async function openTable(page: Page) {
  await preview(page).getByText("표로 보기").click();
  return preview(page).getByRole("table");
}

test.describe.configure({ mode: "serial" });

test("a bar chart is built, saved and restored with the same settings", async ({ page }) => {
  await importCsv(page, datasetName, SALES_CSV);

  await page.goto("/charts/new");
  await form(page).getByLabel("차트 이름").fill(barName);
  await form(page).getByLabel("데이터셋").selectOption({ label: datasetName });

  // Nothing is drawn until the settings are complete; the screen says what is missing.
  await expect(preview(page).getByText("가로축 열을 선택해 주세요.")).toBeVisible();
  await form(page).getByLabel("가로축 열").selectOption("region");
  await expect(drawing(page, "막대 차트: region별 행 수")).toBeVisible();

  await form(page).getByLabel("값", { exact: true }).selectOption("sum");
  await form(page).getByLabel("값 열").selectOption("amount");
  const chart = drawing(page, "막대 차트: region별 amount 합계");
  await expect(chart).toBeVisible();
  // The chart is really drawn: an SVG with the group labels on its axis.
  await expect(chart.locator("svg")).toBeVisible();
  await expect(chart.locator("svg")).toContainText("서울");
  await expect(chart.locator("svg")).toContainText("부산");

  // The same numbers are available as a table: 서울 1200 + 300, 부산 800 + 450.
  const table = await openTable(page);
  await expect(table.getByRole("row").nth(1)).toContainText("서울");
  await expect(table.getByRole("row").nth(1)).toContainText("1,500");
  await expect(table.getByRole("row").nth(2)).toContainText("1,250");
  await expect(table.getByRole("row").nth(4)).toContainText("(빈 값)");

  await saveButton(page).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]{36}$/);
  await expect(page.getByText("저장됨", { exact: true })).toBeVisible();

  // After a reload the saved settings are back and draw the same chart.
  await page.reload();
  await expect(form(page).getByLabel("차트 이름")).toHaveValue(barName);
  await expect(form(page).getByLabel("가로축 열")).toHaveValue("region");
  await expect(form(page).getByLabel("값", { exact: true })).toHaveValue("sum");
  await expect(form(page).getByLabel("값 열")).toHaveValue("amount");
  await expect(form(page).getByRole("radio", { name: "막대" })).toBeChecked();
  await expect(drawing(page, "막대 차트: region별 amount 합계").locator("svg")).toContainText(
    "서울",
  );
  await expect(saveButton(page)).toBeDisabled();

  // The list shows the chart and what it draws.
  await page.goto("/charts");
  const row = page.getByRole("row").filter({ hasText: barName });
  await expect(row).toContainText("막대");
  await expect(row).toContainText("region별 amount 합계");
  await expect(row).toContainText(`${datasetName} v1`);
});

test("line, scatter and histogram charts draw from the same dataset", async ({ page }) => {
  await page.goto("/charts/new");
  await form(page).getByLabel("차트 이름").fill(lineName);
  await form(page).getByLabel("데이터셋").selectOption({ label: datasetName });

  // Line: monthly totals. The row without a date is left out and reported.
  await form(page).getByRole("radio", { name: "선" }).check();
  await form(page).getByLabel("가로축 열").selectOption("sold_on");
  await form(page).getByLabel("기간 단위").selectOption("month");
  await form(page).getByLabel("값", { exact: true }).selectOption("sum");
  await form(page).getByLabel("값 열").selectOption("amount");
  await expect(drawing(page, "선 차트: sold_on (월별)별 amount 합계").locator("svg")).toBeVisible();
  await expect(preview(page).getByText("가로축 값이 비어 있는 1행은 제외했습니다.")).toBeVisible();
  const months = await openTable(page);
  await expect(months.getByRole("row")).toHaveCount(4);
  await expect(months.getByRole("row").nth(1)).toContainText("2026-01");
  await expect(months.getByRole("row").nth(1)).toContainText("2,000");
  await saveButton(page).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]{36}$/);

  // Scatter: the row with empty values is left out.
  await form(page).getByRole("radio", { name: "산점도" }).check();
  await form(page).getByLabel("가로축 열").selectOption("amount");
  await form(page).getByLabel("세로축 열").selectOption("price");
  await expect(drawing(page, "산점도 차트: amount와 price의 관계").locator("svg")).toBeVisible();
  await expect(
    preview(page).getByText("값이 비어 있거나 숫자가 아닌 1행은 제외했습니다."),
  ).toBeVisible();

  // Histogram: five rows fall into the requested number of ranges.
  await form(page).getByRole("radio", { name: "히스토그램" }).check();
  await form(page).getByLabel("분포를 볼 열").selectOption("amount");
  await form(page).getByLabel("구간 수").fill("5");
  await expect(drawing(page, "히스토그램 차트: amount의 분포").locator("svg")).toBeVisible();
  const bins = await openTable(page);
  await expect(bins.getByRole("row")).toHaveCount(6);

  // An out-of-range setting is explained instead of drawn.
  await form(page).getByLabel("구간 수").fill("1000");
  await expect(
    preview(page).getByText("구간 수는 2 이상 100 이하의 정수여야 합니다."),
  ).toBeVisible();
  await expect(saveButton(page)).toBeDisabled();

  // Changing the type of a saved chart is saved in place.
  await form(page).getByLabel("구간 수").fill("5");
  await saveButton(page).click();
  await expect(page.getByText("저장됨", { exact: true })).toBeVisible();
  await page.reload();
  await expect(form(page).getByRole("radio", { name: "히스토그램" })).toBeChecked();
  await expect(form(page).getByLabel("분포를 볼 열")).toHaveValue("amount");
});

test("a chart is deleted only after confirming", async ({ page }) => {
  await page.goto("/charts");
  const row = page.getByRole("row").filter({ hasText: lineName });
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: `${lineName} 삭제`, exact: true }).click();
  await row.getByRole("button", { name: "취소" }).click();
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: `${lineName} 삭제`, exact: true }).click();
  await row.getByRole("button", { name: `${lineName} 삭제 확인` }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: barName })).toBeVisible();
});
