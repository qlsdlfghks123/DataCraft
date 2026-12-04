import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ASSISTANT_OPEN_KEY } from "@/components/assistant/assistant-toggle";
import { SqlStudio } from "@/components/sql/sql-studio";
import { ApiError } from "@/lib/api/client";
import type {
  Limits,
  SqlAssistantAnswer,
  SqlAssistantRequest,
  SqlProposal,
  SqlResult,
  SqlTables,
  SqlValidation,
} from "@/lib/types/api";

const api = vi.hoisted(() => ({
  listSqlTables: vi.fn(),
  validateSql: vi.fn(),
  runSql: vi.fn(),
  cancelSql: vi.fn(),
  getLimits: vi.fn(),
  getAssistantStatus: vi.fn(),
  askSql: vi.fn(),
  previewSqlContext: vi.fn(),
  exportSqlResult: vi.fn(),
  listSavedQueries: vi.fn(),
  createSavedQuery: vi.fn(),
  updateSavedQuery: vi.fn(),
  deleteSavedQuery: vi.fn(),
}));

vi.mock("@/lib/api/sql", () => ({
  listSqlTables: api.listSqlTables,
  validateSql: api.validateSql,
  runSql: api.runSql,
  cancelSql: api.cancelSql,
  exportSqlResult: api.exportSqlResult,
  sqlExportDownloadUrl: (id: string) => `/backend/sql/exports/${id}`,
  listSavedQueries: api.listSavedQueries,
  createSavedQuery: api.createSavedQuery,
  updateSavedQuery: api.updateSavedQuery,
  deleteSavedQuery: api.deleteSavedQuery,
}));
vi.mock("@/lib/api/datasets", () => ({ getLimits: api.getLimits }));
vi.mock("@/lib/api/assistant", () => ({
  getAssistantStatus: api.getAssistantStatus,
  askSql: api.askSql,
  previewSqlContext: api.previewSqlContext,
}));

const LIMITS = {
  sql_default_rows: 200,
  sql_max_rows: 1000,
  sql_timeout_seconds: 15,
  sql_memory_limit_mb: 512,
  sql_max_concurrent: 2,
  sql_export_max_rows: 1_000_000,
  export_timeout_seconds: 120,
} as Limits;

const TABLES: SqlTables = {
  tables: [
    {
      name: "orders",
      dataset_id: "d1",
      version_id: "v1",
      version_number: 2,
      row_count: 1234,
      columns: [
        { name: "order_id", type: "integer" },
        { name: "주문 금액", type: "float" },
      ],
    },
    {
      name: "주문 상세",
      dataset_id: "d2",
      version_id: "v2",
      version_number: 1,
      row_count: 3,
      columns: [{ name: "memo", type: "string" }],
    },
  ],
};

function result(overrides: Partial<SqlResult> = {}): SqlResult {
  return {
    query_id: "q",
    columns: [
      { name: "order_id", type: "integer" },
      { name: "note", type: "string" },
    ],
    rows: [
      [1, "<b>굵게</b>"],
      [2, null],
    ],
    row_count: 2,
    truncated: false,
    row_limit: 200,
    duration_ms: 12,
    tables: [{ name: "orders", dataset_id: "d1", version_id: "v1", version_number: 2 }],
    ...overrides,
  };
}

function apiError(status: number, code: string, message: string, details: string[] = []) {
  return new ApiError({
    status,
    code,
    message,
    requestId: "req-9",
    details: details.map((text) => ({ field: null, message: text })),
  });
}

const editor = () => screen.getByLabelText<HTMLTextAreaElement>("SQL 쿼리");
const runButton = () => screen.getByRole<HTMLButtonElement>("button", { name: /^실행( 중…)?$/ });
const results = () => screen.getByRole("region", { name: "결과" });

function type(sql: string) {
  fireEvent.change(editor(), { target: { value: sql } });
}

async function renderStudio() {
  render(<SqlStudio />);
  await screen.findByText("orders");
}

