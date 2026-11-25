import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

import { importCsv, suffix } from "../support";

const ordersName = `e2e-sql-orders-${suffix}`;
const productsName = `e2e-sql-products-${suffix}`;
const manyName = `e2e-sql-many-${suffix}`;
const heavyName = `e2e-sql-heavy-${suffix}`;
/** Names with a hyphen must be quoted in a query. */
const quoted = (name: string) => `"${name}"`;

const editor = (page: Page) => page.getByLabel("SQL 쿼리");
const results = (page: Page) => page.getByRole("region", { name: "결과" });
const resultTable = (page: Page) => page.getByRole("table", { name: "쿼리 결과" });
const runButton = (page: Page) => page.getByRole("button", { name: "실행", exact: true });

async function run(page: Page, sql: string) {
  await editor(page).fill(sql);
  await runButton(page).click();
}

test.describe.configure({ mode: "serial" });

test("a SELECT runs and its result is shown within the row limit", async ({ page }) => {
  await importCsv(
    page,
    ordersName,
    [
      "order_id,product_id,qty",
      "1,10,2",
      "2,20,1",
      "3,20,5",
      "4,,3",
      `5,40,${(Date.now() % 1000) + 1}`,
      "",
    ].join("\n"),
  );
  await importCsv(
    page,
    productsName,
    ["product_id,name,price", "10,공책,1500", "20,펜,500", `30,${suffix},800`, ""].join("\n"),
  );
  const many = ["n,label", ...Array.from({ length: 60 }, (_, i) => `${i + 1},${suffix}-${i}`), ""];
  await importCsv(page, manyName, many.join("\n"));

  await page.goto("/sql");

  // The browser lists the dataset with its columns; an example query is written from it.
  const tables = page.getByRole("region", { name: "사용할 수 있는 데이터셋" });
  await tables.getByText(ordersName).click();
  await expect(tables.getByRole("list", { name: `${ordersName}의 열` })).toContainText("qty");
  await tables.getByRole("button", { name: `${ordersName} 예시 쿼리 쓰기` }).click();
  await expect(editor(page)).toHaveValue(`SELECT *\nFROM ${quoted(ordersName)}\nLIMIT 100`);

  // Ctrl+Enter runs the query.
  await editor(page).press("Control+Enter");
  await expect(resultTable(page).getByRole("row")).toHaveCount(6);
  await expect(results(page).getByText(/5행 · .*읽은 데이터셋/)).toContainText(`${ordersName} v1`);

  // A join with an aggregate over two datasets.
  await run(
    page,
    `SELECT p.name, sum(o.qty) AS total
     FROM ${quoted(ordersName)} o JOIN ${quoted(productsName)} p USING (product_id)
     GROUP BY p.name ORDER BY total DESC`,
  );
  await expect(resultTable(page).getByRole("row")).toHaveCount(3);
  await expect(resultTable(page).getByRole("row").nth(1)).toContainText("펜");
  await expect(resultTable(page).getByRole("row").nth(1)).toContainText("6");

  // "검사만 하기" answers without running.
  await page.getByRole("button", { name: "검사만 하기" }).click();
  await expect(page.getByText(/실행할 수 있는 쿼리입니다/)).toBeVisible();

  // More rows than the chosen limit: the result is cut and says so.
  await page.getByLabel("최대 행 수").selectOption("50");
  await run(page, `SELECT * FROM ${quoted(manyName)} ORDER BY n`);
  await expect(results(page).getByText("결과가 잘렸습니다")).toBeVisible();
  await expect(results(page).getByText(/처음 50행만/)).toBeVisible();
  await expect(resultTable(page).getByRole("row")).toHaveCount(51);
  await page.getByLabel("최대 행 수").selectOption("100");
  await runButton(page).click();
  await expect(resultTable(page).getByRole("row")).toHaveCount(61);
  await expect(results(page).getByText("결과가 잘렸습니다")).toHaveCount(0);
});

