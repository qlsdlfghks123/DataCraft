<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 디자인 규칙 (docs/DESIGN_BRIEF.md 요약, ADR-025)

- 색은 globals.css의 토큰만 쓴다. 임의의 hex 값, 그라디언트, 발광 효과를 쓰지 않는다. JS에서 색이 필요하면(ECharts) `lib/design/tokens.ts`를 쓰고 globals.css와 함께 바꾼다.
- 상태는 색만으로 전달하지 않고 아이콘과 글자를 함께 쓴다(success, warning, destructive와 각 -soft).
- 숫자는 tabular-nums와 오른쪽 정렬을 쓴다.
- 21st 컴포넌트는 화면당 최대 2개, 외부 URL과 새 의존성은 사용자 확인 후에만 쓴다.
- 새 shadcn 컴포넌트는 components.json(base-nova) 설정으로 추가한다.
- 기능과 접근성 속성을 바꾸지 않는다.
