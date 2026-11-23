import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AssistantStatus } from "@/components/assistant/assistant-status";
import { ApiError } from "@/lib/api/client";

const api = vi.hoisted(() => ({ getAssistantStatus: vi.fn() }));

vi.mock("@/lib/api/assistant", () => ({ getAssistantStatus: api.getAssistantStatus }));

function renderStatus() {
  return render(
    <dl>
      <AssistantStatus />
    </dl>,
  );
}

/** The value next to the "AI 도우미" label. */
async function shown(text: string): Promise<HTMLElement> {
  const value = await screen.findByText(text);
  const term = screen.getByText("AI 도우미");
  expect(term.tagName).toBe("DT");
  expect(term.nextElementSibling?.contains(value)).toBe(true);
  return value;
}

beforeEach(() => {
  api.getAssistantStatus.mockReset();
});

describe("AssistantStatus", () => {
  it("says the assistant is off when the AI profile is not running", async () => {
    api.getAssistantStatus.mockResolvedValue({ state: "off", model: null });
    renderStatus();

    expect(await shown("꺼짐")).toBeTruthy();
  });

  it("says that the API key is missing", async () => {
    api.getAssistantStatus.mockResolvedValue({ state: "not_configured", model: null });
    renderStatus();

    expect(await shown("API 키 없음")).toBeTruthy();
  });

  it("names the model when the assistant is ready", async () => {
    api.getAssistantStatus.mockResolvedValue({ state: "ready", model: "gpt-5.4-mini" });
    renderStatus();

    expect(await shown("연결됨 (gpt-5.4-mini)")).toBeTruthy();
  });

  it("shows the state while it is being checked and when it cannot be known", async () => {
    api.getAssistantStatus.mockRejectedValue(
      new ApiError({
        status: 503,
        code: "SERVICE_UNAVAILABLE",
        message: "서버에 연결할 수 없습니다.",
        requestId: null,
        details: [],
      }),
    );
    renderStatus();

    expect(screen.getByText("확인 중")).toBeTruthy();
    expect(await shown("알 수 없음")).toBeTruthy();
  });
});
