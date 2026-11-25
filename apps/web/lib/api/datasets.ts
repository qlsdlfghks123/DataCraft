import {
  API_BASE_PATH,
  ApiError,
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  NETWORK_ERROR_MESSAGE,
  apiFetch,
  parseApiError,
} from "@/lib/api/client";
import type {
  CsvEncoding,
  DatasetDetail,
  DatasetList,
  ImportPreview,
  ImportResult,
  Limits,
  Preview,
} from "@/lib/types/api";

type Page = { offset?: number; limit?: number };

function query(params: Record<string, number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export function getLimits(signal?: AbortSignal): Promise<Limits> {
  return apiFetch<Limits>("/settings/limits", { signal });
}

export function listDatasets(
  page: Page = {},
  signal?: AbortSignal,
): Promise<DatasetList> {
  return apiFetch<DatasetList>(`/datasets${query(page)}`, { signal });
}

export function getDataset(
  datasetId: string,
  signal?: AbortSignal,
): Promise<DatasetDetail> {
  return apiFetch<DatasetDetail>(`/datasets/${encodeURIComponent(datasetId)}`, {
    signal,
  });
}

export function getPreview(
  datasetId: string,
  versionId: string,
  page: Page = {},
  signal?: AbortSignal,
): Promise<Preview> {
  const path = `/datasets/${encodeURIComponent(datasetId)}/versions/${encodeURIComponent(versionId)}/preview`;
  return apiFetch<Preview>(`${path}${query(page)}`, { signal });
}

/**
 * Takes a dataset out of use; nothing is deleted from storage. Refused with
 * a CONFLICT error that lists what still reads the dataset.
 */
export function archiveDataset(datasetId: string): Promise<void> {
  return apiFetch<void>(`/datasets/${encodeURIComponent(datasetId)}/archive`, {
    method: "POST",
  });
}

export type ImportRequest = {
  file: File;
  /** Name for a new dataset. Leave empty to use the file name. */
  name?: string;
  /** Add the file as the next version of this dataset. */
  datasetId?: string;
  encoding?: CsvEncoding;
  /** The worksheet of an XLSX file to read; the first one when left out. */
  sheet?: string;
  /** Keep a copy even when the same data is already stored. */
  allowDuplicate?: boolean;
};

export type ImportPreviewOptions = {
  /** Leave out to let the server pick the first of UTF-8 and CP949 that reads the file. */
  encoding?: CsvEncoding;
  /** Leave out to read the first worksheet. */
  sheet?: string;
};

/**
 * Reads a file the way an import would and returns its columns, types,
 * warnings and first rows. Nothing is stored on the server (T32).
 */
export function previewImport(
  file: File,
  options: ImportPreviewOptions = {},
  signal?: AbortSignal,
): Promise<ImportPreview> {
  const form = new FormData();
  if (options.encoding) {
    form.append("encoding", options.encoding);
  }
  if (options.sheet) {
    form.append("sheet", options.sheet);
  }
  form.append("file", file, file.name);
  // No Content-Type header: the browser adds it with the multipart boundary.
  return apiFetch<ImportPreview>("/datasets/import/preview", {
    method: "POST",
    body: form,
    signal,
  });
}

export type ImportHandle = {
  promise: Promise<ImportResult>;
  cancel: () => void;
};

/**
 * Uploads one file. XMLHttpRequest is used because `fetch` cannot report
 * upload progress. `onProgress` receives a fraction between 0 and 1.
 */
export function importDataset(
  request: ImportRequest,
  onProgress?: (fraction: number) => void,
): ImportHandle {
  const form = new FormData();
  if (request.name?.trim()) {
    form.append("name", request.name.trim());
  }
  if (request.datasetId) {
    form.append("dataset_id", request.datasetId);
  }
  if (request.encoding) {
    form.append("encoding", request.encoding);
  }
  if (request.sheet) {
    form.append("sheet", request.sheet);
  }
  if (request.allowDuplicate) {
    form.append("duplicate", "allow");
  }
  form.append("file", request.file, request.file.name);

  const xhr = new XMLHttpRequest();
  const promise = new Promise<ImportResult>((resolve, reject) => {
    xhr.open("POST", `${API_BASE_PATH}/datasets/import`);
    xhr.setRequestHeader(CSRF_HEADER, CSRF_HEADER_VALUE);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.responseType = "text";

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(event.loaded / event.total);
      }
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && body !== null) {
        resolve(body as ImportResult);
      } else {
        reject(parseApiError(xhr.status, body));
      }
    };
    xhr.onerror = () =>
      reject(
        new ApiError({ status: 0, code: "NETWORK", message: NETWORK_ERROR_MESSAGE }),
      );
    xhr.onabort = () =>
      reject(
        new ApiError({
          status: 0,
          code: "CANCELLED",
          message: "업로드를 취소했습니다.",
        }),
      );
    xhr.send(form);
  });
  return { promise, cancel: () => xhr.abort() };
}
