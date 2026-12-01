import { Database, Folder, FolderOpen } from "lucide-react";

/**
 * The storage folder as Explorer shows it (docs/ARCHITECTURE.md, "권장 저장
 * 위치"): what the statement beside it says, made visible.
 */
const ENTRIES = [
  { name: "uploads", kind: "폴더", note: "불러온 원본 파일", icon: Folder },
  { name: "exports", kind: "폴더", note: "내보낸 CSV · Parquet", icon: Folder },
  { name: "backups", kind: "폴더", note: "백업 파일", icon: Folder },
  {
    name: "metadata.sqlite",
    kind: "SQLite",
    note: "데이터셋 목록, 파이프라인, 차트, 실행 기록",
    icon: Database,
  },
  {
    name: "analytics.duckdb",
    kind: "DuckDB",
    note: "데이터셋 버전의 행",
    icon: Database,
  },
];

export function StorageFolder() {
  return (
    <div
      role="img"
      aria-label="탐색기에서 본 %LOCALAPPDATA%\DataCraftStudio\storage 폴더: uploads, exports, backups 폴더와 metadata.sqlite, analytics.duckdb 파일"
      className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_24px_64px_-32px_oklch(0.21_0.016_220/0.25)]"
    >
      <div className="flex h-10 items-center gap-2 border-b border-border bg-muted/60 px-4 text-[13px]">
        <FolderOpen aria-hidden="true" className="size-4 text-warning" />
        storage
      </div>
      <div className="border-b border-border px-4 py-3">
        <div className="truncate rounded-md border border-border bg-background px-3 py-1.5 font-mono text-[13px]">
          %LOCALAPPDATA%\DataCraftStudio\storage
        </div>
      </div>
      <div className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] border-b border-border px-4 py-2 text-xs text-muted-foreground">
        <span>이름</span>
        <span>담긴 것</span>
      </div>
      <ul>
        {ENTRIES.map(({ name, note, icon: Icon }) => (
          <li
            key={name}
            className="grid min-h-16 grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] items-center gap-3 border-b border-border px-4 text-[14px] last:border-b-0"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Icon
                aria-hidden="true"
                className={name.includes(".") ? "size-4 shrink-0 text-primary" : "size-4 shrink-0 text-warning"}
              />
              <span className="truncate font-mono text-[13px]">{name}</span>
            </span>
            <span className="text-[13px] text-muted-foreground">{note}</span>
          </li>
        ))}
      </ul>
      <div className="border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">항목 5개</div>
    </div>
  );
}
