import { ShieldCheck } from "lucide-react";

/**
 * Install in three steps. Step 2 shows where to click on the SmartScreen
 * window as a plain sketch (not a copy of the Windows dialog), because an
 * unsigned installer shows it once and people stop there otherwise.
 */
export function InstallSteps() {
  return (
    <section id="install" aria-labelledby="install-title" className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <h2 id="install-title" className="text-2xl font-bold tracking-tight sm:text-3xl">
        설치는 세 단계
      </h2>
      <p className="mt-3 text-muted-foreground">관리자 권한도, Docker도 필요 없습니다.</p>
      <ol className="mt-8 grid gap-4 md:grid-cols-3">
        <li className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-6">
          <StepNumber n={1} />
          <h3 className="text-lg font-semibold">설치 파일 받기</h3>
          <p className="text-muted-foreground">
            <code className="font-mono text-sm">DataCraft-Studio-Setup-&lt;버전&gt;.exe</code>를 받아 실행합니다.
            현재 사용자에게만 설치되고 바탕화면과 시작 메뉴에 아이콘이 생깁니다.
          </p>
        </li>
        <li className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-6">
          <StepNumber n={2} />
          <h3 className="text-lg font-semibold">&lsquo;추가 정보 → 실행&rsquo;</h3>
          <p className="text-muted-foreground">
            서명하지 않은 설치 파일이라 &lsquo;Windows의 PC 보호&rsquo; 창이 한 번 뜹니다. 아래 순서로 누릅니다.
          </p>
          <SmartScreenSketch />
        </li>
        <li className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-6">
          <StepNumber n={3} />
          <h3 className="text-lg font-semibold">앱이 열리면 끝</h3>
          <p className="text-muted-foreground">
            몇 초 뒤 앱 창이 열립니다. 설정 화면의 &lsquo;서비스 상태&rsquo;가 모두 정상인지 보면 됩니다.
          </p>
        </li>
      </ol>
      <p className="mt-6 flex items-start gap-2 text-sm text-muted-foreground">
        <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
        Windows 10(1803 이후)·11 64비트 · 메모리 8 GB 이상 권장 · 디스크 여유 약 1 GB와 불러올 데이터의 몇 배
      </p>
    </section>
  );
}

function StepNumber({ n }: { n: number }) {
  return (
    <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
      {n}
    </span>
  );
}

function SmartScreenSketch() {
  return (
    <figure className="mt-1 rounded-xl border border-dashed border-primary/40 bg-accent/50 p-4 text-sm">
      <div className="font-semibold">Windows의 PC 보호</div>
      <div className="mt-1 text-xs text-muted-foreground">인식할 수 없는 앱의 시작을 막았습니다…</div>
      <div className="mt-2 text-xs">
        <span className="rounded bg-primary/15 px-1.5 py-0.5 font-medium text-primary underline">① 추가 정보</span>
      </div>
      <div className="mt-3 flex justify-end gap-2 text-xs">
        <span className="rounded-md border border-primary bg-primary/15 px-2.5 py-1 font-medium text-primary">② 실행</span>
        <span className="rounded-md border border-border px-2.5 py-1 text-muted-foreground">실행 안 함</span>
      </div>
      <figcaption className="sr-only">
        &lsquo;추가 정보&rsquo;를 누르면 나타나는 &lsquo;실행&rsquo; 단추를 누릅니다.
      </figcaption>
    </figure>
  );
}
