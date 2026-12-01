import Script from "next/script";

import { DownloadButton, releaseLine } from "@/components/download-cta";
import { Faq } from "@/components/faq";
import { AppWindow } from "@/components/home/app-window";
import { DataPath } from "@/components/home/data-path";
import { Hero } from "@/components/home/hero";
import { Rules } from "@/components/home/rules";
import { StorageFolder } from "@/components/home/storage-folder";
import { InstallSteps } from "@/components/install-steps";
import { SiteFooter } from "@/components/site-footer";
import { getLatestRelease } from "@/lib/release";
import { asset } from "@/lib/utils";

const STATEMENT =
  '<p class="mo-wh__text" data-moment="word-highlight">계정도, 서버도, 사용 기록 수집도 없습니다. 불러온 파일과 정리한 버전, ' +
  "차트와 대시보드는 모두 이 PC의 <strong>%LOCALAPPDATA%\\\u200bDataCraftStudio</strong> 폴더에 남고, 앱을 지워도 그대로 있습니다.</p>";

/*
 * Screens at 1440x900: hero 1 · tour 1 · rules 1 · statement 1 (moment) ·
 * path 1 (dark band) · install 1 · faq 1 · close and footer 1.
 */
export default async function HomePage() {
  const latest = await getLatestRelease();
  return (
    <>
      <main id="main">
        <Hero latest={latest} />

        <section id="tour" aria-labelledby="tour-title" className="screen ground-surface">
          <div className="wrap">
            <div className="grid gap-4 lg:grid-cols-12 lg:gap-6">
              <h2 id="tour-title" className="t-h2 lg:col-span-6">
                직접 눌러 보는 DataCraft Studio
              </h2>
              <p className="t-lead text-muted-foreground lg:col-span-5 lg:col-start-8">
                1년 치 주문 파일 sales.csv를 불러와 검사하고, 정리하고, 월별 매출로 만드는 과정입니다. 왼쪽 메뉴와
                단추를 눌러 보세요.
              </p>
            </div>
            <div className="mt-10 lg:mt-12">
              <AppWindow />
            </div>
          </div>
        </section>

        <section id="rules" aria-labelledby="rules-title" className="screen [--hm:2]">
          <div className="wrap">
            <div className="grid gap-4 lg:grid-cols-12 lg:gap-6">
              <h2 id="rules-title" className="t-h2 lg:col-span-6">
                검사와 정리의 규칙
              </h2>
              <p className="t-lead text-muted-foreground lg:col-span-5 lg:col-start-8">
                DataCraft Studio는 정해 둔 동작만 합니다. 그래서 다음 달 파일을 넣어도 같은 단계를 같은 순서로 거칩니다.
              </p>
            </div>
            <div className="mt-10 lg:mt-12">
              <Rules />
            </div>
          </div>
        </section>

        <section aria-label="저장 위치" className="screen">
          <div className="wrap grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-12 lg:gap-6">
            {/* Static HTML on purpose: the moment splits the words of this <p> after load, and React must not
                hydrate (and then undo) what it changed. */}
            <div className="lg:col-span-7" dangerouslySetInnerHTML={{ __html: STATEMENT }} />
            <div className="lg:col-span-5 lg:col-start-8">
              <StorageFolder />
            </div>
          </div>
        </section>

        <section id="path" aria-labelledby="path-title" className="screen ground-dark">
          <div className="wrap">
            <div className="grid gap-4 lg:grid-cols-12 lg:gap-6">
              <h2 id="path-title" className="t-h2 lg:col-span-6">
                파일이 오가는 길은 이 PC 안뿐입니다
              </h2>
              <p className="t-lead text-muted-foreground lg:col-span-5 lg:col-start-8">
                앱의 서버는 127.0.0.1에서만 응답합니다. 바깥과 이어지는 길은 직접 켜는 AI 도우미 하나입니다.
              </p>
            </div>
            <div className="mt-10 lg:mt-12">
              <DataPath />
            </div>
          </div>
        </section>

        <section id="install" aria-labelledby="install-title" className="screen">
          <div className="wrap">
            <h2 id="install-title" className="t-h2">
              설치는 세 단계
            </h2>
            <div className="mt-10 lg:mt-12">
              <InstallSteps showHash />
            </div>
          </div>
        </section>

        <section id="faq" aria-labelledby="faq-title" className="screen ground-surface [--hm:2]">
          <div className="wrap">
            <h2 id="faq-title" className="t-h2">
              자주 묻는 질문
            </h2>
            <div className="mt-10 lg:mt-12">
              <Faq />
            </div>
          </div>
        </section>
      </main>
      {/* The page's moment (word-highlight), run by the taste-skill moment loader: self-hosted, no dependencies. */}
      <Script type="module" src={asset("/assets/moments/moments.js")} strategy="afterInteractive" />

      <footer id="contact" className="closing screen flex flex-col">
        <div className="wrap flex flex-1 flex-col justify-between gap-16">
          <div className="flex flex-col gap-8">
            <div className="grid gap-4 lg:grid-cols-12 lg:gap-6">
              <h2 className="t-h2 lg:col-span-6">DataCraft Studio 내려받기</h2>
              <p className="t-lead text-muted-foreground lg:col-span-5 lg:col-start-8">
                설치 파일 하나면 됩니다. 저장소의 예제 파일 sales.csv와 products.csv로 이 페이지의 과정을 그대로 따라 할
                수 있습니다.
              </p>
            </div>
            <div className="flex flex-col gap-3">
              <DownloadButton latest={latest} size="hero" className="h-20 w-full text-xl" />
              <p className="text-sm text-muted-foreground">{releaseLine(latest)}</p>
            </div>
          </div>
          <SiteFooter latest={latest} />
        </div>
      </footer>
    </>
  );
}
