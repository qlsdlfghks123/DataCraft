"use client";

import { Check, FileSpreadsheet, Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";

import { Bars } from "@/components/home/bars";
import { Badge } from "@/components/ui/badge";
import { COLUMNS, ISSUES, MONTHS, PIPELINE, PREVIEW_ROWS, monthTotals } from "@/lib/demo";
import { cn } from "@/lib/utils";

/**
 * The hero's picture: pieces of the app, four sets in the order of the work
 * (open, check, clean, report). A set changes every 2.8 s with a 0.7 s
 * crossfade; nothing moves inside a set. Under reduced motion and on a phone
 * the first set stays, and the disc in the corner pauses it anywhere.
 */
const SET_MS = 2800;

const piece =
  "absolute rounded-xl border border-border bg-card text-card-foreground shadow-[0_1px_2px_oklch(0.21_0.016_220/0.06),0_12px_32px_-16px_oklch(0.21_0.016_220/0.18)]";

const SETS = [
  { name: "불러오기", render: () => <OpenSet /> },
  { name: "품질 검사", render: () => <CheckSet /> },
  { name: "파이프라인", render: () => <PipelineSet /> },
  { name: "SQL과 차트", render: () => <ReportSet /> },
];

/** On a phone: the first piece alone, big enough to read. */
export function HeroPiece() {
  return (
    <div role="img" aria-label="DataCraft Studio 화면 조각: sales.csv 미리보기와 저장 알림" className="relative h-full w-full">
      <div className="[&>div:first-child]:!w-full [&>div:nth-child(2)]:hidden [&>div:nth-child(3)]:!w-[70%]">
        <OpenSet />
      </div>
    </div>
  );
}

export function HeroCollage() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [still, setStill] = useState(true);

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce), (max-width: 639px)");
    const update = () => setStill(reduce.matches);
    update();
    reduce.addEventListener("change", update);
    return () => reduce.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (still || paused) return;
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % SETS.length), SET_MS);
    return () => window.clearInterval(timer);
  }, [still, paused]);

  const shown = still ? 0 : index;

  return (
    <div
      role="img"
      aria-label="DataCraft Studio 화면 조각: 파일 미리보기와 열 자료형, 품질 검사 결과, 정리 파이프라인, SQL 결과와 월별 매출 차트"
      className="relative h-full w-full"
    >
      {SETS.map((set, i) => (
        <div
          key={set.name}
          aria-hidden="true"
          className={cn(
            "absolute inset-0 transition-opacity duration-700 ease-in-out",
            i === shown ? "opacity-100" : "pointer-events-none opacity-0",
          )}
        >
          {set.render()}
        </div>
      ))}
      <div aria-hidden="true" className="absolute bottom-0 left-0 flex gap-1.5">
        {SETS.map((set, i) => (
          <span
            key={set.name}
            className={cn(
              "h-1 w-6 rounded-full bg-foreground/15 transition-colors duration-300",
              i === shown && "bg-primary",
            )}
          />
        ))}
      </div>
      {!still && (
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          aria-label={paused ? "화면 조각 넘기기 다시 시작" : "화면 조각 넘기기 멈추기"}
          className="absolute right-0 bottom-0 flex size-11 items-center justify-center rounded-full border border-border bg-card text-foreground transition-transform duration-150 hover:-translate-y-px"
        >
          {paused ? <Play aria-hidden="true" className="size-4" /> : <Pause aria-hidden="true" className="size-4" />}
        </button>
      )}
    </div>
  );
}

function Head({ children, meta }: { children: React.ReactNode; meta?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5 text-[13px] font-medium">
      <span className="flex min-w-0 items-center gap-2 truncate">{children}</span>
      {meta && <span className="shrink-0 text-xs font-normal text-muted-foreground">{meta}</span>}
    </div>
  );
}

