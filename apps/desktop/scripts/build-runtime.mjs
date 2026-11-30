// Builds the runtime the installer carries to run the app without Docker
// (ADR-036) into build/runtime:
//
//   backend/python   a standalone CPython (python-build-standalone, the same
//                    builds uv installs) with the API's locked packages from
//                    apps/api/uv.lock in its site-packages
//   backend/api      the API code (app/, alembic/, alembic.ini), precompiled
//   web              the web's Next.js standalone server, built for the
//                    desktop ports, and launch.js, which starts it
//
//   node scripts/build-runtime.mjs            for Windows x64 (the installer)
//   node scripts/build-runtime.mjs --linux    for this Linux machine (smoke test)
//
// Everything is cross-installed: uv downloads the Windows interpreter and the
// Windows wheels, and the web build is plain JavaScript. Needs uv and the web's
// node_modules (npm ci in apps/web).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Python of the API image's line (python:3.14-slim); bump with it. */
const PYTHON_VERSION = "3.14.6";
/** Must match src/local.ts LOCAL_PORTS. */
const API_PORT = 8210;
const DIST_DIR = ".next-desktop";

const linux = process.argv.includes("--linux");
const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const repo = path.resolve(desktop, "..", "..");
const apiSource = path.join(repo, "apps", "api");
const webSource = path.join(repo, "apps", "web");
const out = path.join(desktop, "build", "runtime");

const target = linux
  ? {
      python: `cpython-${PYTHON_VERSION}-linux-x86_64-gnu`,
      platform: "x86_64-manylinux_2_28",
      sitePackages: (dir) => path.join(dir, "lib", "python3.14", "site-packages"),
    }
  : {
      python: `cpython-${PYTHON_VERSION}-windows-x86_64-none`,
      platform: "x86_64-pc-windows-msvc",
      sitePackages: (dir) => path.join(dir, "Lib", "site-packages"),
    };

function run(file, args, options = {}) {
  console.log(`> ${file} ${args.join(" ")}`);
  execFileSync(file, args, { stdio: "inherit", ...options });
}

function copyTree(from, to, skip = () => false) {
  fs.cpSync(from, to, {
    recursive: true,
    filter: (source) => !skip(source),
    verbatimSymlinks: true,
  });
}

function sizeOf(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) total += fs.statSync(path.join(entry.parentPath, entry.name)).size;
  }
  return total;
}

const mb = (bytes) => `${Math.round(bytes / 1024 / 1024)} MB`;

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), "datacraft-runtime-"));

try {
  // --- Python ----------------------------------------------------------------
  const pythonDir = path.join(out, "backend", "python");
  const installs = path.join(work, "python");
  run("uv", ["python", "install", target.python, "--install-dir", installs, "--no-bin", "--force"]);
  const installed = fs.readdirSync(installs).find((name) => name.startsWith(`cpython-${PYTHON_VERSION}`));
  if (!installed) throw new Error(`uv did not install ${target.python}`);
  copyTree(path.join(installs, installed), pythonDir);
  // pip is not needed: nothing is installed at run time.
  const site = target.sitePackages(pythonDir);
  for (const name of fs.readdirSync(site)) {
    if (name === "pip" || name.startsWith("pip-")) fs.rmSync(path.join(site, name), { recursive: true, force: true });
  }

  // --- the API's locked packages ----------------------------------------------
  const requirements = path.join(work, "requirements.txt");
  run("uv", [
    "export",
    "--project",
    apiSource,
    "--frozen",
    "--no-dev",
    "--no-emit-project",
    "--format",
    "requirements-txt",
    "--output-file",
    requirements,
    "--quiet",
  ]);
  run("uv", [
    "pip",
    "install",
    "--python-platform",
    target.platform,
    "--python-version",
    "3.14",
    "--target",
    site,
    "--require-hashes",
    "--no-deps",
    "--no-cache",
    "--requirement",
    requirements,
  ]);

  // --- the API code --------------------------------------------------------------
  const apiDir = path.join(out, "backend", "api");
  const skipCache = (source) => source.includes(`${path.sep}__pycache__`) || source.endsWith(".pyc");
  copyTree(path.join(apiSource, "app"), path.join(apiDir, "app"), skipCache);
  copyTree(path.join(apiSource, "alembic"), path.join(apiDir, "alembic"), skipCache);
  fs.copyFileSync(path.join(apiSource, "alembic.ini"), path.join(apiDir, "alembic.ini"));

  // Bytecode once at build time: the runtime runs with -B and never writes
  // next to its own files. Hash-checked files stay valid whatever the file
  // times become on install.
  run("uv", [
    "run",
    "--no-project",
    "--python",
    PYTHON_VERSION,
    "python",
    "-m",
    "compileall",
    "-q",
    "-j",
    "0",
    "--invalidation-mode",
    "unchecked-hash",
    apiDir,
    site,
  ]);

  // --- the web -------------------------------------------------------------------
  const tsconfig = path.join(webSource, "tsconfig.json");
  const tsconfigText = fs.readFileSync(tsconfig, "utf8");
  try {
    fs.rmSync(path.join(webSource, DIST_DIR), { recursive: true, force: true });
    run("npx", ["next", "build"], {
      cwd: webSource,
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: "1",
        NEXT_OUTPUT: "standalone",
        NEXT_DIST_DIR: DIST_DIR,
        // Rewrites are fixed at build time: the desktop API's loopback port.
        API_INTERNAL_URL: `http://127.0.0.1:${API_PORT}`,
      },
    });
  } finally {
    // next build adds its folder to tsconfig's "include"; keep the file as it was.
    fs.writeFileSync(tsconfig, tsconfigText);
  }
  const webDir = path.join(out, "web");
  const built = path.join(webSource, DIST_DIR);
  copyTree(path.join(built, "standalone"), webDir);
  copyTree(path.join(built, "static"), path.join(webDir, DIST_DIR, "static"));
  copyTree(path.join(webSource, "public"), path.join(webDir, "public"));
  // The image optimizer's native module (sharp) is built for this machine,
  // and the app does not use next/image; no other native module may remain.
  for (const name of ["sharp", "@img"]) {
    fs.rmSync(path.join(webDir, "node_modules", name), { recursive: true, force: true });
  }
  const native = fs
    .readdirSync(webDir, { recursive: true })
    .filter((name) => String(name).endsWith(".node"));
  if (native.length > 0) throw new Error(`native modules left in the web runtime: ${native.join(", ")}`);
  fs.copyFileSync(path.join(desktop, "static", "web-launch.js"), path.join(webDir, "launch.js"));

  fs.writeFileSync(
    path.join(out, "runtime.json"),
    `${JSON.stringify({ python: PYTHON_VERSION, platform: target.platform, apiPort: API_PORT, builtAt: new Date().toISOString() }, null, 2)}\n`,
  );
  console.log(
    `runtime: ${out} (python ${mb(sizeOf(pythonDir))}, api ${mb(sizeOf(apiDir))}, web ${mb(sizeOf(webDir))})`,
  );
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
