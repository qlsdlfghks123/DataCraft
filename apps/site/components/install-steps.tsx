import Link from "next/link";

/**
 * Install in three steps. Step 2 shows where to click on the SmartScreen
 * window as a plain sketch (not a copy of the Windows dialog), because an
 * unsigned installer shows it once and people stop there otherwise.
 */
const STEPS = [
  {
    title: "설치 파일을 받아 실행합니다",
    body: "DataCraft-Studio-Setup-<버전>.exe는 현재 사용자에게만 설치되고, 바탕화면과 시작 메뉴에 아이콘을 만듭니다.",
  },
  {
    title: "'추가 정보', 그다음 '실행'을 누릅니다",
    body: "코드 서명을 하지 않은 설치 파일이라 'Windows의 PC 보호' 창이 처음 한 번 뜹니다.",
  },
  {
    title: "앱 창이 열리면 끝입니다",
    body: "몇 초 뒤 창이 열립니다. 설정 화면의 '서비스 상태'가 모두 정상이면 준비가 된 것입니다.",
  },
];

export function InstallSteps({ showHash = false }: { showHash?: boolean }) {
  return (
    <div className="grid gap-x-6 gap-y-10 lg:grid-cols-12">
      <ol className="flex min-w-0 flex-col lg:col-span-6">
        {STEPS.map((step, i) => (
          <li key={step.title} className="grid grid-cols-[3rem_1fr] gap-x-4 border-t border-border py-5 last:border-b">
            <span aria-hidden="true" className="font-mono text-3xl leading-none text-primary">
              {i + 1}
            </span>
            <div className="flex flex-col gap-1.5">
              <h3 className="t-h3">{step.title}</h3>
              <p className="text-base leading-relaxed text-muted-foreground">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="flex min-w-0 flex-col gap-4 lg:col-span-5 lg:col-start-8">
        <SmartScreenSketch />
        <p className="text-[15px] leading-relaxed text-muted-foreground">
          Windows 10(1803 이후)·11 64비트. 메모리 8 GB 이상을 권장하고, 디스크는 약 1 GB에 불러올 데이터의 몇 배가 더
          필요합니다. 관리자 권한과 Docker는 필요 없습니다.
        </p>
        {showHash && (
          <div className="flex flex-col gap-2 border-t border-border pt-4">
            <p className="text-[15px] leading-relaxed text-muted-foreground">
              받은 파일이 맞는지는 PowerShell에서 아래 명령의 결과를{" "}
              <Link href="/download/" className="link">
                다운로드 페이지의 SHA-256
              </Link>
              과 비교해 확인합니다.
            </p>
            <pre className="whitespace-pre-wrap break-all rounded-xl bg-ink-dark px-4 py-3 font-mono text-[13px] text-white">
              <code>Get-FileHash .\DataCraft-Studio-Setup-*.exe -Algorithm SHA256</code>
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

function SmartScreenSketch() {
  return (
    <div
      role="img"
      aria-label="Windows의 PC 보호 창에서 '추가 정보'를 누른 뒤 나타나는 '실행' 단추를 누르는 순서"
      className="rounded-2xl border border-border bg-[oklch(0.42_0.11_250)] p-6 text-white"
    >
      <p className="text-xl font-medium">Windows의 PC 보호</p>
      <p className="mt-2 text-sm text-white/80">
        Microsoft Defender SmartScreen에서 인식할 수 없는 앱의 시작을 막았습니다.
      </p>
      <p className="mt-3 text-sm">
        <span className="rounded bg-white/15 px-1.5 py-0.5 underline underline-offset-2">추가 정보</span>
        <span className="ml-2 font-mono text-xs text-white/70">← 1</span>
      </p>
      <div className="mt-6 flex items-center justify-end gap-2 text-sm">
        <span className="font-mono text-xs text-white/70">2 →</span>
        <span className="rounded-md bg-white px-4 py-1.5 font-medium text-[oklch(0.3_0.1_250)]">실행</span>
        <span className="rounded-md border border-white/40 px-4 py-1.5">실행 안 함</span>
      </div>
    </div>
  );
}
