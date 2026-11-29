/**
 * Hex copies of the color tokens in app/globals.css, for code that cannot read
 * CSS variables or oklch() (ECharts parses colors itself and does not know
 * oklch). Each entry keeps the oklch source so tokens.test.ts can check that
 * the CSS and this file still say the same thing. See ADR-025.
 */
export const COLOR_TOKENS = {
  background: { oklch: "oklch(0.99 0.003 195)", hex: "#fafcfc" },
  card: { oklch: "oklch(1 0 0)", hex: "#ffffff" },
  foreground: { oklch: "oklch(0.2 0.02 220)", hex: "#0b181c" },
  muted: { oklch: "oklch(0.96 0.006 195)", hex: "#edf3f3" },
  "muted-foreground": { oklch: "oklch(0.48 0.02 215)", hex: "#516165" },
  border: { oklch: "oklch(0.91 0.008 200)", hex: "#dbe3e3" },
  primary: { oklch: "oklch(0.46 0.085 200)", hex: "#00666b" },
  accent: { oklch: "oklch(0.95 0.015 195)", hex: "#e4f2f1" },
  // The title bar and sidebar background; also the manifest's theme color, so
  // the window buttons Edge draws over the title bar sit on the same tone.
  sidebar: { oklch: "oklch(0.975 0.005 195)", hex: "#f3f8f8" },
  destructive: { oklch: "oklch(0.52 0.19 27)", hex: "#be2323" },
  success: { oklch: "oklch(0.5 0.11 150)", hex: "#2b7440" },
  warning: { oklch: "oklch(0.5 0.1 70)", hex: "#875814" },
  "chart-1": { oklch: "oklch(0.46 0.085 200)", hex: "#00666b" },
} as const;

/**
 * The axis line is the one chart color without its own app token: the border
 * tone made darker so a 1px line still reads against white (non-text 3:1 is
 * not required for an axis, which also has labels).
 */
export const CHART_AXIS = { oklch: "oklch(0.8 0.012 200)", hex: "#b5c0c1" } as const;
