# DataCraft Studio

**Windows PC 한 대에서 외부 서비스 없이 동작하는 로컬 데이터 분석 앱.** CSV·Excel 파일을 불러와 검증하고, 노드형
파이프라인으로 정리하고, 읽기 전용 SQL과 차트·대시보드로 확인합니다. 모든 데이터는 이 PC에만 저장됩니다.

- 소개·다운로드: https://qlsdlfghks123.github.io/DataCraft/ (`apps/site`, GitHub Pages)
- 설치 파일: [GitHub Releases](https://github.com/qlsdlfghks123/DataCraft/releases)
- 설치와 사용법: [docs/README.md](docs/README.md)

## 저장소 구성

| 폴더 | 내용 |
|---|---|
| `apps/api` | FastAPI + Polars + DuckDB 분석 서버 |
| `apps/web` | Next.js 앱 화면 |
| `apps/desktop` | Electron 데스크톱 앱과 설치 파일 빌드 |
| `apps/site` | 소개·다운로드 웹사이트(정적, GitHub Pages) |
| `docs` | 제품 요구사항, 설계, 결정 기록(ADR), 작업 목록 |
| `tests` | E2E 테스트와 예제 데이터 |

## 라이선스

[MIT](LICENSE)
