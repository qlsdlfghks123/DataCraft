import { apiFetch } from "@/lib/api/client";
import type { StorageUsage } from "@/lib/types/api";

/** Space used by each part of the storage folder and the last recorded backup (T33). */
export function getStorageUsage(signal?: AbortSignal): Promise<StorageUsage> {
  return apiFetch<StorageUsage>("/settings/storage", { signal });
}
