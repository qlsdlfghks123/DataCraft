import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import {
  AssistantPanel,
  type AssistantAnswer,
  type AssistantPanelProps,
  type ContextChip,
} from "@/components/assistant/assistant-panel";
import { ApiError } from "@/lib/api/client";
import { saveConversation } from "@/lib/assistant/conversation";
import type { AssistantStatus, AssistantTurn, ContextPreview } from "@/lib/types/api";

const api = vi.hoisted(() => ({ getAssistantStatus: vi.fn() }));

vi.mock("@/lib/api/assistant", () => ({ getAssistantStatus: api.getAssistantStatus }));

const READY: AssistantStatus = { state: "ready", model: "gpt-5.4-mini" };
const OFF_TEXT = "AI 도우미가 꺼져 있습니다. 켜는 방법은 README의 'AI 도우미' 절을 보세요.";
const NO_KEY_TEXT = "OpenAI API 키가 설정되지 않았습니다.";
const SQL_KEY = "datacraft:assistant:sql";

const CHIPS: ContextChip[] = [
  { id: "columns", label: "데이터셋 열 정보", on: true },
  { id: "sql", label: "현재 SQL", on: false },
  { id: "graph", label: "현재 그래프", on: true, locked: true },
];

function answer(overrides: Partial<AssistantAnswer> = {}): AssistantAnswer {
  return {
    reply: "월 단위로 묶어 합계를 냅니다.",
    usage: { input_tokens: 1200, output_tokens: 45 },
    sql: 'SELECT 1 FROM "승객"',
    payload: "proposal-1",
    ...overrides,
  };
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

type Ask = AssistantPanelProps["ask"];
type Preview = AssistantPanelProps["preview"];

/** An `ask` that never answers on its own and fails as fetch does when aborted. */
function waitingAsk(): Mock<Ask> {
  return vi.fn<Ask>(
    (_question: string, _history: AssistantTurn[], signal: AbortSignal) =>
      new Promise<AssistantAnswer>((_resolve, reject) => {
        signal.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      }),
  );
}

type PanelOverrides = Partial<Omit<AssistantPanelProps, "ask" | "preview">> & {
  ask?: Mock<Ask>;
  preview?: Mock<Preview>;
};

function renderPanel(overrides: PanelOverrides = {}) {
  const handlers = {
    ask: overrides.ask ?? vi.fn<Ask>(async () => answer()),
    preview:
      overrides.preview ??
      vi.fn<Preview>(
        async (): Promise<ContextPreview> => ({
          instructions: "[DataCraft SQL Studio]\n규칙",
          messages: [{ role: "user", content: "QUESTION:\n\"역별 합계\"" }],
          schema_name: "sql_answer",
        }),
      ),
    renderProposal: vi.fn((value: AssistantAnswer) => <p>제안 카드 {String(value.payload)}</p>),
    onToggleChip: vi.fn(),
    onClose: vi.fn(),
  };
  const element = (changes: Partial<AssistantPanelProps> = {}) => (
    <AssistantPanel open scope="sql" chips={CHIPS} {...overrides} {...handlers} {...changes} />
  );
  const view = render(element());
  /** Renders the same panel again with some props changed (open, scope). */
  const rerender = (changes: Partial<AssistantPanelProps>) => view.rerender(element(changes));
  return { ...handlers, view, rerender };
}

async function questionBox(): Promise<HTMLTextAreaElement> {
  return (await screen.findByLabelText("질문")) as HTMLTextAreaElement;
}

async function ask(text: string) {
  const box = await questionBox();
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  return box;
}

function liveRegion(): HTMLElement {
  const region = document.querySelector<HTMLElement>('[aria-live="polite"]');
  expect(region).toBeTruthy();
  return region as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getAssistantStatus.mockResolvedValue(READY);
});

afterEach(() => {
  // vitest.setup.ts clears localStorage and sessionStorage.
  vi.unstubAllGlobals();
});

