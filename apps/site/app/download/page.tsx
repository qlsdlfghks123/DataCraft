import type { Metadata } from "next";

import { DownloadCta } from "@/components/download-cta";
import { InstallSteps } from "@/components/install-steps";
import { PageFooter, PageIntro } from "@/components/page-intro";
import { getLatestRelease, RELEASES_URL } from "@/lib/release";
import { formatBytes, formatDate } from "@/lib/release-format";

export const metadata: Metadata = { title: "다운로드" };

export default async function DownloadPage() {
  const latest = await getLatestRelease();
  const installer = latest?.installer ?? null;
  return (
    <>
      <main id="main">
        <PageIntro title="다운로드">
          Windows 10(1803 이후)·11 64비트용 설치 파일입니다. 설치 파일은 GitHub Releases에서 내려받습니다.
        </PageIntro>
        <div className="wrap flex flex-col gap-10 [&>*]:max-w-[48rem]">
          <DownloadCta latest={latest} />

          {latest && installer ? (
            <section aria-labelledby="file-title" className="flex flex-col gap-4">
              <h2 id="file-title" className="text-xl font-medium">
                파일 정보
              </h2>
              <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-3 rounded-2xl border border-border bg-card p-6 text-sm">
                <dt className="text-muted-foreground">버전</dt>
                <dd>{latest.version}</dd>
                <dt className="text-muted-foreground">게시일</dt>
                <dd>{formatDate(latest.publishedAt)}</dd>
                <dt className="text-muted-foreground">파일</dt>
                <dd className="font-mono break-all">{installer.name}</dd>
                <dt className="text-muted-foreground">크기</dt>
                <dd>{formatBytes(installer.size)}</dd>
                <dt className="text-muted-foreground">SHA-256</dt>
                <dd className="font-mono text-xs break-all">
                  {installer.sha256 ?? "릴리스 페이지의 SHA256SUMS.txt를 보세요"}
                </dd>
              </dl>
              <p className="text-sm text-muted-foreground">
                받은 파일이 맞는지 확인하려면 PowerShell에서 아래 명령의 결과가 위 SHA-256과 같은지 봅니다.
              </p>
              <pre className="overflow-x-auto rounded-xl bg-foreground px-4 py-3 font-mono text-sm text-background">
                <code>{`Get-FileHash .\\${installer.name} -Algorithm SHA256`}</code>
              </pre>
            </section>
          ) : (
            <p className="rounded-2xl border border-dashed border-border bg-card p-6 text-muted-foreground">
              아직 공개한 버전이 없습니다. 첫 버전이 나오면 이 페이지에 버전, 크기, SHA-256이 표시됩니다.
            </p>
          )}

          <p className="text-sm text-muted-foreground">
            이전 버전과 버전별 변경 내용은{" "}
            <a className="link" href={RELEASES_URL}>
              GitHub Releases
            </a>
            에 모두 남아 있습니다. 앱의 데이터는 설치 폴더와 따로 저장되므로 새 버전을 덮어 설치해도 그대로입니다.
          </p>
        </div>
        <section aria-labelledby="install-title" className="wrap mt-24">
          <h2 id="install-title" className="t-h2">
            설치는 세 단계
          </h2>
          <div className="mt-10">
            <InstallSteps />
          </div>
        </section>
      </main>
      <PageFooter latest={latest} />
    </>
  );
}
