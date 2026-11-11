/**
 * Same-origin API client. The browser only ever calls `/backend/*`, which the
 * Next.js server proxies to the internal API service.
 */

export const API_BASE_PATH = "/backend";

/** Sent with every request; the API rejects mutations without it (CSRF control). */
export const CSRF_HEADER = "X-Requested-With";
export const CSRF_HEADER_VALUE = "datacraft-web";

export const NETWORK_ERROR_MESSAGE =
  "서버에 연결할 수 없습니다. 앱이 실행 중인지 확인해 주세요.";
const UNEXPECTED_MESSAGE = "서버 응답을 처리할 수 없습니다.";

/** Normalizes anything thrown by a request into an ApiError. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  return new ApiError({ status: 0, code: "UNKNOWN", message: UNEXPECTED_MESSAGE });
}

export type ApiErrorDetail = { field: string | null; message: string };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly details: readonly ApiErrorDetail[];

  constructor(init: {
    status: number;
    code: string;
    message: string;
    requestId?: string | null;
    details?: readonly ApiErrorDetail[];
  }) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.requestId = init.requestId ?? null;
    this.details = init.details ?? [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Converts an error response body into an ApiError without trusting its shape. */
export function parseApiError(status: number, body: unknown): ApiError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  if (error === null) {
    return new ApiError({ status, code: "UNKNOWN", message: UNEXPECTED_MESSAGE });
  }
  const details = Array.isArray(error.details)
    ? error.details.filter(isRecord).map((detail) => ({
        field: typeof detail.field === "string" ? detail.field : null,
        message: typeof detail.message === "string" ? detail.message : "",
      }))
    : [];
  return new ApiError({
    status,
    code: typeof error.code === "string" ? error.code : "UNKNOWN",
    message:
      typeof error.message === "string" ? error.message : UNEXPECTED_MESSAGE,
    requestId: typeof error.request_id === "string" ? error.request_id : null,
    details,
  });
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set(CSRF_HEADER, CSRF_HEADER_VALUE);
  headers.set("Accept", "application/json");

  let response: Response;
  try {
    response = await fetch(`${API_BASE_PATH}${path}`, {
      ...init,
      headers,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") {
      throw cause;
    }
    throw new ApiError({
      status: 0,
      code: "NETWORK",
      message: NETWORK_ERROR_MESSAGE,
    });
  }

  if (response.status === 204) {
    return undefined as T;
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    throw parseApiError(response.status, body);
  }
  return body as T;
}