describe("AssistantPanel status", () => {
  it("shows how to turn the assistant on instead of the input when it is off", async () => {
    api.getAssistantStatus.mockResolvedValue({ state: "off", model: null });
    renderPanel();

    expect(await screen.findByText(OFF_TEXT)).toBeTruthy();
    expect(screen.queryByLabelText("질문")).toBeNull();
    expect(screen.queryByRole("button", { name: "보내기" })).toBeNull();
  });

  it("says that the API key is missing instead of the input", async () => {
    api.getAssistantStatus.mockResolvedValue({ state: "not_configured", model: null });
    renderPanel();

    expect(await screen.findByText(NO_KEY_TEXT)).toBeTruthy();
    expect(screen.queryByLabelText("질문")).toBeNull();
  });

  it("shows the model and the input when the assistant is ready", async () => {
    renderPanel();

    expect(await questionBox()).toBeTruthy();
    expect(screen.getByText(/gpt-5\.4-mini/)).toBeTruthy();
    expect(screen.queryByText(OFF_TEXT)).toBeNull();
  });

  it("lets the user retry when the status cannot be read", async () => {
    api.getAssistantStatus.mockRejectedValueOnce(
      new ApiError({ status: 0, code: "NETWORK", message: "서버에 연결할 수 없습니다." }),
    );
    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("서버에 연결할 수 없습니다.");
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));

    expect(await questionBox()).toBeTruthy();
  });
});

