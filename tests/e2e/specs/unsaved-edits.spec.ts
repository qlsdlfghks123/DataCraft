import { expect, test, type Page } from "@playwright/test";

import { importCsv, suffix } from "../support";

// T26: unsaved edits survive a reload, a detour and a browser restart, and
// leaving with unsaved edits asks first.

const datasetName = `e2e-drafts-${suffix}`;
const chartName = `E2E 초안 차트 ${suffix}`;
const editedName = `${chartName} (고침)`;

const CSV = ["region,amount", "서울,1200", "부산,800", `대구,${Date.now() % 1000}`, ""].join("\n");

const form = (page: Page) => page.getByRole("form", { name: "차트 설정" }).filter({ visible: true });
const nameField = (page: Page) => form(page).getByLabel("차트 이름");
const draftNotice = (page: Page) =>
  page.getByRole("region", { name: "저장하지 않은 편집 내용" }).filter({ visible: true });
const nav = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("link", { name, exact: true });

/** Edits the name and waits until the editor has kept the draft in this browser. */
async function editName(page: Page, value: string) {
  await nameField(page).fill(value);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(localStorage).some((key) => key.startsWith("datacraft:draft:chart:")),
      ),
    )
    .toBe(true);
}

test.describe.configure({ mode: "serial" });

let chartUrl = "";

test("a saved chart to edit", async ({ page }) => {
  await importCsv(page, datasetName, CSV);
  await page.goto("/charts/new");
  await nameField(page).fill(chartName);
  await form(page).getByLabel("데이터셋").selectOption({ label: datasetName });
  await form(page).getByLabel("가로축 열").selectOption("region");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]{36}$/);
  chartUrl = page.url();
});

test("a reload keeps the unsaved edit and offers it back", async ({ page }) => {
  await page.goto(chartUrl);
  await expect(nameField(page)).toHaveValue(chartName);
  await editName(page, editedName);

  // The browser asks before reloading a page with unsaved changes.
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  await page.reload();
  expect(asked).toEqual(["beforeunload"]);

  await expect(nameField(page)).toHaveValue(chartName);
  await draftNotice(page).getByRole("button", { name: "복구" }).click();
  await expect(nameField(page)).toHaveValue(editedName);
  await expect(page.getByText("저장하지 않은 변경 사항이 있습니다")).toBeVisible();
});

test("leaving through the menu asks first; discarding really forgets", async ({ page }) => {
  await page.goto(chartUrl);
  await editName(page, editedName);

  await nav(page, "데이터셋").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "계속 편집" }).click();
  await expect(page).toHaveURL(chartUrl);
  await expect(nameField(page)).toHaveValue(editedName);

  await nav(page, "데이터셋").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "변경 버리고 이동" }).click();
  await expect(page).toHaveURL(/\/datasets$/);

  // Back on the chart: the saved name, and no draft to offer.
  await nav(page, "차트").click();
  await page.getByRole("link", { name: chartName }).filter({ visible: true }).first().click();
  await expect(nameField(page)).toHaveValue(chartName);
  await expect(draftNotice(page)).toHaveCount(0);
});

test("saving from the leave dialog saves, then goes", async ({ page }) => {
  await page.goto(chartUrl);
  await editName(page, editedName);

  await nav(page, "대시보드").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "저장하고 이동" }).click();
  await expect(page).toHaveURL(/\/dashboards$/);

  await page.goto(chartUrl);
  await expect(nameField(page)).toHaveValue(editedName);
  await expect(page.getByText("저장됨", { exact: true })).toBeVisible();
  await expect(draftNotice(page)).toHaveCount(0);
});

test("a removed pipeline node comes back with undo", async ({ page }) => {
  await page.goto("/pipelines");
  await page.getByLabel("파이프라인 이름").filter({ visible: true }).fill(`E2E 실행 취소 ${suffix}`);
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/pipelines\/[0-9a-f-]{36}$/);
  const canvas = page.getByRole("region", { name: "파이프라인 캔버스" });
  const palette = page.getByRole("region", { name: "노드 추가" });
  const cards = canvas.locator(".react-flow__node");
  // A new pipeline starts with a source connected to a result (T30).
  const before = 2;
  await expect(cards).toHaveCount(before);

  // Removed with the button, brought back with the button.
  await palette.getByRole("button", { name: "행 필터" }).click();
  await expect(cards).toHaveCount(before + 1);
  await page.getByRole("button", { name: "노드 삭제" }).click();
  await expect(cards).toHaveCount(before);
  await expect(palette.getByText("‘행 필터’ 노드를 삭제했습니다.")).toBeVisible();
  await palette.getByRole("button", { name: "실행 취소" }).click();
  await expect(cards).toHaveCount(before + 1);

  // Removed with the Delete key on the canvas, brought back with Ctrl+Z.
  await cards.last().click();
  await page.keyboard.press("Delete");
  await expect(cards).toHaveCount(before);
  await page.keyboard.press("Control+z");
  await expect(cards).toHaveCount(before + 1);

  // Leave without saving, so no draft of this pipeline stays behind.
  await nav(page, "파이프라인").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "변경 버리고 이동" }).click();
  await expect(page).toHaveURL(/\/pipelines$/);
});

test("a draft survives closing the browser", async ({ browser }) => {
  const first = await browser.newContext();
  const page = await first.newPage();
  await page.goto(chartUrl);
  await editName(page, `${editedName} 2`);
  // What a closed and reopened browser keeps of this site.
  const kept = await first.storageState();
  await first.close();

  const second = await browser.newContext({ storageState: kept });
  const again = await second.newPage();
  await again.goto(chartUrl);
  await draftNotice(again).getByRole("button", { name: "복구" }).click();
  await expect(nameField(again)).toHaveValue(`${editedName} 2`);
  // Throw it away so the stack is left clean for other specs.
  await again.evaluate(() => localStorage.clear());
  await second.close();
});
