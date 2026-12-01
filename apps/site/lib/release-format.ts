/**
 * Pure helpers that turn GitHub release JSON into what the pages show.
 * Kept free of imports so `node --test` can load them directly.
 */

export type RawAsset = {
  name: string;
  size: number;
  browser_download_url: string;
  digest?: string | null;
};

export type RawRelease = {
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  assets: RawAsset[];
};

export type ReleaseInfo = {
  version: string;
  tag: string;
  title: string;
  publishedAt: string | null;
  pageUrl: string;
  body: string;
  installer: {
    name: string;
    size: number;
    url: string;
    sha256: string | null;
  } | null;
  checksumsUrl: string | null;
};

const INSTALLER = /^DataCraft-Studio-Setup-.+\.exe$/;
const CHECKSUMS = "SHA256SUMS.txt";

/** "v1.3.0" -> "1.3.0"; other tags are kept as they are. */
export function versionFromTag(tag: string): string {
  return /^v\d/.test(tag) ? tag.slice(1) : tag;
}

/** GitHub reports an asset digest as "sha256:<hex>". */
export function sha256FromDigest(digest: string | null | undefined): string | null {
  if (!digest) return null;
  const match = /^sha256:([0-9a-f]{64})$/i.exec(digest);
  return match ? match[1].toLowerCase() : null;
}

/** Finds a file's hash in a `sha256sum` style list ("<hex>  <name>"). */
export function sha256FromList(list: string, fileName: string): string | null {
  for (const line of list.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (match && match[2].trim() === fileName) return match[1].toLowerCase();
  }
  return null;
}

/** Published, non-prerelease releases, newest first. */
export function publicReleases(raw: RawRelease[]): ReleaseInfo[] {
  return raw
    .filter((r) => !r.draft && !r.prerelease)
    .map(toReleaseInfo)
    .sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
}

export function toReleaseInfo(raw: RawRelease): ReleaseInfo {
  const exe = raw.assets.find((a) => INSTALLER.test(a.name)) ?? null;
  const sums = raw.assets.find((a) => a.name === CHECKSUMS) ?? null;
  return {
    version: versionFromTag(raw.tag_name),
    tag: raw.tag_name,
    title: raw.name?.trim() || raw.tag_name,
    publishedAt: raw.published_at,
    pageUrl: raw.html_url,
    body: raw.body ?? "",
    installer: exe
      ? {
          name: exe.name,
          size: exe.size,
          url: exe.browser_download_url,
          sha256: sha256FromDigest(exe.digest),
        }
      : null,
    checksumsUrl: sums?.browser_download_url ?? null,
  };
}

/** Sizes the way the app shows them: 1024-based, one unit (ADR in T46). */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** "2026-12-01T03:00:00Z" -> "2026. 12. 1." in Korea time. */
export function formatDate(iso: string | null): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    timeZone: "Asia/Seoul",
  }).format(new Date(iso));
}