beforeEach(() => {
  api.listSqlTables.mockReset().mockResolvedValue(TABLES);
  api.getLimits.mockReset().mockResolvedValue(LIMITS);
  api.validateSql.mockReset();
  api.runSql.mockReset();
  api.cancelSql.mockReset();
  api.getAssistantStatus.mockReset().mockResolvedValue({ state: "ready", model: "gpt-5.4-mini" });
  api.askSql.mockReset();
  api.previewSqlContext.mockReset();
  api.exportSqlResult.mockReset();
  api.listSavedQueries.mockReset().mockResolvedValue({ items: [] });
  api.createSavedQuery.mockReset();
  api.updateSavedQuery.mockReset();
  api.deleteSavedQuery.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SqlStudio", () => {
  it("lists the datasets with their columns and writes names into the editor", async () => {
    await renderStudio();

    expect(screen.getByText("v2 · 1,234행")).toBeTruthy();
    const columns = screen.getByRole("list", { name: "orders의 열" });
    expect(within(columns).getByText("정수")).toBeTruthy();

    type("SELECT  FROM ");
    editor().setSelectionRange(7, 7);
    fireEvent.click(screen.getByRole("button", { name: "주문 금액 열 이름을 쿼리에 넣기" }));
    expect(editor().value).toBe('SELECT "주문 금액" FROM ');

    editor().setSelectionRange(editor().value.length, editor().value.length);
    fireEvent.click(screen.getByRole("button", { name: "주문 상세 이름을 쿼리에 넣기" }));
    expect(editor().value).toBe('SELECT "주문 금액" FROM "주문 상세"');
  });

  it("offers an example query only while the editor is empty", async () => {
    await renderStudio();
    const example = screen.getByRole<HTMLButtonElement>("button", {
      name: "orders 예시 쿼리 쓰기",
    });

    fireEvent.click(example);

    expect(editor().value).toBe("SELECT *\nFROM orders\nLIMIT 100");
    expect(example.disabled).toBe(true);
  });

  it("cannot run an empty query", async () => {
    await renderStudio();

    expect(runButton().disabled).toBe(true);
    type("   ");
    expect(runButton().disabled).toBe(true);
    fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true });
    expect(api.runSql).not.toHaveBeenCalled();
  });

  it("runs the query and shows the rows as text", async () => {
    api.runSql.mockResolvedValue(result());
    await renderStudio();
    type("SELECT * FROM orders");

    fireEvent.click(runButton());

    const table = await screen.findByRole("table", { name: "쿼리 결과" });
    expect(api.runSql).toHaveBeenCalledWith({
      sql: "SELECT * FROM orders",
      queryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      maxRows: undefined,
    });
    // Markup in the data is shown literally.
    expect(within(table).getByText("<b>굵게</b>")).toBeTruthy();
    expect(table.querySelector("b")).toBeNull();
    expect(
      within(results()).getByText(/2행 · 12ms · 읽은 데이터셋: orders v2/),
    ).toBeTruthy();
    expect(screen.queryByText("결과가 잘렸습니다")).toBeNull();
  });

  it("runs with Ctrl+Enter and sends the chosen row limit", async () => {
    api.runSql.mockResolvedValue(result());
    await renderStudio();
    type("SELECT 1");
    await screen.findByRole("option", { name: "500행" });
    fireEvent.change(screen.getByLabelText("최대 행 수"), { target: { value: "500" } });

    fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true });

    await screen.findByRole("table", { name: "쿼리 결과" });
    expect(api.runSql).toHaveBeenCalledWith(
      expect.objectContaining({ sql: "SELECT 1", maxRows: 500 }),
    );
  });

  it("says when the result was cut off and at what limit", async () => {
    api.runSql.mockResolvedValue(result({ truncated: true, row_limit: 200 }));
    await renderStudio();
    type("SELECT * FROM orders");

    fireEvent.click(runButton());

    expect(await screen.findByText("결과가 잘렸습니다")).toBeTruthy();
    expect(screen.getByText(/처음 200행만\s+표시했습니다/)).toBeTruthy();
    expect(screen.getByText(/최대 행 수를 올리거나\(최대 1,000행\)/)).toBeTruthy();
  });

  it("explains a refused query with its reason", async () => {
    api.runSql.mockRejectedValue(
      apiError(422, "QUERY_DENIED", "SELECT 문만 실행할 수 있습니다.", ["NOT_SELECT"]),
    );
    await renderStudio();
    type("UPDATE orders SET qty = 0");

    fireEvent.click(runButton());

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("실행할 수 없는 쿼리입니다")).toBeTruthy();
    expect(within(alert).getByText("SELECT 문만 실행할 수 있습니다.")).toBeTruthy();
    expect(
      within(alert).getByText(/거부 사유: SELECT가 아닌 문 \(NOT_SELECT\)/),
    ).toBeTruthy();
    expect(screen.queryByRole("table", { name: "쿼리 결과" })).toBeNull();
  });

  it("shows the engine message of a query that failed", async () => {
    api.runSql.mockRejectedValue(
      apiError(400, "QUERY_FAILED", "쿼리를 실행하지 못했습니다.", [
        'Referenced column "nope" not found',
      ]),
    );
    await renderStudio();
    type("SELECT nope FROM orders");

    fireEvent.click(runButton());

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText('Referenced column "nope" not found')).toBeTruthy();
    expect(within(alert).getByText("요청 ID: req-9")).toBeTruthy();
  });

  it("names the time limit when a query ran too long", async () => {
    api.runSql.mockRejectedValue(
      apiError(408, "RESOURCE_LIMIT", "쿼리가 15초 안에 끝나지 않아 중단했습니다."),
    );
    await renderStudio();
    type("SELECT * FROM orders");

    fireEvent.click(runButton());

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("실행 시간 한도를 넘어 중단했습니다")).toBeTruthy();
  });

  it("cancels a running query by its id", async () => {
    let reject: (error: unknown) => void = () => {};
    api.runSql.mockReturnValue(
      new Promise((_resolve, rejectRun) => {
        reject = rejectRun;
      }),
    );
    api.cancelSql.mockResolvedValue({ query_id: "q", cancelled: true });
    await renderStudio();
    type("SELECT * FROM orders");
    fireEvent.click(runButton());

    expect(await screen.findByText(/쿼리를 실행하는 중입니다/)).toBeTruthy();
    expect(screen.getByText(/15초 안에 끝나지 않으면/)).toBeTruthy();
    expect(runButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "실행 취소" }));

    const { queryId } = api.runSql.mock.calls[0][0] as { queryId: string };
    await waitFor(() => expect(api.cancelSql).toHaveBeenCalledWith(queryId));
    expect(await screen.findByText("쿼리를 중단하는 중입니다…")).toBeTruthy();

    // The server ends the run request once the query has stopped.
    reject(apiError(409, "CANCELLED", "쿼리 실행을 취소했습니다."));
    expect(await screen.findByText("쿼리 실행을 취소했습니다")).toBeTruthy();
    expect(runButton().disabled).toBe(false);
  });

  it("checks a query without running it", async () => {
    const verdict: SqlValidation = {
      valid: true,
      reason: null,
      message: null,
      tables: [{ name: "orders", dataset_id: "d1", version_id: "v1", version_number: 2 }],
      row_limit: 200,
    };
    api.validateSql.mockResolvedValue(verdict);
    await renderStudio();
    type("SELECT * FROM orders");

    fireEvent.click(screen.getByRole("button", { name: "검사만 하기" }));

    expect(await screen.findByText(/실행할 수 있는 쿼리입니다/)).toBeTruthy();
    expect(screen.getByText(/읽는 데이터셋: orders v2/)).toBeTruthy();
    expect(api.runSql).not.toHaveBeenCalled();

    // The verdict belongs to the text it was given for.
    type("SELECT * FROM orders WHERE 1 = 1");
    expect(screen.queryByText(/실행할 수 있는 쿼리입니다/)).toBeNull();
  });

  it("shows why a checked query would be refused", async () => {
    const verdict: SqlValidation = {
      valid: false,
      reason: "TABLE_NOT_ALLOWED",
      message: "파일이나 함수는 테이블로 쓸 수 없습니다.",
      tables: [],
      row_limit: 200,
    };
    api.validateSql.mockResolvedValue(verdict);
    await renderStudio();
    type("SELECT * FROM read_csv_auto('x')");

    fireEvent.click(screen.getByRole("button", { name: "검사만 하기" }));

    expect(
      await screen.findByText(
        /실행할 수 없는 쿼리입니다. 파일이나 함수는 테이블로 쓸 수 없습니다. 거부 사유: 허용되지 않은 테이블 참조 \(TABLE_NOT_ALLOWED\)/,
      ),
    ).toBeTruthy();
  });

  it("tells a first-time user to import a dataset", async () => {
    api.listSqlTables.mockResolvedValue({ tables: [] });
    render(<SqlStudio />);

    expect(await screen.findByText(/아직 데이터셋이 없습니다/)).toBeTruthy();
  });
});

