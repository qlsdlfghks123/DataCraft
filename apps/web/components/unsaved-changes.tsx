"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertDialog } from "@base-ui/react/alert-dialog";

import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";

/**
 * Where a click on a link would take the user, when that is another screen
 * of this app; null for everything the browser should handle as usual
 * (other sites, new tabs, downloads, modified clicks, the same screen).
 */
export function leavingHref(event: MouseEvent, here: Location = window.location): string | null {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return null;
  }
  const target = event.target;
  const anchor = target instanceof Element ? target.closest("a[href]") : null;
  if (!(anchor instanceof HTMLAnchorElement)) {
    return null;
  }
  if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) {
    return null;
  }
  const url = new URL(anchor.href, here.href);
  if (url.origin !== here.origin) {
    return null;
  }
  if (url.pathname === here.pathname && url.search === here.search) {
    return null;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

type LeaveGuardProps = {
  /** True while there are changes that are not saved. */
  dirty: boolean;
  /** False when the current content cannot be saved (for example a missing name). */
  canSave: boolean;
  /** Saves; resolves to false when saving failed (the editor shows why). */
  onSave: () => Promise<boolean>;
  /** Forgets the unsaved changes, including the draft kept in this browser. */
  onDiscard: () => void;
};

/**
 * Asks before unsaved changes are left behind.
 *
 * Reloading or closing the window gets the browser's own warning. A link to
 * another screen of the app opens a choice: save and go, discard and go, or
 * keep editing. (The browser's back button cannot be held up here; the draft
 * kept in this browser covers it.)
 */
export function LeaveGuard({ dirty, canSave, onSave, onDiscard }: LeaveGuardProps) {
  const router = useRouter();
  const [destination, setDestination] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!dirty) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers show their prompt only when a return value is set.
      event.returnValue = "";
    };
    // Captured before the link's own handler, so the navigation never starts.
    const intercept = (event: MouseEvent) => {
      const href = leavingHref(event);
      if (href !== null) {
        event.preventDefault();
        event.stopPropagation();
        setDestination(href);
      }
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", intercept, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", intercept, true);
    };
  }, [dirty]);

  async function saveAndGo() {
    if (destination === null) {
      return;
    }
    setSaving(true);
    const saved = await onSave();
    setSaving(false);
    const target = destination;
    setDestination(null);
    if (saved) {
      router.push(target);
    }
  }

  function discardAndGo() {
    if (destination === null) {
      return;
    }
    const target = destination;
    onDiscard();
    setDestination(null);
    router.push(target);
  }

  return (
    <AlertDialog.Root
      open={destination !== null}
      onOpenChange={(open) => {
        if (!open && !saving) {
          setDestination(null);
        }
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-black/30" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 flex w-[28rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-border bg-background p-5 shadow-lg outline-none">
          <div className="flex flex-col gap-1.5">
            <AlertDialog.Title className="text-base font-semibold">
              저장하지 않은 변경 사항이 있습니다
            </AlertDialog.Title>
            <AlertDialog.Description className="text-sm leading-relaxed text-muted-foreground">
              이 화면을 떠나기 전에 변경 사항을 어떻게 할지 골라 주세요.
              {canSave ? null : " 지금 내용은 아직 저장할 수 없어 저장하고 이동할 수 없습니다."}
            </AlertDialog.Description>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialog.Close render={<Button variant="outline" disabled={saving} />}>
              계속 편집
            </AlertDialog.Close>
            <Button variant="destructive" disabled={saving} onClick={discardAndGo}>
              변경 버리고 이동
            </Button>
            <Button disabled={!canSave || saving} onClick={() => void saveAndGo()}>
              {saving ? "저장 중…" : "저장하고 이동"}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

type DraftNoticeProps = {
  /** When the draft was last written (ISO 8601). */
  savedAt: string;
  /** True when the draft was made from an older saved version. */
  outdated: boolean;
  onRestore: () => void;
  onDismiss: () => void;
};

/** Offers the edits this browser kept from an earlier visit. */
export function DraftNotice({ savedAt, outdated, onRestore, onDismiss }: DraftNoticeProps) {
  return (
    <section
      aria-label="저장하지 않은 편집 내용"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm dark:border-amber-700 dark:bg-amber-950/40"
    >
      <p className="min-w-60 flex-1 leading-relaxed">
        <span className="font-medium">이 브라우저에 저장하지 않은 편집 내용이 있습니다</span>
        <span className="text-muted-foreground"> ({formatDateTime(savedAt)})</span>
        {outdated ? (
          <span className="block text-muted-foreground">
            그 뒤에 저장된 내용이 바뀌었습니다. 복구하면 지금 저장된 내용 대신 이 편집 내용이
            화면에 나타나고, 저장해야 반영됩니다.
          </span>
        ) : (
          <span className="block text-muted-foreground">
            복구하거나 버린 뒤 이어서 편집하세요. 그 전까지는 새 편집 내용을 따로 보관하지
            않습니다.
          </span>
        )}
      </p>
      <div className="flex gap-2">
        <Button size="sm" onClick={onRestore}>
          복구
        </Button>
        <Button size="sm" variant="outline" onClick={onDismiss}>
          버리기
        </Button>
      </div>
    </section>
  );
}
