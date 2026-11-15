import { expect, test } from "@playwright/test";

import { importCsv, suffix } from "../support";

const datasetName = `e2e-history-${suffix}`;

// Version 1: (1,서울) three times, (2,∅), (3,부산), (∅,∅). The tag column keeps
// files of different runs apart (identical files are refused as duplicates).
const FIRST_CSV = [
  "id,region,amount,tag",
  `1,서울,10,${suffix}`,
  `1,서울,10,${suffix}`,
  `1,서울,10,${suffix}`,
  `2,,20,${suffix}`,
  `3,부산,30,${suffix}`,
  `,,,${suffix}`,
  "",
].join("\n");
// Version 2: amount becomes a float, tag stays, memo is new.
const SECOND_CSV = [
  "id,region,amount,tag,memo",
  `1,서울,10.5,${suffix},x`,
  `2,,20.5,${suffix},y`,
  `4,대구,40.5,${suffix},z`,
  `,,,${suffix},`,
  `,,,${suffix},`,
  "",
].join("\n");

test("versions show where they came from, compare, and an archived dataset comes back", async ({ page }) => {
  await importCsv(page, datasetName, FIRST_CSV);
  await page.getByRole("link", { name: "데이터셋 열기" }).click();
  await expect(page.getByRole("heading", { name: datasetName })).toBeVisible();
  await expect(page.getByText(`파일 ‘${datasetName}.csv’을(를)`, { exact: false })).toBeVisible();

  // Add version 2 from the detail page.
  await page.getByRole("button", { name: "새 버전 추가" }).click();
  // The dataset list stays mounted but hidden, with its own upload field.
  await page.getByLabel("불러올 파일").filter({ visible: true }).setInputFiles({
    name: `${datasetName}-2.csv`,
    mimeType: "text/csv",
    buffer: Buffer.from(SECOND_CSV, "utf-8"),
  });
  await page.getByRole("button", { name: "불러오기", exact: true }).filter({ visible: true }).click();
  await expect(page.getByText("6행 · 4열 · 버전 1").or(page.getByText("5행 · 5열 · 버전 2"))).toBeVisible();
  await expect(page.getByLabel("기준 버전")).toBeVisible();

  // Compare version 1 (base) with version 2.
  await page.getByLabel("기준 버전").selectOption({ index: 1 });
  await page.getByLabel("비교할 버전").selectOption({ index: 0 });
  await page.getByRole("button", { name: "비교", exact: true }).click();
  const comparison = page.getByTestId("version-comparison");
  await expect(comparison).toContainText("버전 1(6행) → 버전 2(5행): 행 수 -1");
  // Compared on id, region and tag (amount changed its type).
  await expect(comparison.getByText("기준 버전에만 있는 행").locator("xpath=following-sibling::dd")).toHaveText("3개");
  await expect(comparison.getByText("비교할 버전에만 있는 행").locator("xpath=following-sibling::dd")).toHaveText("2개");
  await expect(comparison.getByText("비교한 열: id, region, tag")).toBeVisible();
  const amount = comparison.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "amount" }) });
  await expect(amount).toContainText("자료형 바뀜");
  const memo = comparison.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "memo" }) });
  await expect(memo).toContainText("추가됨");

  // Archive, find it under settings, bring it back.
  await page.getByRole("button", { name: "이 데이터셋 보관" }).click();
  await page.getByRole("button", { name: "보관", exact: true }).click();
  await expect(page).toHaveURL(/\/datasets$/);
  await expect(page.getByRole("link", { name: datasetName })).toHaveCount(0);

  await page.goto("/settings");
  const restore = page.getByRole("button", { name: `‘${datasetName}’ 되돌리기` });
  await expect(restore).toBeVisible();
  await restore.click();
  await expect(page.getByText(`‘${datasetName}’을(를) 되돌렸습니다.`)).toBeVisible();

  await page.goto("/datasets");
  await expect(page.getByRole("link", { name: datasetName }).filter({ visible: true })).toBeVisible();
});
