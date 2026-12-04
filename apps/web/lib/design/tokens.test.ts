import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { CHART_AXIS, COLOR_TOKENS, DARK_CHART_AXIS, DARK_COLOR_TOKENS } from "@/lib/design/tokens";

const css = readFileSync(path.resolve(__dirname, "../../app/globals.css"), "utf-8");
const rootBlock = css.slice(css.indexOf(":root {"), css.indexOf(".dark {"));

const darkStart = css.indexOf(".dark {");
const darkBlock = css.slice(darkStart, css.indexOf("\n}", darkStart));

function rootValue(name: string, block = rootBlock): string | undefined {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(block);
  return match?.[1]?.trim();
}

/** oklch(L C h) to sRGB hex, clipping out-of-gamut channels (CSS Color 4). */
function oklchToHex(text: string): string {
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(text);
  if (!match) throw new Error(`not an oklch color: ${text}`);
  const [L, C, h] = match.slice(1).map(Number) as [number, number, number];
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return `#${linear
    .map((x) => {
      const c = Math.min(1, Math.max(0, x));
      const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
      return Math.round(v * 255).toString(16).padStart(2, "0");
    })
    .join("")}`;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("color tokens", () => {
  it.each(Object.entries(COLOR_TOKENS))("--%s in globals.css matches tokens.ts", (name, token) => {
    expect(rootValue(name)).toBe(token.oklch);
    expect(oklchToHex(token.oklch)).toBe(token.hex);
  });

  it("the chart axis hex matches its oklch source", () => {
    expect(oklchToHex(CHART_AXIS.oklch)).toBe(CHART_AXIS.hex);
  });

  it("text tokens keep 4.5:1 against the background", () => {
    const bg = COLOR_TOKENS.background.hex;
    for (const name of ["foreground", "muted-foreground", "primary", "destructive", "success", "warning"] as const) {
      expect(contrast(COLOR_TOKENS[name].hex, bg), name).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(COLOR_TOKENS["muted-foreground"].hex, COLOR_TOKENS.muted.hex)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["destructive", "success", "warning"] as const)("%s text keeps 4.5:1 on its soft background", (name) => {
    const soft = rootValue(`${name}-soft`);
    expect(soft).toBeDefined();
    expect(contrast(COLOR_TOKENS[name].hex, oklchToHex(soft!))).toBeGreaterThanOrEqual(4.5);
  });

  it("highlight and ink badges keep 4.5:1 for their text (ADR-040)", () => {
    expect(contrast(COLOR_TOKENS["highlight-foreground"].hex, COLOR_TOKENS.highlight.hex)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#ffffff", COLOR_TOKENS.ink.hex)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("dark theme tokens (ADR-041)", () => {
  it("redefines every color token of :root", () => {
    const names = [...rootBlock.matchAll(/--([a-z0-9-]+):/g)].map((match) => match[1]!);
    const missing = names.filter((name) => name !== "radius" && rootValue(name, darkBlock) === undefined);
    expect(missing).toEqual([]);
  });

  it.each(Object.entries(DARK_COLOR_TOKENS))("--%s matches tokens.ts", (name, token) => {
    expect(rootValue(name, darkBlock)).toBe(token.oklch);
    expect(oklchToHex(token.oklch)).toBe(token.hex);
  });

  it("the chart axis hex matches its oklch source", () => {
    expect(oklchToHex(DARK_CHART_AXIS.oklch)).toBe(DARK_CHART_AXIS.hex);
  });

  it("text keeps 4.5:1 on the canvas, on cards and on the muted fill", () => {
    for (const surface of [DARK_COLOR_TOKENS.background.hex, DARK_COLOR_TOKENS.card.hex]) {
      for (const name of ["foreground", "muted-foreground", "primary", "destructive", "success", "warning"] as const) {
        expect(contrast(DARK_COLOR_TOKENS[name].hex, surface), `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast(DARK_COLOR_TOKENS["muted-foreground"].hex, DARK_COLOR_TOKENS.muted.hex)).toBeGreaterThanOrEqual(4.5);
  });

  it("badges keep 4.5:1 for their text", () => {
    for (const name of ["destructive", "success", "warning"] as const) {
      const soft = rootValue(`${name}-soft`, darkBlock)!;
      expect(contrast(DARK_COLOR_TOKENS[name].hex, oklchToHex(soft)), name).toBeGreaterThanOrEqual(4.5);
    }
    expect(
      contrast(DARK_COLOR_TOKENS["highlight-foreground"].hex, DARK_COLOR_TOKENS.highlight.hex),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrast(oklchToHex(rootValue("ink-foreground", darkBlock)!), DARK_COLOR_TOKENS.ink.hex)).toBeGreaterThanOrEqual(4.5);
  });
});
