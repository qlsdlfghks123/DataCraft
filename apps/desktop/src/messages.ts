import type { Container, StartError, StartStep } from "./stack";

/** The window's Korean texts (UI language, AGENTS.md section 2). */
export const TITLE = "DataCraft Studio";

export const STEP_TEXT: Record<StartStep, string> = {
  checking: "앱 상태를 확인하는 중입니다…",
  startingDocker: "Docker Desktop을 켜는 중입니다. 1~2분 걸릴 수 있습니다…",
  startingApp: "DataCraft Studio를 시작하는 중입니다…",
  waitingApp: "앱이 준비되기를 기다리는 중입니다…",
};

export function startErrorText(error: StartError): string {
  switch (error.kind) {
    case "noDocker":
      return "Docker Desktop을 찾을 수 없습니다. Docker Desktop을 설치하고 한 번 실행한 뒤 다시 시도하세요.";
    case "dockerTimeout":
      return `Docker Desktop이 ${error.seconds}초 안에 켜지지 않았습니다. Docker Desktop 창에 오류가 있는지 확인한 뒤 다시 시도하세요. (README 7절 '흔한 문제')`;
    case "notInstalled":
      return "앱 이미지가 없습니다. 프로젝트 폴더의 PowerShell에서 'docker compose up --build -d'로 먼저 설치하세요. (README 2절)";
    case "startFailed":
      return "앱 컨테이너를 시작하지 못했습니다. 프로젝트 폴더에서 'docker compose logs --tail=100 api'로 원인을 확인하세요. (README 7절)";
    case "appTimeout":
      return `앱이 ${error.seconds}초 안에 응답하지 않았습니다. 프로젝트 폴더에서 'docker compose ps'와 'docker compose logs --tail=100 api'로 확인하세요. (README 7절)`;
  }
}

export const CHOOSE_PROJECT_TEXT =
  "DataCraft Studio 프로젝트 폴더(compose.yaml이 있는 폴더)를 한 번 골라 주세요. 다음부터는 바로 엽니다.";

export const NOT_A_PROJECT_TEXT =
  "고른 폴더에서 DataCraft Studio의 compose.yaml을 찾지 못했습니다. 프로젝트 폴더를 다시 골라 주세요.";

export const CLOSING_TEXT = "DataCraft Studio를 정리하는 중입니다…";

export const CLOSING_RELAUNCH_TEXT = "DataCraft Studio를 정리하는 중입니다. 끝나면 다시 엽니다…";

export const LOG_HINT = "기록: %LOCALAPPDATA%\\DataCraftStudio\\launcher.log";

export function askDockerText(others: Container[]): string {
  let names = others
    .slice(0, 3)
    .map((container) => container.name)
    .join(", ");
  if (others.length > 3) names = `${names} 외 ${others.length - 3}개`;
  return (
    `DataCraft Studio를 껐습니다.\n\nDocker에서 다른 컨테이너 ${others.length}개가 아직 실행 중입니다: ${names}\n\n` +
    "Docker Desktop까지 끄면 메모리(VmmemWSL)가 풀리지만 이 컨테이너들도 멈춥니다. 컨테이너의 데이터는 그대로 남습니다.\n\n" +
    "Docker Desktop까지 끌까요?"
  );
}

export function activeWorkText(count: number): string {
  return `실행 중인 가져오기·파이프라인 작업이 ${count}개 있습니다. 지금 닫으면 이 작업은 중단되고, 다음에 열 때 '중단됨'으로 표시됩니다.`;
}

export const UNSAVED_TITLE = "저장하지 않은 변경 내용이 있습니다";
export const UNSAVED_DETAIL = "이 화면을 떠나면 저장하지 않은 편집 내용이 사라질 수 있습니다.";
