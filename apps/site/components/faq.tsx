import { Minus } from "lucide-react";

const ITEMS = [
  {
    q: "정말 인터넷이 필요 없나요?",
    a: "설치 파일에 실행 환경(Python과 분석 패키지, 웹 서버)이 모두 들어 있어 설치한 뒤에는 오프라인으로 동작합니다. 선택 기능인 AI 도우미를 켠 경우에만 질문을 보낼 때 인터넷을 씁니다.",
  },
  {
    q: "'Windows의 PC 보호' 창이 떠요.",
    a: "코드 서명을 하지 않은 설치 파일이라 처음 한 번 뜹니다. '추가 정보'를 누른 뒤 '실행'을 누르세요. 받은 파일이 맞는지는 다운로드 페이지의 SHA-256 값과 비교해 확인할 수 있습니다.",
  },
  {
    q: "어떤 파일을, 얼마나 큰 것까지 열 수 있나요?",
    a: "CSV(UTF-8·CP949), XLSX, JSON, JSONL, Parquet을 불러옵니다. 기본 한도는 CSV·XLSX·JSON이 파일당 50 MiB, Parquet이 100 MiB입니다.",
  },
  {
    q: "AI 도우미는 무엇을 보내나요?",
    a: "기본은 꺼져 있습니다. 켜면 질문, 데이터셋·열 이름과 자료형, 현재 SQL이나 파이프라인 그래프만 보내고 데이터 행과 쿼리 결과는 보내지 않습니다. 보내기 전에 '보낼 내용 보기'로 확인할 수 있고, 제안은 사용자가 적용해야 실행됩니다.",
  },
  {
    q: "데이터는 어디에 저장되고, 앱을 지우면 어떻게 되나요?",
    a: "%LOCALAPPDATA%\\DataCraftStudio 아래에 저장되며 앱을 지워도 남습니다. 백업·복원 방법은 앱의 설정 화면에 있습니다.",
  },
  {
    q: "새 버전은 어떻게 알 수 있나요?",
    a: "앱의 설정 화면에서 '지금 확인'을 누르거나 '새 버전 자동 확인'을 켜면, 새 버전이 있을 때 제목 표시줄에 알려 주고 내려받아 다시 시작하는 것으로 업데이트합니다. 자동 확인은 기본으로 꺼져 있습니다. 이 사이트의 변경 기록이나 GitHub 저장소의 Watch → Custom → Releases로도 소식을 받을 수 있습니다.",
  },
  {
    q: "Mac이나 Linux에서도 되나요?",
    a: "지금은 Windows 10(1803 이후)·11 64비트만 지원합니다.",
  },
];

/**
 * Questions in two columns of native <details> rows (no script needed); the
 * first one starts open so the pattern reads at a glance.
 */
export function Faq() {
  const half = Math.ceil(ITEMS.length / 2);
  const columns = [ITEMS.slice(0, half), ITEMS.slice(half)];
  return (
    <div className="grid gap-x-12 md:grid-cols-2">
      {columns.map((column, c) => (
        <div key={c} className="flex flex-col">
          {column.map((item, i) => (
            <details key={item.q} className="faq group border-t border-border" open={c === 0 && i === 0}>
              <summary className="flex min-h-16 items-center justify-between gap-6 py-4 text-[17px] font-medium">
                {item.q}
                <span aria-hidden="true" className="relative grid size-5 shrink-0 place-items-center">
                  <Minus className="absolute size-5" />
                  <Minus className="faq-v absolute size-5 rotate-90" />
                </span>
              </summary>
              <p className="pb-6 text-[15px] leading-relaxed text-muted-foreground">{item.a}</p>
            </details>
          ))}
        </div>
      ))}
    </div>
  );
}
