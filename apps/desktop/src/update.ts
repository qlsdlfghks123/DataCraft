/**
 * Telling the person about a new version (T55, ADR-039). The desktop app asks
 * GitHub Releases for the latest version only when the person asks it to: once
 * with "지금 확인", or at each start and every few hours when they turned the
 * automatic check on (off by default, AGENTS.md section 2). A new version is
 * downloaded only when they choose to, and installed only when they restart
 * the app for it.
 *
 * The updater itself (electron-updater: latest.yml, SHA-512 check, cache) is
 * injected, so the states below are tested without the network.
 */

export const REPO_OWNER = "qlsdlfghks123";
export const REPO_NAME = "DataCraft";
export const RELEASES_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`;
/** How often the automatic check runs while the app stays open. */
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** The first automatic check waits for the app to settle after starting. */
export const AUTO_CHECK_DELAY_MS = 20 * 1000;
/** The automatic check is off unless the person turns it on (ADR-039). */
export const AUTO_CHECK_DEFAULT = false;

export type UpdatePhase =
  | "idle"
  | "checking"
  | "latest"
  | "available"
  | "downloading"
  | "ready"
  | "error";

/** Why a check or download failed, as the settings screen explains it. */
export type UpdateError = "offline" | "noRelease" | "failed";

export interface UpdateState {
  /** False when this build cannot update itself (run from a checkout, not Windows). */
  supported: boolean;
  current: string;
  /** Whether the app checks at each start and every few hours. */
  auto: boolean;
  phase: UpdatePhase;
  /** The newer version, once a check found one. */
  latest?: string;
  /** Download progress, 0-100. */
  percent?: number;
  /** When the last check finished (ISO time). */
  checkedAt?: string;
  error?: UpdateError;
}

/** The parts of electron-updater's AppUpdater used here. */
export interface Updater {
  checkForUpdates(): Promise<{ isUpdateAvailable?: boolean; updateInfo: { version: string } } | null>;
  downloadUpdate(): Promise<string[]>;
  on(event: "download-progress", listener: (info: { percent: number }) => void): unknown;
}

export interface UpdateDeps {
  updater: Updater | null;
  current: string;
  auto: boolean;
  saveAuto: (on: boolean) => void;
  emit: (state: UpdateState) => void;
  now: () => Date;
  log: (text: string) => void;
}

/** Sorts an updater error into what the person can do about it. */
export function classifyError(error: unknown): UpdateError {
  const code = (error as { code?: unknown })?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (
    code === "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" ||
    code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS" ||
    code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND"
  ) {
    return "noRelease";
  }
  if (
    /net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|CONNECTION_|ADDRESS_UNREACHABLE|TIMED_OUT|PROXY_)/.test(
      message,
    ) ||
    /\b(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH)\b/.test(message)
  ) {
    return "offline";
  }
  return "failed";
}

/** The one-line reason written to launcher.log; never a URL or a path. */
function logReason(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string") return code;
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0].slice(0, 160);
}

export class UpdateController {
  private state: UpdateState;
  private downloaded: string | null = null;
  private busy = false;

  constructor(private readonly deps: UpdateDeps) {
    this.state = {
      supported: deps.updater !== null,
      current: deps.current,
      auto: deps.auto,
      phase: "idle",
    };
    deps.updater?.on("download-progress", (info) => {
      if (this.state.phase !== "downloading") return;
      const percent = Math.max(0, Math.min(100, Math.floor(info.percent)));
      if (percent !== this.state.percent) this.set({ percent });
    });
  }

  get snapshot(): UpdateState {
    return { ...this.state };
  }

  /** The installer to run on restart, once a download finished. */
  get installer(): string | null {
    return this.state.phase === "ready" ? this.downloaded : null;
  }

  setAuto(on: boolean): void {
    if (on === this.state.auto) return;
    this.deps.saveAuto(on);
    this.deps.log(`update check: automatic ${on ? "on" : "off"}`);
    this.set({ auto: on });
  }

  /** The automatic check: only when turned on, and never over a found version. */
  async autoCheck(): Promise<void> {
    if (!this.state.auto) return;
    await this.check();
  }

  async check(): Promise<void> {
    const updater = this.deps.updater;
    if (!updater || this.busy) return;
    // A found or downloaded version stays until the person acts on it.
    if (this.state.phase === "downloading" || this.state.phase === "ready") return;
    this.busy = true;
    this.set({ phase: "checking", error: undefined });
    try {
      const result = await updater.checkForUpdates();
      const latest = result?.updateInfo.version;
      const checkedAt = this.deps.now().toISOString();
      if (result && result.isUpdateAvailable !== false && latest && latest !== this.state.current) {
        this.deps.log(`update check: ${latest} is available (running ${this.state.current})`);
        this.set({ phase: "available", latest, checkedAt });
      } else {
        this.deps.log(`update check: ${this.state.current} is the latest`);
        this.set({ phase: "latest", latest: undefined, checkedAt });
      }
    } catch (error) {
      this.deps.log(`update check failed: ${logReason(error)}`);
      this.set({ phase: "error", error: classifyError(error), checkedAt: this.deps.now().toISOString() });
    } finally {
      this.busy = false;
    }
  }

  async download(): Promise<void> {
    const updater = this.deps.updater;
    if (!updater || this.busy || this.state.phase !== "available") return;
    this.busy = true;
    const latest = this.state.latest;
    this.set({ phase: "downloading", percent: 0, error: undefined });
    try {
      const files = await updater.downloadUpdate();
      const installer = files.find((file) => file.toLowerCase().endsWith(".exe")) ?? files[0];
      if (!installer) throw new Error("the download gave no installer");
      this.downloaded = installer;
      this.deps.log(`update ${latest} downloaded`);
      this.set({ phase: "ready", percent: 100 });
    } catch (error) {
      this.deps.log(`update download failed: ${logReason(error)}`);
      // The version is still there to download again.
      this.set({ phase: "available", percent: undefined, error: classifyError(error) });
    } finally {
      this.busy = false;
    }
  }

  private set(change: Partial<UpdateState>): void {
    this.state = { ...this.state, ...change };
    this.deps.emit(this.snapshot);
  }
}

/** The installer's switches for an update (the names electron-updater's NsisUpdater uses). */
export function installerArgs(): string[] {
  return ["--updated", "/S", "--force-run"];
}

/** "1.4.0" < "1.10.0": numeric parts compared in turn; a pre-release tag is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (value: string) => value.replace(/^v/, "").split("-")[0].split(".").map((part) => Number(part) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/**
 * A downloaded installer left in the cache once it is no newer than the app
 * that runs (it was installed, or the person installed by hand): removed at
 * start so about 200 MB do not linger.
 */
export function isStaleInstaller(fileName: string, current: string): boolean {
  const match = /Setup-(\d+\.\d+\.\d+[^\\/]*?)\.exe$/i.exec(fileName);
  return match ? compareVersions(match[1], current) <= 0 : false;
}

/** The release page of a version the feed named; anything unexpected opens the list. */
export function releaseNotesUrl(version: string | undefined): string {
  return version && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ? `${RELEASES_URL}/tag/v${version}` : RELEASES_URL;
}
