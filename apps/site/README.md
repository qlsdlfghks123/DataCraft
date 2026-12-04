# DataCraft Studio 웹사이트

앱을 소개하고 설치 파일을 내려받게 하는 정적 사이트입니다(ADR-038). Next.js 정적 내보내기 + Tailwind 4 + shadcn
(Base UI) 단추입니다. 화면은 Figma 시안 '사이트 V3 시안'(앱 V2 시안 파일 `i7rP045PMGDRRsUooRiS4D`, 노드 12:83)을
따르고, 색·반경 토큰과 로고는 앱 디자인 V2(`apps/web`, ADR-040)에서 복사했습니다. 제목은 Noto Serif KR, 본문은
Pretendard, 파일 이름과 숫자는 Geist Mono이며 모두 `app/fonts`에 들어 있습니다.

```bash
npm ci
npm run dev        # http://localhost:3000
npm run build      # out/ 에 정적 파일
npm run lint && npm run typecheck && npm test
```

- 설치 파일은 사이트에 두지 않고 GitHub Releases에서 받습니다. 빌드할 때 `lib/release.ts`가 GitHub API로 최신
  릴리스의 버전·크기·주소·SHA-256을 읽어 페이지에 넣습니다. 방문자의 브라우저는 GitHub API를 부르지 않습니다.
- 첫 릴리스 전에는 다운로드 버튼이 Releases 페이지로 가고 '첫 공개 버전 준비 중'이라고 씁니다. 릴리스가 있을 때의
  모습은 저장한 API 응답으로 미리 볼 수 있습니다: `SITE_RELEASES_JSON=<파일> npm run build`.
- 배포는 `.github/workflows/site.yml`: `main`의 `apps/site` 변경, 릴리스 게시(`release: published`), 수동 실행 때
  빌드해 GitHub Pages에 올립니다. Pages 주소의 경로(`/DataCraft`)는 `SITE_BASE_PATH`로 들어옵니다.
- 앱과 같은 원칙으로 분석 스크립트·쿠키·웹폰트·외부 요청이 없습니다. `Content-Security-Policy` 메타 태그가 다른
  출처의 자원을 막습니다.
- 스크린샷(`public/screenshots/v2`)은 예제 데이터로 채운 앱 디자인 V2 화면(1.5.0)입니다. 앱 화면이 바뀌면
  같은 이름의 webp로 바꿔 넣습니다.
