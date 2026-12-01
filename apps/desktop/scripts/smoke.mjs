// Smoke test of the desktop window against a running app (ADR-035).
//
//   node scripts/smoke.mjs              (app answering on http://localhost:3000)
//   xvfb-run -a node scripts/smoke.mjs  (Linux without a display)
//   xvfb-run -a node scripts/smoke.mjs --local
//       without Docker (ADR-036): needs `node scripts/build-runtime.mjs --linux`;
//       the app starts its own API and web server on port 3210, with its data
//       in a fresh temporary folder, and must stop them when the window closes.
//
// Opens the window from this checkout, waits for the app, then checks the
// title bar's window buttons and that closing the window ends the app. Docker
// is not needed: when the app already answers, the window does not touch it,
// and stopping finds no Docker and stops nothing.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Playwright is not a dependency of the window; use the one installed for the
// repository's end-to-end tests (or globally).
const require = createRequire(import.meta.url);
const { _electron: electron } = require("playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const local = process.argv.includes("--local");
const port = local ? 3210 : 3000;
const env = { ...process.env, ELECTRON_ENABLE_LOGGING: "1" };
let dataRoot = "";
if (local) {
  // A fresh data folder, so the first start without Docker begins empty.
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "datacraft-smoke-"));
  env.LOCALAPPDATA = dataRoot;
  // Decided already, so the first-start question (move the Docker data?) is not asked.
  const settingsDir = path.join(dataRoot, "DataCraftStudio", "desktop");
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.writeFileSync(path.join(settingsDir, "settings.json"), JSON.stringify({ backend: "local" }));
  delete env.DATACRAFT_DESKTOP_RUNTIME;
}
const app = await electron.launch({
  // The `electron` package exports the path of its binary.
  executablePath: require("electron"),
  args: [path.join(here, ".."), "--no-sandbox"],
  env,
  timeout: 60_000,
});
const fail = async (message) => {
  console.error(`FAIL ${message}`);
  await app.close().catch(() => {});
  process.exit(1);
};

const page = await app.firstWindow();
await page.waitForURL(new RegExp(`^http://localhost:${port}/`), { timeout: 180_000 });
await page.getByRole("button", { name: "최소화" }).waitFor({ timeout: 60_000 });
console.log("app loaded in the window:", page.url());

const frameless = await app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows()[0];
  return { maximized: window.isMaximized(), title: window.getTitle() };
});
console.log("window:", frameless);

// The bridge exposes only the window functions to the app's page.
const bridgeKeys = await page.evaluate(() => Object.keys(window.datacraftDesktop ?? {}).sort());
console.log("bridge:", bridgeKeys.join(", "));
if (bridgeKeys.includes("startScreen")) await fail("the app page must not get the start screen functions");
if (await page.evaluate(() => typeof window.require !== "undefined" || typeof window.process !== "undefined")) {
  await fail("the page can reach Node");
}

// The app's own buttons reach the window. (Without a window manager, as under
// xvfb, maximizing may do nothing; the calls themselves are what is checked.)
await app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows()[0];
  globalThis.smokeCalls = [];
  for (const name of ["maximize", "unmaximize", "minimize"]) {
    const original = window[name].bind(window);
    window[name] = () => {
      globalThis.smokeCalls.push(name);
      original();
    };
  }
});
await page.getByRole("button", { name: "최대화" }).click();
await page.getByRole("button", { name: "최소화" }).click();
await page.waitForTimeout(500);
const calls = await app.evaluate(() => globalThis.smokeCalls);
console.log("window calls:", calls.join(", "));
if (!calls.includes("maximize") || !calls.includes("minimize")) await fail("window buttons did not reach the window");
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());

// The page is drawn at 90 % by default (T53); the settings screen changes it,
// the window remembers it, and Ctrl+0 goes back to the default.
const zoomOf = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
const startZoom = await zoomOf();
console.log("zoom:", startZoom);
if (Math.abs(startZoom - 0.9) > 0.001) await fail(`default zoom is ${startZoom}, not 0.9`);
const backendInfo = await page.evaluate(() => window.datacraftDesktop?.backend ?? null);
console.log("backend:", backendInfo);
if (local && backendInfo !== "local") await fail(`the page was told backend ${backendInfo}`);
await page.getByRole("link", { name: "설정" }).click();
await page.getByRole("heading", { name: "화면 크기" }).waitFor({ timeout: 30_000 });
if (local) await page.getByText("%LOCALAPPDATA%\\DataCraftStudio\\storage").first().waitFor({ timeout: 10_000 });
await page.getByRole("heading", { name: "화면 크기" }).scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(here, "..", "dist", "smoke-settings.png") });
await page.getByRole("button", { name: "80%" }).click();
await page.waitForTimeout(300);
if (Math.abs((await zoomOf()) - 0.8) > 0.001) await fail("choosing 80% did not zoom the window");
if (local) {
  const saved = JSON.parse(fs.readFileSync(path.join(dataRoot, "DataCraftStudio", "desktop", "settings.json"), "utf8"));
  if (saved.zoom !== 0.8) await fail(`settings.json zoom is ${saved.zoom}`);
}
// A key press as the window receives it (Playwright's keyboard goes straight to the page).
await app.evaluate(({ BrowserWindow }) => {
  const contents = BrowserWindow.getAllWindows()[0].webContents;
  contents.sendInputEvent({ type: "keyDown", keyCode: "0", modifiers: ["control"] });
  contents.sendInputEvent({ type: "keyUp", keyCode: "0", modifiers: ["control"] });
});
await page.waitForTimeout(300);
if (Math.abs((await zoomOf()) - 0.9) > 0.001) await fail("Ctrl+0 did not go back to 90%");
if ((await page.getByRole("button", { name: "90% (기본)" }).getAttribute("aria-pressed")) !== "true") {
  await fail("the settings screen did not follow Ctrl+0");
}
console.log("zoom: ok");

// Other sites never open inside the window.
await page.evaluate(() => {
  window.location.href = "https://example.com/";
});
await page.waitForTimeout(1000);
if (!page.url().startsWith(`http://localhost:${port}/`)) await fail(`navigated away to ${page.url()}`);
const opened = await page.evaluate(() => window.open("https://example.com/") === null);
if (!opened) await fail("window.open was allowed");
console.log("navigation guard: ok");

await page.screenshot({ path: path.join(here, "..", "dist", "smoke.png") });

// Closing with the app's own button ends the app.
const exited = new Promise((resolve) => app.process().once("exit", (code) => resolve(code)));
// (Clicked from the page: Playwright still waits on the blocked navigation above.)
await page.evaluate(() => document.querySelector('[data-window-controls] [aria-label="닫기"]').click());
const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve("timeout"), 60_000))]);
if (code === "timeout") await fail("the app did not exit after closing");
console.log("closed, exit code:", code);
if (local) {
  // The app's own servers ended with the window, and the data is in its folder.
  const left = execFileSync("ps", ["-eo", "args"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.includes(dataRoot) || /app\.local_server|launch\.js/.test(line));
  if (left.some((line) => /app\.local_server|launch\.js/.test(line))) await fail(`processes left: ${left.join(" | ")}`);
  const storage = path.join(dataRoot, "DataCraftStudio", "storage");
  if (!fs.existsSync(path.join(storage, "metadata.sqlite"))) await fail(`no catalog in ${storage}`);
  console.log("servers stopped; data in", storage);
}
console.log("PASS");
