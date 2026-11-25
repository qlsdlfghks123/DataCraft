import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useApiQuery } from "@/lib/api/use-api-query";

describe("useApiQuery", () => {
  it("asks for nothing while the key is null, and loads once there is one", async () => {
    const fetcher = vi.fn(async () => "rows");
    const { result, rerender } = renderHook(
      ({ key }: { key: string | null }) => useApiQuery(key, fetcher),
      { initialProps: { key: null as string | null } },
    );

    expect(result.current).toMatchObject({ data: null, error: null, isLoading: false });
    expect(fetcher).not.toHaveBeenCalled();

    rerender({ key: "a" });
    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.data).toBe("rows"));
    expect(fetcher).toHaveBeenCalledTimes(1);

    rerender({ key: null });
    expect(result.current).toMatchObject({ data: null, isLoading: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});