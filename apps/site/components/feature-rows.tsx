import { Check } from "lucide-react";

import { Mockup } from "@/components/ui/mockup";
import { asset, cn } from "@/lib/utils";

const FEATURES = [
  {
    eyebrow: "데이터셋과 품질 진단",
    title: "저장하기 전에 미리 보고, 품질을 진단합니다",
    points: [
      "CSV(UTF-8·CP949)·XLSX·JSON·JSONL·Parquet을 불러오기 전에 열 이름·자료형·빈 값 수·처음 20행으로 확인합니다.",
      "빈 값·중복 행·형식 혼합·IQR/Z-점수 이상치를 열마다 영향 행 수와 권장 확인으로 보여 줍니다.",
      "버전은 바뀌지 않게 쌓여, 지난달 데이터와 이번 달 데이터를 비교할 수 있습니다.",
    ],
    image: "/screenshots/quality.webp",
    width: 2210,
    height: 1354,
    alt: "sales 데이터셋의 품질 진단 화면. 중복 행 2개, region·amount의 빈 값과 이상치가 요약 표에 보입니다.",
  },
  {
    eyebrow: "노드형 파이프라인",
    title: "정리 과정을 노드로 저장하고 다시 돌립니다",
    points: [
      "열 선택·행 필터·빈 값 채우기·결합·피벗·누적·순위 계산 등 정해진 노드만 이어 붙여, 식을 실행하지 않습니다.",
      "실행 전에 '설정 필요'와 '문제'를 나눠 보이고, 선택한 노드의 입력·출력 행 수를 알려 줍니다.",
      "원본에 새 버전이 올라오면 '모든 원본을 최신 버전으로' 한 번에 옮겨 다시 실행합니다.",
    ],
    image: "/screenshots/pipeline.webp",
    width: 2052,
    height: 1037,
    alt: "월별 매출 정리 파이프라인 편집기. 데이터 원본, 중복 제거, 빈 값 행 제거, 결합, 결과 저장 노드가 이어져 있고 결합 노드의 설정이 열려 있습니다.",
  },
  {
    eyebrow: "읽기 전용 SQL",
    title: "검사를 통과한 SELECT만 실행합니다",
    points: [
      "데이터셋 이름을 테이블 이름으로 쓰고, 쓰기나 파일·외부 주소를 읽는 쿼리는 서버가 거부합니다.",
      "행 수·시간·메모리 한도 안에서 실행하고, 결과 전체를 CSV·Parquet 파일로 받습니다.",
      "자주 쓰는 쿼리는 이름을 붙여 저장해 둡니다.",
    ],
    image: "/screenshots/sql.webp",
    width: 2203,
    height: 1325,
    alt: "SQL 화면. 매출 결합 데이터셋의 월별 합계를 구하는 SELECT 쿼리와 결과 3행이 보입니다.",
  },
  {
    eyebrow: "반복 보고",
    title: "다음 달 파일은 새 버전으로 올리면 끝입니다",
    points: [
      "홈에서 최근 실행과 데이터셋, 저장한 대시보드로 바로 이어서 작업합니다.",
      "대시보드는 공통 필터를 모든 차트에 함께 걸고, A4 가로 PDF나 차트별 PNG로 내보냅니다.",
      "편집기는 저장하지 않은 내용을 초안으로 남겨, 새로고침해도 사라지지 않습니다.",
    ],
    image: "/screenshots/home.webp",
    width: 2210,
    height: 1224,
    alt: "DataCraft Studio 홈 화면. 이어서 작업하기, 최근 실행, 최근 데이터셋, 저장된 대시보드가 보입니다.",
  },
];

export function FeatureRows() {
  return (
    <section id="features" aria-labelledby="features-title" className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <h2 id="features-title" className="sr-only">
        기능
      </h2>
      <div className="flex flex-col gap-20 lg:gap-28">
        {FEATURES.map((feature, index) => (
          <article
            key={feature.title}
            className={cn(
              "grid items-center gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-14",
              index % 2 === 1 && "lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]",
            )}
          >
            <div className={cn("flex flex-col gap-4", index % 2 === 1 && "lg:order-2")}>
              <p className="text-sm font-semibold text-primary">{feature.eyebrow}</p>
              <h3 className="text-2xl leading-snug font-bold tracking-tight sm:text-3xl">{feature.title}</h3>
              <ul className="mt-2 flex flex-col gap-3">
                {feature.points.map((point) => (
                  <li key={point} className="flex gap-3 text-muted-foreground">
                    <Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-primary" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>
            <Mockup className={cn("bg-card", index % 2 === 1 && "lg:order-1")}>
              {/* eslint-disable-next-line @next/next/no-img-element -- static export, already sized WebP */}
              <img
                src={asset(feature.image)}
                alt={feature.alt}
                width={feature.width}
                height={feature.height}
                loading="lazy"
                decoding="async"
                className="h-auto w-full"
              />
            </Mockup>
          </article>
        ))}
      </div>
    </section>
  );
}
