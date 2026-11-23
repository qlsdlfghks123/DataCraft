import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  ASSISTANT_OPEN_KEY,
  AssistantToggle,
  useAssistantOpen,
} from "@/components/assistant/assistant-toggle";

function Screen() {
  const [open, setOpen] = useAssistantOpen();
  return (
    <>
      <AssistantToggle open={open} onOpenChange={setOpen} />
      {open ? (
        <aside aria-label="창">
          <button type="button" onClick={() => setOpen(false)}>
            창 닫기
          </button>
        </aside>
      ) : null}
    </>
  );
}

describe("AssistantToggle", () => {
  it("shows and flips the open state", () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<AssistantToggle open={false} onOpenChange={onOpenChange} />);

    const toggle = screen.getByRole("button", { name: "AI 도우미" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    rerender(<AssistantToggle open onOpenChange={onOpenChange} />);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});

describe("useAssistantOpen", () => {
  it("starts closed and remembers the choice in this browser", async () => {
    render(<Screen />);
    // Storage is read after mount; give it the chance.
    await act(async () => {});
    expect(screen.queryByRole("complementary", { name: "창" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "AI 도우미" }));

    expect(screen.getByRole("complementary", { name: "창" })).toBeTruthy();
    expect(window.localStorage.getItem(ASSISTANT_OPEN_KEY)).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "창 닫기" }));
    expect(window.localStorage.getItem(ASSISTANT_OPEN_KEY)).toBe("false");
  });

  it("opens again where it was left open", async () => {
    expect(ASSISTANT_OPEN_KEY).toBe("datacraft:assistant:open");
    window.localStorage.setItem(ASSISTANT_OPEN_KEY, "true");

    render(<Screen />);

    expect(await screen.findByRole("complementary", { name: "창" })).toBeTruthy();
  });

  it("stays closed when the stored value is unreadable", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    render(<Screen />);
    await act(async () => {});
    expect(screen.queryByRole("complementary", { name: "창" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "AI 도우미" }));
    expect(screen.getByRole("complementary", { name: "창" })).toBeTruthy();
  });

  it("gives focus back to the toggle when the panel closes from inside", async () => {
    render(<Screen />);
    fireEvent.click(screen.getByRole("button", { name: "AI 도우미" }));
    const close = screen.getByRole("button", { name: "창 닫기" });
    close.focus();

    fireEvent.click(close);

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "AI 도우미" })),
    );
  });
});
