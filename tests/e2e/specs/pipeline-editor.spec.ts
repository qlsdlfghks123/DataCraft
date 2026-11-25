import { expect, test, type Page } from "@playwright/test";

/** Unique per run so the spec can be repeated against the same stack. */
const suffix = Date.now().toString(36);

// The last row differs per run: identical files are refused as duplicates.
const SALES_CSV = [
  "order_id,region,amount,channel",
  "1,서울,1200,web",
  "2,부산,800,store",
  "3,,,web",
  "4,서울,300,web",
  "5,대구,-50,store",
  "6,부산,450,",
  `7,${suffix},10,web`,
  "",
].join("\n");
const datasetName = `e2e-sales-${suffix}`;
const pipelineName = `E2E 매출 정리 ${suffix}`;
const outputName = `e2e-result-${suffix}`;

async function importCsv(page: Page, name: string, content: string) {
  await page.goto("/datasets");
  await page.getByLabel("불러올 파일").setInputFiles({
    name: `${name}.csv`,
    mimeType: "text/csv",
    buffer: Buffer.from(content, "utf-8"),
  });
  await page.getByRole("button", { name: "불러오기", exact: true }).click();
  await expect(page.getByText(`‘${name}’ 버전 1`)).toBeVisible();
}

const importDataset = (page: Page) => importCsv(page, datasetName, SALES_CSV);

/**
 * The app keeps the previously visited screen mounted but hidden, so a label
 * can exist twice in the DOM. Only the visible field is the one on screen.
 */
const nameField = (page: Page) =>
  page.getByLabel("파이프라인 이름").filter({ visible: true });
const canvas = (page: Page) => page.getByRole("region", { name: "파이프라인 캔버스" });
const settings = (page: Page) => page.getByRole("region", { name: "노드 설정" });
const nodeCards = (page: Page) => canvas(page).locator(".react-flow__node");
const checks = (page: Page) => page.getByRole("table", { name: /노드별 검증 결과/ });
/** The buttons that add a node (other parts of the screen also name node types). */
const palette = (page: Page) => page.getByRole("region", { name: "노드 추가" });
const runHistory = (page: Page) => page.getByRole("table", { name: /최근 실행 기록/ });
/** The card on the canvas that shows ``text`` (a node's summary). */
const node = (page: Page, text: string) => nodeCards(page).filter({ hasText: text });

test("a pipeline is built, saved, reopened and run", async ({ page }) => {
  await importDataset(page);

  // Create the pipeline; the editor opens.
  await page.goto("/pipelines");
  await nameField(page).fill(pipelineName);
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/pipelines\/[0-9a-f-]{36}$/);
  await expect(nameField(page)).toHaveValue(pipelineName);

  // A new pipeline starts as a source connected to a result, both still to
  // be set up: that is not a problem yet.
  await expect(nodeCards(page)).toHaveCount(2);
  await expect(canvas(page).locator(".react-flow__edge")).toHaveCount(1);
  await expect(page.getByText("설정 중 · 남은 설정 1개")).toBeVisible();
  await expect(page.getByText(/문제 \d+개/)).toHaveCount(0);

  // Source: choose the imported dataset.
  await node(page, "데이터셋을 선택하세요").click();
  await settings(page).getByLabel("데이터셋").selectOption({ label: datasetName });
  await expect(settings(page).getByText("행 수 읽는 행 7행")).toBeVisible();

  // Filter: added while the source is selected, it goes between the source
  // and the result, already connected.
  await palette(page).getByRole("button", { name: "행 필터", exact: true }).click();
  await expect(nodeCards(page)).toHaveCount(3);
  await expect(canvas(page).locator(".react-flow__edge")).toHaveCount(2);
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("source_1");
  await settings(page).getByLabel("열", { exact: true }).selectOption("amount");
  await settings(page).getByLabel("조건").selectOption("gte");
  await settings(page).getByLabel("비교 값").fill("0");
  // Rows in and out of the selected node, in its settings and on its card.
  await expect(
    settings(page).getByText("행 수 입력 7행 → 출력 5행 · 2행 줄어듭니다."),
  ).toBeVisible();
  await expect(node(page, "amount 크거나 같음 0")).toContainText("입력 7행 → 출력 5행");

  // Output: name the result.
  await node(page, "이름을 입력하세요").click();
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("filter_1");
  await settings(page).getByLabel("결과 데이터셋 이름").fill(outputName);
  await expect(settings(page).getByText("행 수 입력 5행 → 저장 5행")).toBeVisible();

  await expect(page.getByText("실행 가능")).toBeVisible();

  // The check lists every node in execution order with the columns it produces.
  const checkRows = checks(page).getByRole("row");
  await expect(checkRows).toHaveCount(4);
  await expect(checkRows.nth(1)).toContainText("데이터 원본");
  await expect(checkRows.nth(2)).toContainText("행 필터");
  await expect(checkRows.nth(3)).toContainText("결과 저장");
  await expect(checkRows.nth(3)).toContainText("정상");
  await expect(checkRows.nth(3)).toContainText("amount (정수)");

  // Save, then reload: the same nodes, edges and settings come back.
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByText(/리비전 2 · 저장됨/)).toBeVisible();

  await page.reload();
  await expect(nameField(page)).toHaveValue(pipelineName);
  await expect(nodeCards(page)).toHaveCount(3);
  await expect(canvas(page).locator(".react-flow__edge")).toHaveCount(2);
  await expect(canvas(page).getByText("amount 크거나 같음 0")).toBeVisible();
  await expect(canvas(page).getByText(outputName)).toBeVisible();
  await expect(page.getByText(/리비전 2 · 저장됨/)).toBeVisible();
  await expect(page.getByText("실행 가능")).toBeVisible();

  // The reopened filter still shows its saved settings.
  await canvas(page).getByText("amount 크거나 같음 0").click();
  await expect(settings(page).getByLabel("열", { exact: true })).toHaveValue("amount");
  await expect(settings(page).getByLabel("비교 값")).toHaveValue("0");

  // Run and open the result.
  await page.getByRole("button", { name: "실행", exact: true }).click();
  await expect(page.getByText("실행을 마쳤습니다")).toBeVisible();
  // Seven rows in; the empty amount and the negative amount are filtered out.
  await expect(page.getByText(/결과 5행/)).toBeVisible();
  await page.getByRole("link", { name: "결과 데이터셋 열기" }).click();
  await expect(page.getByRole("heading", { name: outputName })).toBeVisible();
  const preview = page.getByRole("table", { name: "데이터 미리보기" });
  await expect(preview.getByRole("row")).toHaveCount(6);
  await expect(preview.getByText("-50")).toHaveCount(0);
});

