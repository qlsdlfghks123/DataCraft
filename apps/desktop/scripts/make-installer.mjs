// Packs the unpacked Windows app (electron-builder's `dir` target) into the
// per-user installer installer/installer.nsi describes (ADR-035), together with
// the runtime to run without Docker (ADR-036).
//
//   npm run dist      (builds, packs with electron-builder, then runs this)
//
// NSIS's own compiler builds it on Windows and on Linux alike (`makensis`,
// for example `apt-get install nsis`), so no Wine is needed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const source = path.join(root, "release", "win-unpacked");
if (!fs.existsSync(path.join(source, "DataCraft Studio.exe"))) {
  throw new Error(`No unpacked app in ${source}. Run 'electron-builder --win dir' first.`);
}
// The runtime to run without Docker (ADR-036, scripts/build-runtime.mjs). It is
// copied here rather than through electron-builder's extraResources, which
// leaves out the web server's node_modules.
const runtime = path.join(root, "build", "runtime");
if (!fs.existsSync(path.join(runtime, "runtime.json"))) {
  throw new Error(`No runtime in ${runtime}. Run 'node scripts/build-runtime.mjs' first.`);
}
const resources = path.join(source, "resources");
for (const name of ["backend", "web", "runtime.json"]) {
  fs.rmSync(path.join(resources, name), { recursive: true, force: true });
  fs.cpSync(path.join(runtime, name), path.join(resources, name), { recursive: true, verbatimSymlinks: true });
}
for (const required of ["backend/python/python.exe", "backend/api/app/local_server.py", "web/server.js", "web/launch.js", "web/node_modules/next/package.json"]) {
  if (!fs.existsSync(path.join(resources, required))) throw new Error(`the packed app lacks resources/${required}`);
}
const outFile = path.join(root, "release", `DataCraft-Studio-Setup-${version}.exe`);
execFileSync(
  "makensis",
  [
    "-V2",
    "-INPUTCHARSET",
    "UTF8",
    `-DVERSION=${version}`,
    `-DSOURCE_DIR=${source}`,
    `-DOUT_FILE=${outFile}`,
    `-DICON=${path.resolve(root, "..", "web", "app", "favicon.ico")}`,
    path.join(root, "installer", "installer.nsi"),
  ],
  { stdio: "inherit" },
);
console.log(`installer: ${outFile} (${Math.round(fs.statSync(outFile).size / 1024 / 1024)} MB)`);

// The files a GitHub release carries beside the installer (ADR-038, ADR-039):
// latest.yml is what the app's update check reads (electron-updater: version,
// SHA-512 in base64, size), SHA256SUMS.txt what the download page shows.
const bytes = fs.readFileSync(outFile);
const name = path.basename(outFile);
const sha512 = createHash("sha512").update(bytes).digest("base64");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const latest = [
  `version: ${version}`,
  "files:",
  `  - url: ${name}`,
  `    sha512: ${sha512}`,
  `    size: ${bytes.length}`,
  `path: ${name}`,
  `sha512: ${sha512}`,
  `releaseDate: '${new Date().toISOString()}'`,
  "",
].join("\n");
fs.writeFileSync(path.join(root, "release", "latest.yml"), latest, "utf8");
fs.writeFileSync(path.join(root, "release", "SHA256SUMS.txt"), `${sha256}  ${name}\n`, "utf8");
console.log(`release files: latest.yml, SHA256SUMS.txt (sha256 ${sha256})`);
