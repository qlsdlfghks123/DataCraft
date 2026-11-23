"use client";

import { Badge } from "@/components/ui/badge";
import { getAssistantStatus } from "@/lib/api/assistant";
import { useApiQuery } from "@/lib/api/use-api-query";

/**
 * The "AI 도우미" row of the settings screen's service status list (a `dt`
 * and a `dd`, so it goes inside that `dl`). The assistant is optional
 * (ADR-020): "꺼짐" is the normal state of a stack without the `ai` profile.
 */
export function AssistantStatus() {
  const status = useApiQuery("assistant-status", getAssistantStatus);
  const data = status.data;

  let value;
  if (data === null) {
    value = status.error ? (
      <Badge variant="outline">알 수 없음</Badge>
    ) : (
      <Badge variant="outline">확인 중</Badge>
    );
  } else if (data.state === "ready") {
    value = <Badge variant="secondary">{data.model ? `연결됨 (${data.model})` : "연결됨"}</Badge>;
  } else if (data.state === "not_configured") {
    value = <Badge variant="destructive">API 키 없음</Badge>;
  } else {
    value = <Badge variant="outline">꺼짐</Badge>;
  }

  return (
    <>
      <dt className="text-muted-foreground">AI 도우미</dt>
      <dd>{value}</dd>
    </>
  );
}
