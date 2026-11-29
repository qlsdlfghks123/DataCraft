"use client";

import { useState } from "react";

import { DatasetList } from "@/components/datasets/dataset-list";
import { UploadPanel } from "@/components/datasets/upload-panel";
import { ErrorNotice } from "@/components/error-notice";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getLimits, listDatasets } from "@/lib/api/datasets";
import { useApiQuery } from "@/lib/api/use-api-query";

/** Upload form plus the paged dataset list. */
export function DatasetsScreen() {
  const [offset, setOffset] = useState(0);
  const limits = useApiQuery("limits", getLimits);
  const datasets = useApiQuery(`datasets:${offset}`, (signal) =>
    listDatasets({ offset }, signal),
  );

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>파일 불러오기</h2>
          </CardTitle>
          <CardDescription>
            파일은 이 PC에만 저장됩니다. 불러온 데이터는 바뀌지 않는 버전으로
            보관됩니다.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {limits.error ? (
            <ErrorNotice
              title="불러오기 설정을 확인하지 못했습니다"
              error={limits.error}
              onRetry={limits.reload}
            />
          ) : limits.data === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              불러오기 설정을 확인하는 중입니다…
            </p>
          ) : (
            <UploadPanel
              limits={limits.data}
              onImported={() => {
                if (offset === 0) {
                  datasets.reload();
                } else {
                  setOffset(0);
                }
              }}
            />
          )}
        </CardContent>
      </Card>

      <section aria-labelledby="dataset-list-heading" className="flex flex-col gap-3">
        <h2 id="dataset-list-heading" className="text-base font-semibold">
          데이터셋 목록
        </h2>
        <DatasetList query={datasets} onPageChange={setOffset} />
      </section>
    </>
  );
}
