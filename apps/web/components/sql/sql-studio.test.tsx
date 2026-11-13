import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SqlStudio } from "@/components/sql/sql-studio";
import { ApiError } from "@/lib/api/client";
import type { Limits, SqlResult, SqlTables, SqlValidation } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  listSqlTables: vi.fn(),
  validateSql: vi.fn(),
  runSql: vi.fn(),
  cancelSql: vi.fn(),
  getLimits: vi.fn(),
}));

vi.mock("@/lib/api/sql", () => ({
  listSqlTables: api.listSqlTables,
  validateSql: api.validateSql,
  runSql: api.runSql,
  cancelSql: api.cancelSql,
}));
vi.mock("@/lib/api/datasets", () => ({ getLimits: api.getLimits }));

const LIMITS = {
  sql_default_rows: 200,
  sql_max_rows: 1000,
  sql_timeout_seconds: 15,
  sql_memory_limit_mb: 512,
  sql_max_concurrent: 2,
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
