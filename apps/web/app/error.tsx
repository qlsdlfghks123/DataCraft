"use client";

import { TriangleAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";

type ErrorPageProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

/** Route-level error boundary. Never renders raw error details. */
export default function ErrorPage({ reset }: ErrorPageProps) {
  return (
    <div role="alert">
      <EmptyState
        icon={TriangleAlert}
        title="화면을 표시하는 중 문제가 발생했습니다"
        description="잠시 후 다시 시도해 주세요. 문제가 계속되면 앱을 다시 시작한 뒤 확인해 주세요."
      >
        <Button variant="outline" onClick={() => reset()}>
          다시 시도
        </Button>
      </EmptyState>
    </div>
  );
}