describe("AssistantPanel conversation", () => {
  it("shows the question, the answer, the proposal and the token counts", async () => {
    const pending = deferred<AssistantAnswer>();
    const { ask: askMock, renderProposal } = renderPanel({
      ask: vi.fn<Ask>(() => pending.promise),
    });

    const box = await ask("역별로 월 승객 합계 보여줘");

    expect(askMock).toHaveBeenCalledTimes(1);
    expect(askMock).toHaveBeenCalledWith("역별로 월 승객 합계 보여줘", [], expect.any(AbortSignal));
    expect(screen.getByText("역별로 월 승객 합계 보여줘")).toBeTruthy();
    expect(screen.getByText("생각 중…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "취소" })).toBeTruthy();
    expect(box.value).toBe("");

    await act(async () => pending.resolve(answer()));

    expect(await screen.findByText("월 단위로 묶어 합계를 냅니다.")).toBeTruthy();
    expect(screen.getByText("토큰 입력 1,200 · 출력 45")).toBeTruthy();
    expect(screen.getByText("제안 카드 proposal-1")).toBeTruthy();
    expect(renderProposal).toHaveBeenCalledWith(answer());
    expect(screen.queryByText("생각 중…")).toBeNull();
    expect(screen.queryByRole("button", { name: "취소" })).toBeNull();
  });

  it("keeps the turns in sessionStorage without the proposal payload", async () => {
    renderPanel();

    await ask("역별 합계");
    await screen.findByText("월 단위로 묶어 합계를 냅니다.");

    await waitFor(() => expect(window.sessionStorage.getItem(SQL_KEY)).toBeTruthy());
    const stored = window.sessionStorage.getItem(SQL_KEY) ?? "";
    expect(JSON.parse(stored)).toEqual([
      { role: "user", text: "역별 합계" },
      {
        role: "assistant",
        text: "월 단위로 묶어 합계를 냅니다.",
        sql: 'SELECT 1 FROM "승객"',
        usage: { input_tokens: 1200, output_tokens: 45 },
      },
    ]);
    expect(stored).not.toContain("proposal-1");
  });

  it("sends the earlier turns as history with the next question", async () => {
    const { ask: askMock } = renderPanel();

    await ask("첫 질문");
    await screen.findByText("월 단위로 묶어 합계를 냅니다.");
    await ask("둘째 질문");

    await waitFor(() => expect(askMock).toHaveBeenCalledTimes(2));
    expect(askMock.mock.calls[1][0]).toBe("둘째 질문");
    expect(askMock.mock.calls[1][1]).toEqual([
      { role: "user", text: "첫 질문" },
      { role: "assistant", text: "월 단위로 묶어 합계를 냅니다.", sql: 'SELECT 1 FROM "승객"' },
    ]);
  });

  it("restores the stored turns as text and SQL without a card after a reload", async () => {
    saveConversation("sql", [
      { role: "user", text: "예전 질문" },
      {
        role: "assistant",
        text: "예전 답",
        sql: "SELECT 2\nFROM \"승객\"",
        usage: { input_tokens: 7, output_tokens: 3 },
      },
      { role: "user", text: "설명만 해 줘" },
      { role: "assistant", text: "SQL 없는 답", sql: null },
    ]);
    const { renderProposal } = renderPanel();

    expect(await screen.findByText("예전 답")).toBeTruthy();
    expect(screen.getByText("예전 질문")).toBeTruthy();
    expect(screen.getByText("토큰 입력 7 · 출력 3")).toBeTruthy();
    expect(renderProposal).not.toHaveBeenCalled();
    // The stored SQL is shown as plain monospace text, with nothing to press.
    const turns = within(screen.getByRole("list", { name: "대화" })).getAllByRole("listitem");
    const withSql = turns[1];
    const code = withSql.querySelector("pre");
    expect(code?.textContent).toBe("SELECT 2\nFROM \"승객\"");
    expect(code?.className).toContain("font-mono");
    expect(code?.children.length).toBe(0);
    expect(withSql.textContent).toContain("제안한 SQL");
    expect(within(withSql).queryAllByRole("button")).toHaveLength(0);
    // A turn without SQL shows none.
    expect(turns[3].textContent).toContain("SQL 없는 답");
    expect(turns[3].querySelector("pre")).toBeNull();
    expect(turns[3].textContent).not.toContain("제안한 SQL");
  });

  it("shows a live answer's SQL only in its card", async () => {
    renderPanel();

    await ask("역별 합계");

    expect(await screen.findByText("제안 카드 proposal-1")).toBeTruthy();
    expect(screen.queryByText("제안한 SQL")).toBeNull();
    expect(document.querySelector("pre")).toBeNull();
  });

  it("keeps each screen's conversation apart", async () => {
    saveConversation("sql", [{ role: "user", text: "SQL 화면의 질문" }]);
    saveConversation("pipeline:p1", [{ role: "user", text: "파이프라인 질문" }]);

    renderPanel({ scope: "pipeline:p1" });

    expect(await screen.findByText("파이프라인 질문")).toBeTruthy();
    expect(screen.queryByText("SQL 화면의 질문")).toBeNull();
  });

  it("sends with Ctrl+Enter and keeps plain Enter for a new line", async () => {
    const { ask: askMock } = renderPanel();
    const box = await questionBox();
    fireEvent.change(box, { target: { value: "질문" } });

    fireEvent.keyDown(box, { key: "Enter" });
    expect(askMock).not.toHaveBeenCalled();

    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(askMock).toHaveBeenCalledTimes(1);
  });

  it("does not send an empty or too long question", async () => {
    const { ask: askMock } = renderPanel();
    const box = await questionBox();
    const send = screen.getByRole("button", { name: "보내기" });

    fireEvent.change(box, { target: { value: "   \n " } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(send.hasAttribute("disabled")).toBe(true);

    fireEvent.change(box, { target: { value: "가".repeat(2001) } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(send.hasAttribute("disabled")).toBe(true);
    expect(box.getAttribute("aria-invalid")).toBe("true");

    expect(askMock).not.toHaveBeenCalled();
  });

  it("sends one request at a time", async () => {
    const { ask: askMock } = renderPanel({ ask: waitingAsk() });
    const box = await questionBox();
    fireEvent.change(box, { target: { value: "역별 합계" } });
    const send = screen.getByRole("button", { name: "보내기" });

    // Double click and repeated Ctrl+Enter before the screen updates.
    act(() => {
      fireEvent.click(send);
      fireEvent.click(send);
      fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
      fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    });
    expect(askMock).toHaveBeenCalledTimes(1);

    // A new question typed while waiting is not sent either.
    fireEvent.change(box, { target: { value: "다음 질문" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    expect(askMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText("생각 중…")).toBeTruthy();
  });

  it("stops waiting on 취소 and gives the question back", async () => {
    const { ask: askMock } = renderPanel({ ask: waitingAsk() });

    const box = await ask("역별 합계");
    const signal = askMock.mock.calls[0][2];
    expect(signal.aborted).toBe(false);

    const cancelButton = screen.getByRole("button", { name: "취소" });
    cancelButton.focus();
    fireEvent.click(cancelButton);

    expect(signal.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByText("생각 중…")).toBeNull());
    expect(box.value).toBe("역별 합계");
    expect(document.activeElement).toBe(box);
    expect(screen.getByText(/기다리기를 멈췄습니다/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(window.sessionStorage.getItem(SQL_KEY)).toBeNull();
  });

  it("moves the focus from 취소 to the question box when the answer arrives", async () => {
    const pending = deferred<AssistantAnswer>();
    renderPanel({ ask: vi.fn<Ask>(() => pending.promise) });
    const box = await ask("역별 합계");
    screen.getByRole("button", { name: "취소" }).focus();

    await act(async () => pending.resolve(answer()));

    expect(await screen.findByText("월 단위로 묶어 합계를 냅니다.")).toBeTruthy();
    expect(document.activeElement).toBe(box);
  });

  it("starts a new conversation while a question is waiting", async () => {
    saveConversation("sql", [
      { role: "user", text: "예전 질문" },
      { role: "assistant", text: "예전 답" },
    ]);
    const { ask: askMock } = renderPanel({ ask: waitingAsk() });
    await screen.findByText("예전 답");
    const box = await ask("역별 합계");
    const signal = askMock.mock.calls[0][2];

    fireEvent.click(screen.getByRole("button", { name: "새 대화" }));

    expect(signal.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByText("생각 중…")).toBeNull());
    expect(screen.queryByText("예전 답")).toBeNull();
    expect(screen.queryByText("역별 합계")).toBeNull();
    expect(screen.queryByText(/기다리기를 멈췄습니다/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(box.value).toBe("");
    expect(window.sessionStorage.getItem(SQL_KEY)).toBeNull();
  });

  it("keeps waiting while closed and shows the answer after reopening", async () => {
    const pending = deferred<AssistantAnswer>();
    const { ask: askMock, rerender } = renderPanel({ ask: vi.fn<Ask>(() => pending.promise) });
    const box = await ask("역별 합계");
    fireEvent.change(box, { target: { value: "다음에 물을 것" } });
    const signal = askMock.mock.calls[0][2];

    rerender({ open: false });

    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByText("생각 중…")).toBeNull();
    expect(signal.aborted).toBe(false);

    rerender({ open: true });

    expect(screen.getByText("생각 중…")).toBeTruthy();
    expect((await questionBox()).value).toBe("다음에 물을 것");
    await act(async () => pending.resolve(answer()));
    expect(await screen.findByText("월 단위로 묶어 합계를 냅니다.")).toBeTruthy();
    expect(screen.getByText("제안 카드 proposal-1")).toBeTruthy();
  });

  it("keeps the proposal cards and the status across close and reopen", async () => {
    const { rerender } = renderPanel();
    await ask("역별 합계");
    expect(await screen.findByText("제안 카드 proposal-1")).toBeTruthy();

    rerender({ open: false });
    expect(screen.queryByText("제안 카드 proposal-1")).toBeNull();
    rerender({ open: true });

    expect(screen.getByText("제안 카드 proposal-1")).toBeTruthy();
    expect(screen.getByText("월 단위로 묶어 합계를 냅니다.")).toBeTruthy();
    expect(await questionBox()).toBeTruthy();
    expect(api.getAssistantStatus).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when the screen's conversation changes, even if ask ignores the signal", async () => {
    const handlers = renderPanel({
      scope: "pipeline:a",
      ask: vi.fn<Ask>(() => new Promise<AssistantAnswer>(() => {})),
    });
    const box = await ask("A의 질문");
    fireEvent.change(box, { target: { value: "A에 쓰던 질문" } });
    const signal = handlers.ask.mock.calls[0][2];

    handlers.rerender({ scope: "pipeline:b" });

    expect(signal.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByText("생각 중…")).toBeNull());
    expect(screen.queryByText("A의 질문")).toBeNull();
    // Neither the typed text nor the unanswered question of A moves to B.
    expect((await questionBox()).value).toBe("");
    await ask("B의 질문");
    expect(handlers.ask).toHaveBeenCalledTimes(2);
  });

  it("aborts the request when the panel goes away", async () => {
    const { ask: askMock, view } = renderPanel({ ask: waitingAsk() });

    await ask("역별 합계");
    const signal = askMock.mock.calls[0][2];
    view.unmount();

    expect(signal.aborted).toBe(true);
  });

  it.each([
    ["AI_UNAVAILABLE", 503, OFF_TEXT],
    ["AI_NOT_CONFIGURED", 503, NO_KEY_TEXT],
    ["AI_AUTH_FAILED", 502, "OpenAI가 API 키를 받아들이지 않았습니다. API 키를 확인하세요."],
    ["AI_RATE_LIMITED", 429, "잠시 뒤 다시 시도하세요. 계속되면 OpenAI 사용 한도를 확인하세요."],
    ["AI_TIMEOUT", 504, "응답이 늦습니다. 다시 시도하세요."],
    ["AI_BAD_RESPONSE", 502, "답을 만들지 못했습니다. 질문을 바꿔 보세요."],
    ["AI_CONTEXT_TOO_LARGE", 413, "보낼 내용이 너무 깁니다. 대화를 새로 시작하거나 맥락을 줄여 주세요."],
    ["RESOURCE_LIMIT", 429, "AI 도우미가 다른 질문에 답하는 중입니다(동시에 최대 2개). 답을 받은 뒤 다시 시도해 주세요."],
    ["VALIDATION_ERROR", 422, "요청 값이 올바르지 않습니다."],
    ["NETWORK", 0, "서버에 연결할 수 없습니다. 앱이 실행 중인지 확인해 주세요."],
  ])("shows the server's message for %s", async (code, status, message) => {
    renderPanel({
      ask: vi.fn<Ask>(async () => {
        throw new ApiError({ status, code, message });
      }),
    });

    const box = await ask("역별 합계");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("답을 받지 못했습니다");
    expect(alert.textContent).toContain(message);
    expect(box.value).toBe("역별 합계");
    expect(screen.queryByText("생각 중…")).toBeNull();
  });

  it("checks the status again when the relay turned out to be off", async () => {
    renderPanel({
      ask: vi.fn<Ask>(async () => {
        throw new ApiError({ status: 503, code: "AI_UNAVAILABLE", message: OFF_TEXT });
      }),
    });
    await ask("역별 합계");
    api.getAssistantStatus.mockResolvedValue({ state: "off", model: null });

    await screen.findByRole("alert");

    await waitFor(() => expect(api.getAssistantStatus).toHaveBeenCalledTimes(2));
  });

  it("clears the conversation and its storage on 새 대화", async () => {
    saveConversation("sql", [
      { role: "user", text: "예전 질문" },
      { role: "assistant", text: "예전 답" },
    ]);
    renderPanel();
    await screen.findByText("예전 답");

    fireEvent.click(screen.getByRole("button", { name: "새 대화" }));

    await waitFor(() => expect(screen.queryByText("예전 답")).toBeNull());
    expect(screen.queryByText("예전 질문")).toBeNull();
    expect(window.sessionStorage.getItem(SQL_KEY)).toBeNull();
  });

  it("closes with 닫기", async () => {
    const { onClose } = renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders the AI text as plain text only", async () => {
    const reply = '<img src=x onerror="alert(1)"> **굵게**\n둘째 줄';
    renderPanel({ ask: vi.fn<Ask>(async () => answer({ reply })) });

    await ask("질문");

    const text = await screen.findByText((_content, element) => element?.textContent === reply);
    expect(text.querySelector("img")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(text.className).toContain("whitespace-pre-wrap");
  });
});

describe("AssistantPanel context chips", () => {
  it("toggles a chip and shows whether it is on", async () => {
    const { onToggleChip } = renderPanel();

    const columns = await screen.findByRole("button", { name: "데이터셋 열 정보" });
    expect(columns.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "현재 SQL" }).getAttribute("aria-pressed")).toBe(
      "false",
    );

    fireEvent.click(columns);

    expect(onToggleChip).toHaveBeenCalledWith("columns");
  });

  it("cannot turn off a locked chip", async () => {
    const { onToggleChip } = renderPanel();

    const graph = await screen.findByRole("button", { name: "현재 그래프" });
    expect(graph.getAttribute("aria-pressed")).toBe("true");
    expect(graph.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(graph);
    fireEvent.keyDown(graph, { key: "Enter" });

    expect(onToggleChip).not.toHaveBeenCalled();
  });

  it("shows the screen's note about what is sent", async () => {
    renderPanel({ note: "그래프 안의 필터 값도 함께 보냅니다." });

    expect(await screen.findByText("그래프 안의 필터 값도 함께 보냅니다.")).toBeTruthy();
  });
});

describe("AssistantPanel context preview", () => {
  it("shows exactly what would be sent for the current question", async () => {
    const { preview } = renderPanel();
    const box = await questionBox();
    const open = screen.getByRole("button", { name: "보낼 내용 보기" });
    expect(open.hasAttribute("disabled")).toBe(true);

    fireEvent.change(box, { target: { value: "역별 합계" } });
    fireEvent.click(open);

    const dialog = await screen.findByRole("dialog", { name: "보낼 내용" });
    expect(preview).toHaveBeenCalledWith("역별 합계", []);
    expect(await within(dialog).findByText(/\[DataCraft SQL Studio\]/)).toBeTruthy();
    expect(within(dialog).getByText(/QUESTION:/)).toBeTruthy();
    expect(within(dialog).getByText(/sql_answer/)).toBeTruthy();
    // File names are not sent, but a dataset is named after its file unless renamed.
    expect(dialog.textContent).toContain(
      "데이터셋 이름은 보냅니다. 불러올 때 이름을 적지 않았다면 처음 올린 파일 이름(확장자 제외)입니다.",
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(box.value).toBe("역별 합계");
  });

  it("explains why the content cannot be built", async () => {
    renderPanel({
      preview: vi.fn<Preview>(async () => {
        throw new ApiError({
          status: 413,
          code: "AI_CONTEXT_TOO_LARGE",
          message: "보낼 내용이 너무 깁니다. 대화를 새로 시작하거나 맥락을 줄여 주세요.",
        });
      }),
    });
    fireEvent.change(await questionBox(), { target: { value: "질문" } });
    fireEvent.click(screen.getByRole("button", { name: "보낼 내용 보기" }));

    const dialog = await screen.findByRole("dialog", { name: "보낼 내용" });
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "보낼 내용이 너무 깁니다.",
    );
  });
});

describe("AssistantPanel accessibility", () => {
  it("is a complementary region named by its heading", async () => {
    renderPanel();

    const panel = screen.getByRole("complementary", { name: "AI 도우미" });
    const labelId = panel.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId ?? "")?.textContent).toBe("AI 도우미");
    expect(await questionBox()).toBeTruthy();
  });

  /** A stand-in for `AssistantToggle` that has the focus, as after clicking it. */
  function focusedToggle(): void {
    const toggle = document.createElement("button");
    toggle.setAttribute("data-assistant-toggle", "");
    document.body.append(toggle);
    toggle.focus();
  }

  afterEach(() => {
    // Also when a test failed before removing its toggle.
    document.querySelectorAll("[data-assistant-toggle]").forEach((toggle) => toggle.remove());
  });

  it("shows where the keyboard is when the panel itself has the focus", () => {
    renderPanel();

    const panel = screen.getByRole("complementary", { name: "AI 도우미" });
    expect(panel.getAttribute("tabindex")).toBe("-1");
    expect(panel.className).toContain("focus-visible:ring-3");
  });

  it("opened from the toggle, moves the focus to the question box once it exists", async () => {
    focusedToggle();

    renderPanel();

    // The status is still being read: the panel holds the focus meanwhile.
    expect(document.activeElement).toBe(screen.getByRole("complementary", { name: "AI 도우미" }));
    const box = await questionBox();
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it("reopened from the toggle, focuses the question box at once", async () => {
    const { rerender } = renderPanel({ open: false });
    await act(async () => {});
    expect(api.getAssistantStatus).toHaveBeenCalledTimes(1);
    focusedToggle();

    rerender({ open: true });

    expect(document.activeElement).toBe(screen.getByLabelText("질문"));
  });

  it("leaves the focus alone when it opens by itself on page load", async () => {
    renderPanel();

    await questionBox();
    expect(document.activeElement).toBe(document.body);
  });

  it("announces a new answer in a polite live region", async () => {
    renderPanel();

    await ask("역별 합계");

    await waitFor(() =>
      expect(liveRegion().textContent).toContain("월 단위로 묶어 합계를 냅니다."),
    );
  });
});

describe("AssistantPanel below 1280px", () => {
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

  it("opens as a sheet over the screen that Escape closes", async () => {
    narrowScreen();
    const { onClose } = renderPanel();

    const sheet = await screen.findByRole("dialog", { name: "AI 도우미" });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(await within(sheet).findByLabelText("질문")).toBeTruthy();

    fireEvent.keyDown(sheet, { key: "Escape" });

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("is not shown while closed and opens on the same panel", async () => {
    narrowScreen();
    const { rerender } = renderPanel({ open: false });
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender({ open: true });

    expect(await screen.findByRole("dialog", { name: "AI 도우미" })).toBeTruthy();
    expect(api.getAssistantStatus).toHaveBeenCalledTimes(1);
  });

  it("continues at the toggle of the screen on show when the sheet closes", async () => {
    narrowScreen();
    // Next.js keeps a visited screen hidden in the page (display: none), with
    // its own toggle; here it comes first. Only a shown element has boxes.
    const hidden = document.createElement("button");
    hidden.setAttribute("data-assistant-toggle", "");
    const shown = document.createElement("button");
    shown.setAttribute("data-assistant-toggle", "");
    shown.getClientRects = () => [new DOMRect(0, 0, 96, 32)] as unknown as DOMRectList;
    document.body.append(hidden, shown);
    try {
      const { rerender } = renderPanel();
      await screen.findByRole("dialog", { name: "AI 도우미" });

      rerender({ open: false });

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(shown));
    } finally {
      hidden.remove();
      shown.remove();
    }
  });

  it("gives the question box the focus once the status is known", async () => {
    narrowScreen();
    const status = deferred<AssistantStatus>();
    api.getAssistantStatus.mockReturnValue(status.promise);
    renderPanel();
    await screen.findByRole("dialog", { name: "AI 도우미" });

    await act(async () => status.resolve(READY));

    const box = await questionBox();
    await waitFor(() => expect(document.activeElement).toBe(box));
  });
});
