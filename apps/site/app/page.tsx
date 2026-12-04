import Link from "next/link";
import { ArrowRight, ChartColumn, Check, Minus, ShieldCheck, SquareTerminal, Workflow } from "lucide-react";

import { DownloadButton, releaseLine } from "@/components/download-cta";
import { Faq } from "@/components/faq";
import { SiteFooter } from "@/components/site-footer";
import { buttonVariants } from "@/components/ui/button";
import { getLatestRelease, DOCS_URL } from "@/lib/release";
import type { ReleaseInfo } from "@/lib/release-format";
import { asset, cn } from "@/lib/utils";

/*
 * The home page, built from the Figma mockup "사이트 V3 시안" (see the plan at
 * the top of app/globals.css). Sections in order: hero, formats, features,
 * wide screen, rules, comparison, privacy, install, FAQ, close.
 */
export default async function HomePage() {
  const latest = await getLatestRelease();
  return (
    <>
      <main id="main">
        <Hero latest={latest} />
        <Formats />
        <Features />
        <WideScreen />
        <RulesSplit />
        <Comparison />
        <Privacy />
        <Install />
        <section id="faq" aria-labelledby="faq-title" className="band">
          <div className="wrap flex flex-col gap-10">
            <h2 id="faq-title" className="t-h2">
              자주 묻는 질문
            </h2>
            <Faq />
          </div>
        </section>
        <Close latest={latest} />
      </main>
      <SiteFooter latest={latest} />
    </>
  );
}

/** A screenshot of the app (design V2, example data from tests/fixtures). */
function Shot({ name, alt, className }: { name: string; alt: string; className?: string }) {
  const size = name === "home-dark" ? { width: 1440, height: 900 } : { width: 1920, height: 1200 };
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static export, files are already sized webp
    <img src={asset(`/screenshots/v2/${name}.webp`)} alt={alt} {...size} decoding="async" className={className} />
  );
}

