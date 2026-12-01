import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 256 * 1024;

function stamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/**
 * Appends to %LOCALAPPDATA%\DataCraftStudio\launcher.log (the name the
 * retired PowerShell launcher of ADR-033 used), and rotates it at 256 KB. Only steps
 * and container names are written, never data.
 */
export function createLogger(file: string, project: string): (text: string) => void {
  return (text: string) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.old`);
      } catch {
        // No log yet.
      }
      fs.appendFileSync(file, `${stamp(new Date())} [${project}] [desktop] ${text}\n`, "utf8");
    } catch {
      // Logging never stops the app.
    }
  };
}
