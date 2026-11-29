"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Check, CircleOff, LoaderCircle, Lock, Sparkles, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { ASSISTANT_TOGGLE_SELECTOR } from "@/components/assistant/assistant-toggle";
import {
  ContextPreviewDialog,
  type ContextPreviewState,
} from "@/components/assistant/context-preview-dialog";
import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { getAssistantStatus } from "@/lib/api/assistant";
import { toApiError, type ApiError } from "@/lib/api/client";
import { useApiQuery } from "@/lib/api/use-api-query";
import {
  clearConversation,
  historyForRequest,
  loadConversation,
  saveConversation,
  type AssistantScope,
  type ConversationTurn,
} from "@/lib/assistant/conversation";
import { formatNumber } from "@/lib/format";
import type { AssistantTurn, AssistantUsage, ContextPreview } from "@/lib/types/api";

/** One part of the context a screen sends with a question, shown as a switch. */
export type ContextChip = {
  id: string;
  label: string;
  on: boolean;
  /** Always sent (for example the pipeline's current graph): cannot be turned off. */
  locked?: boolean;
};

/**
 * An answer as the panel needs it. `payload` is the screen's own: the panel
 * never looks inside and hands it back through `renderProposal`. It lives
 * only in memory; after a reload the turn shows its text and its SQL only.
 */
export type AssistantAnswer = {
  reply: string;
  usage: AssistantUsage;
  /** The proposed SQL, kept with the turn and sent back as history. */
  sql?: string | null;
  payload: unknown;
};

export type AssistantPanelProps = {
  /**
   * Whether the panel is shown. Keep the panel mounted while it is closed:
   * a question being answered, the typed question and the proposal cards of
   * this visit survive closing and reopening. Unmounting stops waiting.
   */
  open: boolean;
  /** Which conversation this is (one per screen, kept in this browser tab). */
  scope: AssistantScope;
  chips: ContextChip[];
  onToggleChip: (id: string) => void;
  /** Sends a question with the screen's context. Aborting `signal` stops waiting. */
  ask: (question: string, history: AssistantTurn[], signal: AbortSignal) => Promise<AssistantAnswer>;
  /** Exactly what `ask` would send for the same question and history. */
  preview: (question: string, history: AssistantTurn[]) => Promise<ContextPreview>;
  /** The screen's card for an answer's proposal (SQL, graph). */
  renderProposal: (answer: AssistantAnswer) => ReactNode;
  /** A short remark about what is sent, under the chips. */
  note?: string;
  /** "닫기", Escape on the sheet: the screen closes the panel. */
  onClose: () => void;
  /** Layout classes for the docked panel (it is 24rem wide and as tall as the window). */
  className?: string;
};

/** The panel docks beside the screen from this width (Tailwind `xl`, 1280px); below, it is a sheet. */
export const ASSISTANT_DOCK_QUERY = "(min-width: 80rem)";
/** Marks the docked panel and the sheet (`data-assistant-panel`). */
const PANEL_SELECTOR = "[data-assistant-panel]";
/** Longest question the API accepts (`MAX_QUESTION_LENGTH`). */
export const MAX_QUESTION_LENGTH = 2000;

const OFF_TEXT = "AI 도우미가 꺼져 있습니다. 켜는 방법은 README의 'AI 도우미' 절을 보세요.";
const NO_KEY_TEXT = "OpenAI API 키가 설정되지 않았습니다.";
const CANCELLED_TEXT =
  "기다리기를 멈췄습니다. 이미 보낸 질문은 OpenAI에서 끝까지 처리되어 요금이 생길 수 있습니다.";

type Entry = { turn: ConversationTurn; answer: AssistantAnswer | null };
type Conversation = { scope: AssistantScope; entries: Entry[] };
type Question = { scope: AssistantScope; text: string; controller: AbortController };
type Outcome =
  | { scope: AssistantScope; kind: "failed"; error: ApiError }
  | { scope: AssistantScope; kind: "cancelled" };

function restored(scope: AssistantScope): Entry[] {
  return loadConversation(scope).map((turn) => ({ turn, answer: null }));
}

