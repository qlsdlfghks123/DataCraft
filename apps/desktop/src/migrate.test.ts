import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { archiveFromOutput, migrateFromDocker, type MigrateDeps, type MigrateOptions } from "./migrate";

const options: MigrateOptions = {
  projectDir: "P",
  project: "datacraft-studio",
  storageDir: "D/storage",
  backupDir: "D/backups",
  powershell: "powershell.exe",
  tar: "tar.exe",
};

const ARCHIVE = "D/backups/datacraft-datacraft-studio-20261130-101500.tar.gz";

interface World {
  volume?: boolean;
  backupCode?: number;
  recordedHash?: string;
  unpackCode?: number;
  /** Files the archive holds once unpacked. */
  unpacked?: string[];
  /** Files already in the folders. */
  files?: string[];
}

function fakeSystem(world: World = {}) {
  const files = new Set(world.files ?? []);
  const calls: string[] = [];
  const renames: string[] = [];
  const removed: string[] = [];
  const deps: MigrateDeps = {
    run: async (file, args) => {
      calls.push([file, ...args].join(" "));
      if (file === "docker") return { code: world.volume === false ? 1 : 0, out: "" };
      if (file === options.powershell) {
        const code = world.backupCode ?? 0;
        if (code === 0) {
          files.add(ARCHIVE);
          files.add(`${ARCHIVE}.sha256`);
        }
        return { code, out: code === 0 ? `Stopping the API...\nBackup written: ...\n${ARCHIVE}\n` : "boom" };
      }
      if (file === options.tar) {
        const code = world.unpackCode ?? 0;
        if (code === 0) for (const name of world.unpacked ?? ["metadata.sqlite", "analytics.duckdb"]) files.add(`D/storage.partial/${name}`);
        return { code, out: "" };
      }
      return { code: -1, out: "" };
    },
    exists: (path) => files.has(path) || [...files].some((file) => file.startsWith(`${path}/`)),
    readText: () => `${world.recordedHash ?? "abc123"}  datacraft.tar.gz\n`,
    sha256: async () => "ABC123",
    mkdir: (path) => {
      files.add(`${path}/`);
    },
    remove: (path) => {
      removed.push(path);
      for (const file of [...files]) if (file === path || file.startsWith(`${path}/`)) files.delete(file);
    },
    rename: (from, to) => {
      renames.push(`${from} -> ${to}`);
      for (const file of [...files]) {
        if (file === from || file.startsWith(`${from}/`)) {
          files.delete(file);
          files.add(to + file.slice(from.length));
        }
      }
    },
    list: (path) => [...files].filter((file) => file.startsWith(`${path}/`) && !file.endsWith("/")),
    stamp: () => "20261130T101500",
    log: () => undefined,
  };
  return { deps, files, calls, renames, removed };
}

describe("migrateFromDocker", () => {
  it("backs up the volume, checks it, unpacks it next to the folder and moves it in", async () => {
    const system = fakeSystem();
    const result = await migrateFromDocker(system.deps, options);
    assert.deepEqual(result, { ok: true, archive: ARCHIVE });
    assert.ok(system.calls[1].includes("-File P/scripts/backup.ps1 -Project datacraft-studio -OutDir D/backups"));
    assert.equal(system.calls[2], `tar.exe -x -z -f ${ARCHIVE} -C D/storage.partial`);
    assert.deepEqual(system.renames, ["D/storage.partial -> D/storage"]);
    assert.ok(system.files.has("D/storage/metadata.sqlite"));
    assert.ok(system.files.has(ARCHIVE), "the archive is kept as a backup");
  });

  it("never runs over data already in the storage folder", async () => {
    const system = fakeSystem({ files: ["D/storage/metadata.sqlite"] });
    assert.deepEqual(await migrateFromDocker(system.deps, options), { ok: false, error: { kind: "hasData" } });
    assert.equal(system.calls.length, 0);
  });

  it("keeps an earlier empty storage folder under another name", async () => {
    const system = fakeSystem({ files: ["D/storage/.datacraft.lock"] });
    assert.equal((await migrateFromDocker(system.deps, options)).ok, true);
    assert.deepEqual(system.renames, [
      "D/storage -> D/storage.before-move-20261130T101500",
      "D/storage.partial -> D/storage",
    ]);
    assert.ok(system.files.has("D/storage.before-move-20261130T101500/.datacraft.lock"));
  });

  it("reports a missing volume without backing anything up", async () => {
    const system = fakeSystem({ volume: false });
    assert.deepEqual(await migrateFromDocker(system.deps, options), { ok: false, error: { kind: "noVolume" } });
    assert.equal(system.calls.length, 1);
  });

  it("stops when the backup fails", async () => {
    const system = fakeSystem({ backupCode: 1 });
    assert.deepEqual(await migrateFromDocker(system.deps, options), { ok: false, error: { kind: "backupFailed" } });
    assert.equal(system.renames.length, 0);
  });

  it("refuses an archive whose checksum does not match", async () => {
    const system = fakeSystem({ recordedHash: "def456" });
    assert.deepEqual(await migrateFromDocker(system.deps, options), { ok: false, error: { kind: "checksum" } });
    assert.ok(!system.calls.some((call) => call.startsWith("tar.exe")));
  });

  it("removes a failed or incomplete unpack and leaves the folder alone", async () => {
    const cases: [World, "unpackFailed" | "incomplete"][] = [
      [{ unpackCode: 1 }, "unpackFailed"],
      [{ unpacked: ["metadata.sqlite"] }, "incomplete"],
    ];
    for (const [world, kind] of cases) {
      const system = fakeSystem(world);
      assert.deepEqual(await migrateFromDocker(system.deps, options), { ok: false, error: { kind } });
      assert.ok(system.removed.includes("D/storage.partial"));
      assert.equal(system.renames.length, 0);
    }
  });
});

describe("archiveFromOutput", () => {
  it("takes the last line when it names an archive", () => {
    assert.equal(archiveFromOutput(`a\r\nb\r\n${ARCHIVE}\r\n\r\n`), ARCHIVE);
    assert.equal(archiveFromOutput("Backup failed"), undefined);
    assert.equal(archiveFromOutput(""), undefined);
  });
});
