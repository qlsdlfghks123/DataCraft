"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LayoutDashboard, Plus } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError, toApiError } from "@/lib/api/client";
import { createDashboard, deleteDashboard, listDashboards } from "@/lib/api/dashboards";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatDateTime, formatNumber } from "@/lib/format";
import type { DashboardSummary } from "@/lib/types/api";

/** `/dashboards`: make a dashboard, open one, delete one. */
export function DashboardsScreen() {
  const router = useRouter();
  const nameId = useId();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<ApiError | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<ApiError | null>(null);
  const dashboards = useApiQuery("dashboards", (signal) => listDashboards(1000, signal));

  async function create() {
    if (!name.trim() || creating) {
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const created = await createDashboard(name.trim());
      router.push(`/dashboards/${created.id}`);
    } catch (error) {
      setCreateError(toApiError(error));
      setCreating(false);
    }
  }

  async function remove(dashboard: DashboardSummary) {
    setDeletingId(dashboard.id);
    setDeleteError(null);
    try {
      await deleteDashboard(dashboard.id);
      dashboards.reload();
    } catch (error) {
      setDeleteError(toApiError(error));
    }
    setDeletingId(null);
    setConfirmingId(null);
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>새 대시보드</h2>
          </CardTitle>
          <CardDescription>
            이름을 정하면 편집 화면이 열립니다. 저장한 차트를 추가해 배치하세요.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <div className="flex max-w-md flex-1 flex-col gap-1.5">
              <Label htmlFor={nameId}>대시보드 이름</Label>
              <Input
                id={nameId}
                value={name}
                maxLength={200}
                disabled={creating}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <Button type="submit" disabled={!name.trim() || creating}>
              <Plus aria-hidden="true" />
              {creating ? "만드는 중…" : "만들기"}
            </Button>
          </form>
          {createError ? (
            <div className="mt-3">
              <ErrorNotice title="대시보드를 만들지 못했습니다" error={createError} />
            </div>
          ) : null}
        </CardContent>
      </Card>

      <section aria-labelledby="dashboard-list-heading" className="flex flex-col gap-3">
        <h2 id="dashboard-list-heading" className="text-base font-semibold">
          대시보드 목록
        </h2>
        {deleteError ? (
          <ErrorNotice title="대시보드를 삭제하지 못했습니다" error={deleteError} />
        ) : null}
        {dashboards.error ? (
          <ErrorNotice
            title="대시보드 목록을 불러오지 못했습니다"
            error={dashboards.error}
            onRetry={dashboards.reload}
          />
        ) : dashboards.data === null ? (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            대시보드 목록을 불러오는 중입니다…
          </p>
        ) : dashboards.data.total === 0 ? (
          <EmptyState
            icon={LayoutDashboard}
            title="대시보드가 없습니다"
            description="위에서 이름을 입력해 첫 대시보드를 만들어 보세요."
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <Table>
              <caption className="sr-only">대시보드 목록</caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">이름</TableHead>
                  <TableHead scope="col" className="text-right">
                    차트 수
                  </TableHead>
                  <TableHead scope="col">수정한 날짜</TableHead>
                  <TableHead scope="col" className="text-right">
                    <span className="sr-only">작업</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {dashboards.data.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="max-w-96 truncate font-medium">
                      <Link
                        href={`/dashboards/${item.id}`}
                        className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        {item.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatNumber(item.widget_count)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDateTime(item.updated_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      {confirmingId === item.id ? (
                        <span className="flex items-center justify-end gap-1.5">
                          <span className="text-xs text-muted-foreground">
                            삭제할까요? 차트는 남습니다.
                          </span>
                          <Button
                            variant="destructive"
                            size="sm"
                            aria-label={`${item.name} 삭제 확인`}
                            disabled={deletingId !== null}
                            onClick={() => void remove(item)}
                          >
                            삭제
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={deletingId !== null}
                            onClick={() => setConfirmingId(null)}
                          >
                            취소
                          </Button>
                        </span>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`${item.name} 삭제`}
                          disabled={deletingId !== null}
                          onClick={() => setConfirmingId(item.id)}
                        >
                          삭제
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </>
  );
}

const RECENT_COUNT = 5;

/** The most recently changed dashboards, for the home screen. */
export function RecentDashboards() {
  const dashboards = useApiQuery("recent-dashboards", (signal) =>
    listDashboards(RECENT_COUNT, signal),
  );

  if (dashboards.error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {dashboards.error.message}
      </p>
    );
  }
  if (dashboards.data === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        불러오는 중입니다…
      </p>
    );
  }
  if (dashboards.data.items.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">아직 저장한 대시보드가 없습니다.</p>
    );
  }
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card text-sm">
      {dashboards.data.items.map((item) => (
        <li key={item.id} className="flex items-baseline justify-between gap-3 px-4 py-2.5">
          <Link
            href={`/dashboards/${item.id}`}
            className="truncate rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {item.name}
          </Link>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            차트 {formatNumber(item.widget_count)}개
          </span>
        </li>
      ))}
    </ul>
  );
}