function subscribeToWidth(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") {
    return () => {};
  }
  const query = window.matchMedia(ASSISTANT_DOCK_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isWide(): boolean {
  return typeof window.matchMedia !== "function" || window.matchMedia(ASSISTANT_DOCK_QUERY).matches;
}

function wideOnServer(): boolean {
  return true;
}

/**
 * The "AI 도우미" button of the screen on show. Next.js keeps visited screens
 * hidden in the page with their own toggles, so the first match may be one
 * that cannot take the focus; a shown element has layout boxes.
 */
function shownToggle(): HTMLElement | null {
  const toggles = Array.from(document.querySelectorAll<HTMLElement>(ASSISTANT_TOGGLE_SELECTOR));
  return toggles.find((toggle) => toggle.getClientRects().length > 0) ?? toggles[0] ?? null;
}

/** Rejects once `signal` is aborted; only ever awaited through `Promise.race`. */
function whenAborted(signal: AbortSignal): Promise<never> {
  const stopped = new Promise<never>((_resolve, reject) => {
    signal.addEventListener(
      "abort",
      () => reject(new DOMException("The operation was aborted.", "AbortError")),
      { once: true },
    );
  });
  // Aborting after the answer arrived is not an unhandled rejection.
  stopped.catch(() => {});
  return stopped;
}

function TurnItem({
  entry,
  renderProposal,
}: {
  entry: Entry;
  renderProposal: (answer: AssistantAnswer) => ReactNode;
}) {
  const { turn, answer } = entry;
  if (turn.role === "user") {
    return (
      <li className="flex flex-col items-end gap-1">
        <span className="text-xs text-muted-foreground">나</span>
        <p className="max-w-[90%] rounded-lg bg-muted px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap">
          {turn.text}
        </p>
      </li>
    );
  }
  return (
    <li className="flex flex-col gap-2">
      <span className="text-xs text-muted-foreground">AI</span>
      {/* Plain text only: an answer is never read as HTML or markdown. */}
      <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{turn.text}</p>
      {answer !== null ? (
        <div>{renderProposal(answer)}</div>
      ) : turn.sql ? (
        // Restored after a reload: the card is gone, the proposed SQL can still be read and copied.
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">제안한 SQL</span>
          <pre className="max-h-64 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
            {turn.sql}
          </pre>
        </div>
      ) : null}
      {turn.usage ? (
        <p className="text-xs text-muted-foreground">
          {`토큰 입력 ${formatNumber(turn.usage.input_tokens)} · 출력 ${formatNumber(turn.usage.output_tokens)}`}
        </p>
      ) : null}
    </li>
  );
}

/** What goes with a question, as switches, and the way to see all of it. */
function ContextChips({
  chips,
  onToggleChip,
  canPreview,
  onPreview,
  note,
}: {
  chips: ContextChip[];
  onToggleChip: (id: string) => void;
  canPreview: boolean;
  onPreview: () => void;
  note?: string;
}) {
  const labelId = useId();
  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-3">
      <div role="group" aria-labelledby={labelId} className="flex flex-wrap items-center gap-1.5">
        <span id={labelId} className="text-xs text-muted-foreground">
          붙는 내용:
        </span>
        {chips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            aria-pressed={chip.on}
            aria-disabled={chip.locked ? true : undefined}
            title={chip.locked ? "이 내용은 항상 함께 보냅니다" : undefined}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              chip.on
                ? "border-primary/40 bg-primary/10 text-foreground"
                : "border-border text-muted-foreground hover:bg-muted",
              chip.locked && "cursor-default hover:bg-primary/10",
            )}
            onClick={() => {
              if (!chip.locked) {
                onToggleChip(chip.id);
              }
            }}
          >
            {chip.locked ? (
              <Lock aria-hidden="true" className="size-3" />
            ) : chip.on ? (
              <Check aria-hidden="true" className="size-3" />
            ) : null}
            {chip.label}
          </button>
        ))}
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!canPreview}
          title={canPreview ? undefined : "질문을 쓰면 보낼 내용을 볼 수 있습니다"}
          onClick={onPreview}
        >
          보낼 내용 보기
        </Button>
      </div>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

/**
 * The "AI 도우미" panel (ADR-020): a conversation about the current screen.
 *
 * Answers are suggestions the screen shows through `renderProposal`; nothing
 * is applied, run or saved from here. One question is asked at a time, and
 * "취소" only stops waiting (OpenAI may still finish and bill the question).
 * The conversation is kept in this browser tab per `scope`. From 1280px the
 * panel is a column beside the screen; below that it opens as a sheet. While
 * `open` is false nothing is shown, but the panel keeps its state.
 */
