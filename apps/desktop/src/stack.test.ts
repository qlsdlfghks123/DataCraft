import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { lines, startStack, stopStack, type RunResult, type StackDeps, type StackOptions, type StartStep } from "./stack";

const options: StackOptions = {
  project: "datacraft-studio",
  composeFile: "C:\\DataCraft Studio\\compose.yaml",
  wsl: "C:\\Windows\\System32\\wsl.exe",
  dockerDesktopExe: "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe",
  dockerTimeoutMs: 30_000,
  appTimeoutMs: 20_000,
};

const COMPOSE = `compose -p datacraft-studio -f ${options.composeFile}`;
const WSL = options.wsl;

type Answer = RunResult | ((call: number) => RunResult);

/**
 * A pretend system: each command line maps to an answer (or a function of how
 * often it was called). Unknown commands fail like a missing program.
 */
function fakeSystem(answers: Record<string, Answer>, health: (calls: number) => boolean = () => false) {
  const calls: string[] = [];
  const counts = new Map<string, number>();
  const logs: string[] = [];
  const launched: string[] = [];
  let clock = 0;
  let healthCalls = 0;
  const deps: StackDeps = {
    run: async (file, args) => {
      const line = [file, ...args].join(" ");
      calls.push(line);
      const count = (counts.get(line) ?? 0) + 1;
      counts.set(line, count);
      const answer = answers[line];
      if (answer === undefined) return { code: -1, out: "" };
      return typeof answer === "function" ? answer(count) : answer;
    },
    appHealthy: async () => health(++healthCalls),
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    log: (text) => logs.push(text),
    fileExists: () => true,
    launch: (file) => launched.push(file),
  };
  return { deps, calls, logs, launched };
}

const ok = (out = ""): RunResult => ({ code: 0, out });
const fail: RunResult = { code: 1, out: "" };

describe("lines", () => {
  it("drops NUL bytes, blank lines and surrounding spaces", () => {
    assert.deepEqual(lines("a\0\r\n\r\n  b  \n"), ["a", "b"]);
  });
});

describe("startStack", () => {
  it("does nothing when the app already answers", async () => {
    const system = fakeSystem({}, () => true);
    const steps: StartStep[] = [];
    assert.deepEqual(await startStack(system.deps, options, (step) => steps.push(step)), { ok: true });
    assert.deepEqual(system.calls, []);
    assert.deepEqual(steps, []);
  });

  it("starts Docker Desktop, then the existing containers, and waits for the app", async () => {
    let started = false;
    const system = fakeSystem(
      {
        "docker info --format {{.ServerVersion}}": (call) => (call >= 3 ? ok("29.0") : fail),
        "docker desktop start --detach": ok(),
        [`docker ${COMPOSE} ps -a -q`]: ok("abc123\n"),
        [`docker ${COMPOSE} start`]: () => {
          started = true;
          return ok();
        },
      },
      () => started,
    );
    const steps: StartStep[] = [];
    assert.deepEqual(await startStack(system.deps, options, (step) => steps.push(step)), { ok: true });
    assert.deepEqual(steps, ["checking", "startingDocker", "startingApp", "waitingApp"]);
    // Existing containers are started, never recreated or built.
    assert.ok(!system.calls.some((call) => call.includes(" up ")));
  });

  it("falls back to Docker Desktop.exe when `docker desktop start` is missing", async () => {
    const system = fakeSystem({
      "docker info --format {{.ServerVersion}}": () => fail,
    });
    const result = await startStack(system.deps, options, () => undefined);
    assert.deepEqual(system.launched, [options.dockerDesktopExe]);
    assert.deepEqual(result, { ok: false, error: { kind: "dockerTimeout", seconds: 30 } });
  });

  it("reports a missing Docker Desktop", async () => {
    const system = fakeSystem({});
    system.deps.fileExists = () => false;
    const result = await startStack(system.deps, options, () => undefined);
    assert.deepEqual(result, { ok: false, error: { kind: "noDocker" } });
  });

  it("creates containers from installed images only, and says so when they are missing", async () => {
    const system = fakeSystem({
      "docker info --format {{.ServerVersion}}": ok("29.0"),
      [`docker ${COMPOSE} ps -a -q`]: ok(""),
      "docker image inspect datacraft-studio/api:local": ok(),
      "docker image inspect datacraft-studio/web:local": fail,
    });
    const result = await startStack(system.deps, options, () => undefined);
    assert.deepEqual(result, { ok: false, error: { kind: "notInstalled" } });
    assert.ok(!system.calls.some((call) => call.includes(" up ")));
  });

  it("runs `up -d --no-build` when the images exist but no containers do", async () => {
    let up = false;
    const system = fakeSystem(
      {
        "docker info --format {{.ServerVersion}}": ok("29.0"),
        [`docker ${COMPOSE} ps -a -q`]: ok(""),
        "docker image inspect datacraft-studio/api:local": ok(),
        "docker image inspect datacraft-studio/web:local": ok(),
        [`docker ${COMPOSE} up -d --no-build`]: () => {
          up = true;
          return ok();
        },
      },
      () => up,
    );
    assert.deepEqual(await startStack(system.deps, options, () => undefined), { ok: true });
  });

  it("reports when the app does not answer in time", async () => {
    const system = fakeSystem({
      "docker info --format {{.ServerVersion}}": ok("29.0"),
      [`docker ${COMPOSE} ps -a -q`]: ok("abc\n"),
      [`docker ${COMPOSE} start`]: ok(),
    });
    const result = await startStack(system.deps, options, () => undefined);
    assert.deepEqual(result, { ok: false, error: { kind: "appTimeout", seconds: 20 } });
  });
});

