// Smoke test of the desktop window against a running app (ADR-035).
//
//   node scripts/smoke.mjs              (app answering on http://localhost:3000)
//   xvfb-run -a node scripts/smoke.mjs  (Linux without a display)
//
// Opens the window from this checkout, waits for the app, then checks the
// title bar's window buttons and that closing the window ends the app. Docker
// is not needed: when the app already answers, the window does not touch it,
// and stopping finds no Docker and stops nothing.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Playwright is not a dependency of the window; use the one installed for the
// repository's end-to-end tests (or globally).
const require = createRequire(import.meta.url);
const { _electron: electron } = require("playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const app = await electron.launch({
  // The `electron` package exports the path of its binary.
  executablePath: require("electron"),
  args: [path.join(here, ".."), "--no-sandbox"],
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1" },
  timeout: 60_000,
});
const fail = async (message) => {
  console.error(`FAIL ${message}`);
  await app.close().catch(() => {});
  process.exit(1);
};

const page = await app.firstWindow();
await page.waitForURL(/^http:\/\/localhost:3000\//, { timeout: 120_000 });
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

// Other sites never open inside the window.
await page.evaluate(() => {
  window.location.href = "https://example.com/";
});
await page.waitForTimeout(1000);
if (!page.url().startsWith("http://localhost:3000/")) await fail(`navigated away to ${page.url()}`);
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
console.log("PASS");
