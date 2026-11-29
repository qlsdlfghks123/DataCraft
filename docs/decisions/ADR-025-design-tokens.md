# ADR-025 — 디자인 토큰과 글꼴

- 상태: 채택 (디자인 리뉴얼 4단계)
- 관련: ADR-011 (차트), `docs/DESIGN_BRIEF.md` 5·6절
- 계기: 2026-11-29 디자인 리뉴얼 브리프와 Figma `00 Foundations` 보드

## 배경

`app/globals.css`의 색은 shadcn `neutral` 기본값(채도 0)이었고, 차트 색은 `lib/charts/option.ts`의
`CHART_THEME`에 hex 값으로 따로 고정되어 앱의 색과 연결되지 않았다(시리즈 `#2a78d6`, 따뜻한 회색 축과 격자).

## 결정

1. **포인트 색은 하나.** 짙은 청록 `--primary: oklch(0.46 0.085 200)`. 중립색은 같은 색조(hue 195~220)를 아주 약하게
   섞는다. 값은 브리프 5절 표와 같다.
2. **상태 색 세 가지.** `--success`, `--warning`, `--destructive`(글자와 아이콘)와 각각의 `-soft`(배지와 알림 배경)를
   더한다. Tailwind에서는 `text-success`, `bg-warning-soft`처럼 쓴다. 상태는 색만으로 전달하지 않고 아이콘과 글자를
   함께 둔다.
3. **대비.** 글자 색(`foreground`, `muted-foreground`, `primary`, 상태 색 셋)은 배경에서 4.5:1 이상, 상태 색은 자기
   `-soft` 위에서 4.5:1 이상이다. `lib/design/tokens.test.ts`가 WCAG 상대 휘도로 계산해 확인한다.
4. **차트 색은 토큰의 hex 사본.** ECharts는 CSS 변수와 `oklch()`를 해석하지 못하므로(색 보간과 강조 색 계산을
   직접 한다) `lib/design/tokens.ts`가 각 토큰의 oklch 원문과 hex 사본을 함께 둔다. 테스트가 `globals.css`의
   `:root` 값과 oklch 원문이 같은지, oklch를 sRGB로 바꾼 값이 hex와 같은지 확인하므로 한쪽만 바뀌면 실패한다.
   시리즈는 `--chart-1`(= primary) 하나만 쓰고 `--chart-2~5`는 같은 색조의 예약값이다. 격자는 `--border`, 축 글자는
   `--muted-foreground`, 축 선은 `--border`를 어둡게 한 `oklch(0.8 0.012 200)`이다.
5. **모서리.** `--radius` 0.5rem(컨트롤 8px). Figma 보드에 맞춰 sm 4px, md 6px, lg 8px, xl 12px(카드)로 둔다.
   그림자는 팝오버와 대화상자에만 쓴다.
6. **글꼴은 시스템 글꼴 그대로.** 웹 폰트와 글꼴 파일을 넣지 않는다(오프라인 원칙). 스택 순서(Pretendard → 맑은
   고딕 → Apple SD Gothic Neo → Noto Sans KR → system-ui)는 점검 결과 그대로 둔다. Windows에서 Pretendard가 없으면
   맑은 고딕이 한글과 라틴 문자를 모두 맡는다. 제목은 크기와 굵기로만 구분하고 자간은 조정하지 않는다. 표 본문과
   코드용 13px 단계(`text-13`)를 더한다.
7. **다크 모드는 범위 밖.** 휴면 상태인 `.dark` 값은 건드리지 않고 새 토큰도 넣지 않는다.

## 결과

- 화면의 회색 기본 인상이 청록 포인트로 바뀌지만 구조와 동작은 그대로다. 화면별 정리는 이후 단계에서 한다.
- 새 색을 쓰려면 `globals.css`와 `tokens.ts`를 함께 바꿔야 한다(테스트가 강제).