describe("stopStack", () => {
  const base = {
    "docker info --format {{.ServerVersion}}": ok("29.0"),
    [`docker ${COMPOSE} stop`]: ok(),
    "docker ps --format {{.ID}} {{.Names}} --filter label=com.docker.compose.project=datacraft-studio": ok(""),
    "docker desktop stop": ok(),
    [`${WSL} --list --quiet`]: ok("docker-desktop\nUbuntu\n"),
    [`${WSL} --shutdown`]: ok(),
  };

  it("stops the app, Docker Desktop and the idle WSL VM", async () => {
    const system = fakeSystem({
      ...base,
      "docker ps --format {{.ID}} {{.Names}}": ok(""),
      [`${WSL} --list --running --quiet`]: (call) => (call === 1 ? ok("docker-desktop\n") : ok("")),
    });
    const outcome = await stopStack(system.deps, options, "ask", async () => assert.fail("must not ask"));
    assert.equal(outcome, "wslShutDown");
    const order = system.calls.filter((call) => /stop|shutdown/.test(call));
    assert.deepEqual(order, [`docker ${COMPOSE} stop`, "docker desktop stop", `${WSL} --shutdown`]);
    // Stopped, never removed: no `down`, no volume commands.
    assert.ok(!system.calls.some((call) => / down|volume| rm /.test(call)));
  });

  it("never shuts WSL down while another distribution runs", async () => {
    const system = fakeSystem({
      ...base,
      "docker ps --format {{.ID}} {{.Names}}": ok(""),
      [`${WSL} --list --running --quiet`]: ok("Ubuntu\n"),
    });
    assert.equal(await stopStack(system.deps, options, "docker", async () => true), "wslKept");
    assert.ok(!system.calls.includes(`${WSL} --shutdown`));
    assert.ok(system.logs.some((line) => line.includes("WSL left running for: Ubuntu")));
  });

  it("ignores the localized sentence wsl prints when nothing runs", async () => {
    const system = fakeSystem({
      ...base,
      "docker ps --format {{.ID}} {{.Names}}": ok(""),
      [`${WSL} --list --running --quiet`]: ok("실행 중인 배포가 없습니다.\n"),
    });
    assert.equal(await stopStack(system.deps, options, "app", async () => true), "wslShutDown");
  });

  it("asks before quitting Docker Desktop for other containers, and keeps it on 'no'", async () => {
    const system = fakeSystem({
      ...base,
      "docker ps --format {{.ID}} {{.Names}}": ok("1 supabase-db\n2 supabase-kong\n"),
    });
    let asked: string[] = [];
    const outcome = await stopStack(system.deps, options, "ask", async (others) => {
      asked = others.map((container) => container.name);
      return false;
    });
    assert.equal(outcome, "keptForOthers");
    assert.deepEqual(asked, ["supabase-db", "supabase-kong"]);
    assert.ok(!system.calls.includes("docker desktop stop"));
  });

  it("quits Docker Desktop on 'yes', in 'docker' mode without asking, and keeps it in 'app' mode", async () => {
    const answers = {
      ...base,
      "docker ps --format {{.ID}} {{.Names}}": ok("1 supabase-db\n"),
      [`${WSL} --list --running --quiet`]: ok(""),
    };
    const yes = fakeSystem(answers);
    assert.equal(await stopStack(yes.deps, options, "ask", async () => true), "wslShutDown");

    const docker = fakeSystem(answers);
    assert.equal(await stopStack(docker.deps, options, "docker", async () => assert.fail("must not ask")), "wslShutDown");

    const appOnly = fakeSystem(answers);
    assert.equal(await stopStack(appOnly.deps, options, "app", async () => assert.fail("must not ask")), "keptForOthers");
  });

  it("stops leftover containers of the app's project (the AI relay)", async () => {
    const system = fakeSystem({
      ...base,
      "docker ps --format {{.ID}} {{.Names}} --filter label=com.docker.compose.project=datacraft-studio": ok(
        "f00 datacraft-studio-ai-relay-1\n",
      ),
      "docker stop f00": ok(),
      "docker ps --format {{.ID}} {{.Names}}": ok(""),
      [`${WSL} --list --running --quiet`]: ok(""),
    });
    await stopStack(system.deps, options, "ask", async () => true);
    assert.ok(system.calls.includes("docker stop f00"));
  });

  it("does nothing when Docker is not running", async () => {
    const system = fakeSystem({});
    assert.equal(await stopStack(system.deps, options, "ask", async () => true), "dockerNotRunning");
    assert.deepEqual(system.calls, ["docker info --format {{.ServerVersion}}"]);
  });
});
