"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { CircleCheck, Copy, FileUp } from "lucide-react";

import { ErrorNotice } from "@/components/error-notice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { ApiError, toApiError } from "@/lib/api/client";
import { importDataset, type ImportHandle } from "@/lib/api/datasets";
import { formatBytes, formatNumber } from "@/lib/format";
import type { CsvEncoding, ImportResult, Limits } from "@/lib/types/api";
import { isCsvFile, validateSelectedFile } from "@/lib/upload-validation";
import { cn } from "@/lib/utils";

type UploadPanelProps = {
  limits: Limits;
  /** When set, the file is added as a new version of this dataset. */
  datasetId?: string;
  onImported: (result: ImportResult) => void;
};

const DUPLICATE_CODE = "DUPLICATE_DATA";

/** The server names the dataset that already holds the same data. */
function existingDatasetId(error: ApiError): string | null {
  const detail = error.details.find(
    (item) => item.field === "existing_dataset_id",
  );
  return detail && /^[0-9a-f-]{36}$/.test(detail.message) ? detail.message : null;
}

type Phase =
  | { kind: "idle" }
  | { kind: "uploading"; progress: number }
  | { kind: "done"; result: ImportResult }
  | { kind: "failed"; error: ApiError };

export function UploadPanel({ limits, datasetId, onImported }: UploadPanelProps) {
  const fileInputId = useId();
  const nameInputId = useId();
  const encodingId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const handleRef = useRef<ImportHandle | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [encoding, setEncoding] = useState<CsvEncoding>("utf-8");
  const [dragging, setDragging] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  const uploading = phase.kind === "uploading";
  const accept = limits.allowed_extensions.map((ext) => `.${ext}`).join(",");

  function selectFile(selected: File | null) {
    setPhase({ kind: "idle" });
    if (selected === null) {
      setFile(null);
      setFileError(null);
      return;
    }
    const problem = validateSelectedFile(selected, limits);
    setFile(problem === null ? selected : null);
    setFileError(problem);
  }

  async function submit(allowDuplicate = false) {
    if (file === null || uploading) {
      return;
    }
    setPhase({ kind: "uploading", progress: 0 });
    const handle = importDataset(
      {
        file,
        name: datasetId ? undefined : name,
        datasetId,
        encoding: isCsvFile(file.name) ? encoding : undefined,
        allowDuplicate,
      },
      (fraction) => setPhase({ kind: "uploading", progress: fraction }),
    );
    handleRef.current = handle;
    try {
      const result = await handle.promise;
      setPhase({ kind: "done", result });
      setFile(null);
      setName("");
      if (inputRef.current) {
        inputRef.current.value = "";
      }
      onImported(result);
    } catch (error) {
      const apiError = toApiError(error);
      setPhase(
        apiError.code === "CANCELLED"
          ? { kind: "idle" }
          : { kind: "failed", error: apiError },
      );
    } finally {
      handleRef.current = null;
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div
        onDragOver={(event) => {
          event.preventDefault();
          if (!uploading) {
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (!uploading) {
            selectFile(event.dataTransfer.files.item(0));
          }
        }}
        className={cn(
          "flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-8 text-center transition-colors",
          dragging && "border-ring bg-muted",
        )}
      >
        <FileUp aria-hidden="true" className="size-8 text-muted-foreground" />
        <div>
          <Label htmlFor={fileInputId} className="justify-center text-base">
            {datasetId ? "새 버전으로 불러올 파일" : "불러올 파일"}
          </Label>
          <p id={hintId} className="mt-1 text-sm text-muted-foreground">
            파일을 이곳에 끌어다 놓거나 아래에서 선택하세요. CSV · XLSX · JSON ·
            JSONL은 최대 {formatBytes(limits.max_upload_bytes)}, Parquet은 최대{" "}
            {formatBytes(limits.max_parquet_upload_bytes)}까지 불러올 수
            있습니다.
          </p>
        </div>
        <Input
          ref={inputRef}
          id={fileInputId}
          type="file"
          accept={accept}
          disabled={uploading}
          aria-describedby={hintId}
          aria-invalid={fileError !== null}
          className="max-w-md"
          onChange={(event) => selectFile(event.target.files?.item(0) ?? null)}
        />
        {file ? (
          <p className="text-sm">
            <span className="font-medium">{file.name}</span>
            <span className="ml-2 text-muted-foreground">
              {formatBytes(file.size)}
            </span>
          </p>
        ) : null}
        {fileError ? (
          <p role="alert" className="text-sm text-destructive">
            {fileError}
          </p>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-4">
        {datasetId ? null : (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={nameInputId}>데이터셋 이름 (선택)</Label>
            <Input
              id={nameInputId}
              value={name}
              maxLength={200}
              disabled={uploading}
              placeholder="비워 두면 파일 이름을 사용합니다"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        )}
        {file && isCsvFile(file.name) ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={encodingId}>CSV 문자 인코딩</Label>
            <select
              id={encodingId}
              value={encoding}
              disabled={uploading}
              onChange={(event) =>
                setEncoding(event.target.value as CsvEncoding)
              }
              className="h-8 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
            >
              <option value="utf-8">UTF-8 (기본)</option>
              <option value="cp949">CP949 (한글 Windows · 엑셀)</option>
            </select>
          </div>
        ) : null}
      </div>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={file === null || uploading}>
          {uploading ? "불러오는 중…" : "불러오기"}
        </Button>
        {/* Only sending the file can be cancelled; once it has arrived the
            server finishes or stops within its time limit (ADR-019). */}
        {phase.kind === "uploading" && phase.progress < 1 ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => handleRef.current?.cancel()}
          >
            보내기 취소
          </Button>
        ) : null}
      </div>

      {phase.kind === "uploading" ? (
        <div role="status" className="flex flex-col gap-1.5">
          <Progress
            value={Math.round(phase.progress * 100)}
            aria-label="업로드 진행률"
          />
          <p className="text-sm text-muted-foreground">
            {phase.progress < 1
              ? `파일을 보내는 중입니다 (${Math.round(phase.progress * 100)}%). 이 단계는 취소할 수 있습니다.`
              : `서버가 파일을 검사하고 저장하는 중입니다. 이 단계는 취소할 수 없고, 최대 ${formatNumber(limits.import_timeout_seconds)}초 안에 끝나거나 아무것도 저장하지 않고 중단됩니다.`}
          </p>
        </div>
      ) : null}

      {phase.kind === "failed" && phase.error.code === DUPLICATE_CODE ? (
        <Alert role="alert">
          <Copy aria-hidden="true" />
          <AlertTitle>이미 저장된 데이터입니다</AlertTitle>
          <AlertDescription>
            <p>{phase.error.message}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {existingDatasetId(phase.error) ? (
                <Link
                  href={`/datasets/${existingDatasetId(phase.error)}`}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  기존 데이터셋 열기
                </Link>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void submit(true)}
              >
                그래도 불러오기
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : phase.kind === "failed" ? (
        <ErrorNotice title="파일을 불러오지 못했습니다" error={phase.error} />
      ) : null}

      {phase.kind === "done" ? (
        <Alert role="status">
          <CircleCheck aria-hidden="true" />
          <AlertTitle>
            ‘{phase.result.dataset.name}’ 버전{" "}
            {phase.result.version.version_number}을(를) 저장했습니다
          </AlertTitle>
          <AlertDescription>
            <p>
              {formatNumber(phase.result.version.row_count)}행 ·{" "}
              {formatNumber(phase.result.version.column_count)}열
            </p>
            {phase.result.version.warnings.length > 0 ? (
              <ul className="mt-1 list-disc pl-5">
                {phase.result.version.warnings.map((warning) => (
                  <li key={warning.code}>{warning.message}</li>
                ))}
              </ul>
            ) : null}
            {datasetId ? null : (
              <Link
                href={`/datasets/${phase.result.dataset.id}`}
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                  "mt-2",
                )}
              >
                데이터셋 열기
              </Link>
            )}
          </AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}