export function AssistantPanel({
  open,
  scope,
  chips,
  onToggleChip,
  ask,
  preview,
  renderProposal,
  note,
  onClose,
  className,
}: AssistantPanelProps) {
  const titleId = useId();
  const questionId = useId();
  const hintId = useId();
  const docked = useSyncExternalStore(subscribeToWidth, isWide, wideOnServer);
  const status = useApiQuery("assistant-status", getAssistantStatus);

  const [conversation, setConversation] = useState<Conversation | null>(null);
  // The typed question belongs to one conversation: another scope starts empty.
  const [typed, setTyped] = useState<{ scope: AssistantScope; text: string }>(() => ({
    scope,
    text: "",
  }));
  const [pending, setPending] = useState<Question | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [previewState, setPreviewState] = useState<ContextPreviewState | null>(null);

  /** The question being waited for; set and checked synchronously, so a second send never slips through. */
  const inFlight = useRef<Question | null>(null);
  const previewRequest = useRef<object | null>(null);
  /** Set when the panel opened to take the keyboard; the question box takes it once it exists. */
  const focusPending = useRef(false);
  const panelRef = useRef<HTMLElement>(null);
  const questionRef = useRef<HTMLTextAreaElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  const entries = conversation !== null && conversation.scope === scope ? conversation.entries : [];
  const draft = typed.scope === scope ? typed.text : "";
  const question = draft.trim();
  const tooLong = question.length > MAX_QUESTION_LENGTH;
  const state = status.data?.state ?? null;
  const ready = state === "ready";
  const waitingFor = pending !== null && pending.scope === scope ? pending : null;
  const waiting = waitingFor !== null;
  const canSend = ready && pending === null && question.length > 0 && !tooLong;
  const canPreview = question.length > 0 && !tooLong;
  const visibleOutcome = outcome !== null && outcome.scope === scope ? outcome : null;

  useEffect(() => {
    // The stored conversation is read once the panel is on screen (never while
    // rendering, so server and browser render the same). A conversation
    // already in memory for this scope keeps its proposals.
    const timer = setTimeout(() => {
      setConversation((current) =>
        current !== null && current.scope === scope ? current : { scope, entries: restored(scope) },
      );
    }, 0);
    return () => {
      clearTimeout(timer);
      // Leaving the conversation (unmounted, a hidden screen, another scope)
      // stops waiting. Closing the panel does not.
      inFlight.current?.controller.abort();
    };
  }, [scope]);

  useEffect(() => {
    if (conversation !== null) {
      saveConversation(
        conversation.scope,
        conversation.entries.map((entry) => entry.turn),
      );
    }
  }, [conversation]);

  useEffect(() => {
    const log = logRef.current;
    if (log !== null) {
      log.scrollTop = log.scrollHeight;
    }
  }, [entries.length, waiting]);

  useEffect(() => {
    if (!open) {
      focusPending.current = false;
      return;
    }
    // Opened with the toggle, or as a sheet (which holds the keyboard):
    // continue in the question box. Docked and restored open on page load:
    // leave the focus where it is.
    if (docked && document.activeElement?.closest(ASSISTANT_TOGGLE_SELECTOR) == null) {
      return;
    }
    const box = questionRef.current;
    if (box !== null) {
      box.focus();
      return;
    }
    // The box appears once the status is known (and the sheet is rendered).
    focusPending.current = true;
    if (docked) {
      panelRef.current?.focus();
    }
  }, [open, docked]);

  /** The question box; takes the focus the panel was opened for once it exists. */
  const attachQuestion = useCallback((node: HTMLTextAreaElement | null) => {
    questionRef.current = node;
    if (node === null || !focusPending.current) {
      return;
    }
    focusPending.current = false;
    const active = document.activeElement;
    if (
      active === null ||
      active === document.body ||
      active.closest(PANEL_SELECTOR) !== null ||
      active.closest(ASSISTANT_TOGGLE_SELECTOR) !== null
    ) {
      node.focus();
    }
  }, []);

  /** The conversation; shows its newest turn whenever it appears (also after reopening). */
  const attachLog = useCallback((node: HTMLDivElement | null) => {
    logRef.current = node;
    if (node !== null) {
      node.scrollTop = node.scrollHeight;
    }
  }, []);

  function currentEntries(): Entry[] {
    return conversation !== null && conversation.scope === scope
      ? conversation.entries
      : restored(scope);
  }

  function setDraft(text: string) {
    setTyped({ scope, text });
  }

  /** Puts a question that got no answer back into its (still empty) question box. */
  function giveBack(asked: Question) {
    setTyped((current) =>
      current.scope === asked.scope && current.text.trim().length === 0
        ? { scope: asked.scope, text: asked.text }
        : current,
    );
  }

  async function waitForAnswer(asked: Question, history: AssistantTurn[]) {
    let result: { ok: true; answer: AssistantAnswer } | { ok: false; error: unknown };
    try {
      const { signal } = asked.controller;
      // Stop waiting as soon as the signal is aborted, even if `ask` ignores it.
      const answer = await Promise.race([ask(asked.text, history, signal), whenAborted(signal)]);
      result = { ok: true, answer };
    } catch (error) {
      result = { ok: false, error };
    }
    if (inFlight.current !== asked) {
      // "취소" or "새 대화" already stopped waiting for this one.
      return;
    }
    inFlight.current = null;
    // "취소" disappears with the wait; the keyboard continues in the question box.
    if (cancelRef.current !== null && document.activeElement === cancelRef.current) {
      questionRef.current?.focus();
    }
    setPending(null);
    if (asked.controller.signal.aborted) {
      setOutcome({ scope: asked.scope, kind: "cancelled" });
      giveBack(asked);
      return;
    }
    if (!result.ok) {
      const error = toApiError(result.error);
      setOutcome({ scope: asked.scope, kind: "failed", error });
      giveBack(asked);
      if (error.code === "AI_UNAVAILABLE" || error.code === "AI_NOT_CONFIGURED") {
        status.reload();
      }
      return;
    }
    const { answer } = result;
    const added: Entry[] = [
      { turn: { role: "user", text: asked.text }, answer: null },
      {
        turn: { role: "assistant", text: answer.reply, sql: answer.sql ?? null, usage: answer.usage },
        answer,
      },
    ];
    setConversation((current) => ({
      scope: asked.scope,
      entries: [
        ...(current !== null && current.scope === asked.scope ? current.entries : restored(asked.scope)),
        ...added,
      ],
    }));
    setAnnouncement(`AI 답: ${answer.reply}`);
  }

  function send() {
    if (inFlight.current !== null || !canSend) {
      return;
    }
    const asked: Question = { scope, text: question, controller: new AbortController() };
    inFlight.current = asked;
    setPending(asked);
    setDraft("");
    setOutcome(null);
    setAnnouncement("");
    void waitForAnswer(asked, historyForRequest(currentEntries().map((entry) => entry.turn)));
    // The send button is disabled while waiting; keep the keyboard in the panel.
    questionRef.current?.focus();
  }

  function cancel() {
    const asked = inFlight.current;
    if (asked === null) {
      return;
    }
    inFlight.current = null;
    asked.controller.abort();
    setPending(null);
    setOutcome({ scope: asked.scope, kind: "cancelled" });
    giveBack(asked);
    // "취소" disappears; the keyboard continues in the question box.
    questionRef.current?.focus();
  }

  function close() {
    closePreview();
    onClose();
  }

  function startOver() {
    const asked = inFlight.current;
    if (asked !== null) {
      inFlight.current = null;
      asked.controller.abort();
      setPending(null);
    }
    setConversation({ scope, entries: [] });
    clearConversation(scope);
    setOutcome(null);
    setAnnouncement("");
  }

  async function openPreview() {
    if (!canPreview) {
      return;
    }
    const request = {};
    previewRequest.current = request;
    setPreviewState({ status: "loading" });
    let next: ContextPreviewState;
    try {
      next = {
        status: "done",
        preview: await preview(
          question,
          historyForRequest(currentEntries().map((entry) => entry.turn)),
        ),
      };
    } catch (error) {
      next = { status: "failed", error: toApiError(error) };
    }
    if (previewRequest.current === request) {
      setPreviewState(next);
    }
  }

  function closePreview() {
    previewRequest.current = null;
    setPreviewState(null);
  }

  let footer: ReactNode;
  if (status.data === null) {
    footer = status.error ? (
      <ErrorNotice
        title="AI 도우미 상태를 확인하지 못했습니다"
        error={status.error}
        onRetry={status.reload}
      />
    ) : (
      <p className="text-sm text-muted-foreground">AI 도우미 상태를 확인하는 중…</p>
    );
  } else if (state === "off") {
    footer = (
      <p className="flex items-start gap-2 text-sm leading-relaxed text-muted-foreground">
        <CircleOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>{OFF_TEXT}</span>
      </p>
    );
  } else if (state === "not_configured") {
    footer = (
      <div className="flex flex-col gap-1">
        <p className="flex items-start gap-2 text-sm leading-relaxed">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>{NO_KEY_TEXT}</span>
        </p>
        <p className="pl-6 text-xs text-muted-foreground">
          키를 넣는 방법은 README의 &apos;AI 도우미&apos; 절을 보세요.
        </p>
      </div>
    );
  } else {
    footer = (
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <Label htmlFor={questionId} className="sr-only">
          질문
        </Label>
        <Textarea
          id={questionId}
          ref={attachQuestion}
          value={draft}
          rows={3}
          placeholder="질문을 입력하세요"
          aria-describedby={hintId}
          aria-invalid={tooLong || undefined}
          className="max-h-48 resize-y leading-relaxed"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // An IME still composing a syllable sends its own Enter first.
            if (
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              send();
            }
          }}
        />
        <div className="flex items-center gap-2">
          <p id={hintId} className="text-xs text-muted-foreground">
            Ctrl+Enter로 보냅니다.{" "}
            <span className={tooLong ? "text-destructive" : undefined}>
              {formatNumber(question.length)} / {formatNumber(MAX_QUESTION_LENGTH)}자
            </span>
          </p>
          <Button type="submit" size="sm" className="ml-auto" disabled={!canSend}>
            보내기
          </Button>
        </div>
      </form>
    );
  }

  const body = (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
        <Sparkles aria-hidden="true" className="size-4 shrink-0 text-primary" />
        <h2 id={titleId} className="text-base font-semibold">
          AI 도우미
        </h2>
        {ready && status.data?.model ? (
          <span className="truncate text-xs text-muted-foreground">{status.data.model}</span>
        ) : null}
        <div className="ml-auto flex shrink-0 gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={entries.length === 0 && pending === null && visibleOutcome === null}
            onClick={startOver}
          >
            새 대화
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={close}>
            닫기
          </Button>
        </div>
      </div>
      {ready ? (
        <ContextChips
          chips={chips}
          onToggleChip={onToggleChip}
          canPreview={canPreview}
          onPreview={() => void openPreview()}
          note={note}
        />
      ) : null}
      <div ref={attachLog} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {entries.length === 0 && !waiting ? (
          <p className="text-sm text-muted-foreground">
            지금 화면에 대해 물어보세요. AI의 제안은 버튼을 눌러 적용하기 전에는 아무것도
            바꾸지 않습니다.
          </p>
        ) : (
          <ol aria-label="대화" className="flex flex-col gap-4">
            {entries.map((entry, index) => (
              <TurnItem key={index} entry={entry} renderProposal={renderProposal} />
            ))}
            {waitingFor !== null ? (
              <TurnItem
                entry={{ turn: { role: "user", text: waitingFor.text }, answer: null }}
                renderProposal={renderProposal}
              />
            ) : null}
          </ol>
        )}
        {waiting ? (
          <div className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            <span>생각 중…</span>
            <Button
              ref={cancelRef}
              type="button"
              size="xs"
              variant="outline"
              className="ml-auto"
              onClick={cancel}
            >
              취소
            </Button>
          </div>
        ) : null}
        {visibleOutcome?.kind === "failed" ? (
          <div className="mt-3">
            <ErrorNotice title="답을 받지 못했습니다" error={visibleOutcome.error} />
          </div>
        ) : null}
        {visibleOutcome?.kind === "cancelled" ? (
          <p className="mt-3 text-xs text-muted-foreground">{CANCELLED_TEXT}</p>
        ) : null}
      </div>
      <div className="shrink-0 border-t border-border px-4 py-3">{footer}</div>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
      <ContextPreviewDialog state={previewState} onClose={closePreview} />
    </>
  );

  if (docked) {
    // Closed: nothing on screen (and no grid cell), but the state above stays.
    if (!open) {
      return null;
    }
    return (
      <aside
        ref={panelRef}
        role="complementary"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-assistant-panel=""
        className={cn(
          "sticky top-8 flex h-[calc(100dvh-4rem-var(--title-bar-height))] w-96 shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-background outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
          className,
        )}
      >
        {body}
      </aside>
    );
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          close();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/30" />
        <Dialog.Popup
          aria-labelledby={titleId}
          data-assistant-panel=""
          initialFocus={() => questionRef.current ?? true}
          // Closing continues at the screen's "AI 도우미" button, also when the
          // sheet opened by itself on page load (nothing was focused before).
          finalFocus={() => shownToggle() ?? true}
          className="fixed inset-y-0 right-0 z-40 flex w-96 max-w-[calc(100vw-2rem)] flex-col border-l border-border bg-background shadow-xl outline-none"
        >
          {body}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
