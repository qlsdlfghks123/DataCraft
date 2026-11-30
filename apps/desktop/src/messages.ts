import type { LocalError, LocalStep } from "./local";
import type { MigrateError } from "./migrate";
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

// --- without Docker (ADR-036) ---------------------------------------------------

export const LOCAL_STEP_TEXT: Record<LocalStep, string> = {
  startingApi: "데이터를 확인하고 앱을 시작하는 중입니다…",
  startingWeb: "화면을 준비하는 중입니다…",
};

export function localErrorText(error: LocalError): string {
  switch (error.kind) {
    case "missingRuntime":
      return "앱 실행 파일 일부가 없습니다. 설치 파일로 DataCraft Studio를 다시 설치하세요.";
    case "portInUse":
      return `${error.port}번 포트를 다른 프로그램이 쓰고 있어 앱을 시작하지 못했습니다. 그 프로그램을 끈 뒤 다시 시도하세요.`;
    case "storageInUse":
      return "저장 폴더를 다른 DataCraft Studio가 쓰고 있습니다. 작업 관리자에서 python.exe가 남아 있는지 확인한 뒤 다시 시도하세요.";
    case "apiFailed":
      return `앱 서버가 시작 중에 멈췄습니다(종료 코드 ${error.code ?? "없음"}). 기록 폴더의 api.log를 확인하세요.`;
    case "apiTimeout":
      return `앱 서버가 ${error.seconds}초 안에 준비되지 않았습니다. 기록 폴더의 api.log를 확인한 뒤 다시 시도하세요.`;
    case "webFailed":
      return `화면 서버가 시작 중에 멈췄습니다(종료 코드 ${error.code ?? "없음"}). 기록 폴더의 web.log를 확인하세요.`;
    case "webTimeout":
      return `화면 서버가 ${error.seconds}초 안에 준비되지 않았습니다. 기록 폴더의 web.log를 확인한 뒤 다시 시도하세요.`;
  }
}

export const LOCAL_LOG_HINT = "기록: %LOCALAPPDATA%\\DataCraftStudio\\launcher.log, logs 폴더";

export const RESTARTING_TEXT = "앱 서버가 예기치 않게 멈춰 다시 시작하는 중입니다…";

export const MOVE_QUESTION = "Docker에 저장된 데이터를 옮길까요?";
export const MOVE_DETAIL =
  "이제 DataCraft Studio는 Docker 없이 실행됩니다. Docker에 있는 데이터(데이터셋, 파이프라인, 차트, 대시보드 등)를 이 앱으로 옮기려면 Docker Desktop을 한 번 켜서 복사한 뒤 다시 끕니다. 몇 분 걸릴 수 있습니다.\n\n" +
  "원래 데이터는 Docker에 그대로 남고, 복사본(.tar.gz)도 %LOCALAPPDATA%\\DataCraftStudio\\backups에 남깁니다.";
export const MOVE_BUTTONS = ["옮기기", "빈 상태로 시작", "Docker 방식으로 계속"];

export const MOVING_TEXT = "Docker의 데이터를 옮기는 중입니다. Docker Desktop을 켜고 복사합니다. 몇 분 걸릴 수 있습니다…";
export const MOVED_STOPPING_TEXT = "데이터를 옮겼습니다. Docker를 정리하는 중입니다…";

export function moveErrorText(error: MigrateError): string {
  switch (error.kind) {
    case "hasData":
      return "저장 폴더에 이미 데이터가 있어 옮기지 않았습니다.";
    case "noVolume":
      return "Docker에 DataCraft Studio 데이터가 없습니다.";
    case "backupFailed":
      return "Docker 데이터를 복사하지 못했습니다. 기록을 확인한 뒤 다시 시도하세요. Docker의 데이터는 그대로입니다.";
    case "checksum":
      return "복사한 파일의 체크섬이 맞지 않아 옮기지 않았습니다. 다시 시도하세요. Docker의 데이터는 그대로입니다.";
    case "unpackFailed":
      return "복사한 파일을 풀지 못했습니다. 디스크 공간을 확인한 뒤 다시 시도하세요. Docker의 데이터는 그대로입니다.";
    case "incomplete":
      return "복사한 파일에 카탈로그나 분석 데이터베이스가 없어 옮기지 않았습니다. Docker의 데이터는 그대로입니다.";
  }
}

export const DOCKER_AFTER_MOVE_TEXT =
  "데이터를 이미 Docker 없이 실행하는 앱으로 옮겼습니다. Docker 방식에서 바꾼 내용은 Docker 없이 실행할 때 보이지 않으니 주의하세요.";
