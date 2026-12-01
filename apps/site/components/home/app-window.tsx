"use client";

import {
  Ban,
  Check,
  Database,
  FileDown,
  LayoutDashboard,
  Minus,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  TerminalSquare,
  Workflow,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Bars } from "@/components/home/bars";
import { Logo } from "@/components/logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  COLUMNS,
  ISSUES,
  MONTHS,
  PIPELINE,
  PREVIEW_ROWS,
  REGIONS,
  SALES,
  SQL_TEXT,
  monthTotals,
  type Region,
} from "@/lib/demo";
import { cn } from "@/lib/utils";

/**
 * A working copy of the app's main screens in HTML: the visitor clicks
 * through the same year of orders from preview to dashboard. Nothing leaves
 * the page; every "run" is a short timer over the data in lib/demo.ts.
 */
const VIEWS = [
  { id: "dataset", label: "데이터셋", icon: Database },
  { id: "quality", label: "품질 검사", icon: ShieldCheck },
  { id: "pipeline", label: "파이프라인", icon: Workflow },
  { id: "sql", label: "SQL", icon: TerminalSquare },
  { id: "dashboard", label: "대시보드", icon: LayoutDashboard },
] as const;

export function AppWindow() {
  return (
    <div
      data-ui
      data-visual
      className="overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_2px_oklch(0.21_0.016_220/0.05),0_24px_64px_-32px_oklch(0.21_0.016_220/0.25)]"
    >
      <div className="flex h-10 items-center gap-2.5 border-b border-border bg-muted/60 pl-3.5 text-[13px]">
        <Logo className="size-5" />
        <span className="font-medium">DataCraft Studio</span>
        <span className="text-muted-foreground max-sm:hidden">· sales.csv</span>
        <span aria-hidden="true" className="ml-auto flex h-full text-muted-foreground">
          <span className="flex w-11 items-center justify-center">
            <Minus className="size-3.5" />
          </span>
          <span className="flex w-11 items-center justify-center">
            <Square className="size-3" />
          </span>
          <span className="flex w-11 items-center justify-center">
            <X className="size-3.5" />
          </span>
        </span>
      </div>
      <Tabs defaultValue="dataset" orientation="vertical" className="gap-0 max-md:flex-col md:flex-row">
        <TabsList
          aria-label="DataCraft Studio 메뉴"
          className="grid h-auto! w-full shrink-0 grid-cols-5 gap-0 rounded-none border-b border-border bg-muted/30 p-1.5 md:flex md:w-48 md:flex-col md:items-stretch md:justify-start md:gap-0.5 md:border-r md:border-b-0 md:p-2.5"
        >
          {VIEWS.map(({ id, label, icon: Icon }) => (
            <TabsTrigger
              key={id}
              value={id}
              className="h-11 flex-none justify-center gap-2 rounded-lg px-2 text-[13px] text-muted-foreground data-active:bg-card data-active:text-foreground data-active:shadow-[0_0_0_1px_var(--border)] max-md:flex-col max-md:gap-1 max-md:text-[11px] md:h-10 md:justify-start md:px-3"
            >
              <Icon aria-hidden="true" className="size-4" />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="min-w-0 flex-1">
          <TabsContent value="dataset" className="h-[30rem] md:h-[30rem]">
            <DatasetView />
          </TabsContent>
          <TabsContent value="quality" className="h-[30rem] md:h-[30rem]">
            <QualityView />
          </TabsContent>
          <TabsContent value="pipeline" className="h-[30rem] md:h-[30rem]">
            <PipelineView />
          </TabsContent>
          <TabsContent value="sql" className="h-[30rem] md:h-[30rem]">
            <SqlView />
          </TabsContent>
          <TabsContent value="dashboard" className="h-[30rem] md:h-[30rem]">
            <DashboardView />
          </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}

function ViewHead({ title, meta, children }: { title: string; meta?: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2.5 md:px-5">
      <p className="text-[15px] font-medium">{title}</p>
      {meta && <span className="text-[13px] text-muted-foreground">{meta}</span>}
      <div className="ml-auto flex items-center gap-2">{children}</div>
    </div>
  );
}

function money(n: number) {
  return n.toLocaleString("ko-KR");
}

/* 1. Dataset: the preview table; a click on a column opens its profile. */
function DatasetView() {
  const [selected, setSelected] = useState<(typeof COLUMNS)[number]["key"]>("amount");
  const column = COLUMNS.find((c) => c.key === selected)!;
  return (
    <div className="flex h-full flex-col">
      <ViewHead title="sales.csv" meta="버전 3 · 1,286행 · 5열">
        <Badge variant="secondary">CP949</Badge>
      </ViewHead>
      <div className="flex min-h-0 flex-1 max-lg:flex-col">
        <div className="min-w-0 flex-1 overflow-hidden">
          <Table className="text-[13px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                {COLUMNS.map((c) => (
                  <TableHead key={c.key} className={cn("h-11 px-1", c.key === "qty" && "max-sm:hidden")}>
                    <button
                      type="button"
                      onClick={() => setSelected(c.key)}
                      aria-pressed={selected === c.key}
                      className={cn(
                        "flex h-9 w-full flex-col items-start justify-center rounded-md px-2 text-left transition-colors hover:bg-muted",
                        selected === c.key && "bg-secondary text-secondary-foreground",
                      )}
                    >
                      <span className="font-medium">{c.name}</span>
                      <span className="font-mono text-[11px] font-normal text-muted-foreground">{c.type}</span>
                    </button>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody className="font-mono text-xs">
              {PREVIEW_ROWS.map((row, i) => (
                <TableRow key={i}>
                  {COLUMNS.map((c) => {
                    const value = row[c.key];
                    return (
                      <TableCell
                        key={c.key}
                        className={cn(
                          "px-3 transition-colors",
                          c.key === selected && "bg-secondary/50",
                          c.key === "qty" && "max-sm:hidden",
                          (c.key === "amount" || c.key === "qty") && "text-right",
                          c.key === "item" && "font-sans",
                          value === "" && "text-destructive",
                        )}
                      >
                        {value === ""
                          ? "빈 값"
                          : typeof value === "number"
                            ? money(value)
                            : c.key === "date"
                              ? String(value).slice(5)
                              : value}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">처음 6행 · 1,280행 더 있음</p>
        </div>
        <aside aria-live="polite" className="shrink-0 border-border p-4 max-lg:border-t lg:w-56 lg:border-l">
          <p className="text-xs text-muted-foreground">열 프로필</p>
          <p className="mt-1 text-[15px] font-medium">
            {column.name} <span className="font-mono text-xs text-muted-foreground">{column.type}</span>
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[13px] lg:grid-cols-1">
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">빈 값</dt>
              <dd className={cn("font-mono", column.empty > 0 && "text-destructive")}>{column.empty}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">고유값</dt>
              <dd className="font-mono">{money(column.distinct)}</dd>
            </div>
            <div className="col-span-2 text-muted-foreground lg:col-span-1">{column.note}</div>
          </dl>
        </aside>
      </div>
    </div>
  );
}

/* 2. Quality: a click on a finding marks the rows it is about. */
function QualityView() {
  const [active, setActive] = useState(1);
  const issue = ISSUES[active];
  return (
    <div className="flex h-full flex-col">
      <ViewHead title="품질 검사" meta="문제 4건 · 47행">
        <Badge variant="destructive">확인 필요</Badge>
      </ViewHead>
      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
        <ul className="flex flex-col gap-1 border-border p-2.5 max-lg:grid max-lg:grid-cols-2 lg:border-r">
          {ISSUES.map((item, i) => (
            <li key={item.kind + item.column}>
              <button
                type="button"
                onClick={() => setActive(i)}
                aria-pressed={active === i}
                className={cn(
                  "flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition-colors hover:bg-muted",
                  active === i && "bg-secondary text-secondary-foreground hover:bg-secondary",
                )}
              >
                <span>
                  {item.kind}
                  <span className="block text-xs text-muted-foreground">{item.column}</span>
                </span>
                <span className="font-mono text-xs">{item.rows}행</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0 overflow-hidden p-4">
          <p aria-live="polite" className="text-[13px]">
            <span className="font-medium">{issue.kind}</span> · {issue.hint}
          </p>
          <Table className="mt-3 text-xs">
            <TableBody className="font-mono">
              {PREVIEW_ROWS.map((row, i) => {
                const marked = issue.rowIndex.includes(i);
                return (
                  <TableRow
                    key={i}
                    className={cn("transition-colors", marked && "bg-destructive/8 hover:bg-destructive/10")}
                  >
                    <TableCell className="w-8 px-2 text-muted-foreground">{i + 1}</TableCell>
                    <TableCell className="px-2">{row.date.slice(5)}</TableCell>
                    <TableCell className={cn("px-2", !row.region && "text-destructive")}>
                      {row.region || "빈 값"}
                    </TableCell>
                    <TableCell className="px-2 font-sans max-sm:hidden">{row.item}</TableCell>
                    <TableCell
                      className={cn("px-2 text-right", marked && issue.column === "금액" && "text-destructive")}
                    >
                      {money(row.amount)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {issue.rowIndex.length === 0 && (
            <p className="mt-3 text-[13px] text-muted-foreground">
              미리보기 6행에는 없습니다. 전체 3행이 이 형식입니다.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/* 3. Pipeline: "실행" walks the five nodes and fills in their row counts. */
function PipelineView() {
  const [step, setStep] = useState(-1);
  const timer = useRef<number | null>(null);
  const done = step >= PIPELINE.length;

  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
    },
    [],
  );

  function run() {
    if (timer.current) window.clearInterval(timer.current);
    setStep(0);
    timer.current = window.setInterval(() => {
      setStep((s) => {
        if (s + 1 >= PIPELINE.length && timer.current) window.clearInterval(timer.current);
        return s + 1;
      });
    }, 320);
  }

  return (
    <div className="flex h-full flex-col">
      <ViewHead title="월별 매출 정리" meta="노드 5개">
        <Button size="sm" onClick={run} className="h-9 px-3">
          {done ? <RotateCcw aria-hidden="true" /> : <Play aria-hidden="true" />}
          {done ? "다시 실행" : "실행"}
        </Button>
      </ViewHead>
      <div className="flex min-h-0 flex-1 flex-col justify-center gap-4 p-4 md:p-6">
        <ol className="grid gap-2 lg:grid-cols-5 lg:gap-3">
          {PIPELINE.map((node, i) => {
            const state = step < 0 ? "idle" : i < step ? "done" : i === step ? "running" : "waiting";
            return (
              <li key={node.name} className="relative">
                {i > 0 && (
                  <span aria-hidden="true" className="absolute top-1/2 -left-3 hidden h-px w-3 bg-border lg:block" />
                )}
                <div
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2.5 transition-colors duration-300 lg:min-h-28 lg:flex-col lg:items-start",
                    state === "done" && "border-primary/40 bg-secondary/40",
                    state === "running" && "border-primary",
                  )}
                >
                  <span>
                    <span className="block text-[13px] font-medium">{node.name}</span>
                    <span className="block text-xs text-muted-foreground">{node.detail}</span>
                  </span>
                  <span className="flex items-center gap-1.5 font-mono text-xs">
                    {state === "done" && <Check aria-hidden="true" className="size-3.5 text-primary" />}
                    {state === "running" && <span className="size-2 animate-pulse rounded-full bg-primary" />}
                    {state === "done"
                      ? `${money(node.rows)}행`
                      : state === "idle"
                        ? "대기"
                        : state === "running"
                          ? "실행 중"
                          : "대기"}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
        <p aria-live="polite" className="min-h-6 text-[13px] text-muted-foreground">
          {done
            ? "실행 완료 · 1,286행이 12행이 됐습니다. 결과는 '월별_매출' 데이터셋 버전 1로 저장됩니다."
            : step >= 0
              ? "실행 중…"
              : "'실행'을 누르면 노드마다 들어오고 나가는 행 수가 보입니다."}
        </p>
      </div>
    </div>
  );
}

/* 4. SQL: only a SELECT runs; a write query is refused the way the app refuses it. */
const QUERIES = {
  select: SQL_TEXT,
  delete: "DELETE FROM 월별_매출\nWHERE 지역 = '대구'",
};

function SqlView() {
  const [query, setQuery] = useState<keyof typeof QUERIES>("select");
  const [state, setState] = useState<"idle" | "running" | "done">("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  function run() {
    setState("running");
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("done"), 380);
  }

  function pick(next: keyof typeof QUERIES) {
    setQuery(next);
    setState("idle");
  }

  const rows = [9, 10, 11].flatMap((m) =>
    [...REGIONS]
      .sort((a, b) => SALES[b][m] - SALES[a][m])
      .map((r) => ({
        month: `2026-${m + 1}`,
        region: r,
        value: SALES[r][m] * 10000,
      })),
  );

  return (
    <div className="flex h-full flex-col">
      <ViewHead title="SQL" meta="읽기 전용">
        <div className="flex rounded-lg bg-muted p-0.5 text-[13px]" role="group" aria-label="쿼리 고르기">
          {(["select", "delete"] as const).map((q) => (
            <button
              key={q}
              type="button"
              aria-pressed={query === q}
              onClick={() => pick(q)}
              className={cn(
                "h-9 rounded-md px-2.5 text-muted-foreground transition-colors",
                query === q && "bg-card text-foreground shadow-sm",
              )}
            >
              {q === "select" ? "월별 매출" : "행 지우기"}
            </button>
          ))}
        </div>
        <Button size="sm" onClick={run} className="h-9 px-3">
          <Play aria-hidden="true" />
          실행
        </Button>
      </ViewHead>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <pre className="shrink-0 border-border bg-muted/40 px-4 py-3 font-mono text-xs leading-5 whitespace-pre-wrap max-lg:border-b lg:w-[44%] lg:border-r">
          {QUERIES[query]}
        </pre>
        <div aria-live="polite" className="min-h-0 min-w-0 flex-1 overflow-hidden p-4">
          {state === "idle" && (
            <p className="text-[13px] text-muted-foreground">&lsquo;실행&rsquo;을 누르면 결과가 여기에 나옵니다.</p>
          )}
          {state === "running" && <p className="text-[13px] text-muted-foreground">검사하고 실행하는 중…</p>}
          {state === "done" && query === "delete" && (
            <div className="flex gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3.5 text-[13px]">
              <Ban aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div>
                <p className="font-medium text-destructive">실행하지 않았습니다</p>
                <p className="mt-1 text-muted-foreground">
                  SELECT 문만 실행할 수 있습니다. 데이터를 바꾸는 쿼리와 파일·외부 주소를 읽는 쿼리는 거부됩니다.
                </p>
              </div>
            </div>
          )}
          {state === "done" && query === "select" && (
            <>
              <p className="mb-2 text-[13px] text-muted-foreground">9행 · 0.04초</p>
              <Table className="text-xs">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-8 px-2">월</TableHead>
                    <TableHead className="h-8 px-2">지역</TableHead>
                    <TableHead className="h-8 px-2 text-right">매출</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="font-mono">
                  {rows.map((row) => (
                    <TableRow key={row.month + row.region}>
                      <TableCell className="px-2 py-1.5">{row.month}</TableCell>
                      <TableCell className="px-2 py-1.5 font-sans">{row.region}</TableCell>
                      <TableCell className="px-2 py-1.5 text-right">{money(row.value)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* 5. Dashboard: one filter for every chart, then export. */
function DashboardView() {
  const [region, setRegion] = useState<Region | "전체">("전체");
  const [exported, setExported] = useState(false);
  const totals = monthTotals(region);
  const best = totals.indexOf(Math.max(...totals));
  const year = totals.reduce((a, b) => a + b, 0);

  return (
    <div className="flex h-full flex-col">
      <ViewHead title="2026 매출 보고">
        <Button size="sm" variant="outline" onClick={() => setExported(true)} className="h-9 px-3">
          <FileDown aria-hidden="true" />
          PDF로 내보내기
        </Button>
      </ViewHead>
      <div className="flex min-h-0 flex-1 flex-col gap-4 p-4 md:p-5">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="지역 필터">
          <span className="text-[13px] text-muted-foreground">지역</span>
          {(["전체", ...REGIONS] as const).map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={region === r}
              onClick={() => setRegion(r)}
              className={cn(
                "h-9 rounded-full border border-border px-3.5 text-[13px] transition-colors hover:bg-muted",
                region === r && "border-primary bg-primary text-primary-foreground hover:bg-primary",
              )}
            >
              {r}
            </button>
          ))}
        </div>
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[12rem_minmax(0,1fr)]">
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-1 lg:content-start">
            <div className="rounded-xl border border-border p-3">
              <dt className="text-xs text-muted-foreground">연 매출</dt>
              <dd className="mt-1 font-mono text-lg">{money(year * 10000)}</dd>
            </div>
            <div className="rounded-xl border border-border p-3">
              <dt className="text-xs text-muted-foreground">가장 많이 판 달</dt>
              <dd className="mt-1 text-lg">{MONTHS[best]}</dd>
            </div>
          </dl>
          <div className="flex min-h-40 flex-col rounded-xl border border-border p-3">
            <p className="mb-2 text-xs text-muted-foreground">월별 매출 · 단위 만 원</p>
            <div className="min-h-0 flex-1">
              <Bars values={totals} labels={MONTHS.map((m) => m.replace("월", ""))} />
            </div>
          </div>
        </div>
        <p aria-live="polite" className="min-h-5 text-[13px] text-muted-foreground">
          {exported
            ? `'2026 매출 보고 (${region}).pdf'를 A4 가로로 만들었습니다. 차트마다 PNG로도 받을 수 있습니다.`
            : ""}
        </p>
      </div>
    </div>
  );
}
