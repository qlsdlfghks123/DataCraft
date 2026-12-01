import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";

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
    a: "앱은 업데이트 확인 요청을 보내지 않습니다. 이 사이트의 변경 기록을 보거나, GitHub 저장소에서 Watch → Custom → Releases를 켜 두면 새 버전 소식을 받습니다.",
  },
  {
    q: "Mac이나 Linux에서도 되나요?",
    a: "지금은 Windows 10(1803 이후)·11 64비트만 지원합니다.",
  },
];

export function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <h2 id="faq-title" className="text-2xl font-bold tracking-tight sm:text-3xl">
        자주 묻는 질문
      </h2>
      <Accordion className="mt-6">
        {ITEMS.map((item, index) => (
          <AccordionItem key={item.q} value={`q${index}`}>
            <AccordionTrigger>{item.q}</AccordionTrigger>
            <AccordionContent>{item.a}</AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  );
}
