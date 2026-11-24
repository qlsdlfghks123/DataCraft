/**
 * The AI assistant conversation of one screen, kept in this browser tab
 * (ADR-020). The server keeps no conversation: the recent turns go with every
 * question.
 *
 * A conversation lives in `sessionStorage` under one key per screen
 * (`datacraft:assistant:sql`, `datacraft:assistant:pipeline:<id>`), so it
 * survives a reload but not the closing of the tab. Only text, SQL and token
 * counts are kept; a proposal itself is not, so turns restored after a reload
 * show their text and proposed SQL without a card. Storage may be
 * unavailable or hold anything: every access is guarded and an unreadable
 * conversation is an empty one.
 */

import type { AssistantTurn, AssistantUsage } from "@/lib/types/api";

export type AssistantScope = "sql" | `pipeline:${string}`;

export type ConversationTurn = {
  role: "user" | "assistant";
  text: string;
  /** The SQL an answer proposed (sent back with that answer's text). */
  sql?: string | null;
  /** Tokens OpenAI counted for an answer. */
  usage?: AssistantUsage;
};

/** The API accepts at most this many earlier turns with a question. */
export const MAX_HISTORY_TURNS = 10;
/** Longest turn text the API accepts (`MAX_TURN_TEXT_LENGTH`). */
export const MAX_HISTORY_TEXT_LENGTH = 8000;
/** Longest SQL the API accepts (`MAX_SQL_LENGTH`). */
export const MAX_HISTORY_SQL_LENGTH = 20_000;

const PREFIX = "datacraft:assistant:";

export function conversationKey(scope: AssistantScope): string {
  return `${PREFIX}${scope}`;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUsage(value: unknown): value is AssistantUsage {
  return (
    isRecord(value) &&
    typeof value.input_tokens === "number" &&
    typeof value.output_tokens === "number"
  );
}

/** The stored form of a turn: only the fields listed, nothing else. */
function storedTurn(turn: ConversationTurn): ConversationTurn {
  const kept: ConversationTurn = { role: turn.role, text: turn.text };
  if (turn.sql !== undefined) {
    kept.sql = turn.sql;
  }
  if (turn.usage !== undefined) {
    kept.usage = { input_tokens: turn.usage.input_tokens, output_tokens: turn.usage.output_tokens };
  }
  return kept;
}

/** Reads a stored turn; null for anything that is not one. */
function readTurn(value: unknown): ConversationTurn | null {
  if (
    !isRecord(value) ||
    (value.role !== "user" && value.role !== "assistant") ||
    typeof value.text !== "string"
  ) {
    return null;
  }
  const { sql, usage } = value;
  if (sql !== undefined && sql !== null && typeof sql !== "string") {
    return null;
  }
  if (usage !== undefined && !isUsage(usage)) {
    return null;
  }
  return storedTurn({ role: value.role, text: value.text, sql, usage });
}

/** The stored conversation of a screen; empty when there is none or it cannot be read. */
export function loadConversation(scope: AssistantScope): ConversationTurn[] {
  try {
    const text = storage()?.getItem(conversationKey(scope));
    if (!text) {
      return [];
    }
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map(readTurn).filter((turn) => turn !== null);
  } catch {
    return [];
  }
}

/** Keeps the conversation of a screen; an empty one removes the key. Never throws. */
export function saveConversation(scope: AssistantScope, turns: readonly ConversationTurn[]): void {
  if (turns.length === 0) {
    clearConversation(scope);
    return;
  }
  try {
    storage()?.setItem(conversationKey(scope), JSON.stringify(turns.map(storedTurn)));
  } catch {
    // Full or blocked storage: the conversation is still on screen.
  }
}

export function clearConversation(scope: AssistantScope): void {
  try {
    storage()?.removeItem(conversationKey(scope));
  } catch {
    // Nothing to remove when storage is unavailable.
  }
}

/** The first `max` characters, never splitting a character in two. */
function clip(text: string, max: number): string {
  return text.length <= max ? text : Array.from(text).slice(0, max).join("");
}

/**
 * The earlier turns to send with a question: the last ten, with the SQL an
 * answer proposed and never the token counts. Text the API would refuse is
 * shortened (and a too long SQL left out), so one long answer cannot make
 * every later question fail.
 */
export function historyForRequest(turns: readonly ConversationTurn[]): AssistantTurn[] {
  return turns.slice(-MAX_HISTORY_TURNS).map((turn) => {
    const sent: AssistantTurn = {
      role: turn.role,
      text: clip(turn.text, MAX_HISTORY_TEXT_LENGTH),
    };
    if (
      turn.role === "assistant" &&
      typeof turn.sql === "string" &&
      turn.sql.length > 0 &&
      turn.sql.length <= MAX_HISTORY_SQL_LENGTH
    ) {
      sent.sql = turn.sql;
    }
    return sent;
  });
}
