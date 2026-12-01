import { readFile } from "node:fs/promises";

import {
  publicReleases,
  sha256FromList,
  type RawRelease,
  type ReleaseInfo,
} from "./release-format";

export const REPO = "qlsdlfghks123/DataCraft";
export const REPO_URL = `https://github.com/${REPO}`;
export const RELEASES_URL = `${REPO_URL}/releases`;
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;
export const DOCS_URL = `${REPO_URL}/blob/main/docs/README.md`;

/**
 * Release data is read once, while the site is built (ADR-038): visitors'
 * browsers never call the GitHub API, and the deploy workflow rebuilds the
 * site when a release is published. In CI a failed request fails the build,
 * so a broken download link is never deployed; locally the site falls back
 * to "no release yet".
 */
async function github<T>(path: string): Promise<T | null> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  try {
    const response = await fetch(`https://api.github.com${path}`, {
      headers,
      cache: "force-cache",
    });
    if (!response.ok) throw new Error(`GitHub API ${path}: ${response.status}`);
    return (await response.json()) as T;
  } catch (error) {
    if (process.env.CI) throw error;
    console.warn(`[site] ${String(error)}; building without release data`);
    return null;
  }
}

async function checksumFromList(release: ReleaseInfo): Promise<string | null> {
  if (!release.checksumsUrl || !release.installer) return null;
  try {
    const response = await fetch(release.checksumsUrl, { cache: "force-cache" });
    if (!response.ok) return null;
    return sha256FromList(await response.text(), release.installer.name);
  } catch {
    return null;
  }
}

let cached: Promise<ReleaseInfo[]> | null = null;

/** Published releases, newest first. Empty before the first release. */
export function getReleases(): Promise<ReleaseInfo[]> {
  cached ??= (async () => {
    // SITE_RELEASES_JSON: a saved API response, to preview the pages with a
    // release before the first one exists (never set in the deploy workflow).
    const raw = process.env.SITE_RELEASES_JSON
      ? (JSON.parse(await readFile(process.env.SITE_RELEASES_JSON, "utf8")) as RawRelease[])
      : await github<RawRelease[]>(`/repos/${REPO}/releases?per_page=30`);
    const releases = publicReleases(raw ?? []);
    const latest = releases[0];
    if (latest?.installer && !latest.installer.sha256) {
      latest.installer.sha256 = await checksumFromList(latest);
    }
    return releases;
  })();
  return cached;
}

/** The newest release that carries an installer, if any. */
export async function getLatestRelease(): Promise<ReleaseInfo | null> {
  const releases = await getReleases();
  return releases.find((r) => r.installer) ?? null;
}
