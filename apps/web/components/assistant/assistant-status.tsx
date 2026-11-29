"use client";

import { CircleOff } from "lucide-react";

import { StatusBadge } from "@/components/status-badge";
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
      <StatusBadge tone="muted">알 수 없음</StatusBadge>
    ) : (
      <StatusBadge tone="running">확인 중</StatusBadge>
    );
  } else if (data.state === "ready") {
    value = <StatusBadge tone="success">{data.model ? `연결됨 (${data.model})` : "연결됨"}</StatusBadge>;
  } else if (data.state === "not_configured") {
    value = <StatusBadge tone="warning">API 키 없음</StatusBadge>;
  } else {
    value = <StatusBadge tone="muted" icon={CircleOff}>꺼짐</StatusBadge>;
  }

  return (
    <>
      <dt className="text-muted-foreground">AI 도우미</dt>
      <dd>{value}</dd>
    </>
  );
}
