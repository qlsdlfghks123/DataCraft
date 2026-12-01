import { DownloadButton, releaseLine } from "@/components/download-cta";
import { HeroCollage, HeroPiece } from "@/components/home/hero-collage";
import { Scaled } from "@/components/home/scaled";
import { REPO_URL } from "@/lib/release";
import type { ReleaseInfo } from "@/lib/release-format";

/**
 * Triptych hero: the claim on the left, pieces of the app in the middle that
 * change set every 2.8 s, the download on the right line. Exactly one screen.
 */
export function Hero({ latest }: { latest: ReleaseInfo | null }) {
  return (
    <section
      aria-labelledby="hero-title"
      className="relative flex h-svh min-h-[640px] flex-col pt-[calc(var(--nav)+48px)] pb-16 max-sm:min-h-[700px] max-sm:pt-[calc(var(--nav)+40px)] max-sm:pb-6"
    >
      <div className="wrap grid min-h-0 flex-1 grid-cols-1 gap-6 max-lg:grid-rows-[auto_minmax(0,1fr)_auto] lg:grid-cols-12">
        <div className="enter flex flex-col justify-center lg:col-span-4">
          <h1 id="hero-title" className="t-h1">
            <span className="block" style={{ "--i": 0 } as React.CSSProperties}>
              인터넷 없이 쓰는
            </span>
            <span className="block text-primary" style={{ "--i": 1 } as React.CSSProperties}>
              데이터 분석 앱
            </span>
          </h1>
          <p className="t-lead mt-5 max-w-[26rem] text-muted-foreground" style={{ "--i": 2 } as React.CSSProperties}>
            CSV·Excel 파일을 불러와 품질을 검사하고, 노드로 정리하고, SQL과 차트로 확인합니다. 파일은 이 PC 밖으로
            나가지 않습니다.
          </p>
        </div>

        <div className="enter-settle hidden min-h-[260px] lg:col-span-5 lg:col-start-5 lg:block">
          <Scaled width={519} height={716}>
            <HeroCollage />
          </Scaled>
        </div>
        <div className="enter-settle min-h-[220px] lg:hidden">
          <Scaled width={400} height={340} maxScale={1.4}>
            <HeroPiece />
          </Scaled>
        </div>
        <div className="enter flex flex-col gap-3 lg:hidden">
          <div className="flex flex-col gap-3" style={{ "--i": 3 } as React.CSSProperties}>
            <DownloadButton latest={latest} className="max-sm:w-full sm:self-start" />
            <p className="text-sm text-muted-foreground">{releaseLine(latest)}</p>
          </div>
        </div>

        <div className="enter hidden flex-col justify-end gap-5 lg:col-span-3 lg:col-start-10 lg:flex">
          <dl
            className="flex flex-col divide-y divide-border border-y border-border text-sm"
            style={{ "--i": 3 } as React.CSSProperties}
          >
            {[
              ["운영체제", "Windows 10·11 64비트"],
              ["필요한 것", "설치 파일 하나"],
              ["계정·서버", "없음"],
              ["라이선스", "MIT, 무료"],
            ].map(([term, value]) => (
              <div key={term} className="flex justify-between gap-4 py-2.5">
                <dt className="text-muted-foreground">{term}</dt>
                <dd className="text-right font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-col gap-3" style={{ "--i": 4 } as React.CSSProperties}>
            <DownloadButton latest={latest} size="hero" className="w-full" />
            <p className="text-sm text-muted-foreground">{releaseLine(latest)}</p>
            <a href={REPO_URL} className="link self-start text-sm">
              GitHub에서 코드 보기
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