const REPLY = "주문 금액 열만 읽습니다.";
const TOO_LONG_TEXT =
  "현재 SQL이 20,000자를 넘어 보낼 수 없습니다. SQL을 줄이거나 '현재 SQL'을 끄고 다시 보내 주세요.";

const PROPOSAL: SqlProposal = {
  sql: 'SELECT "주문 금액" FROM orders',
  valid: true,
  reason: null,
  message: null,
  tables: [{ name: "orders", dataset_id: "d1", version_id: "v1", version_number: 2 }],
};

function sqlAnswer(proposal: SqlProposal | null = PROPOSAL): SqlAssistantAnswer {
  return { reply: REPLY, usage: { input_tokens: 900, output_tokens: 40 }, proposal };
}

const toggle = () => screen.getByRole<HTMLButtonElement>("button", { name: "AI 도우미" });
const panel = () => screen.getByRole("complementary", { name: "AI 도우미" });
const chip = (name: string) => within(panel()).getByRole("button", { name });
const undoButton = () => screen.queryByRole("button", { name: "되돌리기" });

/** The request body of the latest question. */
function lastRequest(): SqlAssistantRequest {
  const call = api.askSql.mock.calls.at(-1);
  expect(call).toBeTruthy();
  return (call as [SqlAssistantRequest, AbortSignal])[0];
}

async function openAssistant() {
  fireEvent.click(toggle());
  await within(panel()).findByLabelText("질문");
}

/** Asks a question in the open panel and waits for the answer to be shown. */
async function askAssistant(question: string) {
  const asked = api.askSql.mock.calls.length;
  fireEvent.change(within(panel()).getByLabelText("질문"), { target: { value: question } });
  fireEvent.click(within(panel()).getByRole("button", { name: "보내기" }));
  await waitFor(() => expect(api.askSql).toHaveBeenCalledTimes(asked + 1));
  await waitFor(() => expect(within(panel()).getAllByText(REPLY).length).toBe(asked + 1));
}

/** The "편집기에 넣기" button of the newest proposal. */
function newestInsertButton(): HTMLButtonElement {
  const buttons = within(panel()).getAllByRole<HTMLButtonElement>("button", {
    name: "편집기에 넣기",
  });
  return buttons[buttons.length - 1];
}

