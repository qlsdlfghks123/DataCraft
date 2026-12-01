/**
 * How large the app is drawn in the desktop window (T53).
 *
 * Windows scales every window by the display's scale setting (150 % on many
 * laptops), so a 1920-pixel-wide screen gives the page only about 1280 CSS
 * pixels, while the screens were designed at 1440. The window therefore draws
 * the page at 90 % by default. Ctrl + mouse wheel, Ctrl +/- and the settings
 * screen pick another step, and the choice is remembered; Ctrl+0 goes back to
 * the default.
 */

/** The sizes the window offers, as zoom factors (1 = 100 %). */
export const ZOOM_STEPS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;

export const DEFAULT_ZOOM = 0.9;

/** A remembered value as one of the steps (the closest), or the default. */
export function sanitizeZoom(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return DEFAULT_ZOOM;
  let best: number = ZOOM_STEPS[0];
  for (const step of ZOOM_STEPS) {
    if (Math.abs(step - value) < Math.abs(best - value)) best = step;
  }
  return best;
}

/** The next step up (direction 1) or down (-1); stays at either end. */
export function stepZoom(current: number, direction: 1 | -1): number {
  const index = ZOOM_STEPS.indexOf(sanitizeZoom(current) as (typeof ZOOM_STEPS)[number]);
  const next = Math.max(0, Math.min(ZOOM_STEPS.length - 1, index + direction));
  return ZOOM_STEPS[next];
}

/** "90%" */
export function zoomLabel(factor: number): string {
  return `${Math.round(factor * 100)}%`;
}
