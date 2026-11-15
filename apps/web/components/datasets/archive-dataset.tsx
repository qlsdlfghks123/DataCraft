"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ApiError, toApiError } from "@/lib/api/client";
import { archiveDataset } from "@/lib/api/datasets";

/**
 * Takes a dataset out of use after a second confirmation. The server refuses
 * while charts or pipelines still read it and says which ones; nothing is
 * deleted from storage either way.
 */
export function ArchiveDataset({ datasetId, name }: { datasetId: string; name: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function archive() {
    setBusy(true);
    setError(null);
    try {
      await archiveDataset(datasetId);
      router.push("/datasets");
    } catch (cause) {
      setError(toApiError(cause));
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>데이터셋 보관</h2>
        </CardTitle>
        <CardDescription>
          보관한 데이터셋은 목록, SQL, 차트, 파이프라인에서 더 이상 쓸 수 없고 이름을
          다시 쓸 수 있게 됩니다. 데이터와 원본 파일은 저장소에서 지워지지 않습니다.
          이 데이터셋을 쓰는 차트나 파이프라인이 있으면 보관할 수 없습니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? (
          <ErrorNotice title="데이터셋을 보관하지 못했습니다" error={error} />
        ) : null}
        {confirming ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm">‘{name}’ 데이터셋을 보관할까요?</p>
            <Button variant="destructive" disabled={busy} onClick={() => void archive()}>
              {busy ? "보관하는 중…" : "보관"}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
              취소
            </Button>
          </div>
        ) : (
          <Button
            variant="outline"
            className="w-fit"
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
          >
            이 데이터셋 보관
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
