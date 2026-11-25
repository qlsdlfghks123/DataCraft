import { expect, test, type Page } from "@playwright/test";

import { suffix, xlsxWorkbook } from "../support";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// "지역,금액" and the city names in CP949, the encoding of Korean Excel exports.
const CP949 = {
  region: Buffer.from("c1f6bfaa", "hex"),
  amount: Buffer.from("b1ddbed7", "hex"),
  seoul: Buffer.from("bcadbfef", "hex"),
  busan: Buffer.from("bacebbea", "hex"),
};
// The last row differs per run: identical files are refused as duplicates.
const CP949_CSV = Buffer.concat([
  CP949.region,
  Buffer.from(","),
  CP949.amount,
  Buffer.from("\n"),
  CP949.seoul,
  Buffer.from(",1200\n"),
  CP949.busan,
  Buffer.from(",800\n"),
  Buffer.from(`${suffix},5\n`),
]);

const previewHeading = (page: Page) =>
  page.getByRole("heading", { name: "불러오기 전 미리보기" });
const schema = (page: Page) => page.getByRole("table", { name: "열 목록과 자료형, 결측값 수" });

test("a CSV is previewed before it is imported, with its encoding found from the content", async ({
  page,
}) => {
  const name = `e2e-cp949-${suffix}`;
  await page.goto("/datasets");
  await page.getByLabel("불러올 파일").setInputFiles({
    name: `${name}.csv`,
    mimeType: "text/csv",
    buffer: CP949_CSV,
  });

  // The server read the file as an import would and stored nothing yet.
  await expect(previewHeading(page)).toBeVisible();
  await expect(page.getByText(/3행 · 2열 · CP949 \(파일 내용으로 고름\)\. 아직 저장하지 않았습니다/)).toBeVisible();
  await expect(page.getByLabel("CSV 문자 인코딩")).toHaveValue("cp949");
  const rows = page.getByRole("table", { name: "불러오기 전 처음 3행" });
  await expect(rows).toContainText("서울");
  await expect(rows).toContainText("부산");
  await expect(schema(page).getByRole("row").filter({ hasText: "금액" })).toContainText("정수");

  // Read as UTF-8 the file cannot be imported; the preview says so.
  await page.getByLabel("CSV 문자 인코딩").selectOption("utf-8");
  await expect(page.getByText("미리보기를 만들지 못했습니다")).toBeVisible();
  await page.getByLabel("CSV 문자 인코딩").selectOption("cp949");
  await expect(page.getByText(/3행 · 2열 · CP949\. 아직 저장하지 않았습니다/)).toBeVisible();

  await page.getByRole("button", { name: "불러오기", exact: true }).click();
  await expect(page.getByText(`‘${name}’ 버전 1`)).toBeVisible();
  // Once imported, the preview is gone and the stored version shows the same text.
  await expect(previewHeading(page)).toHaveCount(0);
  await page.getByRole("link", { name: "데이터셋 열기" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByRole("table", { name: "데이터 미리보기" })).toContainText("서울");
});

test("one worksheet of a workbook is picked and imported", async ({ page }) => {
  const name = `e2e-book-${suffix}`;
  const workbook = xlsxWorkbook({
    매출: [
      ["id", "amount"],
      [1, 1200],
      [2, 900],
    ],
    지점: [
      ["store", "city", "staff"],
      ["A", "서울", 12],
      ["B", "부산", 7],
      [suffix, "대구", 3],
    ],
  });
  await page.goto("/datasets");
  await page.getByLabel("불러올 파일").setInputFiles({
    name: `${name}.xlsx`,
    mimeType: XLSX_MIME,
    buffer: workbook,
  });

  // The first sheet is read unless another is picked.
  await expect(page.getByLabel("불러올 시트")).toHaveValue("매출");
  await expect(page.getByText(/2행 · 2열 · ‘매출’ 시트/)).toBeVisible();
  await expect(page.getByText("첫 번째 시트만 불러왔습니다. 나머지 시트 1개는 제외했습니다.")).toBeVisible();
  await expect(page.getByLabel("CSV 문자 인코딩")).toHaveCount(0);

  await page.getByLabel("불러올 시트").selectOption("지점");
  await expect(page.getByText(/3행 · 3열 · ‘지점’ 시트/)).toBeVisible();
  await expect(page.getByText("‘지점’ 시트를 불러왔습니다. 나머지 시트 1개는 제외했습니다.")).toBeVisible();
  await expect(schema(page).getByRole("row").filter({ hasText: "staff" })).toContainText("정수");
  await expect(schema(page).getByRole("row").filter({ hasText: "city" })).toContainText("문자열");

  await page.getByRole("button", { name: "불러오기", exact: true }).click();
  await expect(page.getByText(`‘${name}’ 버전 1`)).toBeVisible();
  await page.getByRole("link", { name: "데이터셋 열기" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  const stored = page.getByRole("table", { name: "데이터 미리보기" });
  await expect(stored).toContainText("대구");
  await expect(stored).not.toContainText("1200");
});
