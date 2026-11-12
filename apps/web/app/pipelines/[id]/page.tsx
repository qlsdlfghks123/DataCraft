import { Suspense } from "react";
import type { Metadata } from "next";

import { PipelineEditorScreen } from "@/components/pipelines/pipeline-editor";

export const metadata: Metadata = { title: "파이프라인 편집" };

export default function PipelineEditorPage() {
  return (
    // The route parameter is only known at request time, so the editor that
    // reads it renders behind a Suspense boundary.
    <Suspense
      fallback={
        <p role="status" className="py-16 text-center text-sm text-muted-foreground">
          파이프라인을 불러오는 중입니다…
        </p>
      }
    >
      <PipelineEditorScreen />
    </Suspense>
  );
}
