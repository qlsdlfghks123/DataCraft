import { describe, expect, it } from "vitest";

import {
  GRID_COLUMNS,
  changeTile,
  clampRect,
  isValidLayout,
  layoutHeight,
  moveTile,
  overlaps,
  placeNew,
  resizeTile,
  settle,
  type Tile,
} from "@/lib/dashboard/layout";

const tile = (key: string, x: number, y: number, w: number, h: number): Tile => ({
  key,
  x,
  y,
  w,
  h,
});
const at = (tiles: Tile[], key: string) => {
  const found = tiles.find((candidate) => candidate.key === key);
  if (found === undefined) {
    throw new Error(`no tile ${key}`);
  }
  return [found.x, found.y, found.w, found.h];
};

// a | b
// --+--
//   c (full width)
const BOARD: Tile[] = [tile("a", 0, 0, 6, 4), tile("b", 6, 0, 6, 4), tile("c", 0, 4, 12, 3)];

describe("overlaps", () => {
  it("is true only when two rectangles share area", () => {
    expect(overlaps(BOARD[0], BOARD[1])).toBe(false);
    expect(overlaps(BOARD[0], { x: 5, y: 3, w: 2, h: 2 })).toBe(true);
    expect(overlaps(BOARD[0], { x: 0, y: 4, w: 6, h: 1 })).toBe(false);
  });
});

describe("clampRect", () => {
  it("keeps a rectangle inside the grid and within size limits", () => {
    expect(clampRect({ x: -3, y: -1, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 2, h: 2 });
    expect(clampRect({ x: 10, y: 2, w: 6, h: 40 })).toEqual({ x: 6, y: 2, w: 6, h: 12 });
    expect(clampRect({ x: 2.4, y: 1.6, w: 30, h: 3.2 })).toEqual({ x: 0, y: 2, w: 12, h: 3 });
  });
});

describe("settle", () => {
  it("leaves a compact layout unchanged", () => {
    expect(settle(BOARD)).toEqual(BOARD);
  });

  it("closes gaps", () => {
    const floating = [tile("a", 0, 3, 6, 4), tile("b", 6, 9, 6, 2)];

    const settled = settle(floating);

    expect(at(settled, "a")).toEqual([0, 0, 6, 4]);
    expect(at(settled, "b")).toEqual([6, 0, 6, 2]);
  });

  it("pushes an overlapped tile below the one with priority", () => {
    const clash = [tile("a", 0, 0, 6, 4), tile("b", 3, 0, 6, 4)];

    expect(at(settle(clash, "b"), "a")).toEqual([0, 4, 6, 4]);
    expect(at(settle(clash, "b"), "b")).toEqual([3, 0, 6, 4]);
    expect(at(settle(clash, "a"), "b")).toEqual([3, 4, 6, 4]);
  });

  it("keeps the order of the list and always returns a valid layout", () => {
    const messy = [
      tile("a", 0, 0, 8, 4),
      tile("b", 4, 1, 8, 4),
      tile("c", 2, 2, 4, 2),
      tile("d", 20, -3, 1, 99),
    ];

    const settled = settle(messy);

    expect(settled.map((item) => item.key)).toEqual(["a", "b", "c", "d"]);
    expect(isValidLayout(settled)).toBe(true);
    expect(isValidLayout(messy)).toBe(false);
  });
});

describe("moveTile", () => {
  it("moves sideways and lets a neighbour drop below", () => {
    const moved = moveTile(BOARD, "a", 3, 0);

    expect(at(moved, "a")).toEqual([3, 0, 6, 4]);
    expect(at(moved, "b")).toEqual([6, 4, 6, 4]);
    expect(isValidLayout(moved)).toBe(true);
  });

  it("stops at the edges of the grid", () => {
    expect(at(moveTile(BOARD, "a", -5, 0), "a")).toEqual([0, 0, 6, 4]);
    expect(at(moveTile(BOARD, "b", 5, 0), "b")).toEqual([6, 0, 6, 4]);
  });

  it("trades places with the tile below on a step down", () => {
    const moved = moveTile(BOARD, "a", 0, 1);

    // c only clears b, so it rises to row 4 and a goes under it.
    expect(at(moved, "b")).toEqual([6, 0, 6, 4]);
    expect(at(moved, "c")).toEqual([0, 4, 12, 3]);
    expect(at(moved, "a")).toEqual([0, 7, 6, 4]);
    expect(isValidLayout(moved)).toBe(true);
  });

  it("trades places with the tile above on a step up", () => {
    const moved = moveTile(BOARD, "c", 0, -1);

    expect(at(moved, "c")).toEqual([0, 0, 12, 3]);
    expect(at(moved, "a")).toEqual([0, 3, 6, 4]);
    expect(at(moved, "b")).toEqual([6, 3, 6, 4]);
  });

  it("does nothing at the top or for an unknown tile", () => {
    expect(moveTile(BOARD, "a", 0, -1)).toEqual(BOARD);
    expect(moveTile(BOARD, "zzz", 1, 1)).toEqual(BOARD);
  });
});

describe("resizeTile", () => {
  it("grows and shrinks within the limits, moving others out of the way", () => {
    const wider = resizeTile(BOARD, "a", 2, 0);
    expect(at(wider, "a")).toEqual([0, 0, 8, 4]);
    expect(at(wider, "b")).toEqual([6, 4, 6, 4]);
    expect(isValidLayout(wider)).toBe(true);

    const shorter = resizeTile(BOARD, "a", 0, -1);
    expect(at(shorter, "a")).toEqual([0, 0, 6, 3]);
    expect(at(shorter, "c")).toEqual([0, 4, 12, 3]);

    expect(at(resizeTile(BOARD, "a", -10, -10), "a")).toEqual([0, 0, 2, 2]);
    expect(at(resizeTile(BOARD, "a", 0, 99), "a")).toEqual([0, 0, 6, 12]);
  });

  it("does not shift a tile left when it grows at the right edge", () => {
    expect(at(resizeTile(BOARD, "b", 3, 0), "b")).toEqual([6, 0, 6, 4]);
  });
});

describe("changeTile", () => {
  it("drops a tile where it was dragged and settles the rest", () => {
    const dropped = changeTile(BOARD, "c", { x: 0, y: 0 });

    expect(at(dropped, "c")).toEqual([0, 0, 12, 3]);
    expect(layoutHeight(dropped)).toBe(7);
    expect(isValidLayout(dropped)).toBe(true);
  });
});

describe("placeNew", () => {
  it("uses the first free place, else a new row", () => {
    expect(placeNew([])).toEqual({ x: 0, y: 0, w: 6, h: 4 });
    expect(placeNew([tile("a", 0, 0, 6, 4)])).toEqual({ x: 6, y: 0, w: 6, h: 4 });
    expect(placeNew(BOARD)).toEqual({ x: 0, y: 7, w: 6, h: 4 });
    expect(placeNew([tile("a", 0, 0, 5, 4)], { w: 7, h: 2 })).toEqual({
      x: 5,
      y: 0,
      w: 7,
      h: 2,
    });
  });

  it("always yields a layout that stays valid", () => {
    const tiles: Tile[] = [];
    for (let index = 0; index < 12; index += 1) {
      tiles.push({ key: String(index), ...placeNew(tiles, { w: 2 + (index % 5), h: 2 + (index % 3) }) });
    }

    expect(isValidLayout(tiles)).toBe(true);
    expect(tiles.every((item) => item.x + item.w <= GRID_COLUMNS)).toBe(true);
  });
});
