import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_ZOOM, sanitizeZoom, stepZoom, ZOOM_STEPS, zoomLabel } from "./zoom";

describe("zoom", () => {
  it("draws the page at 90 % unless the person chose otherwise", () => {
    assert.equal(DEFAULT_ZOOM, 0.9);
    assert.ok((ZOOM_STEPS as readonly number[]).includes(DEFAULT_ZOOM));
    assert.equal(sanitizeZoom(undefined), 0.9);
    assert.equal(sanitizeZoom("1"), 0.9);
    assert.equal(sanitizeZoom(Number.NaN), 0.9);
    assert.equal(sanitizeZoom(-1), 0.9);
  });

  it("keeps a remembered value on the closest step", () => {
    assert.equal(sanitizeZoom(1), 1);
    assert.equal(sanitizeZoom(0.82), 0.8);
    assert.equal(sanitizeZoom(0.1), 0.67);
    assert.equal(sanitizeZoom(9), 1.5);
  });

  it("steps up and down and stops at the ends", () => {
    assert.equal(stepZoom(0.9, 1), 1);
    assert.equal(stepZoom(0.9, -1), 0.8);
    assert.equal(stepZoom(0.67, -1), 0.67);
    assert.equal(stepZoom(1.5, 1), 1.5);
    assert.equal(stepZoom(0.93, 1), 1);
  });

  it("labels a factor as a percentage", () => {
    assert.equal(zoomLabel(0.9), "90%");
    assert.equal(zoomLabel(0.67), "67%");
  });
});
