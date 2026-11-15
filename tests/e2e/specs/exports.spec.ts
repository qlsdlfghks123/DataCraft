import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { importCsv, suffix } from "../support";

const datasetName = `e2e-export-${suffix}`;

// The last row differs per run: identical files are refused as duplicates.
const SALES_CSV = [
  "order_id,region,amount,note",
  "1,서울,1200,=SUM(A1:A9)",
  "2,부산,-800,+82-10",
  "3,,,@home",
  `4,대구,300,run-${suffix}`,
  "",
].join("\n");

test("a version is exported as CSV and Parquet and downloaded through the app", async ({ page }) => {
  await importCsv(page, datasetName, SALES_CSV);
  await page.getByRole("link", { name: "데이터셋 열기" }).click();
  await expect(page.getByRole("heading", { name: datasetName })).toBeVisible();

  const panel = page.getByRole("heading", { name: "내보내기" }).locator("xpath=ancestor::*[@data-slot='card'][1]");
  await panel.getByRole("button", { name: "파일 만들기" }).click();
  await expect(
    panel.getByText(`‘${datasetName}_v1.csv’ 파일을 만들었습니다. 수식으로 읽힐 수 있는 글자 칸 3개 앞에 작은따옴표(')를 붙였습니다.`),
  ).toBeVisible();

  // The download goes through the same-origin proxy and keeps the server's file name.
  const csvLink = panel.getByRole("link", { name: `${datasetName}_v1.csv 내려받기` });
  const [csvDownload] = await Promise.all([page.waitForEvent("download"), csvLink.click()]);
  expect(csvDownload.suggestedFilename()).toBe(`${datasetName}_v1.csv`);
  const csv = await readFile(await csvDownload.path());
  expect([...csv.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(csv.subarray(3).toString("utf-8")).toBe(
    [
      "order_id,region,amount,note",
      "1,서울,1200,'=SUM(A1:A9)",
      // A negative number is a number: only text cells are guarded.
      "2,부산,-800,'+82-10",
      "3,,,'@home",
      `4,대구,300,run-${suffix}`,
      "",
    ].join("\n"),
  );

  // Asking again reuses the same file.
  await panel.getByRole("button", { name: "파일 만들기" }).click();
  await expect(panel.getByText(`이미 만든 ‘${datasetName}_v1.csv’ 파일이 있어 그대로 씁니다.`, { exact: false })).toBeVisible();

  await panel.getByLabel("Parquet (자료형 그대로)").check();
  await panel.getByRole("button", { name: "파일 만들기" }).click();
  const parquetLink = panel.getByRole("link", { name: `${datasetName}_v1.parquet 내려받기` });
  await expect(parquetLink).toBeVisible();
  const [parquetDownload] = await Promise.all([page.waitForEvent("download"), parquetLink.click()]);
  const parquet = await readFile(await parquetDownload.path());
  // A Parquet file starts and ends with its magic bytes.
  expect(parquet.subarray(0, 4).toString("latin1")).toBe("PAR1");
  expect(parquet.subarray(parquet.length - 4).toString("latin1")).toBe("PAR1");

  // Both files are listed after a reload.
  await page.reload();
  await expect(page.getByRole("link", { name: /내려받기$/ }).filter({ visible: true })).toHaveCount(2);
});
