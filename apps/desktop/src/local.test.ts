import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  EXIT_LOCKED,
  LOCAL_PORTS,
  parseMemory,
  settingsFromEnv,
  startLocal,
  stopLocal,
  type Child,
  type LocalDeps,
  type LocalLayout,
  type LocalOptions,
  type LocalStep,
} from "./local";

const layout: LocalLayout = {
  python: "R/backend/python/python.exe",
  apiDir: "R/backend/api",
  webDir: "R/web",
  node: "R/DataCraft Studio.exe",
  storageDir: "D/storage",
  logsDir: "D/logs",
};

const options: LocalOptions = {
  ports: LOCAL_PORTS,
  apiMemoryMb: 4096,
  apiEnv: { DATACRAFT_SQL_MAX_ROWS: "500" },
  apiTimeoutMs: 10_000,
  webTimeoutMs: 5_000,
  stopTimeoutMs: 3_000,
};

interface FakeChild extends Child {
  name: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  logFile: string;
  killed: boolean;
  end(code: number | null): void;
}

interface World {
  /** Answers the health route while true. */
  apiUp?: boolean;
  webUp?: boolean;
  /** The API ends right away with this code. */
  apiExit?: number;
  busyPorts?: number[];
  missing?: string[];
  /** The API ignores the shutdown request. */
  stubborn?: boolean;
}

function fakeSystem(world: World = {}) {
  const children: FakeChild[] = [];
  const posts: string[] = [];
  const logs: string[] = [];
  let clock = 0;
  let tokens = 0;
  const byPort = (port: number) => children.find((child) => child.env.DATACRAFT_PORT === String(port));
  const deps: LocalDeps = {
    spawn: (file, args, spawnOptions) => {
      let resolve: (code: number | null) => void = () => undefined;
      const exited = new Promise<number | null>((done) => (resolve = done));
      const name = args.includes("api") ? "api" : args.includes("relay") ? "relay" : "web";
      const child: FakeChild = {
        name,
        pid: 100 + children.length,
        exited,
        args: [file, ...args],
        env: spawnOptions.env,
        cwd: spawnOptions.cwd,
        logFile: spawnOptions.logFile,
        killed: false,
        kill: () => {
          child.killed = true;
          child.end(null);
        },
        end: (code) => resolve(code),
      };
      children.push(child);
      if (name === "api" && world.apiExit !== undefined) child.end(world.apiExit);
      return child;
    },
    get: async (url) => {
      if (url.includes(`:${LOCAL_PORTS.api}/api/v1/health`)) return world.apiUp ? 200 : null;
      if (url.includes(`:${LOCAL_PORTS.web}/backend/health`)) return world.webUp ? 200 : null;
      return null;
    },
    post: async (url, headers) => {
      posts.push(url);
      const port = Number(new URL(url).port);
      const child = byPort(port);
      if (!child || headers["X-DataCraft-Shutdown"] !== child.env.DATACRAFT_SHUTDOWN_TOKEN) return 404;
      if (!world.stubborn) child.end(0);
      return 202;
    },
    portFree: async (port) => !(world.busyPorts ?? []).includes(port),
    fileExists: (file) => !(world.missing ?? []).includes(file),
    token: () => `token-${++tokens}`.padEnd(40, "x"),
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    log: (text) => logs.push(text),
    parentPid: 4242,
    baseEnv: { SystemRoot: "C:\\Windows", OPENAI_API_KEY: "must-not-leak-from-base" },
  };
  return { deps, children, posts, logs };
}

