import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DraftNotice, LeaveGuard, leavingHref } from "@/components/unsaved-changes";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

function Page(props: Partial<Parameters<typeof LeaveGuard>[0]>) {
  return (
    <>
      {/* A plain link on purpose: the guard has to stop any link to another screen. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/datasets">데이터셋</a>
      <a href="https://example.com/x">바깥 사이트</a>
      <LeaveGuard
        dirty
        canSave
        onSave={async () => true}
        onDiscard={() => {}}
        {...props}
      />
    </>
  );
}

function clickLink(name: string, init: MouseEventInit = {}): boolean {
  const link = screen.getByRole("link", { name });
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  link.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  router.push.mockReset();
});

describe("leavingHref", () => {
  function hrefFor(href: string, init: MouseEventInit = {}, attributes: Record<string, string> = {}) {
    const anchor = document.createElement("a");
    anchor.href = href;
    for (const [name, value] of Object.entries(attributes)) {
      anchor.setAttribute(name, value);
    }
    const inner = document.createElement("span");
    anchor.append(inner);
    document.body.append(anchor);
    const event = new MouseEvent("click", { bubbles: true, button: 0, ...init });
    Object.defineProperty(event, "target", { value: inner });
    const result = leavingHref(event);
    anchor.remove();
    return result;
  }

  it("returns another screen of the app, also from inside the link", () => {
    expect(hrefFor("/charts/c2?x=1#top")).toBe("/charts/c2?x=1#top");
  });

  it("leaves the browser alone for other sites, new tabs, downloads and modified clicks", () => {
    expect(hrefFor("https://example.com/x")).toBeNull();
    expect(hrefFor("/charts", {}, { target: "_blank" })).toBeNull();
    expect(hrefFor("/file.csv", {}, { download: "" })).toBeNull();
    expect(hrefFor("/charts", { ctrlKey: true })).toBeNull();
    expect(hrefFor("/charts", { button: 1 })).toBeNull();
  });

  it("ignores a link to the same screen", () => {
    expect(hrefFor(`${window.location.pathname}#part`)).toBeNull();
  });
});

describe("LeaveGuard", () => {
  it("asks before leaving and can keep editing", async () => {
    render(<Page />);

    expect(clickLink("데이터셋")).toBe(true);
    expect(await screen.findByText("저장하지 않은 변경 사항이 있습니다")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "계속 편집" }));

    await waitFor(() =>
      expect(screen.queryByText("저장하지 않은 변경 사항이 있습니다")).toBeNull(),
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("saves and then goes", async () => {
    const onSave = vi.fn(async () => true);
    render(<Page onSave={onSave} />);

    clickLink("데이터셋");
    fireEvent.click(await screen.findByRole("button", { name: "저장하고 이동" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/datasets"));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("stays when saving fails, so the editor can show why", async () => {
    render(<Page onSave={async () => false} />);

    clickLink("데이터셋");
    fireEvent.click(await screen.findByRole("button", { name: "저장하고 이동" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "저장하고 이동" })).toBeNull(),
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("discards and goes", async () => {
    const onDiscard = vi.fn();
    render(<Page onDiscard={onDiscard} />);

    clickLink("데이터셋");
    fireEvent.click(await screen.findByRole("button", { name: "변경 버리고 이동" }));

    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith("/datasets");
  });

  it("cannot save what is not ready to be saved", async () => {
    render(<Page canSave={false} />);

    clickLink("데이터셋");

    const save = await screen.findByRole("button", { name: "저장하고 이동" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/아직 저장할 수 없어/)).toBeTruthy();
  });

  it("does nothing for other sites or without changes", () => {
    const { rerender } = render(<Page />);
    expect(clickLink("바깥 사이트")).toBe(false);

    rerender(<Page dirty={false} />);
    expect(clickLink("데이터셋")).toBe(false);
    expect(screen.queryByText("저장하지 않은 변경 사항이 있습니다")).toBeNull();
  });

  it("asks the browser to warn before a reload only while there are changes", () => {
    const { rerender } = render(<Page />);
    const before = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);

    rerender(<Page dirty={false} />);
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });
});

describe("DraftNotice", () => {
  it("offers to restore or dismiss", () => {
    const onRestore = vi.fn();
    const onDismiss = vi.fn();
    render(
      <DraftNotice
        savedAt="2026-11-20T03:00:00Z"
        outdated
        onRestore={onRestore}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByText(/그 뒤에 저장된 내용이 바뀌었습니다/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "복구" }));
    fireEvent.click(screen.getByRole("button", { name: "버리기" }));
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
