import type { Metadata } from "next";

import { PageFooter, PageIntro } from "@/components/page-intro";
import { getLatestRelease, REPO_URL } from "@/lib/release";

export const metadata: Metadata = { title: "개인정보" };

const SECTIONS = [
  {
    title: "앱이 저장하는 것",
    body: [
      "불러온 원본 파일, 정리한 데이터셋 버전, 파이프라인, 차트, 대시보드, 실행 기록은 모두 이 PC의 %LOCALAPPDATA%\\DataCraftStudio 아래에 저장됩니다.",
      "앱을 지우거나 새 버전을 설치해도 이 폴더는 지워지지 않습니다. 백업·복원 방법은 앱의 설정 화면에 있습니다.",
    ],
  },
  {
    title: "앱이 밖으로 보내는 것",
    body: [
      "기본 설치(AI 도우미 꺼짐)에서는 아무것도 보내지 않습니다. 실행 중에 외부 서버, 계정, 클라우드 저장소, 텔레메트리를 쓰지 않으며, 앱의 서버는 이 PC 안(127.0.0.1)에서만 응답합니다.",
      "새 버전 확인도 기본으로 꺼져 있습니다. 설정에서 '지금 확인'을 누르거나 자동 확인을 켰을 때만 GitHub Releases에 최신 버전 번호를 묻고, 데이터나 사용 기록은 보내지 않습니다.",
    ],
  },
  {
    title: "AI 도우미를 켰을 때",
    body: [
      "AI 도우미는 선택 기능이며 기본은 꺼져 있습니다. 켠 사람이 자기 OpenAI API 키를 설정 파일에 넣어야 동작합니다.",
      "질문할 때만 질문, 데이터셋·열 이름과 자료형, 현재 SQL 또는 파이프라인 그래프를 OpenAI API로 보냅니다. 데이터 행과 쿼리 결과는 보내지 않습니다. 보내기 전에 '보낼 내용 보기'로 확인할 수 있습니다.",
      "AI가 제안한 SQL과 그래프는 사람이 쓴 것과 같은 검사를 거치고, 사용자가 적용하고 실행해야만 반영됩니다.",
    ],
  },
  {
    title: "이 웹사이트",
    body: [
      "이 사이트는 GitHub Pages에서 제공되는 정적 페이지입니다. 분석 스크립트, 쿠키, 외부 웹폰트를 쓰지 않고, 다른 주소에서 아무것도 불러오지 않습니다.",
      "GitHub Pages와 GitHub Releases는 GitHub가 운영하므로, 페이지를 열거나 파일을 받을 때 GitHub의 서버 기록(IP 주소 등)이 남을 수 있습니다. 자세한 내용은 GitHub의 개인정보 처리방침을 따릅니다.",
    ],
  },
];

export default async function PrivacyPage() {
  const latest = await getLatestRelease();
  return (
    <>
      <main id="main">
        <PageIntro title="개인정보">DataCraft Studio는 내 데이터를 내 PC 안에서만 다루도록 만들었습니다.</PageIntro>
        <div className="wrap flex flex-col gap-10 [&>*]:max-w-[48rem]">
          {SECTIONS.map((section) => (
            <section key={section.title} className="flex flex-col gap-3">
              <h2 className="text-xl font-medium">{section.title}</h2>
              {section.body.map((paragraph) => (
                <p key={paragraph} className="leading-7 break-words text-muted-foreground">
                  {paragraph}
                </p>
              ))}
            </section>
          ))}
          <p className="text-sm text-muted-foreground">
            소스 코드는{" "}
            <a className="link" href={REPO_URL}>
              GitHub 저장소
            </a>
            에서 누구나 확인할 수 있습니다(MIT 라이선스).
          </p>
        </div>
      </main>
      <PageFooter latest={latest} />
    </>
  );
}
