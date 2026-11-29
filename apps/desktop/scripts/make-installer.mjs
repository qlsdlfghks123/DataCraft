// Packs the unpacked Windows app (electron-builder's `dir` target) into the
// per-user installer installer/installer.nsi describes (ADR-035).
//
//   npm run dist      (builds, packs with electron-builder, then runs this)
//
// NSIS's own compiler builds it on Windows and on Linux alike (`makensis`,
// for example `apt-get install nsis`), so no Wine is needed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const source = path.join(root, "release", "win-unpacked");
if (!fs.existsSync(path.join(source, "DataCraft Studio.exe"))) {
  throw new Error(`No unpacked app in ${source}. Run 'electron-builder --win dir' first.`);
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
