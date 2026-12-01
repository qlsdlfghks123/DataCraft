import assert from "node:assert/strict";
import { test } from "node:test";

import {
  formatBytes,
  publicReleases,
  sha256FromDigest,
  sha256FromList,
  versionFromTag,
  type RawRelease,
} from "./release-format.ts";

const HASH = "a".repeat(64);

function release(over: Partial<RawRelease>): RawRelease {
  return {
    tag_name: "v1.3.0",
    name: "DataCraft Studio 1.3.0",
    body: "",
    html_url: "https://github.com/qlsdlfghks123/DataCraft/releases/tag/v1.3.0",
    draft: false,
    prerelease: false,
    published_at: "2026-12-01T03:00:00Z",
    assets: [],
    ...over,
  };
}

test("versionFromTag drops a leading v only before a digit", () => {
  assert.equal(versionFromTag("v1.3.0"), "1.3.0");
  assert.equal(versionFromTag("1.3.0"), "1.3.0");
  assert.equal(versionFromTag("vnext"), "vnext");
});

test("sha256FromDigest reads GitHub asset digests", () => {
  assert.equal(sha256FromDigest(`sha256:${HASH.toUpperCase()}`), HASH);
  assert.equal(sha256FromDigest("md5:abc"), null);
  assert.equal(sha256FromDigest(null), null);
});

test("sha256FromList finds the line for one file", () => {
  const list = `${"b".repeat(64)}  other.exe\r\n${HASH} *DataCraft-Studio-Setup-1.3.0.exe\n`;
  assert.equal(sha256FromList(list, "DataCraft-Studio-Setup-1.3.0.exe"), HASH);
  assert.equal(sha256FromList(list, "missing.exe"), null);
});

test("publicReleases skips drafts and prereleases and sorts newest first", () => {
  const list = publicReleases([
    release({ tag_name: "v1.2.1", published_at: "2026-11-30T00:00:00Z" }),
    release({ tag_name: "v1.4.0-beta", prerelease: true }),
    release({ tag_name: "v1.5.0", draft: true }),
    release({
      tag_name: "v1.3.0",
      assets: [
        {
          name: "DataCraft-Studio-Setup-1.3.0.exe",
          size: 203_000_000,
          browser_download_url: "https://example.test/setup.exe",
          digest: `sha256:${HASH}`,
        },
        { name: "SHA256SUMS.txt", size: 100, browser_download_url: "https://example.test/sums" },
      ],
    }),
  ]);
  assert.deepEqual(
    list.map((r) => r.version),
    ["1.3.0", "1.2.1"],
  );
  assert.equal(list[0].installer?.sha256, HASH);
  assert.equal(list[0].checksumsUrl, "https://example.test/sums");
  assert.equal(list[1].installer, null);
});

test("formatBytes uses 1024-based units like the app", () => {
  assert.equal(formatBytes(203_000_000), "194 MB");
  assert.equal(formatBytes(2048), "2 KB");
  assert.equal(formatBytes(5), "5 B");
});
