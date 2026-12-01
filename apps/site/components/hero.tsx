import { DownloadCta } from "@/components/download-cta";
import { Mockup, MockupFrame } from "@/components/ui/mockup";
import type { ReleaseInfo } from "@/lib/release-format";
import { asset, cn } from "@/lib/utils";

/*
 * Layout and motion adapted from the 21st.dev "Hero with Mockup" block
 * (https://21st.dev/@serafimcloud/components/hero-with-mockup): centered
 * headline, description and calls to action, then the product screenshot in
 * a mockup frame over a soft glow. Colors come from the app's tokens; the
 * headline gradient and white button text were dropped for the teal accent.
 */
export function Hero({ latest }: { latest: ReleaseInfo | null }) {
  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden px-4 pt-14 pb-12 sm:px-6 md:pt-20 lg:pb-20">
      <div className="relative mx-auto flex max-w-6xl flex-col items-center gap-6 text-center">
        <p className="animate-appear rounded-full border border-primary/20 bg-accent px-3 py-1 text-sm text-primary opacity-0">
          인터넷도 계정도 필요 없는 Windows 데이터 분석 앱
        </p>
        <h1
          id="hero-title"
          className="animate-appear text-4xl leading-[1.15] font-bold tracking-tight opacity-0 [animation-delay:80ms] sm:text-5xl md:text-6xl"
        >
          내 PC 안에서 끝나는
          <br />
          <span className="text-primary">데이터 분석</span>
        </h1>
        <p className="max-w-[560px] animate-appear text-base text-muted-foreground opacity-0 [animation-delay:150ms] sm:text-lg">
          CSV·Excel 파일을 불러와 검증하고, 파이프라인으로 정리하고, SQL과 차트로 확인합니다.
          모든 데이터는 이 PC에만 저장됩니다.
        </p>
        <div className="animate-appear opacity-0 [animation-delay:300ms]">
          <DownloadCta latest={latest} />
        </div>

        <div className="relative mt-8 w-full sm:mt-12">
          <MockupFrame size="large" className="animate-appear-zoom opacity-0 [animation-delay:500ms]">
            <Mockup type="responsive">
              {/* eslint-disable-next-line @next/next/no-img-element -- static export, already sized WebP */}
              <img
                src={asset("/screenshots/dashboard.webp")}
                alt="DataCraft Studio의 매출 대시보드 화면. 월별·지역별·상품별 매출과 일별 판매 수량 차트, 기간과 지역 필터가 보입니다."
                width={2160}
                height={1350}
                className="h-auto w-full"
                fetchPriority="high"
              />
            </Mockup>
          </MockupFrame>
        </div>
      </div>

      {/* Background glow (stands in for the block's Glow component). */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div
          className={cn(
            "absolute top-[38%] left-1/2 h-[520px] w-[min(1100px,120%)] -translate-x-1/2 rounded-[50%]",
            "bg-[radial-gradient(closest-side,color-mix(in_oklch,var(--primary)_18%,transparent),transparent)]",
            "animate-appear-zoom opacity-0 [animation-delay:700ms]",
          )}
        />
      </div>
    </section>
  );
}
