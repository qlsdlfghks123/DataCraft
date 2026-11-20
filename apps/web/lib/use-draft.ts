"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import { readDraft, removeDraft, writeDraft, type StoredDraft } from "@/lib/drafts";

/** Edits are written this long after the last change (and at once when leaving). */
export const DRAFT_WRITE_DELAY_MS = 300;

type DraftOptions<T> = {
  storageKey: string;
  /** The editor's current content. */
  payload: T;
  /** True when the content differs from what is saved. */
  dirty: boolean;
  /** Version of the saved object the editor started from (e.g. its `updated_at`). */
  base: string | null;
};

export type DraftControls<T> = {
  /** A draft found when the editor opened, until it is restored or dismissed. */
  pending: StoredDraft<T> | null;
  /** True when the pending draft was made from an older saved version. */
  pendingIsOutdated: boolean;
  /** Hands over the pending draft's content; the editor applies it. */
  takePending: () => T | null;
  /** Throws the pending draft away. */
  dismissPending: () => void;
  /**
   * Forgets the current edits (leaving without saving). The editor resets its
   * content to what is saved; later edits are kept as a new draft.
   */
  discard: () => void;
};

function sameContent(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Keeps the unsaved content of an editor in this browser (`lib/drafts.ts`).
 *
 * While the content is dirty it is written shortly after each change, and
 * removed once it matches what is saved. A draft that already exists when the
 * editor opens is not overwritten: it is offered as `pending` until the user
 * restores or dismisses it, and nothing is written in the meantime.
 */
export function useDraft<T>({ storageKey, payload, dirty, base }: DraftOptions<T>): DraftControls<T> {
  const [pending, setPending] = useState<StoredDraft<T> | null>(null);
  // Writing waits until the stored draft was looked at and pauses while one
  // is offered.
  const paused = useRef(true);
  // After the edits were discarded nothing is written until the editor is
  // back to its saved content; edits made after that are kept again.
  const discarded = useRef(false);

  const lookForDraft = useEffectEvent(() => {
    const stored = readDraft<T>(storageKey);
    if (stored === null || sameContent(stored.payload, payload)) {
      removeDraft(storageKey);
      paused.current = false;
      return;
    }
    setPending(stored);
  });
  useEffect(() => {
    // Storage is read once the editor is on screen (never while rendering, so
    // server and browser render the same). Writing stays paused until then.
    const timer = setTimeout(lookForDraft, 0);
    return () => clearTimeout(timer);
  }, [storageKey]);

  const write = useEffectEvent(() => {
    if (paused.current) {
      return;
    }
    if (discarded.current) {
      discarded.current = dirty;
      removeDraft(storageKey);
      return;
    }
    if (dirty) {
      writeDraft(storageKey, payload, base);
    } else {
      removeDraft(storageKey);
    }
  });
  const contentKey = JSON.stringify(payload);
  useEffect(() => {
    const timer = setTimeout(write, DRAFT_WRITE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [contentKey, dirty]);
  useEffect(() => {
    // A refresh, a closed window or leaving the screen keeps the last change.
    const flush = () => write();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  return {
    pending,
    pendingIsOutdated: pending !== null && pending.base !== base,
    takePending: () => {
      const taken = pending;
      setPending(null);
      paused.current = false;
      return taken === null ? null : taken.payload;
    },
    dismissPending: () => {
      removeDraft(storageKey);
      setPending(null);
      paused.current = false;
    },
    discard: () => {
      discarded.current = true;
      removeDraft(storageKey);
    },
  };
}
