/**
 * The small dataset every app piece on the home page works on: a year of a
 * shop's orders (sales.csv) by month and region. The figures only have to
 * agree with each other: the pipeline's 12 rows are the SQL result and the
 * dashboard bars.
 */

export const REGIONS = ["서울", "부산", "대구"] as const;
export type Region = (typeof REGIONS)[number];

export const MONTHS = ["1월", "2월", "3월", "4월", "5월", "6월", "7월", "8월", "9월", "10월", "11월", "12월"];

/** Sales in 10,000 won, per month, per region. */
export const SALES: Record<Region, number[]> = {
  서울: [412, 388, 455, 471, 503, 486, 452, 437, 519, 562, 598, 671],
  부산: [233, 219, 241, 266, 281, 274, 302, 315, 288, 297, 311, 354],
  대구: [148, 141, 157, 163, 171, 166, 159, 162, 177, 183, 192, 218],
};

export function monthTotals(region: Region | "전체"): number[] {
  if (region !== "전체") return SALES[region];
  return MONTHS.map((_, i) => REGIONS.reduce((sum, r) => sum + SALES[r][i], 0));
}

export const formatWon = (manwon: number) => `${(manwon * 10000).toLocaleString("ko-KR")}`;

/** The first rows of sales.csv as the preview shows them. */
export const PREVIEW_ROWS = [
  {
    date: "2026-11-01",
    region: "서울",
    item: "드립백 10입",
    qty: 3,
    amount: 38700,
  },
  {
    date: "2026-11-01",
    region: "부산",
    item: "원두 500g",
    qty: 1,
    amount: 21000,
  },
  {
    date: "2026-11-02",
    region: "",
    item: "콜드브루 1L",
    qty: 2,
    amount: 31800,
  },
  {
    date: "2026-11-02",
    region: "대구",
    item: "원두 1kg",
    qty: 1,
    amount: 39500,
  },
  {
    date: "2026-11-03",
    region: "서울",
    item: "드립백 10입",
    qty: 12,
    amount: 1548000,
  },
  {
    date: "2026-11-03",
    region: "서울",
    item: "머그 350ml",
    qty: 2,
    amount: 24000,
  },
];

export type ColumnType = "날짜" | "문자" | "정수";

export const COLUMNS: {
  name: string;
  key: keyof (typeof PREVIEW_ROWS)[number];
  type: ColumnType;
  empty: number;
  distinct: number;
  note: string;
}[] = [
  {
    name: "주문일",
    key: "date",
    type: "날짜",
    empty: 0,
    distinct: 334,
    note: "2026-01-01 ~ 2026-12-31",
  },
  {
    name: "지역",
    key: "region",
    type: "문자",
    empty: 37,
    distinct: 3,
    note: "서울 · 부산 · 대구",
  },
  {
    name: "품목",
    key: "item",
    type: "문자",
    empty: 0,
    distinct: 14,
    note: "가장 많은 값: 드립백 10입",
  },
  {
    name: "수량",
    key: "qty",
    type: "정수",
    empty: 0,
    distinct: 18,
    note: "최소 1 · 최대 40",
  },
  {
    name: "금액",
    key: "amount",
    type: "정수",
    empty: 0,
    distinct: 611,
    note: "중앙값 31,800 · 이상치 5",
  },
];

export const ISSUES = [
  {
    kind: "중복 행",
    column: "전체",
    rows: 2,
    hint: "같은 주문이 두 번 들어왔습니다",
    rowIndex: [5],
  },
  {
    kind: "빈 값",
    column: "지역",
    rows: 37,
    hint: "결합 전에 채우거나 행을 뺍니다",
    rowIndex: [2],
  },
  {
    kind: "이상치(IQR)",
    column: "금액",
    rows: 5,
    hint: "수량 12 이상 주문인지 확인합니다",
    rowIndex: [4],
  },
  {
    kind: "형식 혼합",
    column: "금액",
    rows: 3,
    hint: "'1,548,000'처럼 쉼표가 든 값",
    rowIndex: [] as number[],
  },
];

export const PIPELINE = [
  { name: "원본 sales.csv", detail: "버전 3", rows: 1286 },
  { name: "중복 제거", detail: "모든 열 기준", rows: 1284 },
  { name: "빈 값 행 제거", detail: "지역", rows: 1247 },
  { name: "결합", detail: "products · 품목 기준", rows: 1247 },
  { name: "월별 합계", detail: "주문일 → 월, 금액 합", rows: 12 },
];

export const SQL_TEXT = `SELECT 월, 지역, SUM(금액) AS 매출
FROM 월별_매출
WHERE 월 >= '2026-10'
GROUP BY 월, 지역
ORDER BY 월, 매출 DESC`;