function OpenSet() {
  return (
    <>
      <div className={piece} style={{ left: 0, top: 0, width: "88%" }}>
        <Head meta="1,286행 · 5열">
          <FileSpreadsheet aria-hidden="true" className="size-4 text-primary" />
          sales.csv 미리보기
        </Head>
        <div className="flex flex-wrap gap-1.5 px-4 pt-3">
          <Badge variant="secondary">인코딩 CP949 감지</Badge>
          <Badge variant="outline">구분자 쉼표</Badge>
        </div>
        <table className="mt-2 w-full font-mono text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="px-4 py-1.5 font-normal">주문일</th>
              <th className="px-2 py-1.5 font-normal">지역</th>
              <th className="px-2 py-1.5 font-normal">품목</th>
              <th className="px-4 py-1.5 text-right font-normal">금액</th>
            </tr>
          </thead>
          <tbody>
            {PREVIEW_ROWS.slice(0, 4).map((row) => (
              <tr key={row.date + row.item} className="border-t border-border">
                <td className="px-4 py-1.5">{row.date.slice(5)}</td>
                <td className={cn("px-2 py-1.5", !row.region && "text-destructive")}>{row.region || "빈 값"}</td>
                <td className="px-2 py-1.5 font-sans">{row.item}</td>
                <td className="px-4 py-1.5 text-right">{row.amount.toLocaleString("ko-KR")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="h-2" />
      </div>
      <div className={piece} style={{ right: 0, top: "41%", width: "64%" }}>
        <Head>열 자료형</Head>
        <ul className="divide-y divide-border text-[13px]">
          {COLUMNS.map((column) => (
            <li key={column.name} className="flex items-center justify-between px-4 py-2">
              <span>{column.name}</span>
              <span className="flex items-center gap-2">
                {column.empty > 0 && <span className="text-xs text-destructive">빈 값 {column.empty}</span>}
                <Badge variant="outline" className="font-mono">
                  {column.type}
                </Badge>
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div
        className={cn(piece, "flex items-center gap-3 px-4 py-3 text-[13px]")}
        style={{ left: 0, top: "83%", width: "56%" }}
      >
        <span className="flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Check aria-hidden="true" className="size-4" />
        </span>
        버전 3으로 저장했습니다
      </div>
    </>
  );
}

function CheckSet() {
  const amounts = [3, 9, 17, 24, 19, 12, 7, 4, 2, 1, 1, 1];
  return (
    <>
      <div className={piece} style={{ left: 0, top: 0, width: "78%" }}>
        <Head meta="sales.csv · 버전 3">품질 검사 결과</Head>
        <ul className="divide-y divide-border text-[13px]">
          {ISSUES.map((issue) => (
            <li key={issue.kind + issue.column} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span>
                {issue.kind}
                <span className="ml-1.5 text-muted-foreground">{issue.column}</span>
              </span>
              <Badge variant="destructive" className="font-mono">
                {issue.rows}행
              </Badge>
            </li>
          ))}
        </ul>
      </div>
      <div className={piece} style={{ right: 0, top: "37%", width: "70%", height: "34%" }}>
        <Head meta="IQR 기준">금액 분포</Head>
        <div className="h-[calc(100%-3rem)] px-4 pt-3 pb-3">
          <Bars values={amounts} highlight={(i) => i >= 9} showLabels={false} />
        </div>
      </div>
      <div className={cn(piece, "px-4 py-3 text-[13px]")} style={{ left: 0, top: "77%", width: "62%" }}>
        <div className="flex justify-between">
          <span>지역 열 빈 값</span>
          <span className="font-mono text-muted-foreground">37 / 1,286</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full w-[2.9%] min-w-1.5 rounded-full bg-destructive/80" />
        </div>
      </div>
    </>
  );
}

function PipelineSet() {
  return (
    <>
      <div className={cn(piece, "px-4 py-4")} style={{ left: 0, top: 0, width: "70%" }}>
        <p className="mb-3 text-[13px] font-medium">월별 매출 정리</p>
        <ol className="flex flex-col gap-2">
          {PIPELINE.map((node, i) => (
            <li key={node.name} className="relative">
              {i > 0 && <span aria-hidden="true" className="absolute -top-2 left-4 h-2 w-px bg-primary/50" />}
              <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2 text-[13px]">
                <span className="flex flex-col">
                  <span>{node.name}</span>
                  <span className="text-xs text-muted-foreground">{node.detail}</span>
                </span>
                <span className="font-mono text-xs text-primary">{node.rows.toLocaleString("ko-KR")}행</span>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <div className={cn(piece, "px-4 py-3 text-[13px]")} style={{ right: 0, top: "18%", width: "40%" }}>
        <p className="text-xs text-muted-foreground">결합 설정</p>
        <p className="mt-1">왼쪽 결합</p>
        <p className="mt-0.5 font-mono text-xs">품목 = products.품목</p>
      </div>
      <div
        className={cn(piece, "flex items-center gap-3 px-4 py-3 text-[13px]")}
        style={{ right: 0, top: "86%", width: "58%" }}
      >
        <span className="size-2 rounded-full bg-success" />
        실행 완료 · 5단계 · 0.8초
      </div>
    </>
  );
}

function ReportSet() {
  return (
    <>
      <div className={cn(piece, "overflow-hidden")} style={{ left: 0, top: 0, width: "82%" }}>
        <Head meta="읽기 전용">SQL</Head>
        <pre className="px-4 py-3 font-mono text-xs leading-5 whitespace-pre-wrap">
          <span className="text-primary">SELECT</span> 월, <span className="text-primary">SUM</span>(금액){" "}
          <span className="text-primary">AS</span> 매출{"\n"}
          <span className="text-primary">FROM</span> 월별_매출{"\n"}
          <span className="text-primary">GROUP BY</span> 월 <span className="text-primary">ORDER BY</span> 월
        </pre>
      </div>
      <div className={piece} style={{ right: 0, top: "27%", width: "86%", height: "44%" }}>
        <Head meta="단위 만 원">월별 매출</Head>
        <div className="h-[calc(100%-3rem)] px-4 pt-4 pb-3">
          <Bars values={monthTotals("전체")} labels={MONTHS.map((m) => m.replace("월", ""))} />
        </div>
      </div>
      <div
        className={cn(piece, "flex items-center gap-3 px-4 py-3 text-[13px]")}
        style={{ left: 0, top: "79%", width: "60%" }}
      >
        <Badge variant="secondary">PDF</Badge>
        대시보드를 A4 가로로 내보냈습니다
      </div>
    </>
  );
}
