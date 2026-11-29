import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { isProjectDir, loadSettings, parseProjectEnv, sanitizeWindowState, saveSettings } from "./settings";
import { countActiveWork } from "./work";

describe("parseProjectEnv", () => {
  it("reads WEB_PORT and DATACRAFT_CLOSE_MODE like open-app.ps1", () => {
    assert.deepEqual(parseProjectEnv("WEB_PORT=3100\r\nDATACRAFT_CLOSE_MODE=Docker\r\nOPENAI_API_KEY=x\r\n"), {
      webPort: 3100,
      closeMode: "docker",
    });
  });

  it("keeps the defaults for missing or invalid values", () => {
    assert.deepEqual(parseProjectEnv("WEB_PORT=abc\nDATACRAFT_CLOSE_MODE=everything\n"), {
      webPort: 3000,
      closeMode: "ask",
    });
    assert.deepEqual(parseProjectEnv("WEB_PORT=70000\n"), { webPort: 3000, closeMode: "ask" });
  });
});

describe("isProjectDir and settings", () => {
  it("recognises a DataCraft checkout by its compose project name", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-desktop-"));
    assert.equal(isProjectDir(dir), false);
    fs.writeFileSync(path.join(dir, "compose.yaml"), "name: something-else\n");
    assert.equal(isProjectDir(dir), false);
    fs.writeFileSync(path.join(dir, "compose.yaml"), "# x\nname: datacraft-studio\n\nservices: {}\n");
    assert.equal(isProjectDir(dir), true);
  });

  it("saves and loads settings, and survives a broken file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-desktop-"));
    const file = path.join(dir, "nested", "settings.json");
    assert.deepEqual(loadSettings(file), {});
    saveSettings(file, { projectDir: "C:\\DataCraft Studio" });
    assert.deepEqual(loadSettings(file), { projectDir: "C:\\DataCraft Studio" });
    fs.writeFileSync(file, "{broken");
    assert.deepEqual(loadSettings(file), {});
  });

  it("keeps a remembered window size within sane bounds", () => {
    assert.deepEqual(sanitizeWindowState(undefined), { width: 1440, height: 900, maximized: false });
    assert.deepEqual(sanitizeWindowState({ x: 10, y: 20, width: 100, height: 99999, maximized: true }), {
      x: 10,
      y: 20,
      width: 960,
      height: 4320,
      maximized: true,
    });
  });
});

describe("countActiveWork", () => {
  it("counts queued and running imports and pipeline runs", async () => {
    const answers: Record<string, unknown> = {
      "/backend/jobs?limit=50": { items: [{ status: "running" }, { status: "succeeded" }, { status: "queued" }] },
      "/backend/pipeline-runs?limit=50": { items: [{ run: { status: "running" } }, { run: { status: "failed" } }] },
    };
    assert.equal(await countActiveWork(async (route) => answers[route]), 3);
  });

  it("counts nothing when the app does not answer", async () => {
    assert.equal(
      await countActiveWork(async () => {
        throw new Error("offline");
      }),
      0,
    );
    assert.equal(await countActiveWork(async () => ({ unexpected: true })), 0);
  });
});
