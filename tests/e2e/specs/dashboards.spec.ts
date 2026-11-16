import { expect, test, type Locator, type Page } from "@playwright/test";

import { importCsv, suffix } from "../support";

const datasetName = `e2e-dash-sales-${suffix}`;
const barName = `E2E 대시 지역별 ${suffix}`;
const histogramName = `E2E 대시 분포 ${suffix}`;
const dashboardName = `E2E 매출 대시보드 ${suffix}`;

// The last row differs per run: identical files are refused as duplicates.
const SALES_CSV = [
  "order_id,region,amount",
  "1,서울,1200",
  "2,부산,800",
  "3,서울,300",
  "4,대구,150",
  `5,부산,${(Date.now() % 900) + 100}`,
  "",
].join("\n");

/** Headers the app's own pages send; the API refuses changes without them. */
const API_HEADERS = { "X-Requested-With": "datacraft-web" };

/** Saves a chart through the API so the test can concentrate on the dashboard. */
async function saveChart(page: Page, name: string, config: Record<string, unknown>) {
  const origin = new URL(page.url()).origin;
  const headers = { ...API_HEADERS, Origin: origin };
  const datasets = await page.request.get("/backend/datasets?limit=1000");
  const dataset = (await datasets.json()).items.find(
    (item: { name: string }) => item.name === datasetName,
  );
  const response = await page.request.post("/backend/charts", {
    headers,
    data: { name, dataset_version_id: dataset.latest_version.id, config },
  });
  expect(response.status()).toBe(201);
}

const tile = (page: Page, name: string) =>
  page.getByRole("listitem", { name }).filter({ visible: true });
const layoutOf = (locator: Locator) => locator.getAttribute("data-layout");
const saveButton = (page: Page) =>
  page.getByRole("button", { name: "저장", exact: true }).filter({ visible: true });

test.describe.configure({ mode: "serial" });

test("charts are placed, moved, resized, saved and restored on a dashboard", async ({ page }) => {
  await importCsv(page, datasetName, SALES_CSV);
  await saveChart(page, barName, {
    chart_type: "bar",
    x: "region",
    y: { function: "sum", column: "amount" },
  });
  await saveChart(page, histogramName, { chart_type: "histogram", column: "amount", bins: 4 });

  // Create the dashboard; it opens empty and ready to edit.
  await page.goto("/dashboards");
  await page.getByLabel("대시보드 이름").filter({ visible: true }).fill(dashboardName);
  await page.getByRole("button", { name: "만들기" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/dashboards\/[0-9a-f-]{36}$/);
  await expect(page.getByText("배치한 차트가 없습니다")).toBeVisible();

  // Add both charts: they land side by side.
  const picker = page.getByLabel("추가할 차트");
  await picker.selectOption({ label: `${barName} · 막대` });
  await page.getByRole("button", { name: "차트 추가" }).click();
  await picker.selectOption({ label: `${histogramName} · 히스토그램` });
  await page.getByRole("button", { name: "차트 추가" }).click();
  await expect(tile(page, barName)).toHaveAttribute("data-layout", "0,0,6,4");
  await expect(tile(page, histogramName)).toHaveAttribute("data-layout", "6,0,6,4");
  // Both are really drawn.
  await expect(tile(page, barName).getByRole("img").locator("svg")).toContainText("서울");
  await expect(tile(page, histogramName).getByRole("img").locator("svg")).toBeVisible();

  // Keyboard path: make the bar chart wider; the histogram drops below it.
  await page.getByRole("button", { name: `${barName} 너비 늘리기` }).click();
  await page.getByRole("button", { name: `${barName} 너비 늘리기` }).click();
  await expect(tile(page, barName)).toHaveAttribute("data-layout", "0,0,8,4");
  await expect(tile(page, histogramName)).toHaveAttribute("data-layout", "6,4,6,4");
  await page.getByRole("button", { name: `${histogramName} 높이 늘리기` }).click();
  await expect(tile(page, histogramName)).toHaveAttribute("data-layout", "6,4,6,5");

  // Mouse path: drag the histogram by its grip to the left edge.
  const grip = tile(page, histogramName).getByTitle("끌어서 옮기기");
  const box = await grip.boundingBox();
  const grid = await page.getByRole("list", { name: "대시보드 차트" }).boundingBox();
  if (box === null || grid === null) {
    throw new Error("the dashboard grid is not on screen");
  }
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX - grid.width / 4, startY, { steps: 5 });
  await page.mouse.move(startX - grid.width / 2, startY, { steps: 5 });
  await page.mouse.up();
  await expect(tile(page, histogramName)).toHaveAttribute("data-layout", "0,4,6,5");

  // Mouse path: drag its corner to make it full width.
  const corner = tile(page, histogramName).getByTitle("끌어서 크기 바꾸기");
  // The corner of a tall tile can be below the fold; the mouse needs it on screen.
  await corner.scrollIntoViewIfNeeded();
  const cornerBox = await corner.boundingBox();
  if (cornerBox === null) {
    throw new Error("the resize handle is not on screen");
  }
  const cornerX = cornerBox.x + cornerBox.width / 2;
  const cornerY = cornerBox.y + cornerBox.height / 2;
  await page.mouse.move(cornerX, cornerY);
  await page.mouse.down();
  await page.mouse.move(cornerX + grid.width / 4, cornerY, { steps: 5 });
  await page.mouse.move(cornerX + grid.width / 2 + 20, cornerY, { steps: 5 });
  await page.mouse.up();
  await expect(tile(page, histogramName)).toHaveAttribute("data-layout", "0,4,12,5");

  await expect(page.getByText("저장하지 않은 변경 사항이 있습니다")).toBeVisible();
  await saveButton(page).click();
  await expect(page.getByText("저장됨", { exact: true })).toBeVisible();

  // After a reload the dashboard opens for viewing with the same arrangement.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: dashboardName })).toBeVisible();
  await expect(tile(page, barName)).toHaveAttribute("data-layout", "0,0,8,4");
  await expect(tile(page, histogramName)).toHaveAttribute("data-layout", "0,4,12,5");
  await expect(tile(page, barName).getByRole("img").locator("svg")).toContainText("부산");
  await expect(tile(page, histogramName).getByRole("img").locator("svg")).toBeVisible();
  await expect(page.getByRole("toolbar")).toHaveCount(0);
  expect(await layoutOf(tile(page, barName))).toBe("0,0,8,4");

  // The same numbers are available as a table inside the tile.
  await tile(page, barName).getByText("표로 보기").click();
  await expect(tile(page, barName).getByRole("table")).toContainText("1,500");
  // The chart keeps a readable height above the table; the tile scrolls instead.
  const chartBox = await tile(page, barName).getByRole("img").first().boundingBox();
  expect(chartBox?.height ?? 0).toBeGreaterThanOrEqual(190);

  // The home screen and the list show the dashboard.
  await page.goto("/");
  await expect(page.getByRole("link", { name: dashboardName })).toBeVisible();
  await page.goto("/dashboards");
  await expect(page.getByRole("row").filter({ hasText: dashboardName })).toContainText("2");
});

