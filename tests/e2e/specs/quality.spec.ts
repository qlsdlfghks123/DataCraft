import { expect, test } from "@playwright/test";

import { importCsv, suffix } from "../support";

const datasetName = `e2e-quality-${suffix}`;

// Row 12 repeats row 11; "N/A" keeps qty as text; amount 100 is an IQR outlier.
// The last memo differs per run (identical files are refused as duplicates) and
// is not used by any assertion.
const REFERENCE_CSV = [
  "order_id,region,amount,qty,price,memo",
  "1,서울,1,1,1.5,a",
  "2,부산,2,2,2.5,a",
  "3,서울,3,3,,a",
  "4,대구,4,N/A,4.0,a",
  "5,부산,5,5,2.0,a",
  "6,서울,6,6,3.0,a",
  "7,부산,7,7,3.0,a",
  "8,대구,8,8,1.0,a",
  "9,서울,9,9,2.0,a",
  "10,부산,100,10,2.0,a",
  `11,,,11,,run-${suffix}`,
  `11,,,11,,run-${suffix}`,
  "",
].join("\n");

test("a quality report shows exact numbers, findings and the rules it used", async ({ page }) => {
  await importCsv(page, datasetName, REFERENCE_CSV);
  await page.getByRole("link", { name: "데이터셋 열기" }).click();
  await expect(page.getByRole("heading", { name: datasetName })).toBeVisible();

  const section = page.getByRole("region", { name: "품질 진단" });
  await expect(section.getByText(/아직 이 버전의 진단 결과가 없습니다/)).toBeVisible();
  await section.getByRole("button", { name: "진단 실행" }).click();

  const report = section.getByTestId("quality-report");
  await expect(report).toBeVisible();
  await expect(report.getByText("기준: 이상치 IQR 1.5배 · 빈 값 주의 20% · 형식 혼합 90%", { exact: false })).toBeVisible();

  // One duplicate row of twelve.
  await expect(report.getByText("모든 열의 값이 앞의 행과 같은 행이 1개(8.3%) 있습니다.", { exact: false })).toBeVisible();
  await expect(report.getByText("11행과 같은 행 1개", { exact: false })).toBeVisible();
  // 11 of 12 qty values are integers.
  await expect(
    report.getByText("‘qty’ 열은 값 11개(92%)가 정수 형식이지만 1개가 형식에 맞지 않아", { exact: false }),
  ).toBeVisible();
  await expect(report.getByText("맞지 않는 값 예: ‘N/A’ 1개", { exact: false })).toBeVisible();
  // 3 of 12 prices are empty: at the 20% warning threshold.
  await expect(report.getByText("‘price’ 열의 값 3개(25%)가 비어 있습니다. 주의 기준(20%) 이상입니다.")).toBeVisible();

  // amount: 1..9 and 100 -> Q1 3.25, median 5.5, Q3 7.75, fences -3.5 / 14.5.
  const amount = report.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "amount", exact: true }) });
  await expect(amount).toContainText("3.25");
  await expect(amount).toContainText("5.5");
  await expect(amount).toContainText("7.75");
  await expect(amount).toContainText("14.5");
  await expect(amount).toContainText("범위 -3.5 ~ 14.5 밖 · 아래 0개, 위 1개");
  await expect(report.getByText(/통계적으로 드문 값이라는 뜻이며 오류라는 뜻은 아닙니다/)).toBeVisible();
  await expect(report.getByText("표본을 쓰지 않고 모든 행을 계산합니다.")).toBeVisible();

  // Other rules give another stored report; z = 2 still flags 100 (2.99 sd above the mean).
  await section.getByLabel("이상치 판정 방법").selectOption("zscore");
  await section.getByLabel("Z-점수 기준").fill("2");
  await section.getByRole("button", { name: "진단 실행" }).click();
  await expect(report.getByText("기준: 이상치 Z-점수 2", { exact: false })).toBeVisible();
  await expect(amount).toContainText("아래 0개, 위 1개");

  // Both reports are stored and come back after a reload.
  await page.reload();
  const stored = page.getByRole("region", { name: "품질 진단" }).getByLabel("저장된 진단 결과");
  await expect(stored.locator("option")).toHaveCount(2);
  await expect(page.getByTestId("quality-report").getByText("기준: 이상치 Z-점수 2", { exact: false })).toBeVisible();
  await stored.selectOption({ index: 1 });
  await expect(page.getByTestId("quality-report").getByText("기준: 이상치 IQR 1.5배", { exact: false })).toBeVisible();
});