describe("startLocal", () => {
  it("starts the API, waits for it, then the web, and reports each step", async () => {
    const system = fakeSystem({ apiUp: true, webUp: true });
    const steps: LocalStep[] = [];
    const result = await startLocal(system.deps, layout, options, (step) => steps.push(step));
    assert.equal(result.ok, true);
    assert.deepEqual(steps, ["startingApi", "startingWeb"]);
    const [api, web] = system.children;
    assert.deepEqual(api.args, [layout.python, "-B", "-E", "-s", "-X", "utf8", "-m", "app.local_server", "api"]);
    assert.equal(api.cwd, layout.apiDir);
    assert.equal(api.logFile, "D/logs/api.log");
    assert.equal(api.env.DATACRAFT_STORAGE_DIR, layout.storageDir);
    assert.equal(api.env.DATACRAFT_PORT, "8210");
    assert.equal(api.env.DATACRAFT_PARENT_PID, "4242");
    assert.equal(api.env.DATACRAFT_MEMORY_LIMIT_MB, "4096");
    assert.equal(api.env.DATACRAFT_ALLOWED_HOSTS, "localhost:3210,127.0.0.1:3210");
    assert.equal(api.env.DATACRAFT_INTERNAL_HOSTS, "localhost:8210,127.0.0.1:8210");
    assert.equal(api.env.DATACRAFT_AI_RELAY_URL, "http://127.0.0.1:8211");
    assert.equal(api.env.DATACRAFT_SQL_MAX_ROWS, "500");
    assert.equal(api.env.DATACRAFT_AI_RELAY_TOKEN, undefined);
    assert.ok(api.env.DATACRAFT_SHUTDOWN_TOKEN.length >= 32);
    assert.deepEqual(web.args, [layout.node, "launch.js"]);
    assert.equal(web.cwd, layout.webDir);
    assert.equal(web.env.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(web.env.HOSTNAME, "127.0.0.1");
    assert.equal(web.env.PORT, "3210");
    assert.equal(web.env.DATACRAFT_SHUTDOWN_TOKEN, undefined);
    assert.equal(system.children.length, 2, "no relay without the ai profile");
  });

  it("starts the relay with the key only when the assistant is on", async () => {
    const system = fakeSystem({ apiUp: true, webUp: true });
    const ai = { key: "sk-test", relayEnv: { DATACRAFT_AI_MODEL: "gpt-x" } };
    const result = await startLocal(system.deps, layout, { ...options, ai }, () => undefined);
    assert.equal(result.ok, true);
    const [api, relay, web] = system.children;
    assert.equal(relay.name, "relay");
    assert.equal(relay.env.OPENAI_API_KEY, "sk-test");
    assert.equal(relay.env.DATACRAFT_AI_MODEL, "gpt-x");
    assert.equal(relay.env.DATACRAFT_PORT, "8211");
    assert.equal(relay.env.DATACRAFT_AI_ALLOWED_HOSTS, "localhost:8211,127.0.0.1:8211");
    assert.equal(relay.env.DATACRAFT_STORAGE_DIR, undefined);
    assert.equal(relay.env.DATACRAFT_MEMORY_LIMIT_MB, "256");
    // One shared token, different shutdown tokens; the key stays in the relay.
    assert.ok(api.env.DATACRAFT_AI_RELAY_TOKEN);
    assert.equal(api.env.DATACRAFT_AI_RELAY_TOKEN, relay.env.DATACRAFT_AI_RELAY_TOKEN);
    assert.notEqual(api.env.DATACRAFT_SHUTDOWN_TOKEN, relay.env.DATACRAFT_SHUTDOWN_TOKEN);
    assert.notEqual(api.env.OPENAI_API_KEY, "sk-test");
    assert.notEqual(web.env.OPENAI_API_KEY, "sk-test");
    assert.ok(!system.logs.join("\n").includes("sk-test"), "the key is never logged");
  });

  it("refuses to start when a port is taken, before starting anything", async () => {
    const system = fakeSystem({ apiUp: true, webUp: true, busyPorts: [8210] });
    const result = await startLocal(system.deps, layout, options, () => undefined);
    assert.deepEqual(result, { ok: false, error: { kind: "portInUse", port: 8210 } });
    assert.equal(system.children.length, 0);
  });

  it("reports a missing runtime", async () => {
    const system = fakeSystem({ missing: [layout.python] });
    const result = await startLocal(system.deps, layout, options, () => undefined);
    assert.deepEqual(result, { ok: false, error: { kind: "missingRuntime" } });
  });

  it("tells a locked storage folder from other API failures", async () => {
    const locked = await startLocal(fakeSystem({ apiExit: EXIT_LOCKED }).deps, layout, options, () => undefined);
    assert.deepEqual(locked, { ok: false, error: { kind: "storageInUse" } });
    const crashed = await startLocal(fakeSystem({ apiExit: 1 }).deps, layout, options, () => undefined);
    assert.deepEqual(crashed, { ok: false, error: { kind: "apiFailed", code: 1 } });
  });

  it("gives up waiting for the API and stops it", async () => {
    const system = fakeSystem({ apiUp: false });
    const result = await startLocal(system.deps, layout, options, () => undefined);
    assert.deepEqual(result, { ok: false, error: { kind: "apiTimeout", seconds: 10 } });
    assert.equal(system.posts.length, 1, "asked to stop");
  });

  it("stops the API when the web does not come up", async () => {
    const system = fakeSystem({ apiUp: true, webUp: false });
    const result = await startLocal(system.deps, layout, options, () => undefined);
    assert.deepEqual(result, { ok: false, error: { kind: "webTimeout", seconds: 5 } });
    const [api, web] = system.children;
    assert.equal(web.killed, true);
    assert.equal(api.killed, false, "the API stopped on request");
    assert.equal(await api.exited, 0);
  });
});

describe("stopLocal", () => {
  it("ends the web, then asks the API to stop with its token", async () => {
    const system = fakeSystem({ apiUp: true, webUp: true });
    const result = await startLocal(system.deps, layout, options, () => undefined);
    assert.ok(result.ok);
    await stopLocal(system.deps, result.run, 3000);
    const [api, web] = system.children;
    assert.equal(web.killed, true);
    assert.equal(api.killed, false);
    assert.deepEqual(system.posts, ["http://127.0.0.1:8210/_local/shutdown"]);
  });

  it("ends the API by force when it does not stop in time", async () => {
    const system = fakeSystem({ apiUp: true, webUp: true, stubborn: true });
    const result = await startLocal(system.deps, layout, options, () => undefined);
    assert.ok(result.ok);
    await stopLocal(system.deps, result.run, 3000);
    assert.equal(system.children[0].killed, true);
    assert.ok(system.logs.some((line) => line.includes("did not stop in time")));
  });
});

describe("settingsFromEnv", () => {
  it("passes API settings on, but not the ones the app sets or the key", () => {
    const { apiEnv, apiMemoryMb, ai } = settingsFromEnv({
      DATACRAFT_SQL_MAX_ROWS: "500",
      DATACRAFT_STORAGE_DIR: "/elsewhere",
      DATACRAFT_ALLOWED_HOSTS: "evil:1",
      DATACRAFT_AI_RELAY_URL: "https://example.com",
      DATACRAFT_CLOSE_MODE: "ask",
      DATACRAFT_AI_MODEL: "gpt-x",
      OPENAI_API_KEY: "sk-test",
      WEB_PORT: "3001",
      API_MEMORY_LIMIT: "3g",
    });
    assert.deepEqual(apiEnv, { DATACRAFT_SQL_MAX_ROWS: "500" });
    assert.equal(apiMemoryMb, 3072);
    assert.equal(ai, undefined, "no ai profile: no relay even with a key");
  });

  it("turns the relay on with the ai profile and a key", () => {
    const { ai } = settingsFromEnv({ COMPOSE_PROFILES: "ai", OPENAI_API_KEY: " sk-test ", DATACRAFT_AI_MODEL: "gpt-x" });
    assert.deepEqual(ai, { key: "sk-test", relayEnv: { DATACRAFT_AI_MODEL: "gpt-x" } });
    assert.equal(settingsFromEnv({ COMPOSE_PROFILES: "ai", OPENAI_API_KEY: "" }).ai, undefined);
  });

  it("reads Docker's memory notation", () => {
    assert.equal(parseMemory("4g"), 4096);
    assert.equal(parseMemory("3072m"), 3072);
    assert.equal(parseMemory("2GB"), 2048);
    assert.equal(parseMemory("100m"), undefined, "too small to run");
    assert.equal(parseMemory("lots"), undefined);
    assert.equal(settingsFromEnv({}).apiMemoryMb, 4096);
  });
});
