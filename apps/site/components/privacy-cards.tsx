import Link from "next/link";
import { HardDrive, Sparkles, WifiOff } from "lucide-react";

const CARDS = [
  {
    icon: HardDrive,
    title: "저장은 PC 안에만",
    body: "불러온 원본, 정리한 버전, 차트와 대시보드는 모두 %LOCALAPPDATA%\\DataCraftStudio 아래에 저장됩니다. 앱을 지워도 데이터는 남습니다.",
  },
  {
    icon: WifiOff,
    title: "밖으로 보내지 않음",
    body: "기본 설치는 실행 중에 외부 서버, 계정, 클라우드, 텔레메트리를 쓰지 않습니다. 업데이트 확인 요청도 보내지 않습니다.",
  },
  {
    icon: Sparkles,
    title: "AI 도우미는 선택",
    body: "켠 경우에만 질문과 열 이름·자료형, 현재 SQL·그래프를 보냅니다. 데이터 행과 쿼리 결과는 보내지 않고, 제안은 사용자가 적용해야 실행됩니다.",
  },
];

export function PrivacyCards() {
  return (
    <section id="privacy" aria-labelledby="privacy-title" className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
      <div className="rounded-3xl border border-primary/15 bg-accent/60 px-5 py-10 sm:px-10">
        <h2 id="privacy-title" className="text-2xl font-bold tracking-tight sm:text-3xl">
          내 데이터는 내 PC에만 남습니다
        </h2>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          이 사이트도 같은 원칙으로 만들었습니다. 분석 스크립트, 쿠키, 웹폰트가 없습니다.{" "}
          <Link href="/privacy/" className="font-medium text-primary underline-offset-4 hover:underline">
            자세히 보기
          </Link>
        </p>
        <ul className="mt-8 grid gap-4 md:grid-cols-3">
          {CARDS.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-6">
              <span className="flex size-10 items-center justify-center rounded-lg bg-accent text-primary">
                <Icon aria-hidden="true" className="size-5" />
              </span>
              <h3 className="text-lg font-semibold">{title}</h3>
              <p className="text-[15px] leading-7 break-words text-muted-foreground">{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