function narrowScreen() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

describe("SqlStudio AI assistant", () => {
  it("opens the assistant beside the editor and gives the keyboard back to the toggle on 닫기", async () => {
    await renderStudio();
    const browser = screen.getByRole("region", { name: "사용할 수 있는 데이터셋" });
    // The datasets and the saved queries share the first column.
    const grid = browser.parentElement?.parentElement;
    expect(grid?.hasAttribute("data-sql-layout")).toBe(true);
    const list = browser.querySelector("ul");
    const header = grid?.firstElementChild;
    // Closed, the layout is the one without the assistant (v1.0.1).
    const closedClasses = {
      grid: "grid grid-cols-[17rem_minmax(0,1fr)] items-start gap-6",
      header: "col-span-2",
      list: "flex flex-col divide-y divide-border overflow-hidden rounded-2xl border border-border/60 bg-card",
    };
    const classes = () => ({
      grid: grid?.className,
      header: header?.className,
      list: list?.className,
    });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(classes()).toEqual(closedClasses);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");

    await openAssistant();

    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    // Docked (from 1280px only), the screen leaves the page column like the
    // pipeline editor; the datasets go above the editor below 1536px, so the
    // editor stays wide, and beside it again from there.
    const docked = grid?.className.split(" ") ?? [];
    for (const name of [
      "xl:w-[calc(100cqw-4rem)]",
      "xl:max-w-[104rem]",
      "xl:self-center",
      "xl:grid-cols-[minmax(0,1fr)_24rem]",
      "xl:grid-rows-[auto_auto_1fr]",
      "2xl:grid-cols-[15rem_minmax(0,1fr)_24rem]",
      "2xl:grid-rows-[auto_1fr]",
    ]) {
      expect(docked).toContain(name);
    }
    expect(header?.className.split(" ")).toEqual(["col-span-2", "xl:col-span-1", "2xl:col-span-2"]);
    expect(list?.className).toContain("xl:max-h-60");
    expect(list?.className).toContain("2xl:max-h-none");
    // The panel fills the right column from the top at both widths.
    const panelClasses = panel().className.split(" ");
    for (const name of [
      "xl:col-start-2",
      "xl:row-span-3",
      "xl:row-start-1",
      "2xl:col-start-3",
      "2xl:row-span-2",
      "2xl:row-start-1",
    ]) {
      expect(panelClasses).toContain(name);
    }
    expect(grid?.contains(panel())).toBe(true);
    expect(window.localStorage.getItem(ASSISTANT_OPEN_KEY)).toBe("true");

    const close = within(panel()).getByRole("button", { name: "닫기" });
    close.focus();
    fireEvent.click(close);

    expect(screen.queryByRole("complementary")).toBeNull();
    expect(classes()).toEqual(closedClasses);
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
    expect(window.localStorage.getItem(ASSISTANT_OPEN_KEY)).toBe("false");
  });

  it("gives the keyboard back to the toggle when the sheet closes on a narrow window", async () => {
    narrowScreen();
    window.localStorage.setItem(ASSISTANT_OPEN_KEY, "true");
    await renderStudio();
    const sheet = await screen.findByRole("dialog", { name: "AI 도우미" });

    const close = within(sheet).getByRole("button", { name: "닫기" });
    close.focus();
    fireEvent.click(close);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
  });

  it("sends the context the chips allow", async () => {
    api.validateSql.mockResolvedValue({
      valid: false,
      reason: "TABLE_NOT_ALLOWED",
      message: "파일이나 함수는 테이블로 쓸 수 없습니다.",
      tables: [],
      row_limit: 200,
    } satisfies SqlValidation);
    api.askSql.mockResolvedValue(sqlAnswer());
    await renderStudio();
    type("SELECT * FROM read_csv_auto('x')");
    fireEvent.click(screen.getByRole("button", { name: "검사만 하기" }));
    await screen.findByText(/실행할 수 없는 쿼리입니다/);
    await openAssistant();

    for (const name of ["데이터셋 열 정보", "현재 SQL", "마지막 오류"]) {
      expect(chip(name).getAttribute("aria-pressed")).toBe("true");
    }
    fireEvent.click(chip("현재 SQL"));
    expect(chip("현재 SQL").getAttribute("aria-pressed")).toBe("false");
    await askAssistant("왜 안 되나요?");

    expect(lastRequest()).toEqual({
      question: "왜 안 되나요?",
      history: [],
      current_sql: "",
      include_current_sql: false,
      include_columns: true,
      include_last_error: true,
      last_error:
        "검사 결과: 실행할 수 없는 쿼리입니다. 파일이나 함수는 테이블로 쓸 수 없습니다. 거부 사유: 허용되지 않은 테이블 참조 (TABLE_NOT_ALLOWED)",
    });
    expect(api.askSql.mock.calls[0][1]).toBeInstanceOf(AbortSignal);

    fireEvent.click(chip("현재 SQL"));
    fireEvent.click(chip("데이터셋 열 정보"));
    fireEvent.click(chip("마지막 오류"));
    await askAssistant("다시 써 주세요");

    expect(lastRequest()).toEqual({
      question: "다시 써 주세요",
      history: [
        { role: "user", text: "왜 안 되나요?" },
        { role: "assistant", text: REPLY, sql: PROPOSAL.sql },
      ],
      current_sql: "SELECT * FROM read_csv_auto('x')",
      include_current_sql: true,
      include_columns: false,
      include_last_error: false,
      last_error: null,
    });
  });

  it("sends the app's own message of a run error, never the engine's, until a run works", async () => {
    // The engine's message can quote a cell value; it stays on screen only.
    api.runSql.mockRejectedValueOnce(
      apiError(400, "QUERY_FAILED", "쿼리를 실행하지 못했습니다. 열 이름과 자료형을 확인해 주세요.", [
        "Conversion Error: Could not convert string 'Kim Minsu' to INT32",
      ]),
    );
    api.askSql.mockResolvedValue(sqlAnswer(null));
    await renderStudio();
    type("SELECT CAST(memo AS INTEGER) FROM orders");
    fireEvent.click(runButton());
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/Kim Minsu/)).toBeTruthy();
    await openAssistant();

    await askAssistant("고쳐 주세요");

    expect(lastRequest().last_error).toBe(
      "실행 오류(QUERY_FAILED): 쿼리를 실행하지 못했습니다. 열 이름과 자료형을 확인해 주세요.",
    );
    expect(JSON.stringify(api.askSql.mock.calls)).not.toContain("Kim Minsu");

    api.runSql.mockResolvedValueOnce(result());
    fireEvent.click(runButton());
    await screen.findByRole("table", { name: "쿼리 결과" });
    await askAssistant("이제 됐나요?");

    expect(lastRequest().last_error).toBeNull();
  });

  it("sends a refused run with its reason", async () => {
    api.runSql.mockRejectedValue(
      apiError(422, "QUERY_DENIED", "SELECT 문만 실행할 수 있습니다.", ["NOT_SELECT"]),
    );
    api.askSql.mockResolvedValue(sqlAnswer(null));
    await renderStudio();
    type("UPDATE orders SET qty = 0");
    fireEvent.click(runButton());
    await screen.findByRole("alert");
    await openAssistant();

    await askAssistant("왜 안 되나요?");

    expect(lastRequest().last_error).toBe(
      "실행 오류(QUERY_DENIED): SELECT 문만 실행할 수 있습니다. 거부 사유: SELECT가 아닌 문 (NOT_SELECT)",
    );
  });

  it("sends the last error only while the editor holds the SQL it was about", async () => {
    api.runSql.mockRejectedValue(
      apiError(400, "QUERY_FAILED", "쿼리를 실행하지 못했습니다. 열 이름과 자료형을 확인해 주세요."),
    );
    api.askSql.mockResolvedValue(sqlAnswer());
    await renderStudio();
    type("SELECT nope FROM orders");
    fireEvent.click(runButton());
    await screen.findByRole("alert");
    await openAssistant();
    await askAssistant("고쳐 주세요");
    expect(lastRequest().last_error).toBe(
      "실행 오류(QUERY_FAILED): 쿼리를 실행하지 못했습니다. 열 이름과 자료형을 확인해 주세요.",
    );

    // The proposal replaces the SQL: the error was not about it.
    fireEvent.click(newestInsertButton());
    await askAssistant("이건 어때요?");
    expect(lastRequest()).toMatchObject({
      current_sql: PROPOSAL.sql,
      include_last_error: true,
      last_error: null,
    });

    // Back to the SQL that failed: its error goes with it again.
    fireEvent.click(undoButton() as HTMLButtonElement);
    await askAssistant("다시 볼까요?");
    expect(lastRequest()).toMatchObject({
      current_sql: "SELECT nope FROM orders",
      last_error:
        "실행 오류(QUERY_FAILED): 쿼리를 실행하지 못했습니다. 열 이름과 자료형을 확인해 주세요.",
    });

    type("SELECT nope FROM orders LIMIT 1");
    await askAssistant("고쳤어요");
    expect(lastRequest().last_error).toBeNull();
  });

  it("cuts a long error to the length the server accepts", async () => {
    api.runSql.mockRejectedValue(apiError(400, "QUERY_FAILED", "가".repeat(3000)));
    api.askSql.mockResolvedValue(sqlAnswer(null));
    await renderStudio();
    type("SELECT 1");
    fireEvent.click(runButton());
    await screen.findByRole("alert");
    await openAssistant();

    await askAssistant("왜요?");

    const sent = lastRequest().last_error ?? "";
    expect(sent.startsWith("실행 오류(QUERY_FAILED): 가가")).toBe(true);
    expect(sent.length).toBe(1000);
  });

  it("does not send SQL longer than the server accepts, and says how to go on", async () => {
    api.askSql.mockResolvedValue(sqlAnswer(null));
    await renderStudio();
    type("x".repeat(20_001));
    await openAssistant();

    fireEvent.change(within(panel()).getByLabelText("질문"), { target: { value: "줄여 주세요" } });
    fireEvent.click(within(panel()).getByRole("button", { name: "보내기" }));

    const alert = await within(panel()).findByRole("alert");
    expect(within(alert).getByText("답을 받지 못했습니다")).toBeTruthy();
    expect(within(alert).getByText(TOO_LONG_TEXT)).toBeTruthy();
    expect(api.askSql).not.toHaveBeenCalled();

    fireEvent.click(within(panel()).getByRole("button", { name: "보낼 내용 보기" }));
    const dialog = await screen.findByRole("dialog", { name: "보낼 내용" });
    expect(await within(dialog).findByText(TOO_LONG_TEXT)).toBeTruthy();
    expect(api.previewSqlContext).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Without the SQL the question can go.
    fireEvent.click(chip("현재 SQL"));
    await askAssistant("줄여 주세요");
    expect(lastRequest()).toMatchObject({ current_sql: "", include_current_sql: false });
  });

  it("previews exactly what a question would send", async () => {
    api.previewSqlContext.mockResolvedValue({
      instructions: "[DataCraft SQL Studio]",
      messages: [{ role: "user", content: "QUESTION:\n\"합계\"" }],
      schema_name: "sql_answer",
    });
    await renderStudio();
    type("SELECT 1");
    await openAssistant();
    fireEvent.click(chip("데이터셋 열 정보"));
    fireEvent.change(within(panel()).getByLabelText("질문"), { target: { value: "합계" } });

    fireEvent.click(within(panel()).getByRole("button", { name: "보낼 내용 보기" }));

    await screen.findByRole("dialog", { name: "보낼 내용" });
    expect(api.previewSqlContext).toHaveBeenCalledWith({
      question: "합계",
      history: [],
      current_sql: "SELECT 1",
      include_current_sql: true,
      include_columns: false,
      include_last_error: true,
      last_error: null,
    });
    expect(api.askSql).not.toHaveBeenCalled();
  });

  it("puts a proposal into the editor without checking or running it, and can undo that", async () => {
    api.askSql.mockResolvedValue(sqlAnswer());
    await renderStudio();
    type("SELECT 1");
    await openAssistant();
    await askAssistant("주문 금액만 보여 주세요");
    expect(within(panel()).getByText(/실행할 수 있는 쿼리입니다/)).toBeTruthy();
    expect(undoButton()).toBeNull();

    fireEvent.click(newestInsertButton());

    expect(editor().value).toBe('SELECT "주문 금액" FROM orders');
    expect(undoButton()).toBeTruthy();
    // Putting it in the editor is all: nothing is checked or run.
    await act(async () => {});
    expect(api.runSql).not.toHaveBeenCalled();
    expect(api.validateSql).not.toHaveBeenCalled();
    expect(screen.queryByText(/쿼리를 실행하는 중입니다/)).toBeNull();

    fireEvent.click(undoButton() as HTMLButtonElement);

    expect(editor().value).toBe("SELECT 1");
    expect(undoButton()).toBeNull();
    expect(document.activeElement).toBe(editor());
    expect(api.runSql).not.toHaveBeenCalled();
  });

  it("removes a check verdict that was about the replaced SQL", async () => {
    api.validateSql.mockResolvedValue({
      valid: true,
      reason: null,
      message: null,
      tables: [{ name: "orders", dataset_id: "d1", version_id: "v1", version_number: 2 }],
      row_limit: 200,
    } satisfies SqlValidation);
    api.askSql.mockResolvedValue(sqlAnswer());
    await renderStudio();
    type("SELECT 1");
    fireEvent.click(screen.getByRole("button", { name: "검사만 하기" }));
    const editorRegion = screen.getByRole("region", { name: "쿼리 편집기" });
    expect(await within(editorRegion).findByText(/실행할 수 있는 쿼리입니다/)).toBeTruthy();
    await openAssistant();
    await askAssistant("주문 금액만 보여 주세요");

    fireEvent.click(newestInsertButton());

    expect(within(editorRegion).queryByText(/실행할 수 있는 쿼리입니다/)).toBeNull();
    expect(api.validateSql).toHaveBeenCalledTimes(1);
  });

  it("stops offering 되돌리기 once the editor is edited", async () => {
    api.askSql.mockResolvedValue(sqlAnswer());
    await renderStudio();
    type("SELECT 1");
    await openAssistant();
    await askAssistant("주문 금액만 보여 주세요");
    fireEvent.click(newestInsertButton());
    expect(undoButton()).toBeTruthy();

    type('SELECT "주문 금액" FROM orders LIMIT 5');

    expect(undoButton()).toBeNull();
    expect(editor().value).toBe('SELECT "주문 금액" FROM orders LIMIT 5');
  });

  it("undoes only the latest proposal put into the editor", async () => {
    api.askSql
      .mockResolvedValueOnce(sqlAnswer())
      .mockResolvedValueOnce(sqlAnswer({ ...PROPOSAL, sql: "SELECT order_id FROM orders" }));
    await renderStudio();
    type("SELECT 1");
    await openAssistant();
    await askAssistant("주문 금액만");
    fireEvent.click(newestInsertButton());
    await askAssistant("주문 번호만");
    fireEvent.click(newestInsertButton());
    expect(editor().value).toBe("SELECT order_id FROM orders");

    fireEvent.click(undoButton() as HTMLButtonElement);

    expect(editor().value).toBe('SELECT "주문 금액" FROM orders');
    expect(undoButton()).toBeNull();
  });

  it("lets a refused proposal be put into the editor to fix it", async () => {
    api.askSql.mockResolvedValue(
      sqlAnswer({
        sql: "DELETE FROM orders",
        valid: false,
        reason: "NOT_SELECT",
        message: "SELECT 문만 실행할 수 있습니다.",
        tables: [],
      }),
    );
    await renderStudio();
    await openAssistant();
    await askAssistant("주문을 지워 주세요");
    expect(
      within(panel()).getByText(
        "실행할 수 없는 쿼리입니다. SELECT 문만 실행할 수 있습니다. 거부 사유: SELECT가 아닌 문 (NOT_SELECT)",
      ),
    ).toBeTruthy();

    fireEvent.click(newestInsertButton());

    expect(editor().value).toBe("DELETE FROM orders");
    expect(undoButton()).toBeTruthy();
    await act(async () => {});
    expect(api.runSql).not.toHaveBeenCalled();
    expect(api.validateSql).not.toHaveBeenCalled();
  });

  it("shows no card when the answer has no proposal", async () => {
    api.askSql.mockResolvedValue(sqlAnswer(null));
    await renderStudio();
    await openAssistant();

    await askAssistant("SQL이 뭔가요?");

    expect(within(panel()).queryByRole("button", { name: "편집기에 넣기" })).toBeNull();
  });
});

