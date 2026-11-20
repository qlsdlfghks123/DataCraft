/**
 * Unsaved edits kept in this browser, so a refresh, a closed window or a
 * detour through other screens does not lose them (T26).
 *
 * A draft lives in `localStorage` under one key per editor and object
 * (`datacraft:draft:chart:<id>`, `...:chart:new`). It is a convenience of
 * this browser only: the server never sees it, and every read and write is
 * guarded because storage can be unavailable (private windows, blocked site
 * data) or full. Nothing here is required for the editors to work.
 */

export type DraftKind = "pipeline" | "chart" | "dashboard";

export type StoredDraft<T> = {
  version: 1;
  /** When the draft was last written (ISO 8601). */
  savedAt: string;
  /**
   * What the saved object looked like when editing started (for example its
   * `updated_at`), so a draft made on an older version can say so.
   */
  base: string | null;
  payload: T;
};

const PREFIX = "datacraft:draft:";

export function draftKey(kind: DraftKind, id: string | null): string {
  return `${PREFIX}${kind}:${id ?? "new"}`;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readDraft<T>(key: string): StoredDraft<T> | null {
  try {
    const text = storage()?.getItem(key);
    if (!text) {
      return null;
    }
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { version?: unknown }).version === 1 &&
      typeof (parsed as { savedAt?: unknown }).savedAt === "string" &&
      "payload" in parsed
    ) {
      return parsed as StoredDraft<T>;
    }
    return null;
  } catch {
    return null;
  }
}

/** Writes a draft; returns false when this browser does not keep it. */
export function writeDraft<T>(key: string, payload: T, base: string | null): boolean {
  const draft: StoredDraft<T> = {
    version: 1,
    savedAt: new Date().toISOString(),
    base,
    payload,
  };
  try {
    const target = storage();
    if (target === null) {
      return false;
    }
    target.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function removeDraft(key: string): void {
  try {
    storage()?.removeItem(key);
  } catch {
    // Nothing to remove when storage is unavailable.
  }
}
