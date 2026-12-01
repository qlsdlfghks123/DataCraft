import { ChartColumn, ChevronRight, Database, FileDown, FileUp, ListChecks, Workflow } from "lucide-react";

const STEPS = [
  { icon: FileUp, label: "불러오기", note: "CSV·XLSX·JSON·Parquet" },
  { icon: ListChecks, label: "검증", note: "빈 값·중복·이상치" },
  { icon: Workflow, label: "정리", note: "노드 20여 개" },
  { icon: Database, label: "SQL", note: "읽기 전용 SELECT" },
  { icon: ChartColumn, label: "차트", note: "대시보드·PDF" },
  { icon: FileDown, label: "내보내기", note: "CSV·Parquet" },
];

export function WorkflowBand() {
  return (
    <section aria-labelledby="flow-title" className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <h2 id="flow-title" className="text-center text-2xl font-bold tracking-tight sm:text-3xl">
        불러오기부터 내보내기까지 한 앱에서
      </h2>
      <p className="mx-auto mt-3 max-w-xl text-center text-muted-foreground">
        매달 같은 정리를 반복한다면, 한 번 만든 파이프라인을 새 파일에 다시 돌리면 됩니다.
      </p>
      <ol className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {STEPS.map(({ icon: Icon, label, note }, index) => (
          <li
            key={label}
            className="relative flex flex-col items-center gap-2 rounded-xl border border-border bg-card px-3 py-5 text-center"
          >
            <span className="flex size-10 items-center justify-center rounded-lg bg-accent text-primary">
              <Icon aria-hidden="true" className="size-5" />
            </span>
            <span className="font-semibold">
              <span className="sr-only">{index + 1}단계 </span>
              {label}
            </span>
            <span className="text-xs text-muted-foreground">{note}</span>
            {index < STEPS.length - 1 && (
              <ChevronRight
                aria-hidden="true"
                className="absolute top-1/2 -right-3 z-10 hidden size-4 -translate-y-1/2 text-muted-foreground lg:block"
              />
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