test("settings still to make and real problems are told apart, and both block running", async ({
  page,
}) => {
  await page.goto("/pipelines");
  await nameField(page).fill(`E2E 미완성 ${suffix}`);
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/pipelines\/[0-9a-f-]{36}$/);

  // The starter graph: the source waits for a dataset, the result for it.
  await expect(page.getByText("설정 중 · 남은 설정 1개")).toBeVisible();
  await expect(page.getByText(/문제 \d+개/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /실행/ })).toBeDisabled();
  await expect(checks(page).getByRole("row").filter({ hasText: "데이터 원본" })).toContainText(
    "원본 데이터셋을 선택해 주세요.",
  );
  await expect(checks(page).getByRole("row").filter({ hasText: "결과 저장" })).toContainText(
    "앞 단계 설정을 마치면 확인합니다",
  );
  await expect(node(page, "데이터셋을 선택하세요")).toContainText("설정 필요");

  // A second result node is a real problem, and its free input is still to connect.
  await canvas(page).locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
  await palette(page).getByRole("button", { name: "결과 저장", exact: true }).click();
  await expect(nodeCards(page)).toHaveCount(3);
  await expect(page.getByText("문제 1개")).toBeVisible();
  await expect(page.getByText("설정 필요 2개")).toBeVisible();
  await expect(page.getByRole("list", { name: "파이프라인 전체의 문제" })).toContainText(
    "결과 저장 노드는 하나만 둘 수 있습니다.",
  );
  await expect(settings(page).getByText("설정 필요: 입력이 연결되지 않았습니다.")).toBeVisible();

  // Removing it leaves only settings to make again.
  await settings(page).getByRole("button", { name: "노드 삭제" }).click();
  await expect(page.getByText("설정 중 · 남은 설정 1개")).toBeVisible();

  // An unfinished draft can still be saved and comes back after a reload.
  await node(page, "이름을 입력하세요").click();
  await settings(page).getByLabel("결과 데이터셋 이름").fill(`e2e-draft-${suffix}`);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByText(/저장됨/)).toBeVisible();
  await page.reload();
  await expect(nodeCards(page)).toHaveCount(2);
});

