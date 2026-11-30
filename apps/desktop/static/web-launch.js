// Starts the web's Next.js standalone server for the desktop app (ADR-036).
// Run by the app's own Electron binary as Node (ELECTRON_RUN_AS_NODE=1) from
// the runtime's web folder, where build-runtime.mjs copies this file as
// launch.js. The server listens on HOSTNAME:PORT (127.0.0.1 and the desktop
// web port, set by the app).
//
// The server ends by itself when the desktop app's process
// (DATACRAFT_PARENT_PID) is gone, so a crashed app never leaves it running.
"use strict";

const parent = Number(process.env.DATACRAFT_PARENT_PID);
if (Number.isInteger(parent) && parent > 0) {
  setInterval(() => {
    try {
      // Signal 0 only checks that the process exists.
      process.kill(parent, 0);
    } catch (error) {
      if (error && error.code === "ESRCH") process.exit(0);
    }
  }, 2000).unref();
}

require("./server.js");
