import { SiteFooter } from "@/components/site-footer";
import type { ReleaseInfo } from "@/lib/release-format";

/** The head of a sub-page: a serif title on the left line under the fixed bar. */
export function PageIntro({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="pt-[calc(var(--nav)+80px)] pb-12 max-sm:pt-[calc(var(--nav)+48px)]">
      <div className="wrap">
        <h1 className="t-h2 lg:!text-[3.75rem]">{title}</h1>
        {children && <div className="t-lead mt-5 max-w-[42rem] text-muted-foreground">{children}</div>}
      </div>
    </div>
  );
}

/** The footer of a sub-page. */
export function PageFooter({ latest }: { latest: ReleaseInfo | null }) {
  return (
    <div className="mt-28">
      <SiteFooter latest={latest} />
    </div>
  );
}