test("a node can be removed with the keyboard", async ({ page }) => {
  await page.goto("/pipelines");
  await nameField(page).fill(`E2E 키보드 ${suffix}`);
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/pipelines\/[0-9a-f-]{36}$/);

  await expect(nodeCards(page)).toHaveCount(2);

  // Tab from the canvas tools reaches the nodes, and a focused node shows a
  // focus ring of its own (React Flow removes the outline of focused nodes).
  await canvas(page).locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
  await expect(canvas(page).locator(".react-flow__node.selected")).toHaveCount(0);
  const cardShadow = (index: number) =>
    nodeCards(page).nth(index).locator(":scope > div").evaluate((card) => getComputedStyle(card).boxShadow);
  const unfocused = await cardShadow(0);
  await page.getByRole("button", { name: "화면에 맞추기" }).focus();
  // React Flow puts the connections before the nodes in the tab order.
  await page.keyboard.press("Tab");
  await expect(canvas(page).locator(".react-flow__edge").first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(nodeCards(page).first()).toBeFocused();
  expect(await cardShadow(0)).not.toBe(unfocused);

  // Enter selects the focused node (its settings open) and Delete removes it.
  await page.keyboard.press("Enter");
  await expect(canvas(page).locator(".react-flow__node.selected")).toHaveCount(1);
  await page.keyboard.press("Delete");

  await expect(nodeCards(page)).toHaveCount(1);
  await expect(nodeCards(page).first()).toContainText("결과 저장");
});

test("two datasets are joined and sorted, and the run history keeps the results", async ({
  page,
}) => {
  // The last rows differ per run: identical files are refused as duplicates.
  const ordersName = `e2e-orders-${suffix}`;
  const productsName = `e2e-products-${suffix}`;
  const joinedName = `e2e-joined-${suffix}`;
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

  await page.goto("/pipelines");
  await nameField(page).fill(`E2E 결합 ${suffix}`);
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/pipelines\/[0-9a-f-]{36}$/);

  // Two sources; each shows the name of its dataset so they can be told apart.
  await node(page, "데이터셋을 선택하세요").click();
  await settings(page).getByLabel("데이터셋").selectOption({ label: ordersName });
  // A second source is never connected for the user: it goes below the first.
  await palette(page).getByRole("button", { name: "데이터 원본", exact: true }).click();
  await settings(page).getByLabel("데이터셋").selectOption({ label: productsName });
  await expect(canvas(page).getByText(ordersName)).toBeVisible();
  await expect(canvas(page).getByText(productsName)).toBeVisible();
  await expect(canvas(page).locator(".react-flow__edge")).toHaveCount(1);

  // Join, added behind the orders: the orders are its left input already.
  await node(page, ordersName).click();
  await palette(page).getByRole("button", { name: "결합", exact: true }).click();
  await expect(settings(page).getByLabel("왼쪽 입력 연결")).toHaveValue("source_1");
  await settings(page)
    .getByLabel("오른쪽 입력 연결")
    .selectOption({ label: `데이터 원본 · ${productsName}` });
  await settings(page).getByRole("button", { name: "키 추가" }).click();
  const key = settings(page).getByRole("group", { name: "키 1" });
  await key.getByLabel("왼쪽 열").selectOption("product_id");
  // The right column of the same name is filled in.
  await expect(key.getByLabel("오른쪽 열")).toHaveValue("product_id");
  await expect(settings(page).getByText("행 수 왼쪽 5행 · 오른쪽 3행 → 출력 3행")).toBeVisible();

  // Sort the joined rows, biggest quantity first (added behind the join).
  await palette(page).getByRole("button", { name: "정렬", exact: true }).click();
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("join_1");
  await settings(page).getByRole("button", { name: "정렬 기준 추가" }).click();
  await settings(page).getByLabel("기준 열").selectOption("qty");
  await settings(page).getByLabel("방향").selectOption("desc");

  await node(page, "이름을 입력하세요").click();
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("sort_1");
  await settings(page).getByLabel("결과 데이터셋 이름").fill(joinedName);

  await expect(nodeCards(page)).toHaveCount(5);
  await expect(canvas(page).locator(".react-flow__edge")).toHaveCount(4);
  await expect(page.getByText("실행 가능")).toBeVisible();

  // Automatic layout moves the join between its inputs; one undo puts it back.
  const joinCard = node(page, "안쪽 결합 · product_id");
  const placed = await joinCard.getAttribute("style");
  await page.getByRole("button", { name: "자동 정렬" }).click();
  await expect(palette(page).getByText("노드를 자동으로 정렬했습니다.")).toBeVisible();
  await expect(joinCard).not.toHaveAttribute("style", placed ?? "");
  await page.keyboard.press("Control+z");
  await expect(joinCard).toHaveAttribute("style", placed ?? "");
  await page.getByRole("button", { name: "자동 정렬" }).click();
  await page.getByRole("button", { name: "화면에 맞추기" }).click();
  await expect(nodeCards(page)).toHaveCount(5);
  const joinCheck = checks(page).getByRole("row").filter({ hasText: "안쪽 결합" });
  await expect(joinCheck).toContainText("order_id (정수)");
  await expect(joinCheck).toContainText("price (정수)");
  await expect(page.getByText("아직 실행한 적이 없습니다.")).toBeVisible();

  // Run: the request returns at once and the screen follows the run to its end.
  await page.getByRole("button", { name: "저장 후 실행" }).click();
  await expect(page.getByText("실행을 마쳤습니다")).toBeVisible();
  // Orders 1, 2 and 3 have a product; the order without one and the unknown one do not.
  await expect(page.getByText(/결과 3행 · 리비전 2 · 새 버전으로 저장했습니다/)).toBeVisible();
  await expect(runHistory(page).getByRole("row")).toHaveCount(2);
  await expect(runHistory(page).getByRole("row").nth(1)).toContainText("성공");
  await expect(runHistory(page).getByRole("row").nth(1)).toContainText("3행");

  // Running the unchanged pipeline again adds a run but no new version.
  await page.getByRole("button", { name: "실행", exact: true }).click();
  await expect(page.getByText(/이전 결과와 같아 새 버전을 만들지 않았습니다/)).toBeVisible();
  await expect(runHistory(page).getByRole("row")).toHaveCount(3);

  // The history survives a reload, and the result opens from it.
  await page.reload();
  await expect(runHistory(page).getByRole("row")).toHaveCount(3);
  await expect(canvas(page).getByText("안쪽 결합 · product_id")).toBeVisible();
  await runHistory(page).getByRole("link", { name: "결과 열기" }).first().click();
  await expect(page.getByRole("heading", { name: joinedName })).toBeVisible();
  const preview = page.getByRole("table", { name: "데이터 미리보기" });
  await expect(preview.getByRole("row")).toHaveCount(4);
  await expect(preview.getByRole("row").nth(1)).toContainText("펜");
  await expect(preview.getByRole("row").nth(1).getByRole("cell").nth(3)).toHaveText("5");
});

