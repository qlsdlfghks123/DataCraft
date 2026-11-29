import { apiFetch } from "@/lib/api/client";
import type {
  StorageResetPreview,
  StorageResetResult,
  StorageUsage,
} from "@/lib/types/api";

/** Space used by each part of the storage folder and the last recorded backup (T33). */
export function getStorageUsage(signal?: AbortSignal): Promise<StorageUsage> {
  return apiFetch<StorageUsage>("/settings/storage", { signal });
}

/** What a reset would remove and the text that confirms it (ADR-032). Changes nothing. */
export function getStorageResetPreview(signal?: AbortSignal): Promise<StorageResetPreview> {
  return apiFetch<StorageResetPreview>("/settings/storage/reset", { signal });
}

/**
 * Removes every original file, all analytics data and everything built on them
 * (ADR-032). With `backup`, an archive is written to backups/before-reset first.
 */
export function resetStorage(
  confirmation: string,
  backup: boolean,
): Promise<StorageResetResult> {
  return apiFetch<StorageResetResult>("/settings/storage/reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation, backup }),
  });
}
