<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 디자인 규칙 (ADR-040 디자인 V2, ADR-025를 일부 대체)

- 색은 globals.css의 토큰만 쓴다. 임의의 hex 값과 발광 효과를 쓰지 않는다. JS에서 색이 필요하면(ECharts) `lib/design/tokens.ts`를 쓰고 globals.css와 함께 바꾼다.
- 바탕은 연회색, 내용은 흰 둥근 카드(`rounded-2xl`~`rounded-3xl`). 주 버튼은 `ink`(검정, 기본 Button), 청록 `primary`는 링크·초점·현재 메뉴·차트, 라임 `highlight`는 성공·강조 배지에만 쓴다.
- 그라데이션은 `--gradient-brand`, `--gradient-glow`, `--gradient-fresh` 세 토큰을 `components/feature-card.tsx`로만, 한 화면에 두세 개까지 쓴다.
- 글꼴은 앱에 넣은 Pretendard Variable(`app/fonts`)이다. 외부 글꼴 URL을 쓰지 않는다. 큰 요약 숫자는 `text-display`/`text-display-sm`과 `font-light tabular-nums`.
- 상태는 색만으로 전달하지 않고 아이콘과 글자를 함께 쓴다(success, warning, destructive와 각 -soft).
- 다크 모드(ADR-041, `<html class="dark">`)는 globals.css의 `.dark` 블록이 같은 토큰을 어둡게 다시 정한다. 새 색 토큰은 `:root`와 `.dark` 둘 다에 넣는다. 흰색·검정을 직접 쓰지 말고 토큰을 쓴다(그라데이션 카드의 흰 글자는 예외). 차트 색은 `themedOption`이 바꾼다.
- 숫자는 tabular-nums와 오른쪽 정렬을 쓴다.
- 21st 컴포넌트는 화면당 최대 2개, 외부 URL과 새 의존성은 사용자 확인 후에만 쓴다.
- 새 shadcn 컴포넌트는 components.json(base-nova) 설정으로 추가한다.
- 기능과 접근성 속성을 바꾸지 않는다.
