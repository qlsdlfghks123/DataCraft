import { ArrowUpRight, Download } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { RELEASES_URL, REPO_URL } from "@/lib/release";
import { formatBytes, type ReleaseInfo } from "@/lib/release-format";
import { cn } from "@/lib/utils";

/**
 * The download button with "version · size · OS" right under it. Before the
 * first release it points to the Releases page and says so, instead of
 * linking a file that does not exist.
 */
export function DownloadCta({
  latest,
  align = "center",
  showGithub = true,
}: {
  latest: ReleaseInfo | null;
  align?: "center" | "start";
  showGithub?: boolean;
}) {
  const installer = latest?.installer ?? null;
  return (
    <div className={cn("flex flex-col gap-3", align === "center" ? "items-center" : "items-start")}>
      <div className={cn("flex flex-wrap gap-3", align === "center" && "justify-center")}>
        <a
          href={installer ? installer.url : RELEASES_URL}
          className={cn(
            buttonVariants({ size: "lg" }),
            "h-12 gap-2 rounded-xl px-6 text-base shadow-lg shadow-primary/20",
          )}
        >
          <Download aria-hidden="true" className="size-5" />
          Windows용 다운로드
        </a>
        {showGithub && (
          <a
            href={REPO_URL}
            className={cn(buttonVariants({ variant: "ghost", size: "lg" }), "h-12 gap-2 rounded-xl px-5 text-base")}
          >
            GitHub에서 소스 보기
            <ArrowUpRight aria-hidden="true" className="size-4" />
          </a>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {installer && latest
          ? `버전 ${latest.version} · ${formatBytes(installer.size)} · Windows 10/11 64비트`
          : "첫 공개 버전을 준비하고 있습니다 · Windows 10/11 64비트"}
      </p>
    </div>
  );
}
