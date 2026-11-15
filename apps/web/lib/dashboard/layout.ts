/**
 * Dashboard grid arithmetic. A dashboard is a 12-column grid of unit rows;
 * every widget is a rectangle on it. These functions are pure: they take a
 * layout and return a new one in which nothing overlaps and nothing floats
 * above empty space, which is also what the server requires of a saved layout.
 */

export const GRID_COLUMNS = 12;
export const MIN_WIDTH = 2;
export const MIN_HEIGHT = 2;
export const MAX_HEIGHT = 12;
export const MAX_WIDGETS = 24;
/** Size of a widget that was just added. */
export const DEFAULT_SIZE = { w: 6, h: 4 } as const;

export type Rect = { x: number; y: number; w: number; h: number };
/** `key` identifies a widget on screen (also one that is not saved yet). */
export type Tile = Rect & { key: string };

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.round(value), min), max);
}

/** A rectangle forced into the grid: whole units, inside the columns, within size limits. */
export function clampRect(rect: Rect): Rect {
  const w = clamp(rect.w, MIN_WIDTH, GRID_COLUMNS);
  return {
    w,
    h: clamp(rect.h, MIN_HEIGHT, MAX_HEIGHT),
    x: clamp(rect.x, 0, GRID_COLUMNS - w),
    y: Math.max(Math.round(rect.y), 0),
  };
}

/**
 * Resolves overlaps and closes vertical gaps. Tiles are placed from the top;
 * each moves up as far as it can without touching one placed before it. When
 * two tiles want the same place, `priority` (the one the user is moving) wins
 * and the other is pushed below it.
 */
export function settle<T extends Tile>(tiles: readonly T[], priority?: string): T[] {
  const order = tiles
    .map((tile, index) => ({ tile: { ...tile, ...clampRect(tile) }, index }))
    .sort(
      (a, b) =>
        a.tile.y - b.tile.y ||
        Number(b.tile.key === priority) - Number(a.tile.key === priority) ||
        a.tile.x - b.tile.x ||
        a.index - b.index,
    );
  const placed: T[] = [];
  for (const { tile } of order) {
    let y = 0;
    // The lowest row at which the tile is clear of everything already placed.
    for (const other of placed) {
      if (overlaps({ ...tile, y: 0, h: Number.MAX_SAFE_INTEGER }, other)) {
        y = Math.max(y, other.y + other.h);
      }
    }
    placed.push({ ...tile, y });
  }
  // Keep the caller's order so list positions (and React keys) stay stable.
  const byKey = new Map(placed.map((tile) => [tile.key, tile]));
  return tiles.map((tile) => byKey.get(tile.key) ?? tile);
}

/** Moves or resizes one tile and lets the others make room. */
export function changeTile<T extends Tile>(
  tiles: readonly T[],
  key: string,
  change: Partial<Rect>,
): T[] {
  return settle(
    tiles.map((tile) =>
      tile.key === key ? { ...tile, ...clampRect({ ...tile, ...change }) } : tile,
    ),
    key,
  );
}

export function moveTile<T extends Tile>(
  tiles: readonly T[],
  key: string,
  dx: number,
  dy: number,
): T[] {
  const tile = tiles.find((candidate) => candidate.key === key);
  if (tile === undefined) {
    return [...tiles];
  }
  // The layout has no gaps, so a single row up or down would settle back to
  // where it started. A vertical step therefore trades places with the
  // nearest tile above or below in the same columns.
  const inColumns = tiles.filter(
    (other) =>
      other.key !== key && overlaps({ ...tile, y: 0, h: Number.MAX_SAFE_INTEGER }, other),
  );
  let y = tile.y + dy;
  if (dy > 0) {
    const below = inColumns
      .filter((other) => other.y >= tile.y + tile.h)
      .sort((a, b) => a.y - b.y)[0];
    if (below !== undefined) {
      y = Math.max(y, below.y + 1);
    }
  } else if (dy < 0) {
    const above = inColumns
      .filter((other) => other.y + other.h <= tile.y)
      .sort((a, b) => b.y - a.y)[0];
    if (above !== undefined) {
      y = Math.min(y, above.y);
    }
  }
  return changeTile(tiles, key, { x: tile.x + dx, y });
}

export function resizeTile<T extends Tile>(
  tiles: readonly T[],
  key: string,
  dw: number,
  dh: number,
): T[] {
  const tile = tiles.find((candidate) => candidate.key === key);
  if (tile === undefined) {
    return [...tiles];
  }
  // Growing sideways stops at the right edge instead of shifting the tile left.
  const w = Math.min(tile.w + dw, GRID_COLUMNS - tile.x);
  return changeTile(tiles, key, { w, h: tile.h + dh });
}

/** Rows the layout occupies. */
export function layoutHeight(tiles: readonly Rect[]): number {
  return tiles.reduce((bottom, tile) => Math.max(bottom, tile.y + tile.h), 0);
}

/** Where a new tile goes: the first free place in reading order, else a new row. */
export function placeNew(tiles: readonly Rect[], size: { w: number; h: number } = DEFAULT_SIZE): Rect {
  const bottom = layoutHeight(tiles);
  for (let y = 0; y < bottom; y += 1) {
    for (let x = 0; x <= GRID_COLUMNS - size.w; x += 1) {
      const candidate = { x, y, ...size };
      if (!tiles.some((tile) => overlaps(candidate, tile))) {
        return candidate;
      }
    }
  }
  return { x: 0, y: bottom, ...size };
}

/** True when the layout is one the server accepts: in bounds, no overlaps. */
export function isValidLayout(tiles: readonly Rect[]): boolean {
  return tiles.every((tile, index) => {
    const fits =
      Number.isInteger(tile.x) &&
      Number.isInteger(tile.y) &&
      tile.x >= 0 &&
      tile.y >= 0 &&
      tile.w >= MIN_WIDTH &&
      tile.h >= MIN_HEIGHT &&
      tile.h <= MAX_HEIGHT &&
      tile.x + tile.w <= GRID_COLUMNS;
    return fits && tiles.slice(index + 1).every((other) => !overlaps(tile, other));
  });
}
