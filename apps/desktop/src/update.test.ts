import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AUTO_CHECK_DEFAULT,
  classifyError,
  installerArgs,
  UpdateController,
  type Updater,
  type UpdateState,
} from "./update";

function codeError(code: string, message = code): Error {
  return Object.assign(new Error(message), { code });
}

function fakeUpdater(options: { version?: string; available?: boolean; checkError?: unknown; downloadError?: unknown } = {}) {
  let progress: (info: { percent: number }) => void = () => {};
  const calls = { check: 0, download: 0 };
  const updater: Updater = {
    async checkForUpdates() {
      calls.check += 1;
      if (options.checkError) throw options.checkError;
      return { isUpdateAvailable: options.available ?? true, updateInfo: { version: options.version ?? "1.4.0" } };
    },
    async downloadUpdate() {
      calls.download += 1;
      progress({ percent: 41.7 });
      if (options.downloadError) throw options.downloadError;
      return ["C:\\cache\\pending\\DataCraft-Studio-Setup-1.4.0.exe"];
    },
    on(_event, listener) {
      progress = listener;
      return undefined;
    },
  };
  return { updater, calls };
}

function controller(updater: Updater | null, auto = false) {
  const states: UpdateState[] = [];
  const saved: boolean[] = [];
  const logs: string[] = [];
  const control = new UpdateController({
    updater,
    current: "1.3.0",
    auto,
    saveAuto: (on) => saved.push(on),
    emit: (state) => states.push(state),
    now: () => new Date("2026-12-03T12:00:00Z"),
    log: (text) => logs.push(text),
  });
  return { control, states, saved, logs };
}

describe("update check (T55)", () => {
  it("is off unless the person turns it on", async () => {
    assert.equal(AUTO_CHECK_DEFAULT, false);
    const { updater, calls } = fakeUpdater();
    const { control } = controller(updater, false);
    await control.autoCheck();
    assert.equal(calls.check, 0);
    assert.equal(control.snapshot.phase, "idle");
  });

  it("checks automatically once turned on, and remembers the choice", async () => {
    const { updater, calls } = fakeUpdater();
    const { control, saved } = controller(updater, false);
    control.setAuto(true);
    assert.deepEqual(saved, [true]);
    assert.equal(control.snapshot.auto, true);
    await control.autoCheck();
    assert.equal(calls.check, 1);
    assert.equal(control.snapshot.phase, "available");
    assert.equal(control.snapshot.latest, "1.4.0");
    assert.equal(control.snapshot.checkedAt, "2026-12-03T12:00:00.000Z");
  });

  it("reports the latest version when nothing newer is out", async () => {
    const { updater } = fakeUpdater({ version: "1.3.0", available: false });
    const { control, states } = controller(updater);
    await control.check();
    assert.deepEqual(
      states.map((state) => state.phase),
      ["checking", "latest"],
    );
    assert.equal(control.snapshot.latest, undefined);
  });

  it("downloads only when asked, shows progress and then offers the restart", async () => {
    const { updater, calls } = fakeUpdater();
    const { control, states } = controller(updater);
    await control.check();
    assert.equal(calls.download, 0);
    assert.equal(control.installer, null);
    await control.download();
    assert.equal(calls.download, 1);
    assert.ok(states.some((state) => state.phase === "downloading" && state.percent === 41));
    assert.equal(control.snapshot.phase, "ready");
    assert.equal(control.installer, "C:\\cache\\pending\\DataCraft-Studio-Setup-1.4.0.exe");
  });

  it("keeps a found or downloaded version when checked again", async () => {
    const { updater, calls } = fakeUpdater();
    const { control } = controller(updater);
    await control.check();
    await control.download();
    await control.autoCheck();
    await control.check();
    assert.equal(calls.check, 1);
    assert.equal(control.snapshot.phase, "ready");
  });

  it("lets a failed download be tried again", async () => {
    const { updater } = fakeUpdater({ downloadError: new Error("net::ERR_CONNECTION_RESET") });
    const { control, logs } = controller(updater);
    await control.check();
    await control.download();
    assert.equal(control.snapshot.phase, "available");
    assert.equal(control.snapshot.error, "offline");
    assert.equal(control.installer, null);
    assert.ok(logs.some((line) => line.startsWith("update download failed")));
  });

  it("explains failed checks without writing addresses to the log", async () => {
    const { updater } = fakeUpdater({
      checkError: codeError("ERR_UPDATER_LATEST_VERSION_NOT_FOUND", "Unable to find latest version on GitHub (https://github.com/x)"),
    });
    const { control, logs } = controller(updater);
    await control.check();
    assert.equal(control.snapshot.phase, "error");
    assert.equal(control.snapshot.error, "noRelease");
    assert.ok(logs.includes("update check failed: ERR_UPDATER_LATEST_VERSION_NOT_FOUND"));
  });

  it("does nothing in a build that cannot update itself", async () => {
    const { control, states } = controller(null);
    assert.equal(control.snapshot.supported, false);
    await control.check();
    await control.download();
    assert.equal(states.length, 0);
  });

  it("sorts errors into what the person can do", () => {
    assert.equal(classifyError(codeError("ERR_UPDATER_NO_PUBLISHED_VERSIONS")), "noRelease");
    assert.equal(classifyError(codeError("ERR_UPDATER_CHANNEL_FILE_NOT_FOUND")), "noRelease");
    assert.equal(classifyError(new Error("net::ERR_INTERNET_DISCONNECTED")), "offline");
    assert.equal(classifyError(new Error("getaddrinfo ENOTFOUND github.com")), "offline");
    assert.equal(classifyError(codeError("ERR_CHECKSUM_MISMATCH", "sha512 checksum mismatch")), "failed");
  });

  it("runs the installer silently and opens the app again", () => {
    assert.deepEqual(installerArgs(), ["--updated", "/S", "--force-run"]);
  });
});

describe("update helpers (T55)", () => {
  it("compares versions by their numbers", async () => {
    const { compareVersions } = await import("./update");
    assert.equal(compareVersions("1.4.0", "1.3.0"), 1);
    assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
    assert.equal(compareVersions("v1.3.0", "1.3.0"), 0);
    assert.equal(compareVersions("1.3.0", "1.3.1"), -1);
  });

  it("removes only a cached installer that is no newer than the app", async () => {
    const { isStaleInstaller } = await import("./update");
    assert.equal(isStaleInstaller("DataCraft-Studio-Setup-1.4.0.exe", "1.4.0"), true);
    assert.equal(isStaleInstaller("DataCraft-Studio-Setup-1.3.0.exe", "1.4.0"), true);
    assert.equal(isStaleInstaller("DataCraft-Studio-Setup-1.5.0.exe", "1.4.0"), false);
    assert.equal(isStaleInstaller("something-else.exe", "1.4.0"), false);
  });

  it("opens the release page of a sane version only", async () => {
    const { releaseNotesUrl, RELEASES_URL } = await import("./update");
    assert.equal(releaseNotesUrl("1.4.0"), `${RELEASES_URL}/tag/v1.4.0`);
    assert.equal(releaseNotesUrl(undefined), RELEASES_URL);
    assert.equal(releaseNotesUrl("1.4.0/../../evil"), RELEASES_URL);
  });
});
