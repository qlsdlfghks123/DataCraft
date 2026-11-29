import { CircleX } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api/client";

type ErrorNoticeProps = {
  title: string;
  error: ApiError;
  onRetry?: () => void;
};

/** Shows a server error message with its field details and request ID. */
export function ErrorNotice({ title, error, onRetry }: ErrorNoticeProps) {
  return (
    <Alert variant="destructive" role="alert">
      <CircleX aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="[&_p:not(:last-child)]:mb-1">
        <p>{error.message}</p>
        {error.details.length > 0 ? (
          <ul className="mt-1 list-disc pl-5">
            {error.details.map((detail, index) => (
              <li key={`${detail.field ?? "detail"}-${index}`}>
                {detail.message}
              </li>
            ))}
          </ul>
        ) : null}
        {error.requestId ? (
          <p className="mt-1 text-xs text-muted-foreground tabular-nums">요청 ID: {error.requestId}</p>
        ) : null}
        {onRetry ? (
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={onRetry}
          >
            다시 시도
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
