"use client";

import { Dialog } from "@base-ui/react/dialog";

import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import type { ContextPreview } from "@/lib/types/api";

export type ContextPreviewState =
  | { status: "loading" }
  | { status: "done"; preview: ContextPreview }
  | { status: "failed"; error: ApiError };

type ContextPreviewDialogProps = {
  /** Null while the dialog is closed. */
  state: ContextPreviewState | null;
  onClose: () => void;
};

const ROLE_LABELS: Record<ContextPreview["messages"][number]["role"], string> = {
  user: "사용자",
  assistant: "AI",
};

/** File names are never sent, but a dataset not named at import is named after its file. */
const DATASET_NAME_NOTE =
  "데이터셋 이름은 보냅니다. 불러올 때 이름을 적지 않았다면 처음 올린 파일 이름(확장자 제외)입니다.";

const PRE_CLASS =
  "max-h-80 overflow-y-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap";

function PreviewBody({ preview }: { preview: ContextPreview }) {
  const total =
    preview.instructions.length +
    preview.messages.reduce((sum, message) => sum + message.content.length, 0);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-muted-foreground">
        지시문 {formatNumber(preview.instructions.length)}자 · 메시지{" "}
        {formatNumber(preview.messages.length)}개 · 모두 {formatNumber(total)}자 · 답 형식{" "}
        <span className="font-mono">{preview.schema_name}</span>
      </p>
      <section className="flex flex-col gap-1.5">
        <h3 className="text-sm font-medium">지시문</h3>
        <pre className={PRE_CLASS}>{preview.instructions}</pre>
      </section>
      {preview.messages.map((message, index) => (
        <section key={index} className="flex flex-col gap-1.5">
          <h3 className="text-sm font-medium">
            메시지 {index + 1} · {ROLE_LABELS[message.role]}
          </h3>
          <pre className={PRE_CLASS}>{message.content}</pre>
        </section>
      ))}
    </div>
  );
}

/**
 * Shows exactly what a question would send to OpenAI (the API builds it with
 * the same function that sends it). Opening it sends nothing.
 */
export function ContextPreviewDialog({ state, onClose }: ContextPreviewDialogProps) {
  return (
    <Dialog.Root
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[48rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-border bg-background p-5 shadow-lg outline-none">
          <div className="flex flex-col gap-1.5">
            <Dialog.Title className="text-base font-semibold">보낼 내용</Dialog.Title>
            <Dialog.Description className="text-sm leading-relaxed text-muted-foreground">
              질문을 보내면 아래 내용이 그대로 OpenAI로 갑니다. 아직 아무것도 보내지
              않았고, API 키는 들어 있지 않습니다. 데이터 행과 결과는 보내지 않지만, 직접
              쓴 SQL이나 필터 조건 안의 값은 함께 갑니다. {DATASET_NAME_NOTE}
            </Dialog.Description>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {state === null ? null : state.status === "loading" ? (
              <p className="text-sm text-muted-foreground">보낼 내용을 만드는 중…</p>
            ) : state.status === "failed" ? (
              <ErrorNotice title="보낼 내용을 만들지 못했습니다" error={state.error} />
            ) : (
              <PreviewBody preview={state.preview} />
            )}
          </div>
          <div className="flex justify-end">
            <Dialog.Close render={<Button variant="outline" />}>닫기</Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
