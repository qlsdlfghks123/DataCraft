# ADR-038 — 소개·다운로드 웹사이트와 GitHub Releases 배포

- 상태: 채택 (T54)
- 관련: ADR-025(디자인 토큰), ADR-037(데스크톱 앱이 기본 설치), AGENTS.md 2절(업데이트 확인 금지)
- 계기: 사용자가 DataCraft를 소개하고 설치 파일을 내려받을 수 있는 웹사이트를 요청(2026-12-01). 설계안은 Claude Doc
  "DataCraft Studio 소개·배포 웹사이트 설계안". 결정: 21st.dev와 shadcn으로 구현, 배포는 GitHub, 라이선스는 MIT.

## 결정

1. **사이트는 저장소의 `apps/site`, Next.js 정적 내보내기다.** 앱과 같은 Next.js·Tailwind 4·shadcn(Base UI)을 쓰고,
   색·반경 토큰과 로고는 `apps/web`에서 복사한다. 히어로(Hero with Mockup)와 FAQ 펼침 목록(Accordion)은 21st.dev
   컴포넌트를 가져와 앱 토큰에 맞게 고쳤다. 페이지는 메인, 다운로드, 변경 기록, 개인정보 4쪽이다.
2. **설치 파일은 GitHub Releases에 둔다.** 약 194 MB라 Pages(사이트 1 GB)에 두지 않는다. 릴리스에는 설치 파일과
   `SHA256SUMS.txt`를 올린다.
3. **릴리스 정보는 빌드할 때 읽는다.** `lib/release.ts`가 GitHub API에서 최신 릴리스의 버전·크기·주소·SHA-256(자산
   digest, 없으면 `SHA256SUMS.txt`)을 읽어 페이지에 넣는다. 방문자의 브라우저는 API를 부르지 않는다. CI에서 API가
   실패하면 빌드를 실패시켜 잘못된 링크를 배포하지 않는다. 릴리스가 없으면 Releases 페이지로 안내한다.
4. **배포는 GitHub Pages(Actions)다.** `.github/workflows/site.yml`이 `main`의 `apps/site` 변경과 릴리스 게시 때
   lint·typecheck·test·build 후 `actions/deploy-pages`로 올린다. 주소는 `https://qlsdlfghks123.github.io/DataCraft/`.
5. **사이트도 앱의 약속을 지킨다.** 분석 스크립트·쿠키·웹폰트·다른 출처 자원이 없고, CSP 메타 태그로 막는다.
   앱에는 업데이트 확인을 넣지 않는다(AGENTS.md 2절). 새 버전 소식은 사이트의 변경 기록과 GitHub Watch로만 알린다.
   (ADR-039가 대체: 데스크톱 앱이 사용자가 누르거나 켰을 때만 릴리스의 `latest.yml`을 읽는다. 릴리스에는 `latest.yml`도 올린다.)
6. **라이선스는 MIT다.** 저장소 루트에 `LICENSE`와 짧은 `README.md`를 둔다.

## 남은 전제

설치 파일은 처음 켤 때 프로젝트 폴더(`compose.yaml`이 있는 저장소)를 고르게 한다(ADR-037). 설치 파일만 받은 사람이
쓸 수 있으려면 이 의존을 없애야 하며, 첫 공개 릴리스는 그 뒤에 낸다. 사이트는 릴리스가 없을 때도 정상 동작한다.

## 대안

- Cloudflare Pages·Vercel: 계정이 하나 더 필요하고, Vercel Hobby는 비상업 용도만 허용한다. 정적 파일이라 나중에
  옮기기 쉽다.
- Astro: 기본 출력에 자바스크립트가 없어 더 가볍지만, 저장소에 두 번째 프레임워크를 들이는 비용이 크다.
- 방문자 브라우저에서 GitHub API 호출: 요청 한도와 외부 요청(CSP)이 문제라 택하지 않았다.
