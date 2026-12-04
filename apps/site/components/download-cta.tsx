import { Download } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { MAIN_ACTION } from "@/lib/copy";
import { RELEASES_URL } from "@/lib/release";
import { formatBytes, type ReleaseInfo } from "@/lib/release-format";
import { cn } from "@/lib/utils";

export { MAIN_ACTION };

/** Before the first release the button opens the Releases page instead of a file that does not exist. */
export function downloadHref(latest: ReleaseInfo | null): string {
  return latest?.installer?.url ?? RELEASES_URL;
}

export function releaseLine(latest: ReleaseInfo | null): string {
  const installer = latest?.installer;
  return installer && latest
    ? `버전 ${latest.version} · ${formatBytes(installer.size)} · Windows 10/11 64비트`
    : "첫 공개 버전 준비 중 · Windows 10/11 64비트";
}

export function DownloadButton({
  latest,
  size = "site",
  className,
}: {
  latest: ReleaseInfo | null;
  size?: "site" | "hero";
  className?: string;
}) {
  return (
    <a href={downloadHref(latest)} className={cn(buttonVariants({ variant: "ink", size }), className)}>
      <Download aria-hidden="true" />
      {MAIN_ACTION}
    </a>
  );
}

/** The download page's block: the button and the version line under it. */
export function DownloadCta({ latest }: { latest: ReleaseInfo | null }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <DownloadButton latest={latest} />
      <p className="text-sm text-muted-foreground">{releaseLine(latest)}</p>
    </div>
  );
}
