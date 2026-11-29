/**
 * The look of every native `<select>` in the app, so they match the inputs
 * (DESIGN_BRIEF 10: the same role has the same shape on every screen).
 * Native selects stay for their keyboard and screen reader behaviour.
 */
export const NATIVE_SELECT_CLASS =
  "h-8 rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive";
