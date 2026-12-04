/**
 * Hex copies of the color tokens in app/globals.css, for code that cannot read
 * CSS variables or oklch() (ECharts parses colors itself and does not know
 * oklch). Each entry keeps the oklch source so tokens.test.ts can check that
 * the CSS and this file still say the same thing. See ADR-025 and ADR-040.
 */
export const COLOR_TOKENS = {
  background: { oklch: "oklch(0.947 0.003 175)", hex: "#ebeeed" },
  card: { oklch: "oklch(1 0 0)", hex: "#ffffff" },
  foreground: { oklch: "oklch(0.205 0.006 220)", hex: "#141819" },
  muted: { oklch: "oklch(0.97 0.002 195)", hex: "#f4f5f5" },
  "muted-foreground": { oklch: "oklch(0.47 0.012 215)", hex: "#545d5f" },
  border: { oklch: "oklch(0.91 0.005 195)", hex: "#dee2e2" },
  primary: { oklch: "oklch(0.46 0.085 200)", hex: "#00666b" },
  accent: { oklch: "oklch(0.92 0.004 195)", hex: "#e2e5e5" },
  // The title bar and sidebar background; the desktop window (apps/desktop)
  // paints the same tone before the first page appears.
  sidebar: { oklch: "oklch(0.947 0.003 175)", hex: "#ebeeed" },
  destructive: { oklch: "oklch(0.52 0.19 27)", hex: "#be2323" },
  success: { oklch: "oklch(0.5 0.11 150)", hex: "#2b7440" },
  warning: { oklch: "oklch(0.5 0.1 70)", hex: "#875814" },
  "chart-1": { oklch: "oklch(0.46 0.085 200)", hex: "#00666b" },
  ink: { oklch: "oklch(0.205 0.006 220)", hex: "#141819" },
  highlight: { oklch: "oklch(0.92 0.18 118)", hex: "#daf457" },
  "highlight-foreground": { oklch: "oklch(0.33 0.07 120)", hex: "#313a09" },
} as const;

/**
 * The axis line is the one chart color without its own app token: the border
 * tone made darker so a 1px line still reads against white (non-text 3:1 is
 * not required for an axis, which also has labels).
 */
export const CHART_AXIS = { oklch: "oklch(0.8 0.012 200)", hex: "#b5c0c1" } as const;

/**
 * Hex copies of the dark theme (ADR-041, the `.dark` block of globals.css),
 * the same names as COLOR_TOKENS.
 */
export const DARK_COLOR_TOKENS = {
  background: { oklch: "oklch(0.18 0.005 200)", hex: "#0f1212" },
  card: { oklch: "oklch(0.225 0.006 200)", hex: "#191d1d" },
  foreground: { oklch: "oklch(0.96 0.003 195)", hex: "#f0f2f2" },
  muted: { oklch: "oklch(0.255 0.006 200)", hex: "#202424" },
  "muted-foreground": { oklch: "oklch(0.74 0.008 200)", hex: "#a5acad" },
  border: { oklch: "oklch(0.31 0.006 200)", hex: "#2d3131" },
  primary: { oklch: "oklch(0.78 0.1 192)", hex: "#5fccc8" },
  accent: { oklch: "oklch(0.3 0.007 200)", hex: "#2a2f2f" },
  sidebar: { oklch: "oklch(0.18 0.005 200)", hex: "#0f1212" },
  destructive: { oklch: "oklch(0.72 0.16 25)", hex: "#f97770" },
  success: { oklch: "oklch(0.78 0.13 150)", hex: "#76cf8a" },
  warning: { oklch: "oklch(0.82 0.12 80)", hex: "#edbb64" },
  "chart-1": { oklch: "oklch(0.78 0.1 192)", hex: "#5fccc8" },
  ink: { oklch: "oklch(0.96 0.003 195)", hex: "#f0f2f2" },
  highlight: { oklch: "oklch(0.9 0.18 118)", hex: "#d4ed4f" },
  "highlight-foreground": { oklch: "oklch(0.3 0.07 120)", hex: "#2a3201" },
} as const satisfies Record<keyof typeof COLOR_TOKENS, { oklch: string; hex: string }>;

/** The chart axis line of the dark theme: the border made lighter. */
export const DARK_CHART_AXIS = { oklch: "oklch(0.45 0.01 200)", hex: "#4f5757" } as const;
