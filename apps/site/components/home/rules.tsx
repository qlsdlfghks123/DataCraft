"use client";

import { Check, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { COLUMNS } from "@/lib/demo";
import { cn } from "@/lib/utils";

/**
 * Four rules the app keeps, each with a small piece of its screen that steps
 * through its states while the card is pointed at or focused (a round takes
 * 3 to 4 s), and rests on its last state otherwise: nothing here moves
 * because the page scrolled.
 */
const STEP_MS = 3200;

function useSteps(count: number) {
  const [step, setStep] = useState(count - 1);
  const [hover, setHover] = useState(false);

  useEffect(() => {
    if (!hover || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setStep((s) => (s + 1) % count), STEP_MS / count);
    return () => window.clearInterval(timer);
  }, [hover, count]);

  const start = () => {
    setStep(0);
    setHover(true);
  };
  const bind = {
    onPointerEnter: start,
    onPointerLeave: () => {
      setHover(false);
      setStep(count - 1);
    },
  };
  return { step, bind };
}

function RuleCard({
  title,
  body,
  count,
  children,
}: {
  title: string;
  body: string;
  count: number;
  children: (step: number) => React.ReactNode;
}) {
  const { step, bind } = useSteps(count);
  return (
    <Card {...bind} className="h-full gap-0 py-0">
      <div
        data-ui
        aria-hidden="true"
        className="relative min-h-48 overflow-hidden lg:h-64 border-b border-border bg-surface p-4"
      >
        {children(step)}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4 sm:p-5">
        <h3 className="t-h3">{title}</h3>
        <p className="text-[15px] leading-relaxed text-muted-foreground">{body}</p>
      </div>
    </Card>
  );
}

const NODES = ["열 선택", "행 필터", "빈 값 채우기", "중복 제거", "결합", "피벗", "누적 합계", "순위"];

const QUERIES = [
  { sql: "SELECT 지역, SUM(금액) …", ok: true },
  { sql: "DELETE FROM sales …", ok: false },
  { sql: "SELECT * FROM read_csv('C:\\…')", ok: false },
  { sql: "SELECT 월, AVG(수량) …", ok: true },
];

const VERSIONS = [
  { v: "버전 1", file: "sales_2026-10.csv", rows: "1,102행" },
  { v: "버전 2", file: "sales_2026-11.csv", rows: "1,193행" },
  { v: "버전 3", file: "sales_2026-12.csv", rows: "1,286행" },
];

export function Rules() {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 lg:gap-6">
      <li className="min-w-0">
        <RuleCard
          title="열마다 자료형과 빈 값을 먼저 봅니다"
          body="저장하기 전에 열 이름, 자료형, 빈 값 수, 처음 20행을 보여 줍니다."
          count={COLUMNS.length}
        >
          {(step) => (
            <ul className="flex flex-col gap-1 text-[13px]">
              {COLUMNS.map((c, i) => (
                <li
                  key={c.key}
                  className={cn(
                    "flex items-center justify-between rounded-lg border border-transparent px-3 py-1 transition-colors duration-300 lg:py-1.5",
                    i === step && "border-border bg-card",
                  )}
                >
                  <span>{c.name}</span>
                  <span className="flex items-center gap-2 font-mono text-xs">
                    {c.empty > 0 && <span className="text-destructive">빈 {c.empty}</span>}
                    <span className="text-muted-foreground">{c.type}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </RuleCard>
      </li>
      <li className="min-w-0">
        <RuleCard
          title="식 대신 정해 둔 노드만 잇습니다"
          body="정리 단계는 고정된 노드의 조합이라 임의의 코드나 식이 실행되지 않습니다."
          count={NODES.length}
        >
          {(step) => (
            <div className="flex flex-col gap-3">
              <ol className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px]">
                {NODES.map((node, i) => (
                  <li
                    key={node}
                    className={cn(
                      "flex items-baseline gap-2 border-l-2 border-transparent pl-2 transition-colors duration-300",
                      i === step && "border-primary font-medium text-primary",
                    )}
                  >
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    {node}
                  </li>
                ))}
              </ol>
              <span className="text-xs text-muted-foreground">스크립트 노드 · 수식 노드: 없음</span>
            </div>
          )}
        </RuleCard>
      </li>
      <li className="min-w-0">
        <RuleCard
          title="SELECT 문만 실행합니다"
          body="쓰기 쿼리와 파일·외부 주소를 읽는 쿼리는 앱의 서버가 거부합니다."
          count={QUERIES.length}
        >
          {(step) => (
            <ul className="flex flex-col gap-2">
              {QUERIES.map((q, i) => (
                <li
                  key={q.sql}
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 opacity-55 transition-opacity duration-300",
                    i <= step && "opacity-100",
                  )}
                >
                  <code className="truncate font-mono text-xs">{q.sql}</code>
                  {i <= step &&
                    (q.ok ? (
                      <Badge variant="secondary">
                        <Check className="size-3" />
                        실행
                      </Badge>
                    ) : (
                      <Badge variant="destructive">
                        <X className="size-3" />
                        거부
                      </Badge>
                    ))}
                </li>
              ))}
            </ul>
          )}
        </RuleCard>
      </li>
      <li className="min-w-0">
        <RuleCard
          title="다음 달 파일은 새 버전으로 올립니다"
          body="버전은 덮어쓰지 않고 쌓이고, 파이프라인은 최신 버전으로 한 번에 옮겨 다시 돌립니다."
          count={VERSIONS.length + 1}
        >
          {(step) => (
            <div className="flex h-full flex-col gap-2">
              {VERSIONS.map((ver, i) => (
                <div
                  key={ver.v}
                  className={cn(
                    "flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2 text-[13px] transition-[opacity,transform] duration-500",
                    i > step && "translate-y-1 opacity-0",
                  )}
                >
                  <span className="flex flex-col">
                    <span className="font-medium">{ver.v}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{ver.file}</span>
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">{ver.rows}</span>
                </div>
              ))}
              <div
                className={cn(
                  "mt-auto flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-[13px] text-primary-foreground transition-opacity duration-500",
                  step < VERSIONS.length && "opacity-0",
                )}
              >
                <Check className="size-4" />
                모든 원본을 최신 버전으로 옮겨 다시 실행
              </div>
            </div>
          )}
        </RuleCard>
      </li>
    </ul>
  );
}