function Hero({ latest }: { latest: ReleaseInfo | null }) {
  return (
    <section aria-labelledby="hero-title" className="pt-[calc(var(--nav)+64px)] max-sm:pt-[calc(var(--nav)+40px)]">
      <div className="wrap flex flex-col items-center text-center">
        <div className="enter flex flex-col items-center gap-6 sm:gap-7">
          <p className="rounded-full bg-highlight-soft px-3.5 py-1.5 text-[13px] font-medium text-highlight-foreground [--i:0]">
            {latest ? `버전 ${latest.version} 공개` : "Windows 10·11용 무료 앱"}
          </p>
          <h1 id="hero-title" className="t-display [--i:1]">
            데이터 분석, <span className="whitespace-nowrap">이 PC 안에서.</span>
          </h1>
          <p className="t-lead max-w-[46rem] text-muted-foreground [--i:2]">
            CSV·Excel 파일을 불러와 검사하고, 정리하고, SQL과 차트로 확인합니다. 인터넷도 계정도 필요 없는 Windows용
            무료 앱입니다.
          </p>
          <div className="flex flex-wrap justify-center gap-3 [--i:3]">
            <DownloadButton latest={latest} />
            <Link href="/#features" className={buttonVariants({ variant: "quiet", size: "site" })}>
              기능 둘러보기
            </Link>
          </div>
          <p className="font-mono text-[13px] text-muted-foreground [--i:4]">{releaseLine(latest)} · MIT 라이선스</p>
        </div>

        {/* The device on a soft band: the band starts halfway down the window, as in the mockup. */}
        <div className="enter-late relative mt-14 w-full sm:mt-16">
          <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[58%] rounded-[2rem] bg-brand-soft" />
          <div className="relative mx-auto w-[92%] rounded-[1.25rem] bg-ink p-1.5 shadow-[0_32px_64px_-24px_oklch(0.205_0.006_220/0.45)] sm:w-[80%] sm:p-2">
            <Shot
              name="home"
              alt="DataCraft Studio의 홈 화면: 데이터셋 6개, 파이프라인 3개, 이번 주 실행 9번과 실행 성공률 100%"
              className="h-auto w-full rounded-[0.9rem]"
            />
          </div>
          <div className="mx-auto h-8 sm:h-12" />
          <p
            aria-hidden="true"
            className="absolute top-[26%] left-[3%] hidden rounded-full bg-highlight px-4 py-2.5 text-sm font-medium text-highlight-foreground shadow-sm md:block"
          >
            품질 진단 통과 · 4,210행
          </p>
          <div className="absolute right-[2%] bottom-[22%] hidden flex-col items-start rounded-2xl bg-card px-5 py-4 text-left shadow-[0_12px_32px_-8px_oklch(0.205_0.006_220/0.18)] md:flex">
            <span className="text-[13px] text-muted-foreground">외부로 보낸 요청</span>
            <span className="font-serif text-4xl font-medium text-primary">0건</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function Formats() {
  return (
    <section aria-labelledby="formats-title" className="pt-14 pb-6">
      <div className="wrap flex flex-col items-center gap-5">
        <h2 id="formats-title" className="text-sm text-muted-foreground">
          이런 파일을 불러옵니다
        </h2>
        <ul className="flex flex-wrap justify-center gap-x-12 gap-y-3 font-mono text-2xl font-medium tracking-tight text-[oklch(0.6_0.01_210)] sm:gap-x-18 sm:text-[1.625rem]">
          {["CSV", "XLSX", "JSON", "JSONL", "Parquet"].map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const FEATURES = [
  {
    icon: ShieldCheck,
    title: "품질 진단",
    body: "빈 값, 중복, 형식이 맞지 않는 값을 불러오는 순간 열마다 세어 보여 줍니다.",
  },
  {
    icon: Workflow,
    title: "파이프라인",
    body: "걸러 내기, 합치기, 집계 같은 정리 단계를 노드로 이어 두고 다음 달 파일에도 그대로 돌립니다.",
  },
  {
    icon: SquareTerminal,
    title: "읽기 전용 SQL",
    body: "SELECT 문으로 데이터를 확인합니다. 질의는 원본을 바꾸지 못합니다.",
  },
  {
    icon: ChartColumn,
    title: "차트와 대시보드",
    body: "결과를 차트로 만들고 대시보드에 모아 둡니다. 숫자는 데이터셋 버전과 함께 남습니다.",
  },
];

function Features() {
  return (
    <section id="features" aria-labelledby="features-title" className="band pb-16!">
      <div className="wrap flex flex-col gap-14">
        <div className="flex flex-col gap-4">
          <p className="t-label">기능</p>
          <h2 id="features-title" className="t-h2">
            불러오고, 검사하고,
            <br />
            정리하고, 보여 줍니다.
          </h2>
          <p className="t-lead max-w-[40rem] text-muted-foreground">
            파일 하나를 넣으면 앱이 같은 순서로 일합니다. 엑셀에서 손으로 고치던 일을 단계로 남겨 두고 다시 씁니다.
          </p>
        </div>
        <ul className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex flex-col gap-3 border-t border-border pt-6">
              <Icon aria-hidden="true" className="size-6 text-primary" strokeWidth={1.75} />
              <h3 className="t-h3">{title}</h3>
              <p className="text-[15px] leading-relaxed text-muted-foreground">{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function WideScreen() {
  return (
    <section aria-label="데이터셋 화면" className="pb-[clamp(4.5rem,2.5rem+5vw,7.5rem)]">
      <div className="wrap">
        <figure className="relative overflow-hidden rounded-[2rem] bg-surface">
          <Shot
            name="dataset"
            alt="데이터셋 화면: sales_2026의 스키마(order_id, product_id, amount, sold_on)와 미리보기 행"
            className="aspect-[1200/620] h-auto w-full object-cover object-top"
          />
          <figcaption className="absolute bottom-4 left-4 rounded-full bg-card px-4 py-2 text-sm font-medium shadow-sm sm:bottom-6 sm:left-6">
            데이터셋 화면 · sales_2026, 4,210행 · 4열
          </figcaption>
        </figure>
      </div>
    </section>
  );
}

const RULES = [
  "파일을 불러오면 열 이름과 자료형부터 읽습니다.",
  "품질 진단이 빈 값, 중복, 형식 오류를 표시합니다.",
  "정리 단계는 파이프라인으로 저장해 다시 실행합니다.",
  "결과는 새 버전으로 쌓이고 이전 버전은 남습니다.",
];

function RulesSplit() {
  return (
    <section id="rules" aria-labelledby="rules-title" className="band bg-card">
      <div className="wrap grid items-center gap-12 lg:grid-cols-2 lg:gap-16">
        <div className="flex flex-col gap-8">
          <div className="flex flex-col gap-4">
            <p className="t-label">규칙</p>
            <h2 id="rules-title" className="t-h2">
              한 번 정한 순서는
              <br />
              다음 달에도 그대로.
            </h2>
            <p className="t-lead text-muted-foreground">
              DataCraft Studio는 정해 둔 동작만 합니다. 그래서 새 파일을 넣어도 같은 단계를 같은 순서로 거칩니다.
            </p>
          </div>
          <ol className="flex flex-col">
            {RULES.map((rule, i) => (
              <li key={rule} className="flex items-baseline gap-6 border-t border-border py-4.5 text-base leading-relaxed">
                <span className="shrink-0 font-mono text-sm text-primary">{String(i + 1).padStart(2, "0")}</span>
                {rule}
              </li>
            ))}
          </ol>
          <a href={DOCS_URL} className={cn(buttonVariants({ variant: "lime", size: "site" }), "self-start")}>
            사용 설명서 보기
            <ArrowRight aria-hidden="true" />
          </a>
        </div>
        <div className="relative aspect-[9/10] overflow-hidden rounded-[2rem] bg-brand-soft">
          <div className="absolute top-[12%] left-[10%] h-[100%] w-[150%] overflow-hidden rounded-2xl shadow-[0_24px_48px_-20px_oklch(0.3_0.06_200/0.4)]">
            <Shot
              name="home"
              alt="홈 화면의 실행 성공률 카드와 이어서 작업하기 카드"
              className="h-full w-full object-cover object-[22%_42%]"
            />
          </div>
        </div>
      </div>
    </section>
  );
}

const ROWS = [
  "인터넷 없이 동작",
  "계정 없이 사용",
  "데이터가 PC 밖으로 나가지 않음",
  "정리 과정을 저장하고 다시 실행",
  "SQL로 확인",
];
const TOOLS: { name: string; marks: boolean[]; ours?: boolean }[] = [
  { name: "DataCraft Studio", marks: [true, true, true, true, true], ours: true },
  { name: "스프레드시트 수작업", marks: [true, true, true, false, false] },
  { name: "클라우드 분석 서비스", marks: [false, false, false, true, true] },
];

function Comparison() {
  return (
    <section aria-labelledby="compare-title" className="band">
      <div className="wrap flex flex-col items-center gap-12">
        <div className="flex max-w-[40rem] flex-col items-center gap-5 text-center">
          <h2 id="compare-title" className="t-h2">
            왜 DataCraft Studio인가요?
          </h2>
          <p className="t-lead text-muted-foreground">
            데이터를 밖으로 보내지 않으면서 정리 과정은 남기고 싶을 때를 위해 만들었습니다.
          </p>
        </div>
        <p className="-mb-8 self-start text-[13px] text-muted-foreground sm:hidden">표를 옆으로 밀면 다른 방법도 보입니다.</p>
        <div className="w-full overflow-x-auto">
          <table className="w-full min-w-[36rem] border-separate border-spacing-0 text-left">
            <caption className="sr-only">DataCraft Studio와 다른 방법의 비교</caption>
            <thead>
              <tr>
                <td className="w-[28%]" />
                {TOOLS.map((tool) => (
                  <th
                    key={tool.name}
                    scope="col"
                    className={cn(
                      "px-5 py-5 text-center text-[15px]",
                      tool.ours ? "rounded-t-3xl bg-card font-semibold" : "font-medium text-muted-foreground",
                    )}
                  >
                    {tool.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row, r) => (
                <tr key={row}>
                  <th scope="row" className="border-t border-border py-4 pr-4 text-[15px] font-medium">
                    {row}
                  </th>
                  {TOOLS.map((tool) => (
                    <td
                      key={tool.name}
                      className={cn(
                        "border-t border-border px-5 py-4 text-center",
                        tool.ours && "bg-card",
                        tool.ours && r === ROWS.length - 1 && "rounded-b-3xl",
                      )}
                    >
                      {tool.marks[r] ? (
                        <Check
                          aria-label="예"
                          className={cn("mx-auto size-5", tool.ours ? "text-primary" : "text-foreground")}
                          strokeWidth={2}
                        />
                      ) : (
                        <Minus aria-label="아니요" className="mx-auto size-5 text-[oklch(0.72_0.008_210)]" />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function Privacy() {
  return (
    <section id="privacy" aria-labelledby="privacy-title" className="band pt-0!">
      <div className="wrap grid items-center gap-12 lg:grid-cols-[5fr_7fr] lg:gap-16">
        <div className="relative order-last aspect-[13/14] overflow-hidden rounded-[2rem] bg-[oklch(0.18_0.005_200)] lg:order-first">
          <Shot
            name="home-dark"
            alt="다크 모드로 본 홈 화면"
            className="absolute inset-0 h-full w-full object-cover object-[0%_0%]"
          />
        </div>
        <div className="flex flex-col gap-7">
          <p className="t-label">개인정보</p>
          <h2 id="privacy-title" className="font-serif text-[clamp(1.5rem,1.1rem+1.3vw,2.125rem)] leading-[1.5] font-light tracking-[-0.02em]">
            계정도, 서버도, 사용 기록 수집도 없습니다. 불러온 파일과 정리한 버전, 차트와 대시보드는 모두 이 PC의 한
            폴더에 남습니다.
          </h2>
          <p className="self-start rounded-lg bg-surface px-3.5 py-2 font-mono text-sm break-all">
            %LOCALAPPDATA%\DataCraftStudio
          </p>
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            앱의 서버는 127.0.0.1에서만 응답하고, 앱을 지워도 데이터는 그대로 남습니다. 바깥과 이어지는 길은 직접 켜는
            AI 도우미 하나뿐이며 기본은 꺼져 있습니다.{" "}
            <Link href="/privacy/" className="link">
              개인정보 처리 자세히 보기
            </Link>
          </p>
        </div>
      </div>
    </section>
  );
}

const STEPS = [
  {
    title: "설치 파일 받기",
    body: "이 페이지의 단추로 설치 파일 하나를 받습니다. 실행에 필요한 Python과 분석 패키지가 함께 들어 있습니다.",
  },
  {
    title: "PC 보호 창 넘기기",
    body: "코드 서명을 하지 않은 파일이라 'Windows의 PC 보호' 창이 처음 한 번 뜹니다. '추가 정보'를 누른 뒤 '실행'을 누르세요.",
  },
  {
    title: "파일 끌어다 놓기",
    body: "CSV나 Excel 파일을 앱 창에 놓으면 열과 자료형을 읽고 품질 진단을 시작합니다.",
  },
];

function Install() {
  return (
    <section id="install" aria-labelledby="install-title" className="band bg-card">
      <div className="wrap flex flex-col gap-14">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <h2 id="install-title" className="t-h2">
            설치는 세 단계
          </h2>
          <Link href="/download/" className={cn(buttonVariants({ variant: "lime", size: "site" }), "self-start")}>
            파일 정보와 SHA-256
            <ArrowRight aria-hidden="true" />
          </Link>
        </div>
        <ol className="grid gap-x-8 gap-y-12 md:grid-cols-3">
          {STEPS.map((step, i) => (
            <li key={step.title} className="flex flex-col gap-3.5 border-t border-border pt-7">
              <span aria-hidden="true" className="font-serif text-7xl leading-none font-light tracking-[-0.04em]">
                {String(i + 1).padStart(2, "0")}
              </span>
              <h3 className="t-h3 mt-2">{step.title}</h3>
              <p className="text-[15px] leading-relaxed text-muted-foreground">{step.body}</p>
            </li>
          ))}
        </ol>
        <p className="text-[15px] text-muted-foreground">
          Windows 10(1803 이후)·11 64비트. 메모리 8 GB 이상을 권장하며 관리자 권한과 Docker는 필요 없습니다.
        </p>
      </div>
    </section>
  );
}

function Close({ latest }: { latest: ReleaseInfo | null }) {
  return (
    <section aria-labelledby="close-title" className="band bg-brand-soft">
      <div className="wrap flex flex-col items-center gap-6 text-center">
        <h2 id="close-title" className="t-h2 lg:text-[3.75rem]!">
          DataCraft Studio 내려받기
        </h2>
        <p className="t-lead max-w-[38rem] text-muted-foreground">
          설치 파일 하나면 됩니다. 저장소의 예제 파일 sales.csv로 이 페이지의 화면을 그대로 따라 해 볼 수 있습니다.
        </p>
        <DownloadButton latest={latest} size="hero" className="mt-2 w-full max-w-[35rem]" />
        <p className="font-mono text-[13px] text-muted-foreground">
          {releaseLine(latest)} ·{" "}
          <Link href="/download/" className="link text-muted-foreground">
            SHA-256 확인
          </Link>
        </p>
      </div>
    </section>
  );
}
