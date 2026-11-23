import { expect, test, type Locator, type Page } from "@playwright/test";

import { importCsv, suffix } from "../support";

/**
 * The optional AI assistant (ADR-020) end to end, with a fake OpenAI server.
 *
 * Runs only against a stack started with the profile `ai` and
 * tests/e2e/ai.compose.yaml (DATACRAFT_E2E_AI=1, set by the AI stage of
 * scripts/release-check.ps1): the relay there holds a test key and talks to
 * tests/e2e/fake-openai/server.mjs, which proposes `SELECT 1 AS one` in SQL
 * Studio and adds one unconnected "중복 제거" node in the pipeline editor.
 *
 * Checked: what would be sent ("보낼 내용 보기") has no physical table name
 * and no data value; a proposal changes nothing until the user applies it;
 * an applied SQL proposal runs, an applied graph is undone with Ctrl+Z; the
 * browser only ever talks to the app itself.
 */

test.skip(
  process.env.DATACRAFT_E2E_AI !== "1",
  "needs the AI test stack (profile ai with the fake OpenAI server)",
);

/**
 * In every question. The release check looks for it in the api, web and
 * relay logs, which must never contain a question.
 */
const QUESTION_TOKEN = "E2E-AI-QUESTION";
const datasetName = `e2e-ai-${suffix}`;
const pipelineName = `E2E AI 도우미 ${suffix}`;
const outputName = `e2e-ai-result-${suffix}`;
/** Cell values of the dataset: they must never be part of what is sent. */
const DATA_VALUES = ["비밀품목", "987654321"];
const CSV = ["item,amount", `비밀품목-${suffix},987654321`, "다른품목,12", ""].join("\n");

const toggle = (page: Page) => page.getByRole("button", { name: "AI 도우미" }).filter({ visible: true });
const assistantPanel = (page: Page) =>
  page.getByRole("complementary", { name: "AI 도우미" }).filter({ visible: true });
const question = (panel: Locator) => panel.getByRole("textbox", { name: "질문" });
const conversation = (panel: Locator) => panel.getByRole("list", { name: "대화" });
const canvas = (page: Page) => page.getByRole("region", { name: "파이프라인 캔버스" });
const nodeCards = (page: Page) => canvas(page).locator(".react-flow__node");
const settings = (page: Page) => page.getByRole("region", { name: "노드 설정" });
const palette = (page: Page) => page.getByRole("region", { name: "노드 추가" });

async function openAssistant(page: Page): Promise<Locator> {
  await toggle(page).click();
  const panel = assistantPanel(page);
  // The question box is there only when the status is "ready".
  await expect(question(panel)).toBeVisible();
  return panel;
}

/** "보낼 내용 보기": the context names the screen and the dataset, never a value. */
async function expectSafePreview(page: Page, panel: Locator, expected: string[]) {
  await panel.getByRole("button", { name: "보낼 내용 보기" }).click();
  const dialog = page.getByRole("dialog", { name: "보낼 내용" });
  await expect(dialog.getByRole("heading", { name: "지시문" })).toBeVisible();
  const sent = (await dialog.textContent()) ?? "";
  for (const text of [...expected, QUESTION_TOKEN]) {
    expect(sent, `the preview shows ${text}`).toContain(text);
  }
  for (const forbidden of ["ds_", ...DATA_VALUES]) {
    expect(sent, `the preview has no ${forbidden}`).not.toContain(forbidden);
  }
  await dialog.getByRole("button", { name: "닫기" }).click();
  await expect(dialog).toHaveCount(0);
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  // A leave-page confirmation must not stop a navigation of the test.
  page.on("dialog", (dialog) => void dialog.accept());
  // The browser talks to the app only; OpenAI is reached by the relay alone.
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
  (page as Page & { outside?: string[] }).outside = outside;
});

test.afterEach(async ({ page }) => {
  expect((page as Page & { outside?: string[] }).outside ?? []).toEqual([]);
});

test("SQL Studio: a proposed query is checked, put into the editor and run", async ({ page }) => {
  await importCsv(page, datasetName, CSV);
  await page.goto("/sql");
  const panel = await openAssistant(page);
  await question(panel).fill(`${QUESTION_TOKEN} 한 행만 돌려주는 쿼리를 보여줘`);

  await expectSafePreview(page, panel, ["[DataCraft SQL Studio]", "DATASETS_JSON:", datasetName]);

  await panel.getByRole("button", { name: "보내기" }).click();
  await expect(conversation(panel).getByText("테스트 답", { exact: true })).toBeVisible();
  await expect(conversation(panel).getByText("SELECT 1 AS one", { exact: true })).toBeVisible();
  await expect(conversation(panel).getByText(/실행할 수 있는 쿼리입니다/)).toBeVisible();

  // The proposal only replaces the editor text: nothing is checked or run.
  await conversation(panel).getByRole("button", { name: "편집기에 넣기" }).click();
  await expect(page.getByLabel("SQL 쿼리")).toHaveValue("SELECT 1 AS one");
  await expect(page.getByRole("table", { name: "쿼리 결과" })).toHaveCount(0);

  await page.getByRole("button", { name: "실행", exact: true }).click();
  const rows = page.getByRole("table", { name: "쿼리 결과" }).getByRole("row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText("1");
});

test("pipeline editor: a proposed node is applied to the canvas and undone", async ({ page }) => {
  // A small saved pipeline: the dataset straight into a result.
  await page.goto("/pipelines");
  await page.getByLabel("파이프라인 이름").filter({ visible: true }).fill(pipelineName);
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/pipelines\/[0-9a-f-]{36}$/);
  await palette(page).getByRole("button", { name: "데이터 원본", exact: true }).click();
  await settings(page).getByLabel("데이터셋").selectOption({ label: datasetName });
  await palette(page).getByRole("button", { name: "결과 저장", exact: true }).click();
  await settings(page).getByLabel("입력 연결").selectOption({ index: 1 });
  await settings(page).getByLabel("결과 데이터셋 이름").fill(outputName);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByText(/리비전 \d+ · 저장됨/)).toBeVisible();

  // Open the saved pipeline again.
  await page.reload();
  await expect(nodeCards(page)).toHaveCount(2);
  const panel = await openAssistant(page);
  await question(panel).fill(`${QUESTION_TOKEN} 중복 행을 지우는 노드를 넣어줘`);

  await expectSafePreview(page, panel, [
    "[DataCraft pipeline editor]",
    "CURRENT_GRAPH_JSON:",
    datasetName,
  ]);

  await panel.getByRole("button", { name: "보내기" }).click();
  await expect(conversation(panel).getByRole("list", { name: "바뀌는 내용" })).toContainText(
    "노드 1개 추가: 중복 제거",
  );
  // Asking changed nothing on the canvas.
  await expect(nodeCards(page)).toHaveCount(2);
  await expect(nodeCards(page).filter({ hasText: "중복 제거" })).toHaveCount(0);

  await conversation(panel).getByRole("button", { name: "캔버스에 적용" }).click();
  await expect(nodeCards(page)).toHaveCount(3);
  await expect(nodeCards(page).filter({ hasText: "중복 제거" })).toHaveCount(1);
  // Applied as an unsaved change: nothing was saved.
  await expect(page.getByText(/저장하지 않은 변경 있음/)).toBeVisible();

  // One Ctrl+Z puts the canvas from before back.
  await page.keyboard.press("Control+z");
  await expect(nodeCards(page).filter({ hasText: "중복 제거" })).toHaveCount(0);
  await expect(nodeCards(page)).toHaveCount(2);
});
