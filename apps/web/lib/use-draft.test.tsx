import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { draftKey, readDraft, removeDraft, writeDraft } from "@/lib/drafts";
import { DRAFT_WRITE_DELAY_MS, useDraft, type DraftControls } from "@/lib/use-draft";

const KEY = draftKey("chart", "c1");

type Content = { name: string };

let controls: DraftControls<Content> | null = null;

/** Keeps the latest controls for the test to use. */
function remember(current: DraftControls<Content>) {
  controls = current;
}

function Editor({ name, saved, base = "v1" }: { name: string; saved: string; base?: string }) {
  const current = useDraft<Content>({
    storageKey: KEY,
    payload: { name },
    dirty: name !== saved,
    base,
  });
  remember(current);
  return <p>{current.pending ? `pending:${current.pending.payload.name}` : "none"}</p>;
}

/** Lets the editor look for a stored draft (done just after it appears). */
function opened() {
  act(() => vi.advanceTimersByTime(0));
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  controls = null;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("drafts", () => {
  it("round-trips a draft and refuses what it did not write", () => {
    expect(writeDraft(KEY, { name: "x" }, "v1")).toBe(true);
    expect(readDraft<Content>(KEY)).toMatchObject({ version: 1, base: "v1", payload: { name: "x" } });

    window.localStorage.setItem(KEY, "not json");
    expect(readDraft(KEY)).toBeNull();
    window.localStorage.setItem(KEY, JSON.stringify({ version: 2, payload: {} }));
    expect(readDraft(KEY)).toBeNull();
    removeDraft(KEY);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps working when the browser refuses to store anything", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(writeDraft(KEY, { name: "x" }, null)).toBe(false);
    expect(readDraft(KEY)).toBeNull();
    setItem.mockRestore();
    getItem.mockRestore();
  });

  it("names drafts per editor and object", () => {
    expect(draftKey("pipeline", "p1")).toBe("datacraft:draft:pipeline:p1");
    expect(draftKey("chart", null)).toBe("datacraft:draft:chart:new");
  });
});

describe("useDraft", () => {
  it("writes dirty content shortly after a change and removes it once saved", () => {
    const view = render(<Editor name="saved" saved="saved" />);
    opened();

    view.rerender(<Editor name="edited" saved="saved" />);
    expect(readDraft(KEY)).toBeNull();
    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DELAY_MS));
    expect(readDraft<Content>(KEY)?.payload).toEqual({ name: "edited" });

    view.rerender(<Editor name="edited" saved="edited" />);
    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DELAY_MS));
    expect(readDraft(KEY)).toBeNull();
  });

  it("keeps the last change when the screen is left before the delay", () => {
    const view = render(<Editor name="saved" saved="saved" />);
    opened();
    view.rerender(<Editor name="last change" saved="saved" />);

    view.unmount();

    expect(readDraft<Content>(KEY)?.payload).toEqual({ name: "last change" });
  });

  it("offers a draft found on opening and writes nothing until it is decided", () => {
    writeDraft(KEY, { name: "from yesterday" }, "v1");

    const view = render(<Editor name="saved" saved="saved" />);
    opened();

    expect(screen.getByText("pending:from yesterday")).toBeTruthy();
    expect(controls?.pendingIsOutdated).toBe(false);
    view.rerender(<Editor name="typing" saved="saved" />);
    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DELAY_MS * 2));
    expect(readDraft<Content>(KEY)?.payload).toEqual({ name: "from yesterday" });

    let restored: Content | null = null;
    act(() => {
      restored = controls?.takePending() ?? null;
    });
    expect(restored).toEqual({ name: "from yesterday" });
    expect(screen.getByText("none")).toBeTruthy();
    // The editor shows the restored content; writing resumes from there.
    view.rerender(<Editor name="from yesterday, continued" saved="saved" />);
    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DELAY_MS));
    expect(readDraft<Content>(KEY)?.payload).toEqual({ name: "from yesterday, continued" });
  });

  it("dismisses a pending draft and says when it was made from an older version", () => {
    writeDraft(KEY, { name: "old" }, "v0");
    render(<Editor name="saved" saved="saved" base="v1" />);
    opened();

    expect(controls?.pendingIsOutdated).toBe(true);
    act(() => controls?.dismissPending());

    expect(readDraft(KEY)).toBeNull();
    expect(screen.getByText("none")).toBeTruthy();
  });

  it("forgets a draft identical to what is saved", () => {
    writeDraft(KEY, { name: "saved" }, "v1");

    render(<Editor name="saved" saved="saved" />);
    opened();

    expect(screen.getByText("none")).toBeTruthy();
    expect(readDraft(KEY)).toBeNull();
  });

  it("writes nothing more once the edits were discarded", () => {
    const view = render(<Editor name="saved" saved="saved" />);
    opened();
    view.rerender(<Editor name="edited" saved="saved" />);

    act(() => controls?.discard());
    view.unmount();

    expect(readDraft(KEY)).toBeNull();
  });

  it("keeps edits again once the discarded editor is back to its saved content", () => {
    const view = render(<Editor name="saved" saved="saved" />);
    opened();
    view.rerender(<Editor name="thrown away" saved="saved" />);
    act(() => controls?.discard());

    // The editor resets to what is saved, then the user edits again.
    view.rerender(<Editor name="saved" saved="saved" />);
    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DELAY_MS));
    expect(readDraft(KEY)).toBeNull();
    view.rerender(<Editor name="new edit" saved="saved" />);
    act(() => vi.advanceTimersByTime(DRAFT_WRITE_DELAY_MS));

    expect(readDraft<Content>(KEY)?.payload).toEqual({ name: "new edit" });
  });
});
