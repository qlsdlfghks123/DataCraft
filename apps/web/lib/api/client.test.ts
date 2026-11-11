import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, apiFetch, parseApiError, toApiError } from "@/lib/api/client";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseApiError", () => {
  it("reads the server error model", () => {
    const error = parseApiError(413, {
      error: {
        code: "RESOURCE_LIMIT",
        message: "파일이 너무 큽니다.",
        request_id: "abc",
        details: [{ field: "file", message: "too large" }, "junk"],
      },
    });

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(413);
    expect(error.code).toBe("RESOURCE_LIMIT");
    expect(error.message).toBe("파일이 너무 큽니다.");
    expect(error.requestId).toBe("abc");
    expect(error.details).toEqual([{ field: "file", message: "too large" }]);
  });

  it.each([null, "Internal Server Error", 42, {}, { error: "text" }, { error: {} }])(
    "falls back safely for unexpected body %j",
    (body) => {
      const error = parseApiError(500, body);

      expect(error.code).toBe("UNKNOWN");
      expect(error.message).toBe("서버 응답을 처리할 수 없습니다.");
      expect(error.details).toEqual([]);
    },
  );
});

describe("toApiError", () => {
  it("keeps ApiError instances and wraps anything else", () => {
    const original = new ApiError({ status: 404, code: "NOT_FOUND", message: "없음" });

    expect(toApiError(original)).toBe(original);
    expect(toApiError(new TypeError("boom")).code).toBe("UNKNOWN");
    expect(toApiError(new TypeError("boom")).message).not.toContain("boom");
  });
});

describe("apiFetch", () => {
  it("calls the same-origin proxy with the CSRF header", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(apiFetch("/health")).resolves.toEqual({ ok: true });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(url).toBe("/backend/health");
    expect(headers.get("X-Requested-With")).toBe("datacraft-web");
    expect(init.credentials).toBe("same-origin");
    expect(init.cache).toBe("no-store");
  });

  it("throws the server error for a failed response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(404, {
          error: { code: "NOT_FOUND", message: "찾을 수 없습니다.", request_id: "r1" },
        }),
      ),
    );

    await expect(apiFetch("/datasets/x")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
      message: "찾을 수 없습니다.",
    });
  });

  it("reports a network failure without leaking the cause", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("ECONNREFUSED 10.0.0.1")));

    await expect(apiFetch("/health")).rejects.toMatchObject({
      status: 0,
      code: "NETWORK",
      message: "서버에 연결할 수 없습니다. 앱이 실행 중인지 확인해 주세요.",
    });
  });

  it("handles a non-JSON error body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>Bad Gateway</html>", { status: 502 })),
    );

    await expect(apiFetch("/health")).rejects.toMatchObject({ status: 502, code: "UNKNOWN" });
  });

  it("lets an abort propagate so callers can ignore it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError")),
    );

    await expect(apiFetch("/health")).rejects.toMatchObject({ name: "AbortError" });
  });
});