test("price text is cleaned and cast to numbers, and an unreadable value stops the run when asked", async ({
  page,
}) => {
  const pricesName = `e2e-prices-${suffix}`;
  const cleanName = `e2e-prices-clean-${suffix}`;
  await importCsv(
    page,
    pricesName,
    ["item,price", 'A," 1,200원 "', "B,800원", "C,N/A", `${suffix},50원`, ""].join("\n"),
  );

  await page.goto("/pipelines");
  await nameField(page).fill(`E2E 형변환 ${suffix}`);
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/pipelines\/[0-9a-f-]{36}$/);
  await node(page, "데이터셋을 선택하세요").click();
  await settings(page).getByLabel("데이터셋").selectOption({ label: pricesName });

  // Clean the price text: drop the thousands separator and the currency word.
  await palette(page).getByRole("button", { name: "문자 정리", exact: true }).click();
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("source_1");
  await settings(page).getByRole("checkbox", { name: /^price/ }).check();
  await settings(page).getByLabel("지울 글자").fill(",원");
  await expect(node(page, "열 1개 정리")).toBeVisible();

  // Then read it as whole numbers, stopping on a value that is not one.
  await palette(page).getByRole("button", { name: "형변환", exact: true }).click();
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("clean_text_1");
  await settings(page).getByLabel("열", { exact: true }).selectOption("price");
  await settings(page).getByLabel("바꿀 자료형").selectOption({ label: "정수" });
  await settings(page).getByLabel("바꿀 수 없는 값").selectOption("fail");
  await expect(node(page, "price → 정수")).toBeVisible();

  await node(page, "이름을 입력하세요").click();
  await expect(settings(page).getByLabel("입력 연결")).toHaveValue("cast_1");
  await settings(page).getByLabel("결과 데이터셋 이름").fill(cleanName);
  await expect(page.getByText("실행 가능")).toBeVisible();
  await expect(checks(page).getByRole("row").filter({ hasText: "결과 저장" })).toContainText(
    "price (정수)",
  );

  // "N/A" is not a number: the run stops before storing anything and names it.
  await page.getByRole("button", { name: "저장 후 실행" }).click();
  const failed = page.getByRole("alert").filter({ hasText: "실행에 실패했습니다" });
  await expect(failed).toContainText(
    "‘price’ 열의 값 1개를 바꿀 수 없어 실행을 멈췄습니다(예: ‘N/A’)",
  );

  // Kept as an empty value instead, the run finishes.
  await node(page, "price → 정수").click();
  await settings(page).getByLabel("바꿀 수 없는 값").selectOption("null");
  await page.getByRole("button", { name: "저장 후 실행" }).click();
  await expect(page.getByText("실행을 마쳤습니다")).toBeVisible();
  await expect(page.getByText(/결과 4행/)).toBeVisible();
  await page.getByRole("link", { name: "결과 데이터셋 열기" }).click();
  await expect(page.getByRole("heading", { name: cleanName })).toBeVisible();
  const preview = page.getByRole("table", { name: "데이터 미리보기" });
  await expect(preview.getByRole("row")).toHaveCount(5);
  await expect(preview.getByRole("row").nth(1)).toContainText("1200");
  await expect(preview.getByRole("row").nth(3)).toContainText("null");
});