test("nothing a dashboard shows can be removed from under it", async ({ page }) => {
  // A chart on a dashboard cannot be deleted; the refusal names the dashboard.
  await page.goto("/charts");
  const chartRow = page.getByRole("row").filter({ hasText: barName });
  await chartRow.getByRole("button", { name: `${barName} 삭제`, exact: true }).click();
  await chartRow.getByRole("button", { name: `${barName} 삭제 확인` }).click();
  const refusal = page.getByRole("alert").filter({ hasText: "차트를 삭제하지 못했습니다" });
  await expect(refusal).toContainText(`대시보드 ‘${dashboardName}’`);
  await expect(chartRow).toBeVisible();

  // A dataset with charts cannot be archived; the refusal names the charts.
  await page.goto("/datasets");
  await page.getByRole("link", { name: datasetName }).click();
  await page.getByRole("button", { name: "이 데이터셋 보관" }).click();
  await page.getByRole("button", { name: "보관", exact: true }).click();
  const held = page.getByRole("alert").filter({ hasText: "데이터셋을 보관하지 못했습니다" });
  await expect(held).toContainText(`차트 ‘${barName}’`);
  await expect(held).toContainText(`차트 ‘${histogramName}’`);
  await expect(page.getByRole("heading", { level: 1, name: datasetName })).toBeVisible();

  // Deleting the dashboard keeps its charts and frees them.
  await page.goto("/dashboards");
  const dashboardRow = page.getByRole("row").filter({ hasText: dashboardName });
  await dashboardRow.getByRole("button", { name: `${dashboardName} 삭제`, exact: true }).click();
  await dashboardRow.getByRole("button", { name: `${dashboardName} 삭제 확인` }).click();
  await expect(dashboardRow).toHaveCount(0);

  await page.goto("/charts");
  for (const name of [barName, histogramName]) {
    const row = page.getByRole("row").filter({ hasText: name });
    await row.getByRole("button", { name: `${name} 삭제`, exact: true }).click();
    await row.getByRole("button", { name: `${name} 삭제 확인` }).click();
    await expect(row).toHaveCount(0);
  }

  // With nothing reading it, the dataset can be archived and leaves the list.
  await page.goto("/datasets");
  await page.getByRole("link", { name: datasetName }).click();
  await page.getByRole("button", { name: "이 데이터셋 보관" }).click();
  await page.getByRole("button", { name: "보관", exact: true }).click();
  await expect(page).toHaveURL(/\/datasets$/);
  await expect(page.getByRole("link", { name: datasetName })).toHaveCount(0);
});