const SAVED = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "월별 매출",
  sql: "SELECT month, SUM(amount)\nFROM orders\nGROUP BY 1",
  created_at: "2026-11-25T03:00:00Z",
  updated_at: "2026-11-25T03:10:00Z",
};
const savedList = () => screen.getByRole("list", { name: "저장한 쿼리 목록" });
const nameField = () => screen.getByLabelText<HTMLInputElement>("현재 쿼리를 저장할 이름");

describe("SqlStudio saved queries (T33)", () => {
  it("puts a saved query into the editor without running it, and can undo that", async () => {
    api.listSavedQueries.mockResolvedValue({ items: [SAVED] });
    await renderStudio();
    type("SELECT 1");

    const item = await within(await screen.findByRole("list", { name: "저장한 쿼리 목록" })).findByText(
      "월별 매출",
    );
    expect(item).toBeTruthy();
    expect(savedList().textContent).toContain("SELECT month, SUM(amount)");
    fireEvent.click(screen.getByRole("button", { name: "‘월별 매출’ 편집기에 넣기" }));

    expect(editor().value).toBe(SAVED.sql);
    expect(screen.getByText("저장한 쿼리 ‘월별 매출’을(를) 넣었습니다.")).toBeTruthy();
    expect(api.runSql).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    expect(editor().value).toBe("SELECT 1");
  });

  it("saves the editor's text under a name and then overwrites it", async () => {
    api.createSavedQuery.mockResolvedValue({ ...SAVED, sql: "SELECT 1" });
    api.updateSavedQuery.mockResolvedValue({ ...SAVED, sql: "SELECT 2" });
    await renderStudio();
    await screen.findByText(/아직 저장한 쿼리가 없습니다/);
    const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "저장" });

    fireEvent.change(nameField(), { target: { value: "월별 매출" } });
    expect(save().disabled).toBe(true);
    type("SELECT 1");
    fireEvent.click(save());

    await screen.findByText("‘월별 매출’(으)로 저장했습니다.");
    expect(api.createSavedQuery).toHaveBeenCalledWith({ name: "월별 매출", sql: "SELECT 1" });
    expect(nameField().value).toBe("");
    // The list is read again.
    await waitFor(() => expect(api.listSavedQueries).toHaveBeenCalledTimes(2));

    type("SELECT 2");
    fireEvent.click(screen.getByRole("button", { name: "‘월별 매출’에 덮어쓰기" }));
    await screen.findByText("‘월별 매출’에 현재 쿼리를 덮어썼습니다.");
    expect(api.updateSavedQuery).toHaveBeenCalledWith(SAVED.id, {
      name: "월별 매출",
      sql: "SELECT 2",
    });
  });

  it("shows why a query could not be saved", async () => {
    api.createSavedQuery.mockRejectedValue(
      apiError(409, "CONFLICT", "‘월별 매출’ 이름의 저장한 쿼리가 이미 있습니다."),
    );
    await renderStudio();
    type("SELECT 1");
    fireEvent.change(nameField(), { target: { value: "월별 매출" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));

    await screen.findByText("쿼리를 저장하지 못했습니다");
    expect(screen.getByText("‘월별 매출’ 이름의 저장한 쿼리가 이미 있습니다.")).toBeTruthy();
    expect(nameField().value).toBe("월별 매출");
  });

  it("asks before deleting a saved query", async () => {
    api.listSavedQueries.mockResolvedValue({ items: [SAVED] });
    api.deleteSavedQuery.mockResolvedValue(undefined);
    await renderStudio();
    fireEvent.click(await screen.findByRole("button", { name: "‘월별 매출’ 지우기" }));

    expect(screen.getByText("‘월별 매출’을(를) 지울까요? 되돌릴 수 없습니다.")).toBeTruthy();
    expect(api.deleteSavedQuery).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(screen.queryByText(/지울까요/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "‘월별 매출’ 지우기" }));
    fireEvent.click(screen.getByRole("button", { name: "지우기" }));
    await screen.findByText("‘월별 매출’을(를) 지웠습니다.");
    expect(api.deleteSavedQuery).toHaveBeenCalledWith(SAVED.id);
  });
});