test("writes and file reads are refused and change nothing", async ({ page }) => {
  await page.goto("/sql");

  await run(page, `UPDATE ${quoted(ordersName)} SET qty = 0`);
  const refusal = results(page).getByRole("alert");
  await expect(refusal).toContainText("실행할 수 없는 쿼리입니다");
  await expect(refusal).toContainText("거부 사유: SELECT가 아닌 문 (NOT_SELECT)");
  await expect(resultTable(page)).toHaveCount(0);

  await run(page, "SELECT * FROM read_csv_auto('/etc/passwd')");
  await expect(refusal).toContainText("실행할 수 없는 쿼리입니다");
  await expect(refusal).toContainText("TABLE_NOT_ALLOWED");

  await run(page, `SELECT 1; DROP TABLE ${quoted(ordersName)}`);
  await expect(refusal).toContainText("MULTIPLE_STATEMENTS");

  await run(page, `DROP TABLE ${quoted(ordersName)}`);
  await expect(refusal).toContainText("NOT_SELECT");

  // A mistake in an allowed query is explained by the engine's message.
  await run(page, `SELECT nope FROM ${quoted(ordersName)}`);
  await expect(refusal).toContainText("쿼리를 실행하지 못했습니다");
  await expect(refusal).toContainText("nope");

  // The data is exactly as it was.
  await run(page, `SELECT count(*) AS n, sum(qty) > 0 AS has_qty FROM ${quoted(ordersName)}`);
  await expect(resultTable(page).getByRole("row").nth(1)).toContainText("5");
  await expect(resultTable(page).getByRole("row").nth(1)).toContainText("true");
});

test("a long query can be cancelled, and one left running hits the time limit", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Every row has the same key, so the triple self-join below cannot finish in time.
  const heavy = [
    "k,v",
    ...Array.from({ length: 4000 }, (_, i) => `1,${i}`),
    `2,${Date.now() % 100000}`,
    "",
  ];
  await importCsv(page, heavyName, heavy.join("\n"));
  const slow = `SELECT sum(a.v * b.v + c.v)
    FROM ${quoted(heavyName)} a
    JOIN ${quoted(heavyName)} b ON a.k = b.k
    JOIN ${quoted(heavyName)} c ON b.k = c.k`;

  await page.goto("/sql");
  await run(page, slow);
  await expect(results(page).getByText(/쿼리를 실행하는 중입니다/)).toBeVisible();
  await results(page).getByRole("button", { name: "실행 취소" }).click();
  await expect(results(page).getByText("쿼리 실행을 취소했습니다")).toBeVisible();

  // Left alone, the same query is stopped by the server's time limit.
  await runButton(page).click();
  await expect(results(page).getByText("실행 시간 한도를 넘어 중단했습니다")).toBeVisible({
    timeout: 40_000,
  });

  // The app still answers afterwards.
  await run(page, `SELECT count(*) AS n FROM ${quoted(heavyName)}`);
  await expect(resultTable(page).getByRole("row").nth(1)).toContainText("4001");
});

test("a query is saved, put back into the editor, and its whole result is downloaded", async ({
  page,
}) => {
  const name = `e2e-sql-file-${suffix}`;
  const savedName = `메모 ${suffix}`;
  const sql = `SELECT id, note FROM ${quoted(name)} ORDER BY id`;
  await importCsv(page, name, ["id,note", "1,=1+1", "2,plain", "3,@x", `4,${suffix}`, ""].join("\n"));
  await page.goto("/sql");
  await run(page, sql);
  await expect(resultTable(page).getByRole("row")).toHaveCount(5);

  // Keep the query under a name.
  await page.getByLabel("현재 쿼리를 저장할 이름").fill(savedName);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByText(`‘${savedName}’(으)로 저장했습니다.`)).toBeVisible();

  // The whole result as a CSV file, through the same-origin proxy, with the formula guard.
  await results(page).getByRole("button", { name: "CSV로 내보내기" }).click();
  const link = results(page).getByRole("link", { name: /파일 받기/ });
  await expect(link).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe("SQL_결과.csv");
  const csv = await readFile(await download.path());
  expect([...csv.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(csv.subarray(3).toString("utf-8")).toBe(
    ["id,note", "1,'=1+1", "2,plain", "3,'@x", `4,${suffix}`, ""].join("\n"),
  );

  // After a reload the saved query is still there and goes back into the editor.
  await page.reload();
  await editor(page).fill("SELECT 1");
  await page.getByRole("button", { name: `‘${savedName}’ 편집기에 넣기` }).click();
  await expect(editor(page)).toHaveValue(sql);
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expect(editor(page)).toHaveValue("SELECT 1");

  // Deleting asks first.
  await page.getByRole("button", { name: `‘${savedName}’ 지우기` }).click();
  await page.getByRole("button", { name: "지우기", exact: true }).click();
  await expect(page.getByText(`‘${savedName}’을(를) 지웠습니다.`)).toBeVisible();
  await expect(page.getByRole("button", { name: `‘${savedName}’ 편집기에 넣기` })).toHaveCount(0);
});
