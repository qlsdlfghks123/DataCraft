import type { Metadata } from "next";

import { PageFooter, PageIntro } from "@/components/page-intro";
import { ReleaseNotes } from "@/components/release-notes";
import { getLatestRelease, getReleases, RELEASES_URL } from "@/lib/release";
import { formatDate } from "@/lib/release-format";

export const metadata: Metadata = { title: "변경 기록" };

export default async function ChangelogPage() {
  const releases = await getReleases();
  const latest = await getLatestRelease();
  return (
    <>
      <main id="main">
        <PageIntro title="변경 기록">
          버전마다 바뀐 점입니다. 앱의 설정 화면에서 새 버전을 확인할 수도 있고(자동 확인은 기본 꺼짐), 이 페이지나 GitHub
          저장소의 Watch → Releases 알림으로도 소식을 받을 수 있습니다.
        </PageIntro>
        <div className="wrap [&>*]:max-w-[56rem]">
          {releases.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border bg-card p-6 text-muted-foreground">
              아직 공개한 버전이 없습니다.
            </p>
          ) : (
            <ol className="flex flex-col gap-10">
              {releases.map((release) => (
                <li
                  key={release.tag}
                  className="grid gap-4 border-b border-border pb-10 last:border-b-0 md:grid-cols-[10rem_1fr]"
                >
                  <div className="flex flex-col gap-1">
                    <span className="text-lg font-medium">{release.version}</span>
                    <span className="text-sm text-muted-foreground">{formatDate(release.publishedAt)}</span>
                  </div>
                  <article className="flex flex-col gap-3">
                    <h2 className="text-xl font-medium">{release.title}</h2>
                    {release.body ? <ReleaseNotes body={release.body} /> : null}
                    <a className="link text-sm" href={release.pageUrl}>
                      GitHub에서 이 버전 보기
                    </a>
                  </article>
                </li>
              ))}
            </ol>
          )}
          <p className="mt-10 text-sm text-muted-foreground">
            전체 목록:{" "}
            <a className="link" href={RELEASES_URL}>
              GitHub Releases
            </a>
          </p>
        </div>
      </main>
      <PageFooter latest={latest} />
    </>
  );
}
