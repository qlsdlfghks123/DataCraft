/**
 * Moving the data from the Docker volume to the storage folder (ADR-036).
 *
 * The copy is made by the project's own scripts/backup.ps1 (the API container
 * is stopped while the files are read, so both databases are consistent),
 * checked against its SHA-256 file, unpacked next to the storage folder and
 * only then moved into place. The Docker volume is never changed beyond the
 * backup's own last-backup.json record, so the Docker way keeps working as a
 * way back. Docker itself is started and stopped by the caller (stack.ts).
 */

export interface MigrateDeps {
  run(file: string, args: string[], timeoutMs: number): Promise<{ code: number; out: string }>;
  exists(path: string): boolean;
  readText(path: string): string;
  sha256(path: string): Promise<string>;
  mkdir(path: string): void;
  /** Removes a folder or file that this module made (the unpacked copy). */
  remove(path: string): void;
  rename(from: string, to: string): void;
  /** Entries of a folder, empty when it does not exist. */
  list(path: string): string[];
  stamp(): string;
  log(text: string): void;
}

export interface MigrateOptions {
  projectDir: string;
  project: string;
  storageDir: string;
  /** Where the archive is written (kept after a successful move, as a backup). */
  backupDir: string;
  powershell: string;
  tar: string;
}

export type MigrateError =
  | { kind: "hasData" }
  | { kind: "noVolume" }
  | { kind: "backupFailed" }
  | { kind: "checksum" }
  | { kind: "unpackFailed" }
  | { kind: "incomplete" };

export type MigrateResult = { ok: true; archive: string } | { ok: false; error: MigrateError };

/** Files that make a storage folder hold data (the catalog and the analytics database). */
export const REQUIRED_FILES = ["metadata.sqlite", "analytics.duckdb"];

export function hasData(deps: Pick<MigrateDeps, "exists">, storageDir: string): boolean {
  return deps.exists(`${storageDir}/metadata.sqlite`);
}

export async function volumeExists(deps: MigrateDeps, project: string): Promise<boolean> {
  return (await deps.run("docker", ["volume", "inspect", `${project}_datacraft_storage`], 30_000)).code === 0;
}

/** The archive path backup.ps1 prints as its last line. */
export function archiveFromOutput(out: string): string | undefined {
  const last = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .pop();
  return last && /\.tar\.gz$/i.test(last) ? last : undefined;
}

/** Docker must be running. Leaves the storage folder alone unless the copy is complete. */
export async function migrateFromDocker(deps: MigrateDeps, options: MigrateOptions): Promise<MigrateResult> {
  // Never over data already in the folder.
  if (hasData(deps, options.storageDir)) return { ok: false, error: { kind: "hasData" } };
  if (!(await volumeExists(deps, options.project))) return { ok: false, error: { kind: "noVolume" } };

  deps.log("moving the data: backing up the Docker volume");
  const backup = await deps.run(
    options.powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      `${options.projectDir}/scripts/backup.ps1`,
      "-Project",
      options.project,
      "-OutDir",
      options.backupDir,
    ],
    30 * 60_000,
  );
  const archive = archiveFromOutput(backup.out);
  if (backup.code !== 0 || !archive || !deps.exists(archive)) {
    deps.log(`moving the data: the backup failed (exit ${backup.code})`);
    return { ok: false, error: { kind: "backupFailed" } };
  }

  const recorded = deps.exists(`${archive}.sha256`) ? deps.readText(`${archive}.sha256`).trim().split(/\s+/)[0] : "";
  const actual = await deps.sha256(archive);
  if (!recorded || recorded.toLowerCase() !== actual.toLowerCase()) {
    deps.log("moving the data: the archive's checksum does not match");
    return { ok: false, error: { kind: "checksum" } };
  }

  const partial = `${options.storageDir}.partial`;
  if (deps.exists(partial)) deps.remove(partial);
  deps.mkdir(partial);
  const unpack = await deps.run(options.tar, ["-x", "-z", "-f", archive, "-C", partial], 30 * 60_000);
  if (unpack.code !== 0) {
    deps.remove(partial);
    deps.log(`moving the data: unpacking failed (exit ${unpack.code})`);
    return { ok: false, error: { kind: "unpackFailed" } };
  }
  if (!REQUIRED_FILES.every((name) => deps.exists(`${partial}/${name}`))) {
    deps.remove(partial);
    deps.log("moving the data: the archive lacks the catalog or the analytics database");
    return { ok: false, error: { kind: "incomplete" } };
  }

  // An existing storage folder without data (an earlier empty start) is kept
  // under another name, never deleted.
  if (deps.exists(options.storageDir)) {
    const aside = `${options.storageDir}.before-move-${deps.stamp()}`;
    deps.rename(options.storageDir, aside);
    deps.log(`moving the data: the earlier storage folder was kept as ${aside}`);
  }
  deps.rename(partial, options.storageDir);
  deps.log(`moving the data: done (${deps.list(options.storageDir).length} entries; archive kept at ${archive})`);
  return { ok: true, archive };
}
