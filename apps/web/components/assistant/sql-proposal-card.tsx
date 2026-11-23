"use client";

import { useState } from "react";
import { CircleCheck, CircleX } from "lucide-react";

import { Button } from "@/components/ui/button";
import { describeDenyReason } from "@/lib/sql/model";
import type { SqlProposal } from "@/lib/types/api";

type SqlProposalCardProps = {
  proposal: SqlProposal;
  /** Replaces the editor text with the proposal. It never checks or runs it. */
  onInsert: (sql: string) => void;
};

/**
 * A query the AI proposed, with the SQL gate's verdict on it (the server
 * checked it and never ran it). A refused query can still be put into the
 * editor to fix it by hand.
 */
export function SqlProposalCard({ proposal, onInsert }: SqlProposalCardProps) {
  const [inserted, setInserted] = useState(false);
  const tables = proposal.tables
    .map((table) => `${table.name} v${table.version_number}`)
    .join(", ");

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
      {/* Plain text only: the SQL is never read as markup. */}
      <pre className="max-h-64 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
        {proposal.sql}
      </pre>
      {proposal.valid ? (
        <p className="flex items-start gap-1.5 text-xs">
          <CircleCheck aria-hidden="true" className="mt-px size-3.5 shrink-0 text-emerald-600" />
          <span>
            실행할 수 있는 쿼리입니다.
            {tables ? ` 읽는 데이터셋: ${tables}` : ""}
          </span>
        </p>
      ) : (
        <p className="flex items-start gap-1.5 text-xs text-destructive">
          <CircleX aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>
            {[
              "실행할 수 없는 쿼리입니다.",
              proposal.message,
              proposal.reason ? `거부 사유: ${describeDenyReason(proposal.reason)}` : null,
            ]
              .filter(Boolean)
              .join(" ")}
          </span>
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            onInsert(proposal.sql);
            setInserted(true);
          }}
        >
          편집기에 넣기
        </Button>
        <span role="status" className="text-xs text-muted-foreground">
          {inserted ? "편집기에 넣었습니다." : ""}
        </span>
      </div>
    </div>
  );
}