const EXPORTED = {
  id: "22222222-2222-4222-8222-222222222222",
  format: "csv" as const,
  file_name: "SQL_결과.csv",
  size_bytes: 2048,
  row_count: 5000,
  column_count: 2,
  guarded_cells: 3,
  duration_ms: 40,
  expires_at: "2026-11-25T04:00:00Z",
};

async function runQuery(sql: string) {
  type(sql);
  fireEvent.click(runButton());
  await within(results()).findByText(/2행 · 12ms/);
}

describe("SqlStudio result files (T33)", () => {
  beforeEach(() => {
    api.runSql.mockResolvedValue(result());
  });

  it("exports the query that produced the result, not the editor's newer text", async () => {
    api.exportSqlResult.mockResolvedValue(EXPORTED);
    await renderStudio();
    await runQuery("SELECT * FROM orders");
    type("SELECT 1");

    expect(within(results()).getByText(/최대 1,000,000행/)).toBeTruthy();
    fireEvent.click(within(results()).getByRole("button", { name: "CSV로 내보내기" }));

    const link = await within(results()).findByRole("link", { name: /파일 받기/ });
    const request = api.exportSqlResult.mock.calls[0][0];
    expect(request.sql).toBe("SELECT * FROM orders");
    expect(request.format).toBe("csv");
    expect(request.queryId).not.toBe(api.runSql.mock.calls[0][0].queryId);
    expect(link.getAttribute("href")).toBe(`/backend/sql/exports/${EXPORTED.id}`);
    expect(within(results()).getByText(/5,000행 · 2열 · 2 KB/)).toBeTruthy();
    expect(within(results()).getByText(/글자 3칸 앞에 작은따옴표/)).toBeTruthy();
    expect(within(results()).getByText(/까지 받을 수 있습니다/)).toBeTruthy();
  });

  it("cancels an export through the query's cancel endpoint", async () => {
    let reject: (reason: unknown) => void = () => {};
    api.exportSqlResult.mockReturnValue(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    api.cancelSql.mockResolvedValue({ query_id: "x", cancelled: true });
    await renderStudio();
    await runQuery("SELECT * FROM orders");
    fireEvent.click(within(results()).getByRole("button", { name: "Parquet로 내보내기" }));

    await within(results()).findByText(/Parquet 파일을 만드는 중입니다/);
    expect(within(results()).getByText(/120초 안에 끝나지 않으면/)).toBeTruthy();
    expect(
      within(results()).getByRole<HTMLButtonElement>("button", { name: "CSV로 내보내기" }).disabled,
    ).toBe(true);
    fireEvent.click(within(results()).getByRole("button", { name: "내보내기 취소" }));
    const exportId = api.exportSqlResult.mock.calls[0][0].queryId;
    await waitFor(() => expect(api.cancelSql).toHaveBeenCalledWith(exportId));

    await act(async () => reject(apiError(409, "CANCELLED", "내보내기를 취소했습니다.")));
    expect(within(results()).getByText("내보내기를 취소했습니다. 만들던 파일은 지웠습니다.")).toBeTruthy();
  });

  it("shows why a file was not made", async () => {
    api.exportSqlResult.mockRejectedValue(
      apiError(413, "RESOURCE_LIMIT", "결과가 1,000,000행을 넘어 내보내지 않았습니다."),
    );
    await renderStudio();
    await runQuery("SELECT * FROM orders");
    fireEvent.click(within(results()).getByRole("button", { name: "CSV로 내보내기" }));

    await within(results()).findByText("결과를 내보내지 못했습니다");
    expect(within(results()).getByText("결과가 1,000,000행을 넘어 내보내지 않았습니다.")).toBeTruthy();
  });

  it("forgets the file of an earlier run", async () => {
    api.exportSqlResult.mockResolvedValue(EXPORTED);
    await renderStudio();
    await runQuery("SELECT * FROM orders");
    fireEvent.click(within(results()).getByRole("button", { name: "CSV로 내보내기" }));
    await within(results()).findByRole("link", { name: /파일 받기/ });

    api.runSql.mockResolvedValue(result({ duration_ms: 13 }));
    type("SELECT order_id FROM orders");
    fireEvent.click(runButton());
    await within(results()).findByText(/2행 · 13ms/);

    expect(within(results()).queryByRole("link", { name: /파일 받기/ })).toBeNull();
  });
});
