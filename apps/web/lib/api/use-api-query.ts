"use client";

import { useCallback, useEffect, useEffectEvent, useState } from "react";

import { ApiError, toApiError } from "@/lib/api/client";

type Settled<T> =
  | { key: string; ok: true; data: T }
  | { key: string; ok: false; error: ApiError };

export type ApiQuery<T> = {
  /**
   * Latest data. While a new key loads, the previous data stays available
   * (and `isLoading` is true), so it may belong to an older key. Never combine
   * it with the current props: let the fetcher return the inputs of the
   * request together with its data and use those (see the chart preview, T27).
   */
  data: T | null;
  error: ApiError | null;
  isLoading: boolean;
  reload: () => void;
};

/**
 * Loads data for `key` and reloads when the key changes. Requests for an
 * outdated key are aborted, so a slow response can never overwrite a newer one.
 * A `null` key asks for nothing: no request is sent, and the query reports
 * no data, no error and no loading.
 */
export function useApiQuery<T>(
  key: string | null,
  fetcher: (signal: AbortSignal) => Promise<T>,
): ApiQuery<T> {
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const requestKey = key === null ? null : `${key}#${attempt}`;
  const run = useEffectEvent((signal: AbortSignal) => fetcher(signal));

  useEffect(() => {
    if (requestKey === null) {
      return;
    }
    const controller = new AbortController();
    run(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) {
          setSettled({ key: requestKey, ok: true, data });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setSettled({ key: requestKey, ok: false, error: toApiError(error) });
        }
      },
    );
    return () => controller.abort();
  }, [requestKey]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  if (requestKey === null) {
    return { data: null, error: null, isLoading: false, reload };
  }
  const isCurrent = settled !== null && settled.key === requestKey;

  return {
    data: settled !== null && settled.ok ? settled.data : null,
    error: isCurrent && !settled.ok ? settled.error : null,
    isLoading: !isCurrent,
    reload,
  };
}
